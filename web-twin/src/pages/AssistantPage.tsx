/**
 * P05a AI 康复助手（M3 离线基础版，对齐 ai_raozhirou_p05a_ai_chat.svg）：
 * 顶部「离线基础模式」胶囊 + 快捷问题标签（方案微调 / 动作答疑 / 饮食护理）+
 * 嵌入式「4周个性化康复方案」卡片与「晨僵缓解与热敷指南」科普卡片 + 离线问答输入栏。
 * M4 接入后端后自动升级为云端 RAG + OpenAI 兼容大模型，无需重构页面。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Calendar,
  ChevronRight,
  Flame,
  Info,
  Send,
  Sparkles,
} from "lucide-react";

import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  buildOfflineReply,
  createInitialAssistantMessages,
  generateOfflinePrescription,
  type AssistantMessage,
} from "../offlineAgent/ruleAssistant";
import {
  loadAdoptedPrescription,
  loadSessionRecords,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

const QUICK_CHIPS = ["方案微调", "动作答疑", "饮食护理"] as const;

export function AssistantPage({
  hand,
  onOpenPlanDetail,
}: {
  hand: TrainingHand;
  onOpenPlanDetail: (draft?: RehabPrescription) => void;
}) {
  const latestAssessment = useMemo(() => {
    const all = loadSessionRecords();
    return (
      all.find((r) => r.handedness === hand)?.assessment ??
      all[0]?.assessment ??
      null
    );
  }, [hand]);
  const baseline = useMemo(() => loadBaseline(hand), [hand]);

  const currentPlan = useMemo(
    () =>
      loadAdoptedPrescription(hand) ??
      generateOfflinePrescription({ latestAssessment, baseline }),
    [hand, latestAssessment, baseline]
  );

  const [messages, setMessages] = useState<AssistantMessage[]>(() =>
    createInitialAssistantMessages(currentPlan, latestAssessment)
  );
  const [input, setInput] = useState("");
  const [modeInfoOpen, setModeInfoOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const sendText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const userMsg: AssistantMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: trimmed,
    };
    const reply = buildOfflineReply(trimmed, currentPlan, latestAssessment);
    setMessages((prev) => [...prev, userMsg, reply]);
    setInput("");
  };

  return (
    <div className="p5a">
      <header className="p5a-header">
        <div className="p5a-title-row">
          <span className="p5a-avatar" aria-hidden="true">
            <Bot size={20} />
          </span>
          <div>
            <h1>AI 康复助手</h1>
            <button
              type="button"
              className="p5a-mode-pill"
              onClick={() => setModeInfoOpen(true)}
            >
              <Sparkles size={11} />
              离线基础模式 · 当前{handLabelZh(hand)}
              <Info size={11} />
            </button>
          </div>
        </div>
      </header>

      {/* 快捷问题标签 */}
      <div className="p5a-chips" role="group" aria-label="快捷问题">
        {QUICK_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            className="p5a-chip"
            onClick={() => sendText(chip)}
          >
            {chip}
          </button>
        ))}
      </div>

      {/* 对话流 */}
      <div className="p5a-stream">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`p5a-msg ${msg.role === "user" ? "is-user" : "is-bot"}`}
          >
            <div className="p5a-bubble">{msg.text}</div>

            {msg.planCard && (
              <button
                type="button"
                className="p5a-embed-plan"
                onClick={() => onOpenPlanDetail(msg.planCard)}
              >
                <div className="p5a-embed-head">
                  <span className="p5a-embed-badge">
                    <Calendar size={13} />4 周个性化康复方案
                  </span>
                  <ChevronRight size={17} />
                </div>
                <strong>{msg.planCard.planSummary.title}</strong>
                <div className="p5a-embed-tags">
                  <span>目标 ≥ {msg.planCard.targetFlexionDeg}°</span>
                  <span>每日 {msg.planCard.planSummary.durationMin} 分钟</span>
                  <span>{msg.planCard.planSummary.intensityLabel}</span>
                </div>
              </button>
            )}

            {msg.guideCard && (
              <div className="p5a-guide-card">
                <div className="p5a-guide-head">
                  <Flame size={16} />
                  <div>
                    <strong>{msg.guideCard.title}</strong>
                    <span>{msg.guideCard.subtitle}</span>
                  </div>
                </div>
                <ol className="p5a-guide-steps">
                  {msg.guideCard.steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            )}

            {msg.citations && msg.citations.length > 0 && (
              <div className="p5a-cites">
                {msg.citations.map((c) => (
                  <span key={c.docId} className="p5a-cite-pill">
                    参考 · {c.title}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {/* 底部输入栏 */}
      <form
        className="p5a-composer"
        onSubmit={(e) => {
          e.preventDefault();
          sendText(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="问问动作要点、热敷或调整强度..."
          aria-label="输入康复问题"
        />
        <button
          type="submit"
          className="p5a-send"
          disabled={!input.trim()}
          aria-label="发送"
        >
          <Send size={17} />
        </button>
      </form>

      <BottomSheet
        open={modeInfoOpen}
        title="离线基础模式说明"
        onClose={() => setModeInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "当前引擎", value: "端侧确定性规则 + 内置康复知识库" },
            { label: "网络需求", value: "纯单机零外网，隐私数据不出手机" },
            { label: "安全护栏", value: "目标屈曲限幅 35°~80°，高疲劳自动降载" },
          ]}
        />
        <p className="sheet-note">
          所有处方建议均由你自主确认或调参后再同步至首页，不构成医疗诊断。
        </p>
      </BottomSheet>
    </div>
  );
}
