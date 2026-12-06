"""Live Bailian voice smoke test (needs a real DASHSCOPE_API_KEY in backend/.env).

Closed loop, no phone required:
1. TTS with the production settings -> saves an audio file you can listen to.
2. TTS forced to 16kHz WAV -> fed back through the exact phone-side ASR path.

Usage (from backend/):
    .venv/Scripts/python.exe scripts/voice_smoke_test.py
"""

from __future__ import annotations

import asyncio
import logging
import os
import struct
import sys
import tempfile
import time
from difflib import SequenceMatcher
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

from app.agent.voice_service import voice_service  # noqa: E402
from app.config import load_settings  # noqa: E402

SENTENCE = "慢慢握紧，保持一秒，再完全张开。"
PASS_SIMILARITY = 0.6


def parse_wav(data: bytes) -> tuple[int, int, int, bytes]:
    """Walk RIFF chunks and return (channels, sample_rate, bits_per_sample, pcm)."""
    if data[0:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("not a RIFF/WAVE file")
    pos = 12
    fmt: tuple[int, int, int] | None = None
    pcm = b""
    while pos + 8 <= len(data):
        chunk_id = data[pos : pos + 4]
        (size,) = struct.unpack_from("<I", data, pos + 4)
        body = data[pos + 8 : pos + 8 + size]
        if chunk_id == b"fmt ":
            _format, channels, rate, _byte_rate, _block_align, bits = struct.unpack_from("<HHIIHH", body)
            fmt = (channels, rate, bits)
        elif chunk_id == b"data":
            pcm = body
        pos += 8 + size + (size & 1)
    if fmt is None or not pcm:
        raise ValueError("WAV is missing fmt/data chunks")
    return (*fmt, pcm)


def _spoken_only(text: str) -> str:
    return "".join(ch for ch in text if ch.isalnum())


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    cfg = load_settings()
    print(f"endpoint : {cfg.dashscope_base_url}")
    print(f"asr      : {cfg.voice_asr_model}")
    print(
        f"tts      : {cfg.voice_tts_model} / {cfg.voice_tts_voice} / "
        f"{cfg.voice_tts_format} {cfg.voice_tts_sample_rate}Hz"
    )
    if not cfg.voice_configured:
        print("api key  : MISSING -> set DASHSCOPE_API_KEY in backend/.env and rerun")
        return 1
    print("api key  : configured")

    out_dir = Path(tempfile.gettempdir()) / "handrehab_voice_smoke"
    out_dir.mkdir(parents=True, exist_ok=True)
    ok = True

    # 1. Production TTS settings
    started = time.perf_counter()
    tts = asyncio.run(voice_service.synthesize_speech(SENTENCE))
    elapsed = time.perf_counter() - started
    if tts is None:
        print(f"[1/2] TTS FAILED after {elapsed:.1f}s (see the warning above)")
        ok = False
    else:
        audio, content_type = tts
        out_path = out_dir / f"tts_{cfg.voice_tts_format}.{cfg.voice_tts_format}"
        out_path.write_bytes(audio)
        print(
            f"[1/2] TTS ok: {len(audio)} bytes, {content_type}, {elapsed:.1f}s "
            f"-> {out_path} (listen to check the voice)"
        )

    # 2. Phone-side path: 16kHz mono 16-bit WAV -> ASR
    os.environ["VOICE_TTS_FORMAT"] = "wav"
    os.environ["VOICE_TTS_SAMPLE_RATE"] = "16000"
    started = time.perf_counter()
    loop_tts = asyncio.run(voice_service.synthesize_speech(SENTENCE))
    if loop_tts is None:
        print("[2/2] ASR loop SKIPPED: could not synthesize the 16kHz WAV test clip")
        return 1
    wav = loop_tts[0]
    (out_dir / "loop_16k.wav").write_bytes(wav)
    channels, rate, bits, pcm = parse_wav(wav)
    duration = len(pcm) / (rate * channels * bits / 8)
    print(
        f"      test clip: {rate}Hz {channels}ch {bits}bit, {duration:.1f}s, "
        f"{len(wav)} bytes ({time.perf_counter() - started:.1f}s to synthesize)"
    )

    started = time.perf_counter()
    text, error = asyncio.run(voice_service.transcribe_wav(wav))
    elapsed = time.perf_counter() - started
    if text is None:
        print(f"[2/2] ASR FAILED after {elapsed:.1f}s: {error}")
        return 1
    similarity = SequenceMatcher(
        None, _spoken_only(SENTENCE), _spoken_only(text)
    ).ratio()
    passed = similarity >= PASS_SIMILARITY
    ok = ok and passed
    print(
        f"[2/2] ASR {'ok' if passed else 'MISMATCH'}: {elapsed:.1f}s, "
        f"similarity {similarity:.0%}\n"
        f"      expected: {SENTENCE}\n"
        f"      heard   : {text}"
    )

    print("RESULT: PASS" if ok else "RESULT: FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
