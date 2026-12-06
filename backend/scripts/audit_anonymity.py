"""Anonymity and secret-leakage audit script for HandRehab2027.

Scans source, config, knowledge, and documentation files inside `handrehab2027/`
to ensure:
1. No school, college, advisor, or real member identifiers appear.
2. No live API keys or private credentials are committed in source files.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

EXCLUDED_DIRS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "dist",
    "build",
    ".gradle",
    "__pycache__",
    ".pytest_cache",
    "data",
}
TEXT_EXTS = {
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".kt",
    ".java",
    ".xml",
    ".json",
    ".md",
    ".yml",
    ".yaml",
    ".toml",
    ".txt",
    ".html",
    ".css",
    ".sh",
    ".ps1",
    ".example",
    "",
}
EXCLUDED_FILES = {".env", "local.properties", "package-lock.json", "audit_anonymity.py"}

# Generic secret patterns + anonymity red-line patterns (encoded abstractly)
SECRET_PATTERNS = [
    ("OpenAI/DeepSeek-style secret key", re.compile(r"\bsk-[A-Za-z0-9]{20,}\b")),
    ("AWS access key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Private key block", re.compile(r"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----")),
]

ANONYMITY_PATTERNS = [
    ("University keyword (ZH)", re.compile(r"[一-鿿]{2,8}大学")),
    ("College/School keyword (ZH)", re.compile(r"[一-鿿]{2,8}学院")),
    ("Advisor title leak", re.compile(r"指导老?师\s*[:：]\s*[一-鿿]{2,4}")),
    ("Student ID pattern", re.compile(r"学号\s*[:：]\s*\d{6,}")),
]
# Contest title mentions "全国大学生软件创新大赛" which is generic, not an institution name.
ALLOWED_SUBSTRINGS = ("全国大学", "全国大学生")


def should_scan(path: Path) -> bool:
    if path.name in EXCLUDED_FILES:
        return False
    if any(part in EXCLUDED_DIRS for part in path.parts):
        return False
    if path.suffix.lower() not in TEXT_EXTS:
        return False
    return path.is_file()


def main() -> int:
    violations: list[str] = []
    scanned = 0

    for path in sorted(REPO_ROOT.rglob("*")):
        if not should_scan(path):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        scanned += 1
        rel = path.relative_to(REPO_ROOT)

        for label, regex in SECRET_PATTERNS + ANONYMITY_PATTERNS:
            for match in regex.finditer(text):
                matched = match.group(0)
                if any(allowed in matched for allowed in ALLOWED_SUBSTRINGS):
                    continue
                line_no = text.count("\n", 0, match.start()) + 1
                violations.append(
                    f"[{label}] {rel}:{line_no} -> {matched!r}"
                )

    print(f"Scanned {scanned} text files under {REPO_ROOT}")
    if violations:
        print(f"FAILED: found {len(violations)} potential issue(s):")
        for item in violations:
            print(f"  - {item}")
        return 1

    print("PASSED: 0 anonymity or secret-leakage violations found.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
