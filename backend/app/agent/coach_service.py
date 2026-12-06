"""Conversational AI rehabilitation coach service (RAG + LLM + offline fallback).

Powers `POST /api/agent/chat`:
- Grounds answers in `backend/knowledge/*.json` citations.
- Detects safety signals (pain/numbness/spasm or fatigue >= 4) and prioritizes
  stop-and-rest guidance + optional safe downgraded prescription card.
- Detects plan-adjustment requests and attaches a structured `RehabPrescription`
  card ready for one-tap adoption on mobile P05a/P05b.
- Detects morning stiffness / relaxation / TCM inquiries and attaches a concise
  `AgentGuideCard`.
"""

from __future__ import annotations

import json
import re
from typing import Any, AsyncIterator, Sequence

from app.agent.llm_client import OpenAICompatLLMClient, llm_client
from app.agent.prescription_engine import (
    CloudPrescriptionEngine,
    FINGER_NAMES_ZH,
    NON_DIAGNOSTIC_NOTE,
    has_pain_or_spasm_signal,
    prescription_engine,
)
from app.agent.retriever import KnowledgeDoc, KnowledgeRetriever, retriever
from app.models.schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentGuideCard,
    AgentPrescribeRequest,
    RehabPrescription,
)

PLAN_INTENT_KEYWORDS = (
    "方案",
    "计划",
    "处方",
    "调整",
    "换个训练",
    "推荐训练",
    "练什么",
    "太难",
    "太累",
    "降档",
    "轻柔",
    "进阶",
    "加点难度",
    "重新生成",
)
GUIDE_INTENT_KEYWORDS = (
    "晨僵",
    "僵硬",
    "热敷",
    "温水",
    "穴位",
    "按摩",
    "放松",
    "合谷",
    "劳宫",
    "肿胀",
    "护理",
)
VOICE_NON_DIAGNOSTIC_NOTE = "以上仅供参考，不能替代医生诊断。"
# 语音播报的硬上限：大模型常超出「50~90 字」要求，超长回复会让用户干等十秒以上
VOICE_REPLY_MAX_CHARS = 100
_SENTENCE_RE = re.compile(r"[^。！？!?…]+[。！？!?…]*")


def trim_voice_reply(text: str, max_chars: int = VOICE_REPLY_MAX_CHARS) -> str:
    """Keep leading whole sentences so a spoken reply stays short and never ends mid-sentence."""
    kept = ""
    for sentence in _SENTENCE_RE.findall(text):
        if kept and len(kept) + len(sentence) > max_chars:
            break
        kept += sentence
    return kept.strip() or text.strip()


def _wants_plan(message: str) -> bool:
    return any(kw in message for kw in PLAN_INTENT_KEYWORDS)


def _wants_guide(message: str) -> bool:
    return any(kw in message for kw in GUIDE_INTENT_KEYWORDS)


def _infer_difficulty_override(message: str) -> int | None:
    if any(kw in message for kw in ("太难", "太累", "降档", "轻柔", "慢一点", "温和")):
        return 1
    if any(kw in message for kw in ("进阶", "加点难度", "更难", "挑战")):
        return 3
    if any(kw in message for kw in ("常规", "标准", "中等")):
        return 2
    return None


def _doc_to_guide_card(doc: KnowledgeDoc) -> AgentGuideCard:
    bullets = [
        part.strip("。； ")
        for part in doc.snippet.replace("；", "。").split("。")
        if part.strip()
    ]
    if doc.guidance:
        bullets.append(doc.guidance.strip("。 "))
    return AgentGuideCard(
        title=doc.title,
        subtitle="居家康复指导 · 知识库引用",
        bullets=bullets[:4],
        docId=doc.doc_id,
    )


class RehabCoachService:
    """RAG-grounded conversational companion with deterministic safety & offline fallback."""

    def __init__(
        self,
        *,
        kb: KnowledgeRetriever | None = None,
        client: OpenAICompatLLMClient | None = None,
        rx_engine: CloudPrescriptionEngine | None = None,
    ) -> None:
        self._kb = kb or retriever
        self._client = client or llm_client
        self._rx_engine = rx_engine or prescription_engine

    async def _prepare_turn(
        self,
        req: AgentChatRequest,
        *,
        baseline_rom: Sequence[float] | None = None,
        recent_scores: Sequence[float] | None = None,
    ) -> tuple[
        str,
        bool,
        bool,
        list[KnowledgeDoc],
        RehabPrescription | None,
        AgentGuideCard | None,
    ]:
        hand_zh = "左手" if req.handedness == "left" else "右手"
        pain_flag = has_pain_or_spasm_signal(req.message)
        fatigue_flag = req.fatigue >= 4
        safety_triggered = pain_flag or fatigue_flag

        extra_tags: list[str] = [hand_zh]
        if pain_flag:
            extra_tags.extend(["疼痛", "抽筋", "停止", "安全"])
        if fatigue_flag:
            extra_tags.extend(["疲劳", "降档", "安全"])
        if _wants_guide(req.message):
            extra_tags.extend(["晨僵", "温水", "放松", "穴位"])

        docs = self._kb.retrieve(req.message, tags=extra_tags, top_k=3)
        if pain_flag:
            pain_doc = self._kb.get_by_id("kb_safety_pain_stop_01")
            if pain_doc and all(d.doc_id != pain_doc.doc_id for d in docs):
                docs = [pain_doc, *docs[:2]]
        elif fatigue_flag:
            fat_doc = self._kb.get_by_id("kb_safety_fatigue_02")
            if fat_doc and all(d.doc_id != fat_doc.doc_id for d in docs):
                docs = [fat_doc, *docs[:2]]

        prescription_card: RehabPrescription | None = None
        guide_card: AgentGuideCard | None = None

        if _wants_plan(req.message) or (safety_triggered and "训练" in req.message):
            override = _infer_difficulty_override(req.message)
            rx_req = AgentPrescribeRequest(
                userId=req.userId,
                handedness=req.handedness,
                latestAssessment=req.latestAssessment,
                fingerRom=list(baseline_rom) if baseline_rom else None,
                fatigue=req.fatigue,
                difficultyOverride=override,  # type: ignore[arg-type]
                userNote=req.message,
            )
            prescription_card = await self._rx_engine.generate(
                rx_req, baseline_rom=baseline_rom, recent_scores=recent_scores
            )
        elif _wants_guide(req.message):
            tcm_docs = [d for d in docs if d.category in ("relaxation", "tcm")]
            chosen = tcm_docs[0] if tcm_docs else (docs[0] if docs else None)
            if chosen is not None:
                guide_card = _doc_to_guide_card(chosen)

        return (
            hand_zh,
            pain_flag,
            safety_triggered,
            docs,
            prescription_card,
            guide_card,
        )

    async def chat(
        self,
        req: AgentChatRequest,
        *,
        baseline_rom: Sequence[float] | None = None,
        recent_scores: Sequence[float] | None = None,
    ) -> AgentChatResponse:
        (
            hand_zh,
            pain_flag,
            safety_triggered,
            docs,
            prescription_card,
            guide_card,
        ) = await self._prepare_turn(
            req, baseline_rom=baseline_rom, recent_scores=recent_scores
        )
        citations = [d.to_citation() for d in docs]

        # 3. Call LLM when configured; fall back deterministically if offline/unavailable
        if self._client.is_configured:
            messages = self._build_chat_messages(
                req=req,
                hand_zh=hand_zh,
                docs=docs,
                baseline_rom=baseline_rom,
                recent_scores=recent_scores,
                prescription_card=prescription_card,
                safety_triggered=safety_triggered,
            )
            llm_reply = await self._client.chat_text(
                messages, max_tokens=280 if req.voiceMode else 2048
            )
            if llm_reply and req.voiceMode:
                llm_reply = trim_voice_reply(llm_reply)
            if llm_reply:
                if safety_triggered and "停止" not in llm_reply and "休息" not in llm_reply:
                    llm_reply = f"安全提示：如感到疼痛、麻木或抽筋，请立即暂停训练并休息。{llm_reply}"
                return AgentChatResponse(
                    reply=llm_reply,
                    generatedBy="llm_rag",
                    model=self._client.model_name,
                    citations=citations,
                    prescriptionCard=prescription_card,
                    guideCard=guide_card,
                    safetyTriggered=safety_triggered,
                )

        # Deterministic offline reply grounded strictly in retrieved knowledge snippets
        offline_reply = self._build_offline_reply(
            req=req,
            hand_zh=hand_zh,
            docs=docs,
            prescription_card=prescription_card,
            guide_card=guide_card,
            safety_triggered=safety_triggered,
            pain_flag=pain_flag,
        )
        return AgentChatResponse(
            reply=offline_reply,
            generatedBy="offline_rules",
            model=None,
            citations=citations,
            prescriptionCard=prescription_card,
            guideCard=guide_card,
            safetyTriggered=safety_triggered,
        )

    async def chat_stream(
        self,
        req: AgentChatRequest,
        *,
        baseline_rom: Sequence[float] | None = None,
        recent_scores: Sequence[float] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Stream LLM reply deltas immediately so the client can slice sentences into TTS.

        Yields `{"event": "delta", "delta": str}` items followed by a single
        `{"event": "done", "response": AgentChatResponse}`.
        """
        (
            hand_zh,
            pain_flag,
            safety_triggered,
            docs,
            prescription_card,
            guide_card,
        ) = await self._prepare_turn(
            req, baseline_rom=baseline_rom, recent_scores=recent_scores
        )
        citations = [d.to_citation() for d in docs]

        if self._client.is_configured:
            messages = self._build_chat_messages(
                req=req,
                hand_zh=hand_zh,
                docs=docs,
                baseline_rom=baseline_rom,
                recent_scores=recent_scores,
                prescription_card=prescription_card,
                safety_triggered=safety_triggered,
            )
            acc = ""
            async for delta in self._client.chat_text_stream(
                messages, max_tokens=640 if req.voiceMode else 2048
            ):
                acc += delta
                yield {"event": "delta", "delta": delta}
                # 语音模式下到达完整句末且已够长度时提前收尾，减少尾句拖延
                if (
                    req.voiceMode
                    and len(acc) >= VOICE_REPLY_MAX_CHARS
                    and acc.rstrip().endswith(("。", "！", "？", "!", "?"))
                ):
                    break

            final_reply = acc.strip()
            if final_reply:
                if (
                    safety_triggered
                    and "停止" not in final_reply
                    and "休息" not in final_reply
                ):
                    prefix = "安全提示：如感到疼痛、麻木或抽筋，请立即暂停训练并休息。"
                    final_reply = f"{prefix}{final_reply}"
                yield {
                    "event": "done",
                    "response": AgentChatResponse(
                        reply=final_reply,
                        generatedBy="llm_rag",
                        model=self._client.model_name,
                        citations=citations,
                        prescriptionCard=prescription_card,
                        guideCard=guide_card,
                        safetyTriggered=safety_triggered,
                    ),
                }
                return

        offline_reply = self._build_offline_reply(
            req=req,
            hand_zh=hand_zh,
            docs=docs,
            prescription_card=prescription_card,
            guide_card=guide_card,
            safety_triggered=safety_triggered,
            pain_flag=pain_flag,
        )
        yield {"event": "delta", "delta": offline_reply}
        yield {
            "event": "done",
            "response": AgentChatResponse(
                reply=offline_reply,
                generatedBy="offline_rules",
                model=None,
                citations=citations,
                prescriptionCard=prescription_card,
                guideCard=guide_card,
                safetyTriggered=safety_triggered,
            ),
        }

    def _build_chat_messages(
        self,
        *,
        req: AgentChatRequest,
        hand_zh: str,
        docs: Sequence[KnowledgeDoc],
        baseline_rom: Sequence[float] | None,
        recent_scores: Sequence[float] | None,
        prescription_card: RehabPrescription | None,
        safety_triggered: bool,
    ) -> list[dict[str, str]]:
        kb_block = "\n".join(
            f"- [{d.doc_id}] {d.title}：{d.snippet}（提示：{d.guidance}）"
            for d in docs
        )
        merged_scores = (
            list(req.recentScores)
            if req.recentScores
            else list(recent_scores or [])
        )[:6]
        trend_label: str | None = None
        if len(merged_scores) >= 2:
            # merged_scores[0] is newest; merged_scores[-1] is oldest
            delta = merged_scores[0] - merged_scores[-1]
            trend_label = (
                f"上升 (+{delta:.0f}分)"
                if delta >= 3
                else (f"略有回落 ({delta:.0f}分)" if delta <= -3 else "整体平稳")
            )

        context_data = {
            "activeHand": hand_zh,
            "fatigue": req.fatigue,
            "safetyTriggered": safety_triggered,
            "baselineRom": list(baseline_rom) if baseline_rom else None,
            "recentOverallScores": merged_scores,
            "recentTrend": trend_label,
            "activePlanSummary": req.activePlanSummary,
            "earlierConversationSummary": req.rollingSummary,
            "latestAssessment": (
                {
                    "mode": req.latestAssessment.mode,
                    "overall": req.latestAssessment.overall,
                    "dimensions": req.latestAssessment.dimensions.model_dump(),
                    "fingerRom": req.latestAssessment.fingerRom,
                    "missingChannels": req.latestAssessment.dataHonesty.missingChannels,
                }
                if req.latestAssessment is not None
                else None
            ),
            "attachedPrescription": (
                prescription_card.planSummary.model_dump()
                if prescription_card and prescription_card.planSummary
                else None
            ),
        }
        reply_style_rule = (
            "1. 当前为语音播报模式：回复必须是 50~90 字的口语化短句，像面对面说话一样直接说给用户听；"
            "不要使用表格、编号列表、Markdown 符号或冗长罗列，只讲最关键的两三条建议；"
            "严格围绕【当前手部档案摘要】里用户正在进行的训练项目回答，严禁串台提及未在进行的果园抓苹果等其他游戏。\n"
            if req.voiceMode
            else "1. 回复简洁通俗（120-260字），优先分点给出可执行的居家操作建议。\n"
        )
        system_prompt = (
            "你是「AI 绕指柔」手部康复助手，风格温和、清晰、鼓励式，适合居家及中老年用户阅读。\n"
            "严格遵守以下原则：\n"
            f"{reply_style_rule}"
            "2. 充分参考【当前手部档案摘要】里的近期趋势、正在执行的方案与较早对话摘要，避免反复重复已说过的建议。\n"
            "3. 严格依据参考知识库与用户运动学数据回答，严禁编造缺失的肌张力或 IMU 数据。\n"
            "4. 若用户提到疼痛、刺痛、麻木、抽筋、红肿或疲劳度≥4，必须第一时间提醒停止训练并休息，不得鼓励硬撑。\n"
            "5. 仅提供居家康复辅助建议，不替代医生诊断。"
        )
        messages: list[dict[str, str]] = [
            {
                "role": "system",
                "content": (
                    f"{system_prompt}\n\n"
                    f"【参考知识库】\n{kb_block}\n\n"
                    f"【当前手部档案摘要】\n{json.dumps(context_data, ensure_ascii=False)}"
                ),
            }
        ]
        for turn in req.history[-10:]:
            messages.append({"role": turn.role, "content": turn.content})
        messages.append({"role": "user", "content": req.message})
        return messages

    def _build_offline_reply(
        self,
        *,
        req: AgentChatRequest,
        hand_zh: str,
        docs: Sequence[KnowledgeDoc],
        prescription_card: RehabPrescription | None,
        guide_card: AgentGuideCard | None,
        safety_triggered: bool,
        pain_flag: bool,
    ) -> str:
        if req.voiceMode:
            return self._build_voice_offline_reply(
                req=req,
                hand_zh=hand_zh,
                docs=docs,
                prescription_card=prescription_card,
                guide_card=guide_card,
                safety_triggered=safety_triggered,
                pain_flag=pain_flag,
            )
        parts: list[str] = []
        if pain_flag:
            parts.append(
                f"检测到您提到{hand_zh}存在疼痛、麻木或抽筋等不适，请立即停止当前训练，让手部自然放松休息；若症状持续或加重，请及时咨询康复医师。"
            )
        elif safety_triggered:
            parts.append(
                f"当前疲劳度偏高（{req.fatigue}/5），建议今天以温和放松为主，避免硬撑引起代偿或次日僵硬加重。"
            )

        if prescription_card is not None and prescription_card.planSummary is not None:
            focus_zh = "、".join(
                FINGER_NAMES_ZH[i] for i in prescription_card.focusFingers
            )
            parts.append(
                f"已为您的{hand_zh}生成【{prescription_card.planSummary.title}】"
                f"（{prescription_card.planSummary.intensityLabel}档 · 目标屈曲 {prescription_card.targetFlexionDeg:.0f}° · "
                f"约 {prescription_card.planSummary.durationMin} 分钟），重点照顾{focus_zh}。您可以在下方卡片一键确认采纳。"
            )
        elif guide_card is not None:
            parts.append(f"针对您提到的情况，建议参考「{guide_card.title}」：")
            parts.append("；".join(guide_card.bullets[:3]) + "。")
        elif docs:
            lead = docs[0]
            parts.append(f"结合康复知识库「{lead.title}」与您的{hand_zh}状态：{lead.snippet}")
            if lead.guidance:
                parts.append(f"实用建议：{lead.guidance}")

        if req.latestAssessment is not None and not pain_flag:
            parts.append(
                f"（参考最近一次{hand_zh}记录：综合 {req.latestAssessment.overall:.0f} 分，活动度 {req.latestAssessment.dimensions.rom:.0f} 分。）"
            )

        parts.append(NON_DIAGNOSTIC_NOTE)
        return "\n".join(parts)

    def _build_voice_offline_reply(
        self,
        *,
        req: AgentChatRequest,
        hand_zh: str,
        docs: Sequence[KnowledgeDoc],
        prescription_card: RehabPrescription | None,
        guide_card: AgentGuideCard | None,
        safety_triggered: bool,
        pain_flag: bool,
    ) -> str:
        """Compact spoken reply (no Markdown) mirroring the offline text reply."""
        parts: list[str] = []
        if pain_flag:
            parts.append(f"您提到{hand_zh}有疼痛、麻木或抽筋，请马上停下休息，别硬撑。")
        elif safety_triggered:
            parts.append("您今天有点累，咱们以放松为主，别硬撑。")

        if prescription_card is not None and prescription_card.planSummary is not None:
            focus_zh = "、".join(
                FINGER_NAMES_ZH[i] for i in prescription_card.focusFingers
            )
            parts.append(
                f"我给您换成{prescription_card.planSummary.intensityLabel}档方案，"
                f"重点练{focus_zh}，大概{prescription_card.planSummary.durationMin}分钟。"
            )
        elif guide_card is not None:
            parts.append(f"您可以试试：{'；'.join(guide_card.bullets[:2])}。")
        elif docs:
            lead = docs[0]
            parts.append(lead.snippet)
            if lead.guidance:
                parts.append(lead.guidance)

        parts.append(VOICE_NON_DIAGNOSTIC_NOTE)
        return "".join(parts)


coach_service = RehabCoachService()
