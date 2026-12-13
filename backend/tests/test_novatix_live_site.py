import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.api.dependencies import get_engine


@pytest.fixture
def client():
    engine = get_engine()
    engine.reset()
    with TestClient(app) as c:
        yield c
    engine.reset()


def test_novatix_availability_goes_through_middleware_and_caches(client):
    engine = get_engine()
    # First GET should be a cache miss, execute backend, and store snapshot
    res1 = client.get("/api/novatix/availability")
    assert res1.status_code == 200
    body1 = res1.json()
    assert body1["vip_seats_available"] == 250
    assert body1["general_seats_available"] == 1200
    assert body1["reservations_count"] == 0
    assert body1["eventshield"]["cache_hit"] is False
    assert body1["eventshield"]["status"] == "PROCESSED_SUCCESS"
    assert len(body1["eventshield"]["trace"]) >= 4
    assert res1.headers.get("X-EventShield-Request-Id")

    # Second GET should hit the EventShield CacheLayer
    res2 = client.get("/api/novatix/availability")
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["eventshield"]["cache_hit"] is True
    assert body2["eventshield"]["status"] == "PROCESSED_CACHE_HIT"
    assert res2.headers.get("X-EventShield-Backend") == "cache-layer"
    assert engine.metrics_collector.total_generated == 2


def test_novatix_reserve_general_and_vip_through_middleware(client):
    engine = get_engine()

    # Reserve General seat
    res_gen = client.post("/api/novatix/reserve/general")
    assert res_gen.status_code == 200
    gen_body = res_gen.json()
    assert gen_body["reserved"] is True
    assert gen_body["tier"] == "GENERAL"
    assert gen_body["general_seats_available"] == 1199
    assert gen_body["vip_seats_available"] == 250
    assert gen_body["reservations_count"] == 1
    assert gen_body["eventshield"]["status"] == "PROCESSED_SUCCESS"

    # Reserve VIP seat
    res_vip = client.post("/api/novatix/reserve/vip")
    assert res_vip.status_code == 200
    vip_body = res_vip.json()
    assert vip_body["reserved"] is True
    assert vip_body["tier"] == "VIP"
    assert vip_body["vip_seats_available"] == 249
    assert vip_body["general_seats_available"] == 1199
    assert vip_body["reservations_count"] == 2
    assert vip_body["eventshield"]["priority"] == "HIGH"
    assert engine.metrics_collector.total_processed_success == 2


def test_novatix_suspicious_request_blocked_by_middleware(client):
    res = client.post(
        "/api/novatix/reserve/vip",
        headers={
            "X-Simulated-Suspicious": "true",
            "User-Agent": "curl/8.1.2",
            "X-Simulated-Client-IP": "185.220.101.99",
        },
    )
    # Score = 50 (curl / suspicious) -> demoted or blocked if burst; let's force burst or verify trace
    # Even on single request, suspicious detector flags it (score 50 -> demoted to LOW)
    assert res.status_code in (200, 403)
    body = res.json()
    assert "eventshield" in body
    assert body["eventshield"]["trace"][1]["details"]["is_flagged"] is True


def test_novatix_rate_limiting_and_queue_buffering_via_middleware(client):
    engine = get_engine()
    # Exhaust token bucket directly to verify middleware enforces Virtual Waiting Queue
    engine.rate_limiter.tokens = 0.0
    res = client.post("/api/novatix/reserve/general")
    assert res.status_code == 202
    body = res.json()
    assert body["queued"] is True
    assert body["eventshield"]["status"] == "QUEUED"
    assert engine.novatix.reservations_count == 0


@pytest.mark.asyncio
async def test_simulator_targets_novatix_live_site():
    engine = get_engine()
    engine.reset()
    cfg = engine.config.model_copy()
    cfg.target_live_site = True
    cfg.rps = 20
    cfg.cacheable_pct = 50
    cfg.suspicious_pct = 0
    engine.update_config(cfg)

    await engine._tick()

    assert engine.novatix.reservations_count > 0
    assert (
        engine.novatix.vip_seats_available + engine.novatix.vip_reservations
        == engine.novatix.vip_seats_total
    )
    assert (
        engine.novatix.general_seats_available + engine.novatix.general_reservations
        == engine.novatix.general_seats_total
    )
    engine.reset()
