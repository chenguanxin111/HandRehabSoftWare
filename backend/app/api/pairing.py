"""LAN IPv4 auto-detection and QR pairing endpoint."""

from __future__ import annotations

import ipaddress
import json
import random
import re
import socket

from fastapi import APIRouter, HTTPException, Query, Request

from app.config import settings
from app.models.schemas import PairingInfoResponse

router = APIRouter(prefix="/api/pairing", tags=["pairing"])

ROOM_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{2,32}$")


BENCHMARK_NET = ipaddress.IPv4Network("198.18.0.0/15")
RFC1918_NETS = (
    ipaddress.IPv4Network("192.168.0.0/16"),
    ipaddress.IPv4Network("10.0.0.0/8"),
    ipaddress.IPv4Network("172.16.0.0/12"),
)


def _ipv4_priority(ip_str: str) -> int:
    """Rank IPv4 candidates for LAN pairing (higher is better, 0 = unusable)."""
    try:
        addr = ipaddress.IPv4Address(ip_str)
    except ValueError:
        return 0
    if addr.is_loopback or addr.is_link_local or addr.is_unspecified:
        return 0
    if addr in BENCHMARK_NET:
        return 1  # Virtual TUN/VPN adapter fallback only
    if addr in RFC1918_NETS[0]:
        return 4  # Typical Wi-Fi / home / lab LAN (192.168.x.x)
    if addr in RFC1918_NETS[1] or addr in RFC1918_NETS[2]:
        return 3  # Enterprise / hotspot private LAN (10.x / 172.16-31.x)
    return 2


def select_best_lan_ipv4(candidates: list[str]) -> str:
    """Pick the highest-priority usable LAN IPv4 from a candidate list."""
    best_ip = "127.0.0.1"
    best_score = 0
    for ip_str in candidates:
        score = _ipv4_priority(ip_str)
        if score > best_score:
            best_score = score
            best_ip = ip_str
    return best_ip


def detect_lan_ipv4() -> str:
    """Detect the host's primary LAN IPv4 address without sending network traffic."""
    candidates: list[str] = []

    # Strategy 1: Enumerate local hostname IPv4 interfaces
    try:
        _, _, ip_list = socket.gethostbyname_ex(socket.gethostname())
        candidates.extend(ip_list)
    except OSError:
        pass

    # Strategy 2: OS routing table lookup via UDP connect (no packets sent)
    for target in ("192.168.1.1", "10.255.255.255", "8.8.8.8"):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect((target, 80))
            candidates.append(sock.getsockname()[0])
        except OSError:
            continue
        finally:
            sock.close()

    return select_best_lan_ipv4(candidates)


def generate_room_id() -> str:
    """Generate a human-friendly 4-digit pairing room code."""
    return f"ROOM-{random.randint(1000, 9999)}"


@router.get("/info", response_model=PairingInfoResponse)
def get_pairing_info(
    request: Request,
    roomId: str | None = Query(default=None, max_length=32),
) -> PairingInfoResponse:
    """Return LAN WebSocket endpoints and QR payload for multi-device pairing."""
    if roomId is not None:
        cleaned = roomId.strip()
        if not ROOM_ID_PATTERN.match(cleaned):
            raise HTTPException(
                status_code=422,
                detail="roomId must be 2-32 alphanumeric, hyphen, or underscore chars",
            )
        resolved_room = cleaned
    else:
        resolved_room = generate_room_id()

    lan_ip = detect_lan_ipv4()
    port = request.url.port or settings.app_port
    ws_scheme = "wss" if request.url.scheme == "https" else "ws"
    http_scheme = "https" if request.url.scheme == "https" else "http"

    ws_device_url = f"{ws_scheme}://{lan_ip}:{port}/ws/device/{resolved_room}"
    ws_viewer_url = f"{ws_scheme}://{lan_ip}:{port}/ws/viewer/{resolved_room}"
    api_base_url = f"{http_scheme}://{lan_ip}:{port}"

    qr_payload = json.dumps(
        {
            "v": 1,
            "roomId": resolved_room,
            "wsDeviceUrl": ws_device_url,
            "wsViewerUrl": ws_viewer_url,
            "apiBaseUrl": api_base_url,
        },
        separators=(",", ":"),
    )

    return PairingInfoResponse(
        roomId=resolved_room,
        wsDeviceUrl=ws_device_url,
        wsViewerUrl=ws_viewer_url,
        qrPayload=qr_payload,
    )
