"""Runtime configuration loader for HandRehab2027 backend.

Loads environment variables from `.env` (if present) without ever hardcoding
API keys or deployment secrets.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_ROOT / ".env", override=False)


def _get_int_env(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _get_float_env(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _is_real_secret(key: str) -> bool:
    """True when a key is non-empty and not an obvious placeholder."""
    stripped = key.strip()
    if not stripped:
        return False
    lowered = stripped.lower()
    if lowered.startswith("your_") or lowered in {
        "changeme",
        "placeholder",
        "sk-placeholder",
        "xxx",
    }:
        return False
    return True


@dataclass(frozen=True)
class Settings:
    """Immutable runtime settings loaded from environment variables."""

    app_host: str = "0.0.0.0"
    app_port: int = 8000
    sqlite_path: str = "./data/handrehab.db"
    llm_mode: str = "openai_compat"
    llm_provider: str = "longcat"
    llm_base_url: str = "https://api.longcat.chat/openai/v1"
    llm_model: str = "LongCat-2.5"
    llm_api_key: str = ""
    llm_timeout_sec: int = 15
    llm_temperature: float = 0.3
    app_version: str = "1.0.0"
    # 阿里云百炼语音（ASR/TTS）：密钥仅来自环境变量，严禁硬编码
    dashscope_api_key: str = ""
    dashscope_base_url: str = "https://dashscope.aliyuncs.com"
    voice_asr_model: str = "qwen-audio-3.1-asr-flash"
    voice_tts_model: str = "qwen-audio-3.1-tts-flash"
    voice_tts_voice: str = "longanlingxin_v3.1"
    voice_tts_format: str = "mp3"
    voice_tts_sample_rate: int = 24000
    voice_timeout_sec: int = 20

    @property
    def resolved_sqlite_path(self) -> Path:
        """Resolve SQLite path relative to backend root unless already absolute."""
        candidate = Path(self.sqlite_path)
        if candidate.is_absolute():
            return candidate
        return (BACKEND_ROOT / candidate).resolve()

    @property
    def knowledge_dir(self) -> Path:
        """Directory containing structured JSON rehabilitation knowledge files."""
        return (BACKEND_ROOT / "knowledge").resolve()

    @property
    def llm_configured(self) -> bool:
        """True when OpenAI-compatible mode is active with a non-placeholder key."""
        if self.llm_mode.strip().lower() != "openai_compat":
            return False
        return _is_real_secret(self.llm_api_key)

    @property
    def voice_configured(self) -> bool:
        """True when a non-placeholder Bailian (DashScope) key is configured."""
        return _is_real_secret(self.dashscope_api_key)


def load_settings() -> Settings:
    """Construct Settings snapshot from current process environment."""
    return Settings(
        app_host=os.getenv("APP_HOST", "0.0.0.0"),
        app_port=_get_int_env("APP_PORT", 8000),
        sqlite_path=os.getenv("SQLITE_PATH", "./data/handrehab.db"),
        llm_mode=os.getenv("LLM_MODE", "openai_compat"),
        llm_provider=os.getenv("LLM_PROVIDER", "longcat"),
        llm_base_url=os.getenv(
            "LLM_BASE_URL", "https://api.longcat.chat/openai/v1"
        ),
        llm_model=os.getenv("LLM_MODEL", "LongCat-2.5"),
        llm_api_key=os.getenv("LLM_API_KEY", ""),
        llm_timeout_sec=_get_int_env("LLM_TIMEOUT_SEC", 15),
        llm_temperature=_get_float_env("LLM_TEMPERATURE", 0.3),
        dashscope_api_key=os.getenv("DASHSCOPE_API_KEY", ""),
        dashscope_base_url=os.getenv(
            "DASHSCOPE_BASE_URL", "https://dashscope.aliyuncs.com"
        ).rstrip("/"),
        voice_asr_model=os.getenv("VOICE_ASR_MODEL", "qwen-audio-3.1-asr-flash"),
        voice_tts_model=os.getenv("VOICE_TTS_MODEL", "qwen-audio-3.1-tts-flash"),
        voice_tts_voice=os.getenv("VOICE_TTS_VOICE", "longanlingxin_v3.1"),
        voice_tts_format=os.getenv("VOICE_TTS_FORMAT", "mp3").strip().lower(),
        voice_tts_sample_rate=_get_int_env("VOICE_TTS_SAMPLE_RATE", 24000),
        voice_timeout_sec=_get_int_env("VOICE_TIMEOUT_SEC", 20),
    )


settings = load_settings()
