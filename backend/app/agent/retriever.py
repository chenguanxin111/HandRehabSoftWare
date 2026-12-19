"""Lightweight Chinese-aware BM25 + clinical tag RAG retriever.

Loads structured JSON rehabilitation knowledge files from `backend/knowledge/*.json`
with zero external embedding downloads so the backend starts instantaneously in
offline, LAN, and cloud environments.
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

from app.config import settings
from app.models.schemas import KnowledgeCitation

_ASCII_WORD_RE = re.compile(r"[a-z0-9_]+")
_CJK_SPAN_RE = re.compile(r"[一-鿿]+")


@dataclass(frozen=True)
class KnowledgeDoc:
    """One structured rehabilitation knowledge document."""

    doc_id: str
    category: str
    title: str
    tags: tuple[str, ...]
    snippet: str
    guidance: str
    source: str = ""
    version: str = ""
    review_status: str = "pending"
    applicable_to: tuple[str, ...] = ()
    exclude_when: tuple[str, ...] = ()
    action_refs: tuple[str, ...] = ()

    def to_citation(self) -> KnowledgeCitation:
        return KnowledgeCitation(
            docId=self.doc_id,
            title=self.title,
            snippet=self.snippet, source=self.source, version=self.version,
        )


def _tokenize(text: str) -> list[str]:
    """Tokenize mixed Chinese/English rehab queries into unigrams, CJK bigrams, and ASCII words."""
    lowered = text.lower()
    tokens: list[str] = []
    tokens.extend(_ASCII_WORD_RE.findall(lowered))
    for span in _CJK_SPAN_RE.findall(lowered):
        # Single CJK characters plus overlapping 2-character bigrams capture Chinese terminology well.
        for ch in span:
            tokens.append(ch)
        for i in range(len(span) - 1):
            tokens.append(span[i : i + 2])
    return tokens


class KnowledgeRetriever:
    """In-memory BM25 + tag-boost retriever over `backend/knowledge/*.json`."""

    def __init__(self, knowledge_dir: Path | str | None = None) -> None:
        self._dir = Path(knowledge_dir) if knowledge_dir else settings.knowledge_dir
        self._docs: list[KnowledgeDoc] = []
        self._doc_by_id: dict[str, KnowledgeDoc] = {}
        self._doc_tfs: list[Counter[str]] = []
        self._doc_lens: list[int] = []
        self._avg_len: float = 1.0
        self._idf: dict[str, float] = {}
        self.reload()

    @property
    def docs(self) -> list[KnowledgeDoc]:
        return list(self._docs)

    @property
    def doc_count(self) -> int:
        return len(self._docs)

    def get_by_id(self, doc_id: str) -> KnowledgeDoc | None:
        return self._doc_by_id.get(doc_id)

    def reload(self) -> None:
        """Load all `*.json` knowledge arrays and rebuild BM25 statistics."""
        loaded: list[KnowledgeDoc] = []
        if self._dir.exists():
            for json_file in sorted(self._dir.glob("*.json")):
                raw = json.loads(json_file.read_text(encoding="utf-8"))
                if not isinstance(raw, list):
                    continue
                for item in raw:
                    if not isinstance(item, dict) or "docId" not in item:
                        continue
                    loaded.append(
                        KnowledgeDoc(
                            doc_id=str(item["docId"]),
                            category=str(item.get("category", "general")),
                            title=str(item.get("title", "")),
                            tags=tuple(str(t).lower() for t in item.get("tags", [])),
                            snippet=str(item.get("snippet", "")),
                            guidance=str(item.get("guidance", "")),
                            source=item.get("source", ""), version=item.get("version", ""),
                            review_status=item.get("reviewStatus", "pending"),
                            applicable_to=tuple(item.get("applicableTo", [])),
                            exclude_when=tuple(item.get("excludeWhen", [])),
                            action_refs=tuple(item.get("actionRefs", [])),
                        )
                    )

        self._docs = loaded
        self._doc_by_id = {d.doc_id: d for d in loaded}
        self._doc_tfs = []
        self._doc_lens = []
        df: Counter[str] = Counter()

        for doc in self._docs:
            # Weight title and tags higher by repeating them in the indexed text.
            combined = " ".join(
                [doc.title, doc.title, " ".join(doc.tags), doc.snippet, doc.guidance]
            )
            tokens = _tokenize(combined)
            tf = Counter(tokens)
            self._doc_tfs.append(tf)
            self._doc_lens.append(max(1, len(tokens)))
            for tok in tf:
                df[tok] += 1

        n_docs = max(1, len(self._docs))
        self._avg_len = (
            sum(self._doc_lens) / len(self._doc_lens) if self._doc_lens else 1.0
        )
        self._idf = {
            tok: math.log(1.0 + (n_docs - freq + 0.5) / (freq + 0.5))
            for tok, freq in df.items()
        }

    def retrieve(
        self,
        query: str,
        *,
        tags: Iterable[str] | None = None,
        categories: Sequence[str] | None = None,
        top_k: int = 3,
        purpose: str | None = None,
        exclusions: Iterable[str] = (),
    ) -> list[KnowledgeDoc]:
        """Rank knowledge documents by BM25 + exact clinical tag match bonus."""
        if not self._docs:
            return []

        query_lower = query.lower()
        q_tokens = _tokenize(query)
        extra_tags = [t.lower() for t in (tags or ())]
        for tag in extra_tags:
            q_tokens.extend(_tokenize(tag))

        allowed_cats = set(categories) if categories else None
        k1 = 1.5
        b = 0.75
        scored: list[tuple[float, int, KnowledgeDoc]] = []

        for idx, doc in enumerate(self._docs):
            if allowed_cats is not None and doc.category not in allowed_cats:
                continue

            if purpose and (
                doc.review_status not in ("product", "reviewed") or not doc.source or not doc.version
                or purpose not in doc.applicable_to or set(exclusions).intersection(doc.exclude_when)
                or not any(t in query_lower or t in extra_tags for t in doc.tags)
            ):
                continue
            tf = self._doc_tfs[idx]
            dl = self._doc_lens[idx]
            score = 0.0
            for tok in q_tokens:
                freq = tf.get(tok, 0)
                if freq <= 0:
                    continue
                idf = self._idf.get(tok, 0.0)
                denom = freq + k1 * (1.0 - b + b * (dl / self._avg_len))
                score += idf * ((freq * (k1 + 1.0)) / denom)

            # Clinical tag boost: exact tag containment in query or explicit tags.
            for tag in doc.tags:
                if tag and (tag in query_lower or tag in extra_tags):
                    score += 4.5

            if score > 0.0:
                scored.append((score, -idx, doc))

        scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
        if not scored and purpose:
            return []
        if not scored:
            # Always provide deterministic fallback citations from safety + assessment.
            fallback = [
                d
                for d in self._docs
                if allowed_cats is None or d.category in allowed_cats
            ]
            return fallback[:top_k]

        return [item[2] for item in scored[:top_k]]


retriever = KnowledgeRetriever()
