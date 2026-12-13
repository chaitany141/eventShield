import time
import uuid
from typing import Dict, Any, Optional, Tuple


class NovaTixStore:
    """
    Authoritative in-memory inventory and reservation store for the
    NovaTix - World Tour Flash Sale demo website.
    """

    def __init__(self, vip_total: int = 250, general_total: int = 1200):
        self.event_name: str = "NovaTix – World Tour Flash Sale"
        self.tour_subtitle: str = "NOVA: Eclipse Stadium Tour 2026 • Metropolis Arena"
        self.vip_seats_total: int = vip_total
        self.general_seats_total: int = general_total
        self.vip_seats_available: int = vip_total
        self.general_seats_available: int = general_total
        self.reservations_count: int = 0
        self.vip_reservations: int = 0
        self.general_reservations: int = 0
        self.sold_out_rejections: int = 0
        self.last_reservation: Optional[Dict[str, Any]] = None

    def get_availability(self) -> Dict[str, Any]:
        return {
            "event_name": self.event_name,
            "tour_subtitle": self.tour_subtitle,
            "vip_seats_total": self.vip_seats_total,
            "vip_seats_available": self.vip_seats_available,
            "general_seats_total": self.general_seats_total,
            "general_seats_available": self.general_seats_available,
            "reservations_count": self.reservations_count,
            "vip_reservations": self.vip_reservations,
            "general_reservations": self.general_reservations,
            "sold_out_rejections": self.sold_out_rejections,
            "last_reservation": self.last_reservation,
        }

    def reserve_seat(
        self,
        tier: str,
        quantity: int = 1,
        backend_id: Optional[str] = None,
        source: str = "live_site",
    ) -> Tuple[bool, Dict[str, Any]]:
        normalized_tier = tier.strip().upper()
        if normalized_tier not in ("VIP", "GENERAL"):
            raise ValueError(f"Unsupported seat tier: {tier}")
        if quantity < 1:
            raise ValueError("Quantity must be at least 1")

        if normalized_tier == "VIP":
            if self.vip_seats_available < quantity:
                self.sold_out_rejections += 1
                return False, {
                    "reserved": False,
                    "tier": "VIP",
                    "reason": "VIP section is sold out.",
                    **self.get_availability(),
                }
            self.vip_seats_available -= quantity
            self.vip_reservations += quantity
        else:
            if self.general_seats_available < quantity:
                self.sold_out_rejections += 1
                return False, {
                    "reserved": False,
                    "tier": "GENERAL",
                    "reason": "General Admission section is sold out.",
                    **self.get_availability(),
                }
            self.general_seats_available -= quantity
            self.general_reservations += quantity

        self.reservations_count += quantity
        confirmation = {
            "confirmation_id": f"NVX-{uuid.uuid4().hex[:6].upper()}",
            "tier": normalized_tier,
            "quantity": quantity,
            "backend_id": backend_id or "srv-east-01",
            "source": source,
            "timestamp": round(time.time(), 3),
        }
        self.last_reservation = confirmation

        return True, {
            "reserved": True,
            "tier": normalized_tier,
            "confirmation": confirmation,
            **self.get_availability(),
        }

    def reset(self):
        self.vip_seats_available = self.vip_seats_total
        self.general_seats_available = self.general_seats_total
        self.reservations_count = 0
        self.vip_reservations = 0
        self.general_reservations = 0
        self.sold_out_rejections = 0
        self.last_reservation = None
