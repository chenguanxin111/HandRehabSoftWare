"""CLI mock hand state streamer for testing WebSocket Hub and 3D Web-Twin.

Generates smooth, anatomically bounded 15-DOF hand motion patterns (`fist`,
`wave`, `pinch`) at configurable FPS and publishes compliant `HandStateFrame`
messages explicitly tagged with `source: "mock_glove"`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import time
from typing import Literal

import websockets

PatternName = Literal["fist", "wave", "pinch"]


def build_pattern_angles(pattern: PatternName, t: float) -> list[list[float]]:
    """Compute smooth 5x3 joint flexion angles (degrees) at time t (seconds)."""
    if pattern == "fist":
        phase = 0.5 * (1.0 - math.cos(2.0 * math.pi * 0.45 * t))
        thumb = [
            round(8.0 + 40.0 * phase, 2),
            round(6.0 + 28.0 * phase, 2),
            round(6.0 + 36.0 * phase, 2),
        ]
        fingers = [
            [
                round(8.0 + 76.0 * phase, 2),
                round(10.0 + 88.0 * phase, 2),
                round(5.0 + 58.0 * phase, 2),
            ]
            for _ in range(4)
        ]
        return [thumb, *fingers]

    if pattern == "wave":
        result: list[list[float]] = []
        for idx in range(5):
            phase = 0.5 * (
                1.0 - math.cos(2.0 * math.pi * 0.6 * t - idx * 0.65)
            )
            if idx == 0:
                result.append(
                    [
                        round(6.0 + 36.0 * phase, 2),
                        round(4.0 + 26.0 * phase, 2),
                        round(4.0 + 30.0 * phase, 2),
                    ]
                )
            else:
                result.append(
                    [
                        round(6.0 + 74.0 * phase, 2),
                        round(8.0 + 84.0 * phase, 2),
                        round(4.0 + 56.0 * phase, 2),
                    ]
                )
        return result

    # pinch: strictly coplanar 4-finger sequential opposition pinch (depth_err <= 0.2mm)
    pinch_targets = (
        (1, (41.0, 24.0, 44.0), (54.0, 38.0, 45.0)),
        (2, (32.0, 52.0, 56.0), (42.0, 82.0, 20.0)),
        (3, (53.0, 56.0, 20.0), (57.0, 54.0, 25.0)),
        (4, (68.0, 60.0, 48.0), (63.0, 58.0, 25.0)),
    )
    step_duration = 2.0
    step_idx = int(max(0.0, t) // step_duration) % len(pinch_targets)
    local_t = (max(0.0, t) % step_duration) / step_duration
    phase = min(1.0, 0.5 * (1.0 - math.cos(2.0 * math.pi * local_t)) * 1.15)

    finger_idx, thumb_target, finger_target = pinch_targets[step_idx]
    pose = [
        [8.0, 6.0, 4.0],
        [8.0, 10.0, 6.0],
        [8.0, 10.0, 6.0],
        [10.0, 12.0, 6.0],
        [12.0, 14.0, 8.0],
    ]
    pose[0] = [
        round(pose[0][j] + (thumb_target[j] - pose[0][j]) * phase, 2)
        for j in range(3)
    ]
    pose[finger_idx] = [
        round(
            pose[finger_idx][j]
            + (finger_target[j] - pose[finger_idx][j]) * phase,
            2,
        )
        for j in range(3)
    ]
    return pose


def build_palm_quat(t: float) -> list[float]:
    """Compute a gentle normalized palm sway quaternion [x, y, z, w]."""
    roll = 0.08 * math.sin(2.0 * math.pi * 0.25 * t)
    pitch = 0.05 * math.sin(2.0 * math.pi * 0.18 * t)
    half_r = roll * 0.5
    half_p = pitch * 0.5
    cr, sr = math.cos(half_r), math.sin(half_r)
    cp, sp = math.cos(half_p), math.sin(half_p)
    qx = sp * cr
    qy = 0.0
    qz = cp * sr
    qw = cp * cr
    norm = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    return [
        round(qx / norm, 4),
        round(qy / norm, 4),
        round(qz / norm, 4),
        round(qw / norm, 4),
    ]


def build_mock_frame(
    seq: int,
    t: float,
    pattern: PatternName,
    handedness: str,
    session_id: str | None,
) -> dict:
    """Build a protocol-compliant mock_glove HandStateFrame dictionary."""
    angles15 = build_pattern_angles(pattern, t)
    tension5 = [
        round(max(0.2, sum(finger) / 45.0), 2) for finger in angles15
    ]
    return {
        "v": 1,
        "type": "hand_frame",
        "ts": int(time.time() * 1000),
        "seq": seq,
        "sessionId": session_id,
        "source": "mock_glove",
        "handedness": handedness,
        "confidence": 0.96,
        "angles15": angles15,
        "palmQuat": build_palm_quat(t),
        "wristPos": [
            round(0.015 * math.sin(t * 1.2), 4),
            round(0.01 * math.cos(t * 0.9), 4),
            0.0,
        ],
        "landmarks21": None,
        "tension5": tension5,
        "imu": {
            "acc": [0.02, 9.81, -0.05],
            "gyro": [
                round(0.05 * math.cos(t), 3),
                0.0,
                round(0.04 * math.sin(t), 3),
            ],
        },
    }


async def stream_mock_frames(args: argparse.Namespace) -> None:
    """Connect to backend device WS endpoint and stream frames at target FPS."""
    ws_url = f"ws://{args.host}:{args.port}/ws/device/{args.room}"
    interval = 1.0 / max(1.0, float(args.fps))
    print(
        f"[mock_hand_sender] Connecting to {ws_url} "
        f"(pattern={args.pattern}, fps={args.fps}, handedness={args.handedness})"
    )

    async with websockets.connect(ws_url) as ws:
        print("[mock_hand_sender] Connected. Streaming mock_glove frames...")
        start = time.monotonic()
        seq = 1
        last_ping_at = start
        last_rtt_ms: float | None = None

        async def _recv_loop() -> None:
            nonlocal last_rtt_ms
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if msg.get("type") == "control_cmd" and msg.get("cmd") == "PONG":
                    client_ts = msg.get("payload", {}).get("clientTs")
                    if isinstance(client_ts, (int, float)):
                        last_rtt_ms = max(
                            0.0, time.time() * 1000.0 - float(client_ts)
                        )

        recv_task = asyncio.create_task(_recv_loop())
        try:
            while True:
                now = time.monotonic()
                elapsed = now - start
                if args.duration > 0 and elapsed >= args.duration:
                    break

                frame = build_mock_frame(
                    seq=seq,
                    t=elapsed,
                    pattern=args.pattern,
                    handedness=args.handedness,
                    session_id=args.session,
                )
                await ws.send(json.dumps(frame, separators=(",", ":")))

                if now - last_ping_at >= 2.0:
                    ping_payload = {"clientTs": int(time.time() * 1000)}
                    if last_rtt_ms is not None:
                        ping_payload["lastRttMs"] = round(last_rtt_ms, 2)
                    ping_msg = {
                        "v": 1,
                        "type": "control_cmd",
                        "cmd": "PING",
                        "ts": int(time.time() * 1000),
                        "payload": ping_payload,
                    }
                    await ws.send(json.dumps(ping_msg, separators=(",", ":")))
                    last_ping_at = now

                if seq % max(1, int(args.fps)) == 0:
                    rtt_str = (
                        f"{last_rtt_ms:.1f}ms"
                        if last_rtt_ms is not None
                        else "pending"
                    )
                    print(
                        f"[mock_hand_sender] seq={seq} elapsed={elapsed:.1f}s rtt={rtt_str}"
                    )

                seq += 1
                next_tick = start + (seq - 1) * interval
                sleep_sec = next_tick - time.monotonic()
                if sleep_sec > 0:
                    await asyncio.sleep(sleep_sec)
        finally:
            recv_task.cancel()
            try:
                await recv_task
            except asyncio.CancelledError:
                pass
    print("[mock_hand_sender] Stopped cleanly.")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="HandRehab2027 CLI mock 15-DOF hand state streamer"
    )
    parser.add_argument("--host", default="127.0.0.1", help="Backend host")
    parser.add_argument("--port", type=int, default=8000, help="Backend port")
    parser.add_argument("--room", default="DEMO", help="Target room ID")
    parser.add_argument(
        "--pattern",
        choices=("fist", "wave", "pinch"),
        default="wave",
        help="Motion pattern preset",
    )
    parser.add_argument("--fps", type=float, default=30.0, help="Send rate Hz")
    parser.add_argument(
        "--handedness",
        choices=("right", "left"),
        default="right",
        help="Hand chirality",
    )
    parser.add_argument(
        "--session",
        default=None,
        help="Optional existing sessionId to record frames into SQLite",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=0.0,
        help="Auto-stop after N seconds (0 = run until Ctrl+C)",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    try:
        asyncio.run(stream_mock_frames(args))
    except KeyboardInterrupt:
        print("\n[mock_hand_sender] Interrupted by user.")


if __name__ == "__main__":
    main()
