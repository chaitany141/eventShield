import asyncio
import json
from typing import Any, Dict
from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.api.dependencies import get_engine
from app.models.event_model import EventCategory, Severity
from app.models.request_model import PriorityLevel, RequestItem, RequestStatus


PROTECTED_PREFIX = "/api/novatix/"
BYPASS_PATHS = {"/api/novatix/admin/reset"}


def _build_telemetry(req: RequestItem, was_queued: bool = False) -> Dict[str, Any]:
    return {
        "request_id": req.id,
        "status": req.status.value,
        "priority": req.priority.value,
        "effective_priority": req.effective_priority.value,
        "backend_id": req.backend_id,
        "latency_ms": req.total_latency_ms,
        "wait_time_ms": req.wait_time_ms,
        "cache_hit": req.status == RequestStatus.PROCESSED_CACHE_HIT,
        "was_queued": was_queued,
        "failure_reason": req.failure_reason,
        "trace": [step.model_dump() for step in req.trace],
    }


def _apply_headers(response: JSONResponse, req: RequestItem) -> JSONResponse:
    response.headers["X-EventShield-Request-Id"] = req.id
    response.headers["X-EventShield-Status"] = req.status.value
    response.headers["X-EventShield-Priority"] = req.effective_priority.value
    response.headers["X-EventShield-Latency-Ms"] = str(req.total_latency_ms)
    if req.backend_id:
        response.headers["X-EventShield-Backend"] = req.backend_id
    elif req.status == RequestStatus.PROCESSED_CACHE_HIT:
        response.headers["X-EventShield-Backend"] = "cache-layer"
    return response


class EventShieldMiddleware(BaseHTTPMiddleware):
    """
    Real FastAPI HTTP Middleware routing incoming NovaTix live-site HTTP requests
    through the unified EventShieldPipeline before reaching downstream route handlers.
    """

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if not path.startswith(PROTECTED_PREFIX) or path in BYPASS_PATHS:
            return await call_next(request)

        engine = get_engine()

        # Extract client attributes from real HTTP request
        forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        client_ip = (
            request.headers.get("X-Simulated-Client-IP")
            or forwarded
            or (request.client.host if request.client else "127.0.0.1")
        )
        user_agent = request.headers.get("User-Agent", "EventShield-LiveSite/1.0")
        raw_priority = request.headers.get("X-EventShield-Priority", "").upper()
        if raw_priority in ("HIGH", "NORMAL", "LOW"):
            priority = PriorityLevel(raw_priority)
        elif "vip" in path.lower():
            priority = PriorityLevel.HIGH
        else:
            priority = PriorityLevel.NORMAL

        is_cacheable = request.method.upper() == "GET"
        is_suspicious = request.headers.get("X-Simulated-Suspicious", "").lower() == "true"

        req_item = RequestItem(
            client_ip=client_ip,
            user_agent=user_agent,
            endpoint=path,
            priority=priority,
            effective_priority=priority,
            is_cacheable=is_cacheable,
            is_suspicious=is_suspicious,
            source="http",
        )

        # Store request item on request.state so downstream route handlers can inspect backend_id/id
        request.state.eventshield_req = req_item

        result = engine.pipeline.process_request(req_item, allow_enqueue=True)
        was_queued = False

        # Handle immediate rejections / drops
        if result.status == RequestStatus.SUSPICIOUS_DROPPED:
            await engine.broadcast_live_update()
            resp = JSONResponse(
                status_code=403,
                content={
                    "detail": result.failure_reason or "Blocked by Suspicious Traffic Detector",
                    "eventshield": _build_telemetry(result),
                },
            )
            return _apply_headers(resp, result)

        if result.status == RequestStatus.QUEUE_OVERFLOW:
            await engine.broadcast_live_update()
            resp = JSONResponse(
                status_code=503,
                content={
                    "detail": result.failure_reason or "Virtual Waiting Queue saturated",
                    "eventshield": _build_telemetry(result),
                },
            )
            return _apply_headers(resp, result)

        if result.status == RequestStatus.RATE_LIMITED:
            await engine.broadcast_live_update()
            resp = JSONResponse(
                status_code=429,
                content={
                    "detail": result.failure_reason or "Rate limit exceeded",
                    "eventshield": _build_telemetry(result),
                },
            )
            return _apply_headers(resp, result)

        if result.status == RequestStatus.FAILED_RETRY_EXHAUSTED:
            await engine.broadcast_live_update()
            resp = JSONResponse(
                status_code=503,
                content={
                    "detail": result.failure_reason or "All backend nodes unavailable",
                    "eventshield": _build_telemetry(result),
                },
            )
            return _apply_headers(resp, result)

        # Handle Cache HIT without invoking backend route handler
        if result.status == RequestStatus.PROCESSED_CACHE_HIT:
            cached = engine.cache_layer.get_data(path)
            payload = dict(cached) if isinstance(cached, dict) else engine.novatix.get_availability()
            payload["eventshield"] = _build_telemetry(result)
            engine.event_logger.log(
                severity=Severity.INFO,
                category=EventCategory.CACHE,
                title="Live Site Cache Hit",
                message=f"HTTP {request.method} {path} served from in-memory cache in {result.total_latency_ms}ms.",
                request_id=result.id,
            )
            await engine.broadcast_live_update()
            resp = JSONResponse(status_code=200, content=payload)
            return _apply_headers(resp, result)

        # Handle Virtual Waiting Queue buffering
        if result.status == RequestStatus.QUEUED:
            was_queued = True
            queue_step = result.trace[-1].details if result.trace else {}
            if engine.state.is_running and not engine.state.is_paused:
                loop = asyncio.get_running_loop()
                fut = loop.create_future()
                engine._pending_http_futures[result.id] = fut
                wait_limit = min(engine.config.queue_timeout_seconds, 3.5)
                try:
                    resolved = await asyncio.wait_for(fut, timeout=wait_limit)
                    result = resolved
                    if result.status != RequestStatus.PROCESSED_SUCCESS:
                        await engine.broadcast_live_update()
                        resp = JSONResponse(
                            status_code=503,
                            content={
                                "detail": result.failure_reason or "Queued request failed during backend execution",
                                "eventshield": _build_telemetry(result, was_queued=True),
                            },
                        )
                        return _apply_headers(resp, result)
                except asyncio.TimeoutError:
                    engine._pending_http_futures.pop(result.id, None)
                    result.http_timed_out = True
                    await engine.broadcast_live_update()
                    resp = JSONResponse(
                        status_code=202,
                        content={
                            "queued": True,
                            "detail": (
                                f"Buffered in Virtual Waiting Queue at position #{queue_step.get('position', '?')} "
                                f"(Est. Wait: {queue_step.get('estimated_wait_sec', '?')}s)."
                            ),
                            "queue_position": queue_step.get("position"),
                            "estimated_wait_sec": queue_step.get("estimated_wait_sec"),
                            "eventshield": _build_telemetry(result, was_queued=True),
                        },
                    )
                    return _apply_headers(resp, result)
            else:
                await engine.broadcast_live_update()
                resp = JSONResponse(
                    status_code=202,
                    content={
                        "queued": True,
                        "detail": (
                            f"Buffered in Virtual Waiting Queue at position #{queue_step.get('position', '?')} "
                            f"(Start or resume simulator to drain queue)."
                        ),
                        "queue_position": queue_step.get("position"),
                        "estimated_wait_sec": queue_step.get("estimated_wait_sec"),
                        "eventshield": _build_telemetry(result, was_queued=True),
                    },
                )
                return _apply_headers(resp, result)

        # Admitted to downstream backend route handler
        response = await call_next(request)
        body_bytes = b""
        async for chunk in response.body_iterator:
            body_bytes += chunk

        try:
            payload = json.loads(body_bytes.decode("utf-8"))
        except Exception:
            payload = {"raw": body_bytes.decode("utf-8", errors="replace")}

        if isinstance(payload, dict):
            payload["eventshield"] = _build_telemetry(result, was_queued=was_queued)

        await engine.broadcast_live_update()
        out = JSONResponse(status_code=response.status_code, content=payload)
        return _apply_headers(out, result)
