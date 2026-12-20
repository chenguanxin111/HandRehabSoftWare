"""RAG-grounded prescription engine with hard safety guardrails & offline fallback.

Safety invariants enforced deterministically by `PrescriptionSafetyGuard`:
1. `targetFlexionDeg` is strictly clamped to `[20.0, 90.0]`.
2. `holdMs` is strictly clamped to `[500, 3000]`.
3. `difficulty` is strictly clamped to `[1, 3]` (home rehab tiers).
4. Whenever `fatigue >= 4` OR pain/spasm/numbness keywords appear in `user_note`:
   - `difficulty` is forced to `1` (轻柔)
   - `targetFlexionDeg` is capped at `<= 50.0`
   - `durationSec` is capped at `<= 600` (<= 10 min)
   - `safetyNotice` explicitly instructs immediate stop on pain/spasm.
5. `knowledgeCitations` are strictly verified against the local knowledge base
   so no hallucinated `docId` can pass through.
"""

from __future__ import annotations

import json
import re
import time
import uuid
from typing import Any, Sequence

from app.agent.triage import CARE, limits, has_pain_or_spasm_signal
from app.agent.llm_client import OpenAICompatLLMClient, llm_client
from app.agent.retriever import KnowledgeDoc, KnowledgeRetriever, retriever
from app.models.schemas import (
    AgentPrescribeRequest,
    KnowledgeCitation,
    PlanSummary,
    RehabPrescription,
    TaskModeLiteral,
    TrainingHandLiteral,
)

FINGER_NAMES_ZH = ("拇指", "食指", "中指", "无名指", "小指")
FINGER_REF_ROM = (40.0, 70.0, 73.0, 70.0, 67.0)
ALLOWED_TARGET_MODES: set[str] = {
    "twin_extension",
    "twin_pinch",
    "game_orchard",
    "game_pinch",
    "baseline_rom",
    "free_twin",
}
INTENSITY_LABELS = {1: "轻柔", 2: "常规", 3: "进阶"}
NON_DIAGNOSTIC_NOTE = "本方案仅供居家辅助康复训练参考，不构成医疗诊断或临床处方替代。"


def _hand_label(handedness: TrainingHandLiteral) -> str:
    return "左手" if handedness == "left" else "右手"


def _default_plan_summary(
    *,
    handedness: TrainingHandLiteral,
    target_mode: TaskModeLiteral,
    difficulty: int,
    duration_sec: int,
    focus_fingers: list[int],
    safety_downgraded: bool,
) -> PlanSummary:
    hand_zh = _hand_label(handedness)
    focus_names = "与".join(FINGER_NAMES_ZH[i] for i in focus_fingers[:2])
    duration_min = max(3, min(30, int(round(duration_sec / 60.0))))
    cycles = 1 if difficulty == 1 else (2 if difficulty == 2 else 3)

    if safety_downgraded:
        title = f"{hand_zh}温和舒缓放松方案"
        games = ["五指舒缓开合"]
    elif target_mode == "game_orchard":
        title = f"{hand_zh}果园丰收抓握进阶"
        games = ["五指舒缓开合", "果园丰收抓握"]
    elif target_mode in ("twin_pinch", "game_pinch"):
        title = f"{hand_zh}{focus_names}精细对指训练"
        games = ["拇指对指精细捏", "果园丰收抓握"]
    else:
        title = f"{hand_zh}{focus_names}主动伸展唤醒"
        games = ["五指舒缓开合", "果园丰收抓握"]

    return PlanSummary(
        title=title,
        cycles=cycles,
        gamesIncluded=games,
        durationMin=duration_min,
        intensityLabel=INTENSITY_LABELS.get(difficulty, "常规"),
    )


class PrescriptionSafetyGuard:
    """Deterministic post-processor enforcing hard clinical safety guardrails."""

    def __init__(self, kb: KnowledgeRetriever) -> None:
        self._kb = kb

    def enforce(
        self,
        raw: dict[str, Any],
        *,
        handedness: TrainingHandLiteral,
        fatigue: int,
        user_note: str,
        retrieved_docs: Sequence[KnowledgeDoc],
        generated_by: str,
        difficulty_override: int | None = None,
    ) -> RehabPrescription:
        pain_flag = has_pain_or_spasm_signal(user_note)
        fatigue_flag = fatigue >= 4
        safety_downgraded = pain_flag or fatigue_flag

        # 1. Target mode validation
        raw_mode = str(raw.get("targetMode", "twin_extension"))
        target_mode: TaskModeLiteral = (
            raw_mode  # type: ignore[assignment]
            if raw_mode in ALLOWED_TARGET_MODES
            else "twin_extension"
        )
        if safety_downgraded and target_mode in ("game_orchard", "game_pinch"):
            target_mode = "twin_extension"

        # 2. Focus fingers sanitization
        raw_focus = raw.get("focusFingers", [3, 4])
        clean_focus: list[int] = []
        if isinstance(raw_focus, list):
            for item in raw_focus:
                try:
                    idx = int(item)
                except (TypeError, ValueError):
                    continue
                if 0 <= idx <= 4 and idx not in clean_focus:
                    clean_focus.append(idx)
        if not clean_focus:
            clean_focus = [3, 4]
        clean_focus = clean_focus[:5]

        # 3. Numeric hard bounds
        try:
            flex_deg = float(raw.get("targetFlexionDeg", 55.0))
        except (TypeError, ValueError):
            flex_deg = 55.0
        flex_deg = max(20.0, min(90.0, flex_deg))

        try:
            hold_ms = int(raw.get("holdMs", 1200))
        except (TypeError, ValueError):
            hold_ms = 1200
        hold_ms = max(500, min(3000, hold_ms))

        try:
            difficulty = int(raw.get("difficulty", 2))
        except (TypeError, ValueError):
            difficulty = 2
        if difficulty_override in (1, 2, 3):
            difficulty = int(difficulty_override)
        difficulty = max(1, min(3, difficulty))

        try:
            duration_sec = int(raw.get("durationSec", 600))
        except (TypeError, ValueError):
            duration_sec = 600
        _, budget = limits(user_note)
        duration_sec = max(180, min(1200, duration_sec, budget * 60 if budget else 1200))

        # 4. Mandatory downgrade when fatigue >= 4 or pain/spasm reported
        if safety_downgraded:
            difficulty = 1
            flex_deg = min(flex_deg, 50.0)
            duration_sec = min(duration_sec, 600)
            hold_ms = min(hold_ms, 1200)

        # 5. Verified knowledge citations (never allow fabricated docIds)
        verified_citations: list[KnowledgeCitation] = []
        seen_ids: set[str] = set()
        raw_cites = raw.get("knowledgeCitations", [])
        if isinstance(raw_cites, list):
            for c in raw_cites:
                if not isinstance(c, dict):
                    continue
                doc_id = str(c.get("docId", "")).strip()
                doc = self._kb.get_by_id(doc_id)
                if doc is not None and doc in retrieved_docs and doc.doc_id not in seen_ids:
                    verified_citations.append(doc.to_citation())
                    seen_ids.add(doc.doc_id)

        for doc in retrieved_docs:
            if len(verified_citations) >= 3:
                break
            if doc.doc_id not in seen_ids:
                verified_citations.append(doc.to_citation())
                seen_ids.add(doc.doc_id)

        if safety_downgraded:
            safety_doc = self._kb.get_by_id("app_safety")
            if safety_doc is not None and safety_doc.doc_id not in seen_ids:
                verified_citations.insert(0, safety_doc.to_citation())
                verified_citations = verified_citations[:3]

        if not verified_citations:
            fallback_doc = self._kb.get_by_id("app_report")
            if fallback_doc is not None:
                verified_citations.append(fallback_doc.to_citation())

        # 6. Plan summary sanitization
        default_summary = _default_plan_summary(
            handedness=handedness,
            target_mode=target_mode,
            difficulty=difficulty,
            duration_sec=duration_sec,
            focus_fingers=clean_focus,
            safety_downgraded=safety_downgraded,
        )
        raw_summary = raw.get("planSummary")
        if isinstance(raw_summary, dict) and not safety_downgraded:
            title = str(raw_summary.get("title") or default_summary.title).strip()
            raw_games = raw_summary.get("gamesIncluded")
            games = (
                [str(g).strip() for g in raw_games if str(g).strip()]
                if isinstance(raw_games, list) and raw_games
                else default_summary.gamesIncluded
            )
            try:
                cycles = max(1, min(5, int(raw_summary.get("cycles", default_summary.cycles))))
            except (TypeError, ValueError):
                cycles = default_summary.cycles
            plan_summary = PlanSummary(
                title=title or default_summary.title,
                cycles=cycles,
                gamesIncluded=games[:4],
                durationMin=max(3, min(20, int(round(duration_sec / 60.0)))),
                intensityLabel=INTENSITY_LABELS.get(difficulty, "常规"),
            )
        else:
            plan_summary = default_summary

        # 7. Copy & safety notice
        rationale = str(raw.get("rationale") or "").strip()
        if not rationale:
            focus_str = "、".join(FINGER_NAMES_ZH[i] for i in clean_focus)
            rationale = (
                f"结合当前{_hand_label(handedness)}活动度特征，优先针对{focus_str}安排"
                f"{plan_summary.intensityLabel}强度（目标屈曲约 {flex_deg:.0f}°）训练。"
            )

        encouragement = str(raw.get("encouragement") or "").strip()
        if not encouragement:
            encouragement = "循序渐进就是最好的进步，请保持自然呼吸，按舒适节奏完成每一次伸展。"

        safety_parts: list[str] = []
        if pain_flag:
            safety_parts.append(
                "检测到您提及疼痛/麻木/抽筋不适，系统已强制降档至 1 级轻柔模式并限制屈曲角度 ≤ 50°；如仍有刺痛请立即暂停训练并休息，必要时咨询康复医师。"
            )
        elif fatigue_flag:
            safety_parts.append(
                f"当前疲劳度为 {fatigue}/5，系统安全护栏已自动降档至 1 级轻柔模式（目标角度 ≤ 50°、时长 ≤ 10 分钟），请暂停训练并反馈体感。"
            )
        raw_notice = str(raw.get("safetyNotice") or "").strip()
        if raw_notice and raw_notice not in " ".join(safety_parts):
            safety_parts.append(raw_notice)
        if NON_DIAGNOSTIC_NOTE not in " ".join(safety_parts):
            safety_parts.append(NON_DIAGNOSTIC_NOTE)
        safety_notice = " ".join(safety_parts)

        pid = str(raw.get("prescriptionId") or "").strip()
        if not pid:
            pid = f"rx_{handedness}_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:4]}"

        return RehabPrescription(
            prescriptionId=pid,
            handedness=handedness,
            targetMode=target_mode,
            focusFingers=clean_focus,
            targetFlexionDeg=round(flex_deg, 1),
            holdMs=hold_ms,
            restSec=30 if difficulty == 1 else 20,
            difficulty=difficulty,
            durationSec=duration_sec,
            planSummary=plan_summary,
            rationale=rationale,
            knowledgeCitations=verified_citations,
            encouragement=encouragement,
            safetyNotice=safety_notice,
            generatedBy=generated_by,
            userConfirmed=False,
        )


class OfflineRulePrescriptionEngine:
    """Deterministic local rule engine used whenever LLM is disabled or unavailable."""

    def build_raw(
        self,
        req: AgentPrescribeRequest,
        *,
        baseline_rom: Sequence[float] | None = None,
    ) -> dict[str, Any]:
        assessment = req.latestAssessment
        if assessment is None and not any(req.fingerRom or baseline_rom or []):
            raise ValueError("calibration_required")
        finger_rom = (
            list(assessment.fingerRom)
            if assessment is not None
            else (list(req.fingerRom) if req.fingerRom is not None else list(baseline_rom or []))
        )
        ratios = [
            finger_rom[i] / FINGER_REF_ROM[i] for i in range(5)
        ]
        # Identify 2 weakest fingers sorted ascending by ratio
        ranked = sorted(range(5), key=lambda i: ratios[i])
        focus_fingers = ranked[:2]
        weakest_idx = ranked[0]
        weakest_rom = finger_rom[weakest_idx]
        mean_ratio = sum(ratios) / 5.0
        overall = assessment.overall if assessment is not None else mean_ratio * 100.0
        synergy = assessment.dimensions.synergy if assessment is not None else 72.0
        compensation = assessment.dimensions.compensation if assessment is not None else 78.0

        # Choose difficulty tier
        if req.difficultyOverride in (1, 2, 3):
            difficulty = int(req.difficultyOverride)
        elif req.fatigue >= 4 or has_pain_or_spasm_signal(req.userNote):
            difficulty = 1
        elif overall >= 78.0:
            difficulty = 3
        elif overall >= 55.0:
            difficulty = 2
        else:
            difficulty = 1

        # Choose target training mode
        if difficulty == 1:
            target_mode: TaskModeLiteral = "twin_extension"
        elif synergy < 68.0 or weakest_idx in (0, 1):
            target_mode = "twin_pinch"
        elif overall >= 72.0:
            target_mode = "game_orchard"
        else:
            target_mode = "twin_extension"

        # Compute safe progressive flexion target
        target_flex = min(
            85.0,
            max(28.0, weakest_rom * 1.12 + (5.0 if difficulty == 3 else 0.0)),
        )
        if difficulty == 1:
            target_flex = min(target_flex, 48.0)

        duration_sec = 480 if difficulty == 1 else (720 if difficulty == 2 else 900)
        _, explicit_minutes = limits(req.userNote)
        minutes = explicit_minutes if explicit_minutes is not None else req.availableMinutes
        if minutes is not None:
            duration_sec = min(duration_sec, minutes * 60)
        hold_ms = 1000 if difficulty == 1 else (1400 if difficulty == 2 else 1800)

        hand_zh = _hand_label(req.handedness)
        focus_names = "与".join(FINGER_NAMES_ZH[i] for i in focus_fingers)
        rationale_parts = [
            f"根据您的{hand_zh}五指活动度记录，{FINGER_NAMES_ZH[weakest_idx]}当前行程偏低（约 {weakest_rom:.0f}°），本轮方案重点唤醒{focus_names}。"
        ]
        if compensation < 70.0:
            rationale_parts.append("近期检测到手腕略有代偿晃动，训练时请将前臂轻托于桌面。")
        if target_mode == "game_orchard":
            rationale_parts.append("基础活动度良好，建议结合《果园丰收》提升动态抓握与释放控制。")
        elif target_mode == "twin_pinch":
            rationale_parts.append("结合拇指对指精细捏练习，改善手指分离控制与协调性。")
        else:
            rationale_parts.append("采用节奏舒缓的五指全幅开合训练，逐步扩大主动关节行程。")

        return {
            "targetMode": target_mode,
            "focusFingers": focus_fingers,
            "targetFlexionDeg": round(target_flex, 1),
            "holdMs": hold_ms,
            "difficulty": difficulty,
            "durationSec": duration_sec,
            "rationale": "".join(rationale_parts),
            "encouragement": f"{hand_zh}每一点稳定的伸展都在唤醒肌肉记忆，按舒适节拍坚持练习，我们一起进步。",
            "safetyNotice": "训练中保持无痛微酸感即可，如出现关节刺痛、抽筋或持续麻木请立即停止。",
        }


class CloudPrescriptionEngine:
    """Orchestrates RAG retrieval, LLM structured generation, safety guard, and offline fallback."""

    def __init__(
        self,
        *,
        kb: KnowledgeRetriever | None = None,
        client: OpenAICompatLLMClient | None = None,
    ) -> None:
        self._kb = kb or retriever
        self._client = client or llm_client
        self._guard = PrescriptionSafetyGuard(self._kb)
        self._offline = OfflineRulePrescriptionEngine()

    def _retrieve_context_docs(
        self, req: AgentPrescribeRequest, baseline_rom: Sequence[float] | None
    ) -> list[KnowledgeDoc]:
        tags: list[str] = [req.handedness, _hand_label(req.handedness)]
        query_parts = [_hand_label(req.handedness), "手部康复 伸展 跟练 训练方案"]
        if req.fatigue >= 4:
            tags.extend(["疲劳", "降档", "安全"])
            query_parts.append("高疲劳 降档 温和舒缓")
        if has_pain_or_spasm_signal(req.userNote):
            tags.extend(["疼痛", "抽筋", "停止", "安全"])
            query_parts.append(req.userNote)
        elif req.userNote:
            query_parts.append(req.userNote)

        rom = (
            req.latestAssessment.fingerRom
            if req.latestAssessment is not None
            else (req.fingerRom or baseline_rom)
        )
        if rom and len(rom) == 5:
            weak_idx = min(range(5), key=lambda i: rom[i] / FINGER_REF_ROM[i])
            tags.append(FINGER_NAMES_ZH[weak_idx])
            query_parts.append(f"{FINGER_NAMES_ZH[weak_idx]} 偏弱 唤醒")
        if req.latestAssessment is not None:
            dims = req.latestAssessment.dimensions
            if dims.smoothness < 70:
                tags.append("流畅度")
            if dims.synergy < 70:
                tags.append("对指")
            if dims.compensation < 72:
                tags.append("抗代偿")
            if req.latestAssessment.overall >= 72:
                tags.append("果园丰收")

        return [d for d in self._kb.retrieve(" ".join(query_parts), tags=tags, top_k=6, purpose="plan",
                exclusions=["discomfort"] if req.fatigue >= 4 or has_pain_or_spasm_signal(req.userNote) else [])
                if d.category not in ("tcm", "relaxation") and not CARE.search(d.snippet + d.guidance)][:3]

    async def generate(
        self,
        req: AgentPrescribeRequest,
        *,
        baseline_rom: Sequence[float] | None = None,
        recent_scores: Sequence[float] | None = None,
    ) -> RehabPrescription:
        retrieved_docs = self._retrieve_context_docs(req, baseline_rom)
        offline_raw = self._offline.build_raw(req, baseline_rom=baseline_rom)

        if self._client.is_configured:
            messages = self._build_prompt_messages(
                req=req,
                baseline_rom=baseline_rom,
                recent_scores=recent_scores,
                retrieved_docs=retrieved_docs,
                fallback_hint=offline_raw,
            )
            llm_json = await self._client.chat_json(messages, max_tokens=2400)
            if isinstance(llm_json, dict):
                # A language model may explain/select an allowed task, never override dose or IDs.
                if not (req.fatigue >= 4 or has_pain_or_spasm_signal(req.userNote)):
                    proposed = llm_json.get("targetMode")
                    chosen = proposed if proposed in ("twin_extension", "twin_pinch", "game_orchard") else offline_raw["targetMode"]
                    if offline_raw["difficulty"] == 1:
                        chosen = "twin_extension"
                    explanation = str(llm_json.get("rationale") or "").strip()
                    llm_json = dict(offline_raw, targetMode=chosen)
                    if explanation and len(explanation) <= 180 and not CARE.search(explanation) and not re.search(r"[0-9°℃]|用药|药物|康复期|治愈|诊断|加量|强忍|分钟|秒|组|次数|坚持|必须", explanation):
                        llm_json["rationale"] = explanation
                    elif chosen != offline_raw["targetMode"]:
                        llm_json["rationale"] = "已参考同侧手的记录选择任务，确认前可调整或跳过。"
                return self._guard.enforce(
                    llm_json,
                    handedness=req.handedness,
                    fatigue=req.fatigue,
                    user_note=req.userNote,
                    retrieved_docs=retrieved_docs,
                    generated_by=f"llm_rag:{self._client.model_name}",
                    difficulty_override=req.difficultyOverride,
                )

        return self._guard.enforce(
            offline_raw,
            handedness=req.handedness,
            fatigue=req.fatigue,
            user_note=req.userNote,
            retrieved_docs=retrieved_docs,
            generated_by="offline_rules",
            difficulty_override=req.difficultyOverride,
        )

    def _build_prompt_messages(
        self,
        *,
        req: AgentPrescribeRequest,
        baseline_rom: Sequence[float] | None,
        recent_scores: Sequence[float] | None,
        retrieved_docs: Sequence[KnowledgeDoc],
        fallback_hint: dict[str, Any],
    ) -> list[dict[str, str]]:
        kb_context = "\n".join(
            f"- [{d.doc_id}] {d.title}：{d.snippet}（执行要点：{d.guidance}）"
            for d in retrieved_docs
        )
        assessment_summary = (
            {
                "mode": req.latestAssessment.mode,
                "overall": req.latestAssessment.overall,
                "dimensions": req.latestAssessment.dimensions.model_dump(),
                "fingerRom": req.latestAssessment.fingerRom,
                "fingerStatus": req.latestAssessment.fingerStatus,
                "missingChannels": req.latestAssessment.dataHonesty.missingChannels,
            }
            if req.latestAssessment is not None
            else {"fingerRom": req.fingerRom or list(baseline_rom or [])}
        )

        system_prompt = (
            "你是「AI 绕指柔」居家手部康复辅助智能体。请严格依据提供的五维运动学数据与知识库条目，"
            "生成一份安全、温和、循序渐进的 JSON 格式训练方案。\n"
            "必须遵守以下硬性规则：\n"
            "1. 仅输出纯 JSON 对象，不要包含额外解释文本。\n"
            "2. targetMode 只能从 twin_extension、twin_pinch、game_orchard 中选择。\n"
            "3. focusFingers 为 0-4 的整数数组（0拇指/1食指/2中指/3无名指/4小指），1-3个元素。\n"
            "4. targetFlexionDeg 范围 20-90；holdMs 范围 500-3000；difficulty 为 1(轻柔)/2(常规)/3(进阶)；durationSec 范围 180-1200。\n"
            "5. 若用户疲劳度 >= 4 或提及疼痛/抽筋/麻木，必须设置 difficulty=1 且 targetFlexionDeg<=50，建议暂停休息或轻柔放松。\n"
            "6. knowledgeCitations 只能引用下方知识库中真实存在的 docId，严禁编造。\n"
            "7. 严禁做出临床医疗诊断，严禁编造缺失的肌张力或 IMU 数据。"
        )

        user_payload = {
            "handedness": _hand_label(req.handedness),
            "fatigue": req.fatigue,
            "difficultyOverride": req.difficultyOverride,
            "userNote": req.userNote,
            "latestAssessment": assessment_summary,
            "recentOverallScores": list(recent_scores or [])[:5],
            "referenceBaselinePlan": fallback_hint,
        }
        user_prompt = (
            f"【参考知识库】\n{kb_context}\n\n"
            f"【用户当前状态】\n{json.dumps(user_payload, ensure_ascii=False)}\n\n"
            "请返回 JSON，字段包含：targetMode, focusFingers, targetFlexionDeg, holdMs, difficulty, "
            "durationSec, planSummary{title, cycles, gamesIncluded, durationMin, intensityLabel}, "
            "rationale, knowledgeCitations[{docId, title, snippet}], encouragement, safetyNotice。"
        )
        return [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]


prescription_engine = CloudPrescriptionEngine()
