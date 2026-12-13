from typing import Literal, Optional
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.api.dependencies import SimulationEngine, get_engine
from app.models.event_model import EventCategory, Severity

router = APIRouter(prefix="/api/novatix", tags=["novatix-live-site"])


class ReserveRequestPayload(BaseModel):
    tier: Literal["VIP", "GENERAL"] = "GENERAL"
    quantity: int = Field(default=1, ge=1, le=10)


def _get_backend_id(request: Request) -> Optional[str]:
    es_req = getattr(request.state, "eventshield_req", None)
    return getattr(es_req, "backend_id", None)


def _get_req_id(request: Request) -> Optional[str]:
    es_req = getattr(request.state, "eventshield_req", None)
    return getattr(es_req, "id", None)


@router.get("/availability")
def check_availability(request: Request, engine: SimulationEngine = Depends(get_engine)):
    data = engine.novatix.get_availability()
    # Store authoritative snapshot in EventShield cache on cache miss
    engine.cache_layer.store("/api/novatix/availability", data)
    engine.event_logger.log(
        severity=Severity.INFO,
        category=EventCategory.BACKEND,
        title="NovaTix Availability Checked",
        message=(
            f"Backend {_get_backend_id(request) or 'srv-east-01'} returned availability "
            f"(VIP: {data['vip_seats_available']}, General: {data['general_seats_available']})."
        ),
        request_id=_get_req_id(request),
    )
    return data


def _handle_reserve(
    tier: str,
    quantity: int,
    request: Request,
    engine: SimulationEngine,
):
    backend_id = _get_backend_id(request)
    req_id = _get_req_id(request)
    success, payload = engine.novatix.reserve_seat(
        tier=tier,
        quantity=quantity,
        backend_id=backend_id,
        source="live_site",
    )

    if not success:
        engine.event_logger.log(
            severity=Severity.WARNING,
            category=EventCategory.BACKEND,
            title=f"NovaTix {tier} Sold Out",
            message=f"Reservation rejected on {backend_id or 'backend'}: {payload['reason']}",
            request_id=req_id,
        )
        return JSONResponse(status_code=409, content=payload)

    # Keep cache coherent if availability entry is currently cached
    engine.cache_layer.update_if_cached("/api/novatix/availability", engine.novatix.get_availability())
    conf_id = payload["confirmation"]["confirmation_id"]
    engine.event_logger.log(
        severity=Severity.SUCCESS,
        category=EventCategory.BACKEND,
        title=f"NovaTix {tier} Seat Reserved",
        message=(
            f"Confirmation {conf_id} processed by {backend_id or 'srv-east-01'}. "
            f"Remaining — VIP: {payload['vip_seats_available']}, General: {payload['general_seats_available']}."
        ),
        request_id=req_id,
    )
    return payload


@router.post("/reserve")
def reserve_seat(
    payload: ReserveRequestPayload,
    request: Request,
    engine: SimulationEngine = Depends(get_engine),
):
    return _handle_reserve(payload.tier, payload.quantity, request, engine)


@router.post("/reserve/general")
def reserve_general_seat(request: Request, engine: SimulationEngine = Depends(get_engine)):
    return _handle_reserve("GENERAL", 1, request, engine)


@router.post("/reserve/vip")
def reserve_vip_seat(request: Request, engine: SimulationEngine = Depends(get_engine)):
    return _handle_reserve("VIP", 1, request, engine)


@router.post("/admin/reset")
async def reset_novatix_inventory(engine: SimulationEngine = Depends(get_engine)):
    engine.novatix.reset()
    engine.cache_layer.update_if_cached("/api/novatix/availability", engine.novatix.get_availability())
    engine.event_logger.log(
        severity=Severity.INFO,
        category=EventCategory.SYSTEM,
        title="NovaTix Inventory Restocked",
        message="VIP and General seat pools reset to full flash-sale capacity.",
    )
    await engine.broadcast_live_update(force=True)
    return {"status": "reset", **engine.novatix.get_availability()}
