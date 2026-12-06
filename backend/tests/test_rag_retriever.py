"""Unit tests for the Chinese-aware BM25 + clinical tag RAG retriever."""

from __future__ import annotations

from app.agent.retriever import KnowledgeRetriever


def test_knowledge_base_loads_all_domains() -> None:
    kb = KnowledgeRetriever()
    assert kb.doc_count >= 16
    categories = {d.category for d in kb.docs}
    assert {"assessment", "protocol", "relaxation", "safety"}.issubset(categories)


def test_morning_stiffness_query_retrieves_tcm_warm_soak() -> None:
    kb = KnowledgeRetriever()
    hits = kb.retrieve("早上起来手指晨僵僵硬怎么热敷放松", top_k=3)
    assert hits
    assert hits[0].doc_id == "kb_tcm_warm_soak_01"


def test_pain_and_spasm_query_retrieves_safety_stop_rule() -> None:
    kb = KnowledgeRetriever()
    hits = kb.retrieve("刚刚练完手指有点抽筋刺痛还发麻", top_k=3)
    assert any(d.doc_id == "kb_safety_pain_stop_01" for d in hits[:2])


def test_scale_and_weak_finger_queries_hit_expected_docs() -> None:
    kb = KnowledgeRetriever()
    scale_hits = kb.retrieve("Brunnstrom 分期和 FMA-UE 是什么意思", top_k=3)
    scale_ids = {d.doc_id for d in scale_hits}
    assert "kb_scale_brunnstrom_02" in scale_ids or "kb_scale_fma_ue_03" in scale_ids

    weak_hits = kb.retrieve("无名指和小指活动度偏弱怎么唤醒", top_k=3)
    assert weak_hits[0].doc_id == "kb_proto_weak_ring_pinky_04"
