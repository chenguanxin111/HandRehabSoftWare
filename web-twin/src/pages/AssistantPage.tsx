/**
 * P05a AI 康复管家（手指康复主题 + 适老化交互 + 左侧滑会话侧边栏 + 三层上下文记忆）：
 * 1. 顶栏小机器人图标作为「会话侧边栏」统一入口（零多余按钮）：支持开启新对话、切换/删除历史会话、直达云端设置；
 * 2. 上部居中大尺寸左/右手解剖模型（点手指直接问）+ 下方靠左三栏黑色大字快捷卡；
 * 3. 本地持久化会话仓库（chatStore）：切 Tab / 切左右手 / 重启 App 均自动恢复上次对话；
 * 4. 三层上下文记忆：10 条短期窗口 + 超长对话滚动摘要 + 近期评估趋势/当前采纳方案动态注入。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Bot,
  Calendar,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Flame,
  HeartHandshake,
  Keyboard,
  Loader2,
  MessageSquare,
  Mic,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

import {
  checkBackendHealth,
  confirmCloudPrescription,
  DEFAULT_SERVER_URL,
  deleteCloudThread,
  loadServerUrl,
  requestCloudChat,
  requestCloudPrescription,
  saveServerUrl,
  syncLocalSessionsToCloud,
  type BackendHealthStatus,
} from "../adapters/backendClient";
import {
  isTtsAvailable,
  speakText,
  startVoiceInput,
  stopSpeaking,
  stopVoiceInput,
} from "../adapters/voiceBridge";
import {
  buildFingerTiles,
  FormattedSpeechText,
  InteractiveHandModel,
  WarmSoakTimer,
  type FingerTileItem,
} from "../components/AssistantWidgets";
import { BottomSheet } from "../components/BottomSheet";
import {
  buildFingerSpecificOfflineReply,
  buildOfflineReply,
  buildReportExplainOfflineReply,
  createInitialAssistantMessages,
  generateOfflinePrescription,
  type AssistantMessage,
  type CareGuideCard,
} from "../offlineAgent/ruleAssistant";
import {
  buildRollingSummary,
  clearAllChatThreads,
  createChatThread,
  deleteChatThread,
  extractRecentHistoryTurns,
  formatThreadTime,
  getOrCreateActiveThread,
  loadChatThreads,
  saveThreadMessages,
  setActiveThreadId,
  type ChatThread,
} from "../storage/chatStore";
import {
  loadAdoptedPrescription,
  loadSessionRecords,
  markSessionsSynced,
  saveAdoptedPrescription,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

const VOICE_QUICK_PHRASES = [
  "早上起来手指发僵，训练前怎么热敷放松？",
  "我今天感觉有点累，帮我把训练调轻柔一点",
  "哪根手指最需要重点练？教我动作要领",
  "训练时手腕老是跟着晃怎么办？",
  "用大白话给我讲讲上次评估结果",
  "我练完手有点发酸发紧，正常吗？",
] as const;

const DIFFICULTY_TIERS: readonly {
  level: 1 | 2 | 3;
  title: string;
  badge: string;
  desc: string;
}[] = [
  {
    level: 1,
    title: "轻柔舒缓档",
    badge: "目标 ≤ 50° · 约 10 分钟",
    desc: "适合晨僵、刚开始练习或今天感觉偏累时",
  },
  {
    level: 2,
    title: "常规稳步档",
    badge: "目标约 60° · 约 15 分钟",
    desc: "适合日常稳定锻炼，五指开合搭配抓取苹果",
  },
  {
    level: 3,
    title: "进阶强化档",
    badge: "目标约 68° · 约 18 分钟",
    desc: "适合基础活动度良好、想提升灵活度与速度时",
  },
];

function isWarmSoakDoc(docId?: string, title?: string): boolean {
  const hay = `${docId ?? ""} ${title ?? ""}`;
  return /warm_soak|晨僵|热敷|温水/.test(hay);
}

export function AssistantPage({
  hand,
  onSelectHand,
  onOpenPlanDetail,
  onStartAssessment,
}: {
  hand: TrainingHand;
  onSelectHand: (next: TrainingHand) => void;
  onOpenPlanDetail: (draft?: RehabPrescription) => void;
  onStartAssessment?: () => void;
}) {
  const allRecords = useMemo(() => loadSessionRecords(), [hand]);
  const handRecords = useMemo(
    () => allRecords.filter((r) => r.handedness === hand),
    [allRecords, hand]
  );
  const latestRecord = handRecords[0] ?? null;
  const latestAssessment = latestRecord?.assessment ?? null;
  const recentScores = useMemo(
    () => handRecords.slice(0, 6).map((r) => r.assessment.overall),
    [handRecords]
  );
  const baseline = useMemo(() => loadBaseline(hand), [hand]);

  const currentPlan = useMemo(
    () =>
      loadAdoptedPrescription(hand) ??
      generateOfflinePrescription({ hand, latestAssessment, baseline }),
    [hand, latestAssessment, baseline]
  );

  const activePlanSummaryText = useMemo(
    () =>
      `${currentPlan.planSummary.title}（${currentPlan.planSummary.intensityLabel}档 · 目标 ≥ ${Math.round(currentPlan.targetFlexionDeg)}° · 每日 ${currentPlan.planSummary.durationMin} 分钟）`,
    [currentPlan]
  );

  const fingerTiles = useMemo(
    () =>
      buildFingerTiles(
        latestAssessment?.fingerRom ?? baseline?.fingerRom ?? null,
        latestAssessment?.fingerStatus ?? baseline?.fingerStatus ?? null
      ),
    [latestAssessment, baseline]
  );

  // 初始化并持久化会话列表与当前活跃会话
  const initialSessionState = useMemo(
    () =>
      getOrCreateActiveThread(hand, () =>
        createInitialAssistantMessages(hand, currentPlan, latestAssessment)
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [threads, setThreads] = useState<ChatThread[]>(
    () => initialSessionState.threads
  );
  const [activeThreadId, setActiveThreadIdState] = useState<string>(
    () => initialSessionState.active.id
  );
  const [messages, setMessages] = useState<AssistantMessage[]>(
    () => initialSessionState.active.messages
  );

  // 左侧滑会话侧边栏状态
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const [composerMode, setComposerMode] = useState<"voice" | "text">("voice");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [adoptedIds, setAdoptedIds] = useState<Record<string, boolean>>({});

  // 语音输入状态
  const [listening, setListening] = useState(false);
  const [voicePartial, setVoicePartial] = useState("");
  const [voiceToast, setVoiceToast] = useState<string | null>(null);
  const [voicePhraseSheetOpen, setVoicePhraseSheetOpen] = useState(false);

  // 弹窗：难度快捷调节 & 云端连接设置
  const [difficultySheetOpen, setDifficultySheetOpen] = useState(false);
  const [cloudSheetOpen, setCloudSheetOpen] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(() => loadServerUrl());
  const [health, setHealth] = useState<BackendHealthStatus>({
    reachable: false,
    serverUrl: loadServerUrl(),
    llmMode: "offline_rules",
    llmProvider: "offline",
    llmModel: "offline_rules",
    llmConfigured: false,
  });
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [syncingArchive, setSyncingArchive] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const prevHandRef = useRef<TrainingHand>(hand);
  const skipNextHandSyncRef = useRef(false);
  const ttsSupported = useMemo(() => isTtsAvailable(), []);

  const unsyncedCount = useMemo(
    () =>
      allRecords.filter((r) => r.assessment.syncStatus !== "synced").length,
    [allRecords]
  );

  // 统一更新消息并立刻落盘到当前会话
  const commitMessages = useCallback(
    (nextMessages: AssistantMessage[], targetThreadId = activeThreadId, targetHand = hand) => {
      setMessages(nextMessages);
      const { threads: refreshed } = saveThreadMessages(
        targetThreadId,
        targetHand,
        nextMessages
      );
      setThreads(refreshed);
    },
    [activeThreadId, hand]
  );

  // 切换左右手时，恢复该手别上次活跃会话（不会清空旧对话）
  useEffect(() => {
    if (prevHandRef.current !== hand) {
      prevHandRef.current = hand;
      if (skipNextHandSyncRef.current) {
        skipNextHandSyncRef.current = false;
        return;
      }
      stopSpeaking();
      setSpeakingId(null);
      const { active, threads: nextThreads } = getOrCreateActiveThread(hand, () =>
        createInitialAssistantMessages(hand, currentPlan, latestAssessment)
      );
      setThreads(nextThreads);
      setActiveThreadIdState(active.id);
      setMessages(active.messages);
    }
  }, [hand, currentPlan, latestAssessment]);

  // 页面卸载时停止播报与收音
  useEffect(() => {
    return () => {
      stopSpeaking();
      stopVoiceInput();
    };
  }, []);

  // 首次进入静默探测后端健康，连上则后台同步未上传档案
  const probeBackend = useCallback(async (customUrl?: string) => {
    setCheckingHealth(true);
    const status = await checkBackendHealth(customUrl);
    setHealth(status);
    setCheckingHealth(false);
    if (status.reachable) {
      const unsynced = loadSessionRecords().filter(
        (r) => r.assessment.syncStatus !== "synced"
      );
      if (unsynced.length > 0) {
        const synced = await syncLocalSessionsToCloud(unsynced);
        if (synced && synced.syncedIds.length > 0) {
          markSessionsSynced(synced.syncedIds);
        }
      }
    }
    return status;
  }, []);

  useEffect(() => {
    void probeBackend();
  }, [probeBackend]);

  useEffect(() => {
    if (messages.length > 1 || busy) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, busy]);

  useEffect(() => {
    if (!voiceToast) return;
    const t = window.setTimeout(() => setVoiceToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [voiceToast]);

  // ---------- 侧边栏会话操作 ----------

  const handleStartNewThread = () => {
    const currentHasUserMsg = messages.some(
      (m) => m.role === "user" && m.text.trim().length > 0
    );
    if (!currentHasUserMsg) {
      setDrawerOpen(false);
      setVoiceToast("当前已是新对话，直接提问即可");
      return;
    }
    stopSpeaking();
    setSpeakingId(null);
    const created = createChatThread(
      hand,
      createInitialAssistantMessages(hand, currentPlan, latestAssessment)
    );
    setThreads(loadChatThreads());
    setActiveThreadIdState(created.id);
    setMessages(created.messages);
    setDrawerOpen(false);
    setConfirmDeleteId(null);
    setConfirmClearAll(false);
  };

  const handleSelectThread = (thread: ChatThread) => {
    stopSpeaking();
    setSpeakingId(null);
    setActiveThreadId(thread.handedness, thread.id);
    setActiveThreadIdState(thread.id);
    setMessages(thread.messages);
    if (thread.handedness !== hand) {
      skipNextHandSyncRef.current = true;
      onSelectHand(thread.handedness);
    }
    setDrawerOpen(false);
    setConfirmDeleteId(null);
    setConfirmClearAll(false);
  };

  const handleDeleteThread = (threadId: string) => {
    const remaining = deleteChatThread(threadId);
    if (health.reachable) {
      void deleteCloudThread(threadId);
    }
    setConfirmDeleteId(null);

    if (threadId === activeThreadId) {
      const fallback = remaining.find((t) => t.handedness === hand);
      if (fallback) {
        setActiveThreadId(hand, fallback.id);
        setActiveThreadIdState(fallback.id);
        setMessages(fallback.messages);
        setThreads(remaining);
      } else {
        const created = createChatThread(
          hand,
          createInitialAssistantMessages(hand, currentPlan, latestAssessment)
        );
        setThreads(loadChatThreads());
        setActiveThreadIdState(created.id);
        setMessages(created.messages);
      }
    } else {
      setThreads(remaining);
    }
  };

  const handleClearAllThreads = () => {
    const oldIds = threads.map((t) => t.id);
    clearAllChatThreads();
    if (health.reachable) {
      oldIds.forEach((id) => {
        void deleteCloudThread(id);
      });
    }
    const fresh = createChatThread(
      hand,
      createInitialAssistantMessages(hand, currentPlan, latestAssessment)
    );
    setThreads(loadChatThreads());
    setActiveThreadIdState(fresh.id);
    setMessages(fresh.messages);
    setConfirmClearAll(false);
    setConfirmDeleteId(null);
    setDrawerOpen(false);
  };

  // ---------- 语音朗读 & 采纳 ----------

  const handleToggleSpeak = (msg: AssistantMessage) => {
    if (speakingId === msg.id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(msg.id);
    const ok = speakText(msg.text, () => {
      setSpeakingId((cur) => (cur === msg.id ? null : cur));
    });
    if (!ok) {
      setSpeakingId(null);
      setVoiceToast("当前设备暂不支持语音朗读");
    }
  };

  const handleAdoptInline = (rx: RehabPrescription) => {
    const saved = saveAdoptedPrescription(rx, hand);
    setAdoptedIds((prev) => ({ ...prev, [rx.prescriptionId]: true }));
    if (health.reachable) {
      void confirmCloudPrescription(hand, saved);
    }
    setVoiceToast(`已采纳并同步到${handLabelZh(hand)}首页`);
  };

  // ---------- 发起问答（携带三层上下文记忆） ----------

  const appendAndQuery = async (
    userText: string,
    options?: {
      fatigue?: number;
      offlineFallback?: () => AssistantMessage;
      autoSpeak?: boolean;
    }
  ) => {
    const trimmed = userText.trim();
    if (!trimmed || busy) return;

    const tid = activeThreadId;
    const currentHand = hand;
    const userMsg: AssistantMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: trimmed,
    };

    const historyTurns = extractRecentHistoryTurns(messages);
    const rollingSummary = buildRollingSummary(messages);
    const withUser = [...messages, userMsg];

    commitMessages(withUser, tid, currentHand);
    setInput("");
    setBusy(true);

    let replyMsg: AssistantMessage | null = null;

    if (health.reachable) {
      const cloud = await requestCloudChat({
        handedness: currentHand,
        threadId: tid,
        message: trimmed,
        history: historyTurns,
        rollingSummary: rollingSummary || null,
        activePlanSummary: activePlanSummaryText,
        recentScores,
        latestAssessment,
        fatigue: options?.fatigue ?? latestAssessment?.userFeedback.fatigue ?? 0,
      });
      if (cloud) {
        let guideCard: CareGuideCard | undefined;
        if (cloud.guideCard) {
          guideCard = {
            title: cloud.guideCard.title,
            subtitle: cloud.guideCard.subtitle,
            steps: cloud.guideCard.bullets,
            timerMinutes: isWarmSoakDoc(
              cloud.guideCard.docId,
              cloud.guideCard.title
            )
              ? 10
              : undefined,
          };
        }
        replyMsg = {
          id: `cloud_${Date.now()}`,
          role: "assistant",
          sourceLabel:
            cloud.generatedBy === "llm_rag"
              ? `云端智能体 · ${cloud.model ?? health.llmModel}`
              : "云端规则引擎",
          text: cloud.reply,
          planCard: cloud.prescriptionCard ?? undefined,
          guideCard,
          citations: cloud.citations,
          safetyTriggered: cloud.safetyTriggered,
        };
      }
    }

    if (!replyMsg) {
      replyMsg = options?.offlineFallback
        ? options.offlineFallback()
        : buildOfflineReply(
            trimmed,
            currentHand,
            currentPlan,
            latestAssessment,
            baseline
          );
    }

    setBusy(false);
    commitMessages([...withUser, replyMsg], tid, currentHand);

    if (options?.autoSpeak && ttsSupported) {
      setSpeakingId(replyMsg.id);
      speakText(replyMsg.text, () => {
        setSpeakingId((cur) => (cur === replyMsg!.id ? null : cur));
      });
    }
  };

  // 点击手部模型上的某一根手指
  const handleSelectFinger = (finger: FingerTileItem) => {
    const handZh = handLabelZh(hand);
    const degLabel =
      finger.romDeg !== null ? `（约 ${Math.round(finger.romDeg)}°）` : "";
    const statusHint =
      finger.status === "red"
        ? "明显偏弱"
        : finger.status === "yellow"
          ? "略偏弱"
          : "日常养护";
    const prompt = `我的${handZh}${finger.name}${degLabel}${statusHint}，怎么温和安全地练习？`;
    void appendAndQuery(prompt, {
      offlineFallback: () =>
        buildFingerSpecificOfflineReply({
          hand,
          fingerIdx: finger.index,
          romDeg: finger.romDeg,
          status: finger.status,
          latestAssessment,
          baseline,
        }),
    });
  };

  const handleFatigueOrPain = () => {
    const handZh = handLabelZh(hand);
    void appendAndQuery(
      `今天${handZh}感觉有点累、微微发酸，帮我调整为最轻柔安全的方案`,
      { fatigue: 4 }
    );
  };

  const handleChooseDifficulty = async (level: 1 | 2 | 3) => {
    setDifficultySheetOpen(false);
    const tierLabel = level === 1 ? "轻柔" : level === 2 ? "常规" : "进阶";
    const handZh = handLabelZh(hand);
    const tid = activeThreadId;
    const currentHand = hand;
    const userMsg: AssistantMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: `请把${handZh}训练方案调整为【${tierLabel}档】`,
    };
    const withUser = [...messages, userMsg];
    commitMessages(withUser, tid, currentHand);
    setBusy(true);

    let rx: RehabPrescription | null = null;
    if (health.reachable) {
      rx = await requestCloudPrescription({
        handedness: currentHand,
        latestAssessment,
        fingerRom: latestAssessment?.fingerRom ?? baseline?.fingerRom ?? null,
        fatigue: level === 1 ? 3 : 2,
        difficultyOverride: level,
        userNote: `用户手动选择${tierLabel}档训练强度`,
      });
    }
    if (!rx) {
      rx = generateOfflinePrescription({
        hand: currentHand,
        latestAssessment,
        baseline,
        difficultyOverride: level,
      });
    }

    const isCloud = rx.generatedBy !== "offline_rules";
    const botMsg: AssistantMessage = {
      id: `rx_${Date.now()}`,
      role: "assistant",
      sourceLabel: isCloud ? `云端处方 · ${health.llmModel}` : "端侧处方",
      text: `已为您的**${handZh}**重新生成【${rx.planSummary.intensityLabel}档】方案：${rx.rationale}`,
      planCard: rx,
      citations: rx.knowledgeCitations,
    };

    setBusy(false);
    commitMessages([...withUser, botMsg], tid, currentHand);
  };

  const handleExplainReport = () => {
    const handZh = handLabelZh(hand);
    void appendAndQuery(
      `请用通俗大白话帮我解读最近一次${handZh}的五维评估报告，并告诉我下一步最该练什么`,
      {
        offlineFallback: () =>
          buildReportExplainOfflineReply(hand, latestAssessment, currentPlan),
      }
    );
  };

  const handleVoiceButton = () => {
    if (listening) {
      stopVoiceInput();
      setListening(false);
      setVoicePartial("");
      return;
    }

    const started = startVoiceInput({
      onStart: () => {
        setListening(true);
        setVoicePartial("正在倾听，请直接说出您的问题…");
      },
      onPartial: (text) => {
        setVoicePartial(text);
      },
      onResult: (finalText) => {
        setListening(false);
        setVoicePartial("");
        void appendAndQuery(finalText, { autoSpeak: true });
      },
      onError: (reason) => {
        setListening(false);
        setVoicePartial("");
        setVoiceToast(reason);
        setVoicePhraseSheetOpen(true);
      },
      onEnd: () => {
        setListening(false);
      },
    });

    if (!started) {
      setVoicePhraseSheetOpen(true);
    }
  };

  const handleSaveAndTestServer = async () => {
    const saved = saveServerUrl(serverUrlInput);
    setServerUrlInput(saved);
    setSyncFeedback(null);
    const st = await probeBackend(saved);
    setSyncFeedback(
      st.reachable
        ? st.llmConfigured
          ? `连接成功！已接入云端大模型 ${st.llmModel}`
          : "后端已连通（未配置 API Key，将使用云端规则引擎）"
        : `未连接到 ${saved}，请确认后端已启动或先使用离线模式`
    );
  };

  const handleManualSync = async () => {
    setSyncingArchive(true);
    setSyncFeedback(null);
    const records = loadSessionRecords();
    const res = await syncLocalSessionsToCloud(records);
    setSyncingArchive(false);
    if (!res) {
      setSyncFeedback("同步失败：当前无法连接云端服务器，数据仍安全保存在本机");
      return;
    }
    markSessionsSynced(res.syncedIds);
    setSyncFeedback(`已完成同步：共处理 ${res.syncedIds.length} 条本地康复档案`);
  };

  const cloudOnline = health.reachable && health.llmConfigured;
  const userTurnCount = messages.filter((m) => m.role === "user").length;

  return (
    <div className="p5a">
      {/* 顶栏：小机器人图标作为侧边栏入口 + 标题/云端状态 + 左右手切换 */}
      <header className="p5a-header">
        <div className="p5a-header-top">
          <div className="p5a-title-row">
            <button
              type="button"
              className="p5a-avatar p5a-avatar-btn"
              aria-label="打开会话记录与新对话侧边栏"
              onClick={() => {
                setConfirmDeleteId(null);
                setConfirmClearAll(false);
                setDrawerOpen(true);
              }}
            >
              <Bot size={22} />
              <span className="p5a-avatar-menu-dot" aria-hidden="true">
                <i />
                <i />
              </span>
            </button>
            <div className="p5a-title-meta">
              <h1>AI 康复管家</h1>
              <button
                type="button"
                className={`p5a-mode-pill ${cloudOnline ? "is-online" : health.reachable ? "is-half" : ""}`}
                onClick={() => setCloudSheetOpen(true)}
              >
                {health.reachable ? <Cloud size={12} /> : <CloudOff size={12} />}
                <span>
                  {cloudOnline
                    ? `云端智能体 · ${health.llmModel}`
                    : health.reachable
                      ? "后端已连 · 规则模式"
                      : "离线模式 · 点此连云端"}
                </span>
              </button>
            </div>
          </div>

          <div className="p5a-hand-switch" role="tablist" aria-label="切换左手右手">
            <button
              type="button"
              role="tab"
              aria-selected={hand === "left"}
              className={hand === "left" ? "is-active" : ""}
              onClick={() => onSelectHand("left")}
            >
              左手
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={hand === "right"}
              className={hand === "right" ? "is-active" : ""}
              onClick={() => onSelectHand("right")}
            >
              右手
            </button>
          </div>
        </div>
      </header>

      {/* 主滚动区：上部居中大尺寸手部模型 + 下方靠左三栏大字快捷提问 + 康复对话与行动卡片 */}
      <div className="p5a-stream">
        <InteractiveHandModel
          hand={hand}
          fingers={fingerTiles}
          disabled={busy}
          onSelectFinger={handleSelectFinger}
          onGoAssess={onStartAssessment}
        />

        <section className="p5a-quick-col" aria-label="快捷提问入口">
          <button
            type="button"
            className="p5a-quick-card is-rose"
            disabled={busy}
            onClick={handleFatigueOrPain}
          >
            <span className="p5a-quick-icon" aria-hidden="true">
              <HeartHandshake size={20} />
            </span>
            <strong>感觉累 / 酸痛</strong>
          </button>

          <button
            type="button"
            className="p5a-quick-card is-blue"
            disabled={busy}
            onClick={() => setDifficultySheetOpen(true)}
          >
            <span className="p5a-quick-icon" aria-hidden="true">
              <SlidersHorizontal size={20} />
            </span>
            <strong>调整训练难度</strong>
          </button>

          <button
            type="button"
            className="p5a-quick-card is-emerald"
            disabled={busy}
            onClick={handleExplainReport}
          >
            <span className="p5a-quick-icon" aria-hidden="true">
              <BarChart3 size={20} />
            </span>
            <strong>大白话看报告</strong>
          </button>
        </section>

        {/* 对话与可操作卡片流 */}
        {messages.map((msg) => {
          const isSpeaking = speakingId === msg.id;
          const isAdopted = msg.planCard
            ? Boolean(
                adoptedIds[msg.planCard.prescriptionId] || msg.planCard.userConfirmed
              )
            : false;

          return (
            <div
              key={msg.id}
              className={`p5a-msg ${msg.role === "user" ? "is-user" : "is-bot"}`}
            >
              {msg.role === "assistant" ? (
                <div
                  className={`p5a-bubble ${msg.safetyTriggered ? "is-safety" : ""}`}
                >
                  <div className="p5a-bubble-bar">
                    <span className="p5a-source-tag">
                      {msg.safetyTriggered && <ShieldAlert size={13} />}
                      {msg.sourceLabel ?? "AI 康复管家"}
                    </span>
                    {ttsSupported && (
                      <button
                        type="button"
                        className={`p5a-speak-btn ${isSpeaking ? "is-speaking" : ""}`}
                        onClick={() => handleToggleSpeak(msg)}
                        aria-label={isSpeaking ? "停止朗读" : "朗读这条建议"}
                      >
                        {isSpeaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
                        {isSpeaking ? "停止" : "朗读"}
                      </button>
                    )}
                  </div>

                  {msg.safetyTriggered && (
                    <div className="p5a-safety-banner">
                      <ShieldAlert size={16} />
                      <span>安全护栏已生效：疼痛、麻木或抽筋请立刻停止休息</span>
                    </div>
                  )}

                  <FormattedSpeechText text={msg.text} />
                </div>
              ) : (
                <div className="p5a-bubble">{msg.text}</div>
              )}

              {msg.planCard && (
                <div className="p5a-embed-plan">
                  <div className="p5a-embed-head">
                    <span className="p5a-embed-badge">
                      <Calendar size={14} />
                      {handLabelZh(msg.planCard.handedness ?? hand)}个性化康复方案
                    </span>
                    <button
                      type="button"
                      className="p5a-embed-detail-link"
                      onClick={() => onOpenPlanDetail(msg.planCard)}
                    >
                      详情
                      <ChevronRight size={16} />
                    </button>
                  </div>
                  <strong>{msg.planCard.planSummary.title}</strong>
                  <div className="p5a-embed-tags">
                    <span>目标 ≥ {Math.round(msg.planCard.targetFlexionDeg)}°</span>
                    <span>每日 {msg.planCard.planSummary.durationMin} 分钟</span>
                    <span>{msg.planCard.planSummary.intensityLabel}档</span>
                  </div>
                  <div className="p5a-embed-actions">
                    <button
                      type="button"
                      className="p5a-embed-btn is-secondary"
                      onClick={() => onOpenPlanDetail(msg.planCard)}
                    >
                      调细节
                    </button>
                    <button
                      type="button"
                      className={`p5a-embed-btn is-primary ${isAdopted ? "is-done" : ""}`}
                      onClick={() => handleAdoptInline(msg.planCard!)}
                    >
                      <Check size={16} />
                      {isAdopted ? "已同步到首页" : "一键采纳"}
                    </button>
                  </div>
                </div>
              )}

              {msg.guideCard && (
                <div className="p5a-guide-card">
                  <div className="p5a-guide-head">
                    <Flame size={18} />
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
                  {msg.guideCard.timerMinutes && (
                    <WarmSoakTimer minutes={msg.guideCard.timerMinutes} />
                  )}
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <div className="p5a-cites">
                  {msg.citations.map((c) => (
                    <span key={c.docId} className="p5a-cite-pill">
                      依据 · {c.title}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {busy && (
          <div className="p5a-msg is-bot">
            <div className="p5a-bubble is-thinking">
              <Loader2 size={18} className="p5a-spin" />
              <div>
                <strong>AI 康复管家正在思考…</strong>
                <span>
                  {cloudOnline
                    ? `已结合您的${handLabelZh(hand)}记录${userTurnCount > 1 ? `与前 ${userTurnCount} 轮上下文` : ""}生成建议`
                    : "正在整理康复建议"}
                </span>
              </div>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* 语音识别字幕 / 轻量提示条 */}
      {(listening || voiceToast) && (
        <div
          className={`p5a-voice-banner ${listening ? "is-listening" : ""}`}
          role="status"
        >
          {listening ? voicePartial || "正在倾听，请直接说出您的问题…" : voiceToast}
        </div>
      )}

      {/* 底部输入栏：默认「语音优先」大按钮，一键切键盘 */}
      {composerMode === "voice" ? (
        <div className="p5a-composer is-voice-first">
          <button
            type="button"
            className="p5a-mode-toggle"
            aria-label="切换为打字输入"
            onClick={() => {
              stopVoiceInput();
              setListening(false);
              setComposerMode("text");
            }}
          >
            <Keyboard size={20} />
          </button>

          <button
            type="button"
            className={`p5a-voice-main ${listening ? "is-listening" : ""}`}
            disabled={busy}
            onClick={handleVoiceButton}
          >
            {listening ? <Square size={18} /> : <Mic size={20} />}
            <span>
              {listening ? "正在听您说…点此结束" : "点一下，直接说问题"}
            </span>
          </button>

          <button
            type="button"
            className="p5a-phrase-trigger"
            disabled={busy}
            onClick={() => setVoicePhraseSheetOpen(true)}
          >
            常问
          </button>
        </div>
      ) : (
        <form
          className="p5a-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void appendAndQuery(input);
          }}
        >
          <button
            type="button"
            className="p5a-mode-toggle"
            aria-label="切换为语音说话"
            onClick={() => setComposerMode("voice")}
          >
            <Mic size={20} />
          </button>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`问问${handLabelZh(hand)}热敷、动作或调难度…`}
            aria-label="输入康复问题"
            disabled={busy}
          />
          <button
            type="submit"
            className="p5a-send"
            disabled={busy || !input.trim()}
            aria-label="发送"
          >
            <Send size={18} />
          </button>
        </form>
      )}

      {/* 左侧滑「会话与上下文」侧边栏（由左上角小机器人图标统一呼出） */}
      {drawerOpen && (
        <div
          className="p5a-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="会话记录侧边栏"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            className="p5a-drawer"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p5a-drawer-head">
              <div className="p5a-drawer-brand">
                <span className="p5a-drawer-bot" aria-hidden="true">
                  <Bot size={18} />
                </span>
                <div>
                  <strong>会话记录</strong>
                  <span>自动记住上下文与左右手</span>
                </div>
              </div>
              <button
                type="button"
                className="p5a-drawer-close"
                aria-label="关闭侧边栏"
                onClick={() => setDrawerOpen(false)}
              >
                <X size={20} />
              </button>
            </div>

            <button
              type="button"
              className={`p5a-drawer-new ${userTurnCount === 0 ? "is-idle" : ""}`}
              onClick={handleStartNewThread}
            >
              <Plus size={19} />
              <span>
                {userTurnCount === 0
                  ? `当前已是${handLabelZh(hand)}新对话`
                  : `开启${handLabelZh(hand)}新对话`}
              </span>
            </button>

            <div className="p5a-drawer-list">
              {threads.map((t) => {
                const isActive = t.id === activeThreadId;
                const turns = t.messages.filter((m) => m.role === "user").length;
                const confirming = confirmDeleteId === t.id;

                return (
                  <div
                    key={t.id}
                    className={`p5a-thread-item ${isActive ? "is-active" : ""}`}
                  >
                    <button
                      type="button"
                      className="p5a-thread-main"
                      onClick={() => handleSelectThread(t)}
                    >
                      <div className="p5a-thread-top">
                        <span
                          className={`p5a-thread-hand is-${t.handedness}`}
                        >
                          {t.handedness === "left" ? "左手" : "右手"}
                        </span>
                        <span className="p5a-thread-time">
                          {formatThreadTime(t.updatedAt)}
                        </span>
                      </div>
                      <strong className="p5a-thread-title">{t.title}</strong>
                      <span className="p5a-thread-meta">
                        <MessageSquare size={12} />
                        {turns > 0 ? `已交流 ${turns} 轮` : "等待您提问"}
                        {t.rollingSummary ? " · 已存长期摘要" : ""}
                      </span>
                    </button>

                    {confirming ? (
                      <button
                        type="button"
                        className="p5a-thread-del-confirm"
                        onClick={() => handleDeleteThread(t.id)}
                      >
                        确认删
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="p5a-thread-del"
                        aria-label={`删除会话 ${t.title}`}
                        onClick={() => setConfirmDeleteId(t.id)}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="p5a-drawer-footer">
              <button
                type="button"
                className="p5a-drawer-foot-btn"
                onClick={() => {
                  setDrawerOpen(false);
                  setCloudSheetOpen(true);
                }}
              >
                {health.reachable ? <Cloud size={16} /> : <CloudOff size={16} />}
                <span>
                  {cloudOnline
                    ? `云端已连 · ${health.llmModel}`
                    : "云端连接与档案同步"}
                </span>
              </button>

              {threads.length > 1 &&
                (confirmClearAll ? (
                  <button
                    type="button"
                    className="p5a-drawer-clear is-danger"
                    onClick={handleClearAllThreads}
                  >
                    再次点击确认清空全部记录
                  </button>
                ) : (
                  <button
                    type="button"
                    className="p5a-drawer-clear"
                    onClick={() => setConfirmClearAll(true)}
                  >
                    <Trash2 size={15} />
                    清空历史会话
                  </button>
                ))}
            </div>
          </aside>
        </div>
      )}

      {/* 抽屉 1：适老化训练难度 3 档大按钮选择 */}
      <BottomSheet
        open={difficultySheetOpen}
        title={`调整${handLabelZh(hand)}训练难度`}
        onClose={() => setDifficultySheetOpen(false)}
      >
        <div className="p5a-tier-list">
          {DIFFICULTY_TIERS.map((tier) => (
            <button
              key={tier.level}
              type="button"
              className={`p5a-tier-card ${currentPlan.difficulty === tier.level ? "is-current" : ""}`}
              onClick={() => void handleChooseDifficulty(tier.level)}
            >
              <div className="p5a-tier-head">
                <strong>{tier.title}</strong>
                <span>{tier.badge}</span>
              </div>
              <p>{tier.desc}</p>
            </button>
          ))}
        </div>
      </BottomSheet>

      {/* 抽屉 2：零打字常用口语问题 */}
      <BottomSheet
        open={voicePhraseSheetOpen}
        title="点一句直接问（不用打字）"
        onClose={() => setVoicePhraseSheetOpen(false)}
      >
        <div className="p5a-phrase-list">
          {VOICE_QUICK_PHRASES.map((phrase) => (
            <button
              key={phrase}
              type="button"
              className="p5a-phrase-btn"
              onClick={() => {
                setVoicePhraseSheetOpen(false);
                void appendAndQuery(phrase, { autoSpeak: true });
              }}
            >
              <span>{phrase}</span>
              <ChevronRight size={18} />
            </button>
          ))}
        </div>
      </BottomSheet>

      {/* 抽屉 3：云端智能体连接设置 & 本地档案同步 */}
      <BottomSheet
        open={cloudSheetOpen}
        title="云端智能体与档案同步"
        onClose={() => setCloudSheetOpen(false)}
      >
        <div className="p5a-cloud-panel">
          <div className="p5a-cloud-status-box">
            <strong>
              {cloudOnline
                ? `已连接云端大模型：${health.llmModel}`
                : health.reachable
                  ? "已连接后端（未配置 API Key，使用规则引擎）"
                  : "当前处于单机离线模式"}
            </strong>
            <span>
              {health.reachable
                ? `服务器：${health.serverUrl}`
                : "无需联网也可完整训练；配置电脑后端地址后即可启用云端 RAG 智能体"}
            </span>
          </div>

          <label className="p5a-cloud-field">
            <span>后端服务器地址</span>
            <input
              type="url"
              value={serverUrlInput}
              onChange={(e) => setServerUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:8000"
            />
          </label>

          <div className="p5a-cloud-presets">
            <button
              type="button"
              onClick={() => setServerUrlInput(DEFAULT_SERVER_URL)}
            >
              USB 直连 (127.0.0.1:8000)
            </button>
            <button
              type="button"
              onClick={() => setServerUrlInput("http://192.168.1.100:8000")}
            >
              局域网模板
            </button>
          </div>

          <div className="p5a-cloud-actions">
            <button
              type="button"
              className="p1-btn p1-btn-primary"
              disabled={checkingHealth}
              onClick={() => void handleSaveAndTestServer()}
            >
              <RefreshCw size={17} className={checkingHealth ? "p5a-spin" : ""} />
              {checkingHealth ? "正在探测…" : "保存并测试连接"}
            </button>

            <button
              type="button"
              className="p1-btn p1-btn-secondary"
              disabled={syncingArchive || !health.reachable}
              onClick={() => void handleManualSync()}
            >
              <Cloud size={17} />
              {syncingArchive
                ? "正在同步…"
                : `同步本地档案（${unsyncedCount} 条待传）`}
            </button>
          </div>

          {syncFeedback && <p className="p5a-cloud-feedback">{syncFeedback}</p>}

          <p className="sheet-note">
            说明：插数据线联调时在电脑执行 <code>adb reverse tcp:8000 tcp:8000</code>{" "}
            即可通过 127.0.0.1:8000 免 WiFi 直连。所有建议仅供居家康复参考，不构成医疗诊断。
          </p>
        </div>
      </BottomSheet>
    </div>
  );
}
