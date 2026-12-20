"""Action graph used by the decision engine and the professional explorer."""
from app.agent.retriever import retriever

ACTIONS = {
    "start": ("校准与首次跟练", "生成初始候选", ("活动度", "分指行程")),
    "tracking": ("重复追踪中断", "核对取景与组间休息", ("追踪中断", "完成度")),
    "volume": ("多次未完成", "复核每组次数", ("完成度", "任务次数")),
    "pace": ("节奏偏快", "复核组间休息", ("个人反馈", "疲劳")),
    "time": ("可用时间有限", "压缩任务预算", ("个人反馈", "有效时长")),
    "quality": ("动作质量波动", "保留参数并复核动作", ("活动度", "流畅度", "协同性", "代偿控制", "完成度")),
    "review": ("变化证据不足", "继续观察", ("完成度", "历史方案")),
    "risk": ("高疲劳或不适", "阻止下发", ("疲劳", "不适")),
    "calibrate": ("缺少有效校准", "补充校准", ("分指行程",)),
    "missing": ("缺少记录", "补充记录", ("历史方案",)),
}


def documents(kind):
    return [d for d in retriever.docs if kind in d.action_refs and d.source and d.version]


def citations(kind, text):
    allowed = documents(kind)
    tags = {t for d in allowed for t in d.tags}
    ranked = retriever.retrieve(text, tags=sorted(tags), purpose="plan", top_k=retriever.doc_count,
                                exclusions=["discomfort"] if kind == "risk" else [])
    return [doc.to_citation().model_dump() for doc in ranked if doc in allowed][:3]


def enrich(proposal):
    kind = proposal["kind"]
    _, title, metrics = ACTIONS[kind]
    return dict(proposal, citations=citations(kind, proposal["reason"]),
                professionalRefs=[d.doc_id for d in documents(kind) if d.review_status == "reference"],
                action=title, metrics=metrics)


def graph():
    nodes, edges = {}, []
    def node(key, label, category):
        nodes[key] = dict(id=key, label=label, type=category)
        return key
    def link(src, dst, label):
        edges.append(dict(source=src, target=dst, label=label))
    for kind, (signal, action, metrics) in ACTIONS.items():
        root = node("signal:"+kind, signal, "signal")
        target = node("action:"+kind, action, "action")
        link(root, target, "建议")
        for name in metrics:
            link(node("metric:"+name, name, "metric"), root, "观察")
        for doc in documents(kind):
            link(target, node(doc.doc_id, doc.title, "document"),
                 "专业参考" if doc.review_status == "reference" else "规则依据")
    return dict(nodes=list(nodes.values()), edges=edges,
                documents=[dict(id=d.doc_id, title=d.title, source=d.source, version=d.version,
                                status=d.review_status, summary=d.snippet, scope=d.applicable_to,
                                tags=d.tags, excludes=d.exclude_when) for d in retriever.docs])
