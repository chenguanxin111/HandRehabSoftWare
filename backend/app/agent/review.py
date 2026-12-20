"""Constrained analysis: only select an evidenced hypothesis. No model-generated dose or free text."""
import asyncio
import json

from app.agent.llm_client import OpenAICompatLLMClient
from app.care import risk


async def analyze(h):
    records = h["records"]
    if risk(h):
        return dict(kind="risk", engine="safety-v1", reason="近期记录有不适或高疲劳反馈，停止下发，请先联系患者复核。")
    if not h["baselineAt"]:
        return dict(kind="calibrate", engine="safety-v1", reason="缺少同侧视觉校准，请先完成校准。")
    if not records and not h["reason"]:
        return dict(kind="missing", engine="rules-v1", reason="缺少训练记录与偏好，暂不生成调整建议。")
    from app.agent.prescription_engine import OfflineRulePrescriptionEngine
    from app.models.schemas import AgentPrescribeRequest

    active = h["active"] or {}
    choices = {}
    # Group repeated observations only when tasks and measurement conditions match.
    groups = {}
    for r in records:
        run = r["run"]
        if not active or not run or not run.get("version") or run.get("stop") == "revoked":
            continue
        if active and (run["prescriptionId"] != active["prescriptionId"] or run["version"] != active["version"]):
            continue
        if r["task"] != "twin_extension":
            continue
        key = (r["task"], r["source"], run["algorithm"], run.get("calibrationAt"), run["prescriptionId"], run["version"])
        groups.setdefault(key, []).append(r)
    # Only the latest comparable block can trigger a dose adjustment.
    for group in list(groups.values())[:1]:
        group = group[:3]
        lost = sum(r["run"]["interruptions"] > 0 for r in group)
        incomplete = sum(r["done"] < r["target"] for r in group)
        if lost >= 2:
            choices.setdefault("tracking", f"同版同任务 {len(group)} 次中 {lost} 次追踪中断，建议先检查取景并增加组间休息。")
        if incomplete >= 2:
            choices.setdefault("volume", f"同版同任务 {len(group)} 次中 {incomplete} 次未完成，建议减少每组次数。")
    if h["reason"] == "tracking" and not h.get("preferenceApplied"):
        choices["tracking"] = "你反馈追踪不稳，建议先检查取景并保留休息。"
    if h["reason"] == "pace" and not h.get("preferenceApplied"):
        choices["pace"] = ("你偏好回球且反馈节奏偏快" if h["view"] == "table_tennis" else "你反馈节奏偏快") + "，建议改用分组跟练，延长休息。"
    if h["reason"] == "time" and not h.get("preferenceApplied"):
        choices["time"] = "你反馈时间受限，建议缩短单项时长。"
    if not active and not choices and records:
        recent = records[0]
        choices["start"] = ("根据这只手的校准结果，建议从短时分组开合开始。"
                            if recent["task"] == "baseline_rom" else
                            f"最近一次练习完成 {recent['done']}/{recent['target']} 次，结合本侧校准，建议从短时分组开合开始。")
    if not choices:
        choices["review"] = "同版可比证据不足，先核对目标和个人感受，无自动加量。"
    engine = "rules-v1"
    kind = next(iter(choices))
    client = OpenAICompatLLMClient()
    if client.is_configured and len(choices) > 1:
        facts = [dict(task=r["task"], done=r["done"], target=r["target"],
                      interruptions=r["run"].get("interruptions"), fatigue=r["fatigue"]) for r in records]
        try:
            result = await asyncio.wait_for(client.chat_json([
                {"role": "system", "content": "按从新到旧的训练摘要选择最值得优先复核的假设。追踪中断优先排查。仅返回 JSON 对象，key 为给出的选项名。"},
                {"role": "user", "content": json.dumps(dict(history=facts, options=choices), ensure_ascii=False)}
            ], max_tokens=400), timeout=15)
            if isinstance(result, dict) and str(result.get("key")) in choices:
                kind = result["key"]
                engine = "llm:" + client.model_name
        except (TimeoutError, RuntimeError, ValueError):
            pass
    if not active:
        rom = h.get("baselineRom")
        if not rom or len(rom) != 5 or not any(rom):
            return dict(kind="calibrate", engine="safety-v1", reason="校准记录不完整，请重新校准。")
        active = OfflineRulePrescriptionEngine().build_raw(
            AgentPrescribeRequest(handedness=h["hand"], difficultyOverride=1, availableMinutes=3),
            baseline_rom=rom)
        active.update(planSummary={"cycles": 2}, repsPerSet=3, restSec=15)
    proposal = dict(targetFlexionDeg=active.get("targetFlexionDeg"), holdMs=active.get("holdMs"),
                    cycles=(active.get("planSummary") or {}).get("cycles"), restSec=active.get("restSec", 15),
                    repsPerSet=active.get("repsPerSet", 3), durationSec=active.get("durationSec", 180))
    if kind in ("pace", "tracking"):
        proposal["restSec"] = min(120, proposal["restSec"] + 10)
    if kind == "volume":
        proposal["repsPerSet"] = max(1, proposal["repsPerSet"] - 1)
    if kind == "time":
        proposal["durationSec"] = min(180, proposal["durationSec"])
    return dict(kind=kind, reason=choices[kind], engine=engine, parameters=proposal)
