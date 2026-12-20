"""Recompute from source sessions, so corrections/deletions do not leave a stale patient profile."""
import json
from statistics import mean

DAY = 86_400_000
AXES = ("rom", "smoothness", "synergy", "compensation", "completion")
LABELS = dict(zip(AXES, ("活动度", "流畅度", "协同性", "代偿控制", "任务完成度")))
FINGERS = ("拇指", "食指", "中指", "无名指", "小指")


def average(xs):
    values = [v for v in xs if isinstance(v, (float, int))]
    return round(mean(values), 1) if values else None


def measures(data, task):
    # Only whole-hand measurements carry five comparable finger ranges.
    if task != "twin_extension":
        return {}, []
    dims = data.get("dimensions") or {}
    rom = data.get("fingerRom") or []
    return ({k: dims[k] for k in AXES if isinstance(dims.get(k), (int, float))},
            rom if len(rom) == 5 else [])


def series(rows):
    axes = {k: average(r["scores"].get(k) for r in rows) for k in AXES}
    fingers = [average(r["rom"][i] for r in rows if r["rom"]) for i in range(5)]
    return dict(axes=axes, fingers=fingers)


def summarize(rows):
    valid = [r for r in rows if r["target"] > 0]
    known = [r for r in rows if r["run"].get("version")]
    return dict(count=len(rows), achieved=sum(r["done"] >= r["target"] for r in valid),
                attempts=len(valid), fatigue=average(r["fatigue"] for r in rows),
                interruptions=sum(r["run"].get("interruptions", 0) for r in known),
                timed=len(known), seconds=round(sum(r["run"].get("activeMs", 0) for r in known) / 1000))


def comparable(r):
    run = r["run"]
    return r["task"], r["source"], run.get("algorithm"), run.get("calibrationAt")


def portrait(c, uid, hand, at):
    history = []
    for row in c.execute("""SELECT s.session_id,s.mode,s.created_at,s.source,s.summary_json,
                          s.target_reps,s.completed_reps,p.version,p.prescription_id
                          FROM sessions s LEFT JOIN prescriptions p ON s.prescription_id=p.prescription_id
                          AND p.user_id=s.user_id AND p.handedness=s.handedness AND p.adopted_at IS NOT NULL
                          WHERE s.user_id=? AND s.handedness=? AND s.status='completed'
                          AND s.mode IN ('twin_extension','twin_pinch','twin_single_finger')
                          AND s.source IN ('vision_rear','vision_front') AND s.summary_json IS NOT NULL
                          AND s.created_at<=? ORDER BY s.created_at DESC,s.rowid DESC""", (uid, hand, at)):
        data = json.loads(row["summary_json"])
        if (data.get("dataHonesty") or {}).get("sourcesUsed") != [row["source"]]:
            continue
        run = data.get("execution") or {}
        if run.get("stop") == "revoked":
            continue
        if run.get("version") != row["version"] or run.get("prescriptionId") != row["prescription_id"]:
            run = {}
        scores, rom = measures(data, row["mode"])
        history.append(dict(at=row["created_at"], task=row["mode"], source=row["source"],
                            done=row["completed_reps"], target=row["target_reps"], scores=scores,
                            rom=rom, run=run, fatigue=(data.get("userFeedback") or {}).get("fatigue") or None))
    def window(days):
        return [r for r in history if r["at"] > at - days * DAY]
    groups = {}
    for r in history:
        run = r["run"]
        if run.get("version") and run.get("calibrationAt") and run.get("algorithm") == "twin-v2":
            key = (*comparable(r), run["prescriptionId"], run["version"])
            groups.setdefault(key, []).append(r)
    versions = [dict(task=k[0], source=k[1], algorithm=k[2], calibration=k[3], version=k[5],
                     last=rows[0]["at"], **summarize(rows), **series(rows))
                for k, rows in groups.items()]
    measured = [r for r in history if r["scores"] and r["task"] == "twin_extension"]
    latest = measured[0] if measured else None
    segment = next((rows for k, rows in groups.items() if k[0] == "twin_extension"), [])
    anchor = segment[0] if segment else None
    same = [r for r in segment if r["at"] > at - 30*DAY]
    # Keep comparisons within the same task, capture, calibration, algorithm and plan version.
    recent = [r for r in same if r["at"] > at - 7*DAY]
    prior = [r for r in same if r["at"] <= at - 7*DAY]
    curr, prev = series(recent), series(prior)
    def delta(a, b):
        return round(a-b, 1) if a is not None and b is not None else None
    diff = {k: delta(curr["axes"][k], prev["axes"][k]) for k in AXES}
    finger_diff = [delta(a, b) for a,b in zip(curr["fingers"], prev["fingers"])]
    trend = dict(now=curr, before=prev, changes=diff, fingerChanges=finger_diff,
                 recent=len(recent), prior=len(prior), version=anchor["run"]["version"] if anchor else None,
                 source=anchor["source"] if anchor else None,
                 calibration=anchor["run"]["calibrationAt"] if anchor else None,
                 plan=anchor["run"]["prescriptionId"] if anchor else None)
    # Compare rates rather than raw counts when a revision changes repetitions.
    followup = None
    if anchor:
        other = next((rows for key,rows in groups.items()
                      if key[:4] == comparable(anchor) and key[5] < anchor["run"]["version"]), None)
        if other:
            samples = min(len(segment), len(other), 5)
            if samples >= 2:
                before = summarize(other[:samples])
                after = summarize(segment[:samples])
                followup = dict(fromVersion=other[0]["run"]["version"], toVersion=anchor["run"]["version"],
                                samples=samples, before=before, after=after)
    week, month = summarize(window(7)), summarize(window(30))
    text = f"近 7 天训练 {week['count']} 次，近 30 天训练 {month['count']} 次。"
    if week["attempts"]:
        text += f"近 7 天有目标的 {week['attempts']} 次中，{week['achieved']} 次达到目标。"
    if len(recent) >= 2 and len(prior) >= 2 and any(v is not None for v in diff.values()):
        key = max((k for k in AXES if diff[k] is not None), key=lambda k: abs(diff[k]))
        text += f"同版开合较此前 23 天，{LABELS[key]}均分变化 {diff[key]:+g} 分。"
    else:
        text += "同版开合可比样本不足，暂不判断趋势。"
    return dict(at=at, total=len(history), week=week, month=month, trend=trend, followup=followup,
                latest=dict(at=latest["at"], scores=latest["scores"], fingers=latest["rom"]) if latest else None,
                curve=[dict(at=r["at"], scores=r["scores"]) for r in reversed(same[:90])],
                versions=versions[:16], summary=text)
