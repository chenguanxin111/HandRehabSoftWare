"""WebSocket 30Hz HandStateFrame relay benchmark (FPS, P50/P95 latency, drop rate).

Usage:
    python scripts/benchmark_ws.py --host 127.0.0.1 --port 8000 --frames 150 --fps 30
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
import uuid

import websockets


def build_sample_frame(seq: int, ts_ms: int) -> dict[str, object]:
    phase = (seq % 60) / 60.0
    flex = 15.0 + 55.0 * abs(2.0 * phase - 1.0)
    return {
        "v": 1,
        "type": "hand_frame",
        "ts": ts_ms,
        "seq": seq,
        "sessionId": None,
        "source": "vision_rear",
        "handedness": "right",
        "confidence": 0.94,
        "angles15": [
            [flex * 0.6, flex * 0.5, flex * 0.4],
            [flex, flex * 0.9, flex * 0.6],
            [flex, flex * 0.95, flex * 0.65],
            [flex * 0.85, flex * 0.8, flex * 0.55],
            [flex * 0.8, flex * 0.75, flex * 0.5],
        ],
        "palmQuat": [0.0, 0.0, 0.0, 1.0],
        "wristPos": [0.5, 0.7, 0.0],
        "tension5": None,
        "imu": None,
    }


async def run_benchmark(host: str, port: int, total_frames: int, target_fps: float) -> None:
    room_id = f"bench_{uuid.uuid4().hex[:6]}"
    dev_url = f"ws://{host}:{port}/ws/device/{room_id}"
    view_url = f"ws://{host}:{port}/ws/viewer/{room_id}"

    latencies_ms: list[float] = []
    received_seqs: set[int] = set()
    done_event = asyncio.Event()

    async with websockets.connect(view_url) as viewer_ws, websockets.connect(dev_url) as dev_ws:
        async def reader() -> None:
            while len(received_seqs) < total_frames:
                try:
                    raw = await asyncio.wait_for(viewer_ws.recv(), timeout=2.0)
                except asyncio.TimeoutError:
                    break
                msg = json.loads(raw)
                if msg.get("type") == "hand_frame":
                    now_ms = int(time.time() * 1000)
                    received_seqs.add(int(msg["seq"]))
                    latencies_ms.append(max(0.0, float(now_ms - int(msg["ts"]))))
            done_event.set()

        reader_task = asyncio.create_task(reader())
        interval = 1.0 / max(1.0, target_fps)
        t_start = time.perf_counter()

        for seq in range(total_frames):
            ts_ms = int(time.time() * 1000)
            await dev_ws.send(json.dumps(build_sample_frame(seq, ts_ms)))
            next_tick = t_start + (seq + 1) * interval
            sleep_for = next_tick - time.perf_counter()
            if sleep_for > 0:
                await asyncio.sleep(sleep_for)

        await asyncio.wait_for(done_event.wait(), timeout=5.0)
        await reader_task
        elapsed = max(0.001, time.perf_counter() - t_start)

    received = len(received_seqs)
    drop_rate = max(0.0, (total_frames - received) / max(1, total_frames))
    achieved_fps = received / elapsed
    sorted_lat = sorted(latencies_ms) if latencies_ms else [0.0]
    p50 = statistics.median(sorted_lat)
    p95 = sorted_lat[min(len(sorted_lat) - 1, int(len(sorted_lat) * 0.95))]

    print(f"Room: {room_id}")
    print(f"Sent: {total_frames}, Received: {received}, Drop rate: {drop_rate:.2%}")
    print(f"Achieved FPS: {achieved_fps:.1f} (target {target_fps:.1f})")
    print(f"Relay latency: P50={p50:.1f} ms, P95={p95:.1f} ms")


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark HandRehab2027 WebSocket relay.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--frames", type=int, default=120)
    parser.add_argument("--fps", type=float, default=30.0)
    args = parser.parse_args()
    asyncio.run(run_benchmark(args.host, args.port, args.frames, args.fps))


if __name__ == "__main__":
    main()
