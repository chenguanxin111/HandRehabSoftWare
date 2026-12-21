import { adoptPlan, syncAllForCurrentUser } from "../storage/cloudSync";
import { readMemory, updateMemory, syncMemory, preferenceFromText, memoryLabel, fingerFromText } from "../storage/coachMemory";
import { actionContext, canActivate, invalidateCards } from "../offlineAgent/cardActions";
import { LearningPrivacy } from "./CarePage";
import { CoachMemoryPanel } from "../components/CoachMemoryPanel";
import { captureLogin } from "../storage/authStore";
import { navigate } from "../app/routes";
import { isAndroidHostAvailable } from "../adapters/androidBridge";
import { loadAllFingerCalibrations } from "../training/baselineStore";
import { IntelligentUiRenderer } from "../components/intelligentUi/IntelligentUiRenderer";
import {
  collectRecentVisualIds,
  resolveMessageUiBlocks,
} from "../components/intelligentUi/uiBlockAdapter";
import "../styles/coach-cards.css";
import "../styles/intelligent-ui.css";
import { careQuestion } from "../training/triage";
/**
 * P05a AI 康复管家（手指康复主题 + 适老化交互 + 左侧滑会话侧边栏 + 三层上下文记忆）：
 * 1. 顶栏小机器人图标作为「会话侧边栏」统一入口（零多余按钮）：支持开启新对话、切换/删除历史会话、直达云端设置；
 * 2. 上部居中大尺寸左/右手解剖模型（点手指直接问）+ 下方靠左三栏黑色大字快捷卡；
 * 3. 本地持久化会话仓库（chatStore）：切 Tab / 切左右手 / 重启 App 均自动恢复上次对话；
 * 4. 三层上下文记忆：10 条短期窗口 + 超长对话滚动摘要 + 近期评估趋势/当前采纳方案动态注入。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  BarChart3,
  Bot,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  CloudOff,
  Flame,
  Gamepad2,
  Hand,
  HeartHandshake,
  History,
  Keyboard,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

import {
  checkBackendHealth,
  isOfflineOnlySession,
  DEFAULT_SERVER_URL,
  deleteCloudThread,
  loadServerUrl,
  requestCloudChat,
  requestCloudChatStream,
  saveServerUrl,
  type BackendHealthStatus,
  USB_DEBUG_SERVER_URL,
} from "../adapters/backendClient";
import {
  cancelVoiceInput,
  createStreamingSpeaker,
  finishVoiceInput,
  isTtsAvailable,
  setCloudTtsAvailable,
  speakText,
  startVoiceInput,
  stopSpeaking,
  type StreamingSpeaker,
} from "../adapters/voiceBridge";
import {
  buildFingerTiles,
  FormattedSpeechText,
  InteractiveHandModel,
  type FingerTileItem,
} from "../components/AssistantWidgets";
import { BottomSheet } from "../components/BottomSheet";
import { VoiceWaveStage } from "../components/VoiceWaveStage";
import {
  buildOfflineReply,
  createInitialAssistantMessages,
  generateOfflinePrescription,
  type AssistantMessage,
  type CareGuideCard,
} from "../offlineAgent/ruleAssistant";
import type { AuthUserProfile } from "../storage/authStore";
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
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import { buildAssistantWelcomeGreeting } from "../training/personalizedGreeting";
import type { RehabPrescription, TrainingHand } from "../types/protocol";

const VOICE_QUICK_PHRASES = [
  "今天只有三分钟，帮我安排训练方案",
  "我今天感觉有点累，帮我把训练调轻柔一点",
  "哪根手指最需要重点练？教我动作要领",
  "训练时手腕老是跟着晃怎么办？",
  "用大白话给我讲讲上次评估结果",
  "我练完手有点发酸发紧，正常吗？",
] as const;

/** 语音输入阶段：开启麦克风 → 说话中 → 云端识别中。 */
type VoiceInputPhase = "idle" | "opening" | "recording" | "transcribing";

/** 按住超过该时长进入“按住说话”，否则按短按（点一下开始/再点一下结束）处理。 */
const LONG_PRESS_MS = 320;
/** 按住说话时，手指上滑超过该距离进入“取消区”。 */
const CANCEL_SLIDE_PX = 72;

const DIFFICULTY_TIERS: readonly {
  level: 1 | 2 | 3;
  title: string;
  desc: string;
}[] = [
  {
    level: 1,
    title: "轻柔舒缓档",
    desc: "适合晨僵、刚开始练习或今天感觉偏累时",
  },
  {
    level: 2,
    title: "常规稳步档",
    desc: "适合日常稳定锻炼，五指开合搭配趣味游戏",
  },
  {
    level: 3,
    title: "进阶强化档",
    desc: "适合基础活动度良好、想提升灵活度与速度时",
  },
];

export function AssistantPage({
  hand, reviewOnOpen = false,
  currentUser,
  onLogout,
  onSelectHand,
  onOpenPlanDetail,
  onStartAssessment,
}: {
  reviewOnOpen?: boolean;
  hand: TrainingHand;
  currentUser?: AuthUserProfile;
  onLogout?: () => void;
  onSelectHand: (next: TrainingHand) => void;
  onOpenPlanDetail: (draft?: RehabPrescription) => void;
  onStartAssessment?: () => void;
}) {
  const allRecords = useMemo(() => loadSessionRecords(), []);
  const handRecords = useMemo(
    () => allRecords.filter((r) => r.handedness === hand),
    [allRecords, hand]
  );
  const latestRecord = handRecords[0] ?? null;
  const latestAssessment = handRecords.find(r => r.mode !== "twin_single_finger" && r.mode !== "game_orchard")?.assessment ?? null;
  const recentScores = useMemo(
    () => handRecords.filter(r => r.mode !== "twin_single_finger" && r.mode !== "game_orchard").slice(0, 6).map((r) => r.assessment.overall),
    [handRecords]
  );
  const baseline = useMemo(() => loadBaseline(hand), [hand]);
  const welcomeGreeting = useMemo(
    () => buildAssistantWelcomeGreeting({ hand, baseline, records: allRecords }),
    [hand, baseline, allRecords]
  );

  const [, refreshPreferences] = useState(0);
  const [expandedCiteMsgId, setExpandedCiteMsgId] = useState<string | null>(null);
  const memory = readMemory(hand);
  const availableMinutes = memory.enabled ? memory.minutes ?? null : null;
  const login = useMemo(() => captureLogin(), []);
  useEffect(() => {
    const refresh = () => refreshPreferences(v => v + 1);
    const sync = () => { void syncMemory(hand); };
    window.addEventListener("coach-memory", refresh);
    window.addEventListener("online", sync);
    window.addEventListener("handrehab-plan-change", refresh);
    sync();
    return () => {
      window.removeEventListener("coach-memory", refresh);
      window.removeEventListener("online", sync);
      window.removeEventListener("handrehab-plan-change", refresh);
    };
  }, [hand]);
  const adopted = loadAdoptedPrescription(hand);
  const currentPlan = useMemo(
    () =>
      loadAdoptedPrescription(hand) ??
      generateOfflinePrescription({ hand, latestAssessment, baseline, availableMinutes }),
    [hand, latestAssessment, baseline, availableMinutes]
  );

  const activePlanSummaryText = adopted
    ? adopted.planSummary.title + "，屈曲目标 " + Math.round(adopted.targetFlexionDeg) + "°，预计 " + adopted.planSummary.durationMin + " 分钟"
    : "当前手别尚未采纳训练方案";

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

  const [composerMode, setComposerMode] = useState<"voice" | "text">("text");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [autoSpeakEnabled, setAutoSpeakEnabled] = useState(true);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const visibleThread = useRef(activeThreadId);
  visibleThread.current = activeThreadId;
  const streamSpeakerRef = useRef<StreamingSpeaker | null>(null);
  const revealCleanupRef = useRef<(() => void) | null>(null);

  // 语音输入状态与实时音量（驱动声波动画）
  const [voicePhase, setVoicePhase] = useState<VoiceInputPhase>("idle");
  const [holdMode, setHoldMode] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [voiceToast, setVoiceToast] = useState<string | null>(null);
  const [voicePhraseSheetOpen, setVoicePhraseSheetOpen] = useState(false);
  // 约 10Hz 的音量回调只写入 ref，由声纹组件逐帧读取，避免整页高频重渲染
  const voiceLevelRef = useRef(0);
  const holdActiveRef = useRef(false);
  const cancelArmedRef = useRef(false);
  const pointerStartYRef = useRef(0);
  const ignoreClickRef = useRef(false);
  const pressTimerRef = useRef<number | null>(null);
  const listening = voicePhase === "opening" || voicePhase === "recording";

  // 弹窗：手部状态概览 & 难度快捷调节 & 云端连接设置
  const [handSheetOpen, setHandSheetOpen] = useState(false);
  const [difficultySheetOpen, setDifficultySheetOpen] = useState(false);
  const [feelSheetOpen, setFeelSheetOpen] = useState(false);
  const [fingerSheet, setFingerSheet] = useState<FingerTileItem | null>(null);
  const [feelToast, setFeelToast] = useState<string | null>(null);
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
      if (!login() || visibleThread.current !== targetThreadId || prevHandRef.current !== targetHand) return;
      setMessages(nextMessages);
      const { threads: refreshed } = saveThreadMessages(
        targetThreadId,
        targetHand,
        nextMessages
      );
      setThreads(refreshed);
    },
    [activeThreadId, hand, login]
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
      revealCleanupRef.current?.();
      revealCleanupRef.current = null;
      streamSpeakerRef.current?.cancel();
      streamSpeakerRef.current = null;
      stopSpeaking();
      cancelVoiceInput();
      if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    };
  }, []);

  // 首次进入静默探测后端健康，连上则后台同步未上传档案
  const probeBackend = useCallback(async (customUrl?: string) => {
    setCheckingHealth(true);
    const status = await checkBackendHealth(customUrl);
    setHealth(status);
    // 云端语音未配置或离线时，播报直接走系统 TTS，不再等待网络
    const cloudVoiceReady = status.reachable && (status.voiceConfigured ?? true);
    setCloudTtsAvailable(cloudVoiceReady);
    setCheckingHealth(false);
    if (status.reachable && !isOfflineOnlySession()) void syncAllForCurrentUser();
    return status;
  }, []);

  useEffect(() => {
    void probeBackend();
    const onOnline = () => {
      void probeBackend();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void probeBackend();
      }
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [probeBackend]);

  useEffect(() => {
    if (messages.length > 1 || busy || streamingText) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, busy, streamingText]);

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

  const planBlocked = memory.reason === "discomfort" || messages.some(m => m.safetyTriggered) ||
    (latestRecord?.assessment.userFeedback.fatigue ?? 0) >= 4;
  const handleAdoptInline = async (rx: RehabPrescription) => {
    if (planBlocked || (!latestAssessment && !baseline) || rx.handedness !== hand || busy) return;
    setBusy(true);
    const result = await adoptPlan(hand, rx);
    setBusy(false);
    if (result === "changed") return;
    if (result !== "pending" && result !== "synced") {
      setVoiceToast(result === "revoked" ? "该方案已撤回或被替代" : "方案未确认，请检查登录状态");
      return;
    }
    refreshPreferences(v => v + 1);
    setVoiceToast(result === "pending" ? "已保存到本机" : "方案已同步到首页");
  };

  // ---------- 发起问答（携带三层上下文记忆） ----------

  const appendAndQuery = async (
    userText: string,
    options?: {
      fatigue?: number;
      autoSpeak?: boolean;
      /** 由语音发起的提问：云端回复为 50~90 字口语化短答，适合直接播报。 */
      voiceMode?: boolean;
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

    const last = messages.at(-1);
    const nextView = last?.pendingView;
    const query = nextView && /^(左手|右手)?(食指|中指|无名指|小指)[。！]?$/.test(trimmed)
      ? "我想练" + trimmed + (nextView === "table_tennis" ? "掌控乒乓" : "单指跟练") : trimmed;
    const history = messages.filter(m => !m.preference && !m.card?.basis && !m.preferenceHandled &&
      !(m.role === "user" && preferenceFromText(m.text)));
    const historyTurns = extractRecentHistoryTurns(history);
    const rollingSummary = buildRollingSummary(history);
    const contextKey = actionContext(hand);
    const calibratedFingers = Object.keys(loadAllFingerCalibrations(hand)).map(Number);
    const local = buildOfflineReply(query,hand,currentPlan,latestAssessment,baseline,latestRecord?.assessment,planBlocked);
    const decorate = (value: AssistantMessage): AssistantMessage => {
      if (value.safetyTriggered) invalidateCards(hand);
      const candidate = memory.enabled ? preferenceFromText(query) : null;
      // 安全停练/身体不适场景下不弹「下次还记得吗？」记忆确认框，避免打扰与违和感
      const pref =
        candidate && !value.safetyTriggered && candidate.reason !== "discomfort"
          ? candidate
          : undefined;
      const pendingView = value.card?.kind === "knowledge" && !fingerFromText(query) && !/拇指|手套/.test(query)
        && /单指|跟练|乒乓|打球|练什么/.test(query)
        ? (/乒乓|打球/.test(query) || memory.view === "table_tennis" ? "table_tennis" : "guided") : undefined;
      const recentVisualIds = collectRecentVisualIds(
        messages.filter((m) => m.role === "assistant"),
        2
      );
      const resolvedUiBlocks = resolveMessageUiBlocks({
        userText: query,
        incomingBlocks: value.uiBlocks,
        safetyTriggered: value.safetyTriggered,
        hand,
        latestAssessment: latestRecord?.assessment,
        recentVisualIds,
      });
      return {
        ...value,
        uiBlocks: resolvedUiBlocks,
        preference: pref,
        pendingView,
        contextKey,
        card: value.card ? {
          ...value.card, hand: value.card.hand ?? hand,
          expiresAt: value.card.expiresAt ?? (value.card.kind === "calibration" ? Date.now()+1800000 : null),
        } : undefined,
      };
    };
    const withUser = [...messages, userMsg];

    commitMessages(withUser, tid, currentHand);
    setInput("");
    setBusy(true);
    setStreamingText("");

    const shouldAutoSpeak = (options?.autoSpeak ?? autoSpeakEnabled) && ttsSupported;
    let replyMsg: AssistantMessage | null = null;
    const replyId = `cloud_${Date.now()}`;
    let usedStreamSpeaker = false;

    if (isOfflineOnlySession() || (memory.dirty && !isOfflineOnlySession()) || (planBlocked && local.card?.kind !== "review")) {
      replyMsg = local;
    }
    if (!replyMsg && !isOfflineOnlySession()) {
      let fullStreamed = "";
      let revealStarted = !shouldAutoSpeak;
      let revealedLen = 0;
      let streamDone = false;
      let finalized = false;
      let revealTimer: number | null = null;
      let releaseGuardTimer: number | null = null;
      let pendingFinalizeMsg: AssistantMessage | null = null;

      const clearSyncTimers = () => {
        if (revealTimer !== null) {
          window.clearInterval(revealTimer);
          revealTimer = null;
        }
        if (releaseGuardTimer !== null) {
          window.clearTimeout(releaseGuardTimer);
          releaseGuardTimer = null;
        }
      };

      const finishVisual = () => {
        if (finalized) return;
        finalized = true;
        clearSyncTimers();
        revealCleanupRef.current = null;
        setBusy(false);
        setStreamingText("");
        if (pendingFinalizeMsg) {
          commitMessages([...withUser, pendingFinalizeMsg], tid, currentHand);
        }
      };

      const startSyncedTypewriter = () => {
        if (revealStarted) return;
        revealStarted = true;
        if (releaseGuardTimer !== null) {
          window.clearTimeout(releaseGuardTimer);
          releaseGuardTimer = null;
        }
        // 首段语音开播瞬间立刻吐出前几个字，再按 ~7.5 字/秒（略领先语速）平滑同步展开
        revealedLen = Math.min(fullStreamed.length, 4);
        if (revealedLen > 0) {
          setStreamingText(fullStreamed.slice(0, revealedLen));
        }
        revealTimer = window.setInterval(() => {
          if (revealedLen < fullStreamed.length) {
            revealedLen = Math.min(fullStreamed.length, revealedLen + 1);
            setStreamingText(fullStreamed.slice(0, revealedLen));
          } else if (streamDone && pendingFinalizeMsg) {
            finishVisual();
          }
        }, 135);
      };

      revealCleanupRef.current = () => {
        clearSyncTimers();
        if (pendingFinalizeMsg && !finalized) {
          finishVisual();
        }
      };

      const speaker = shouldAutoSpeak
        ? createStreamingSpeaker({
            onAudioStart: () => {
              setSpeakingId(replyId);
              startSyncedTypewriter();
            },
            onAllDone: () => {
              setSpeakingId((cur) => (cur === replyId ? null : cur));
              // 语音播完时若文字还有余尾，立刻完整落定气泡
              if (streamDone && pendingFinalizeMsg && !finalized) {
                finishVisual();
              }
            },
          })
        : null;
      streamSpeakerRef.current = speaker;

      let cloud = await requestCloudChatStream(
        {
          handedness: currentHand,
          threadId: tid,
          message: query,
          calibratedFingers, memoryRevision: memory.enabled ? memory.revision : 0,
          history: historyTurns,
          rollingSummary: rollingSummary || null,
          activePlanSummary: activePlanSummaryText,
          availableMinutes,
          recentScores,
          latestAssessment: latestRecord?.assessment,
          fatigue: options?.fatigue ?? latestRecord?.assessment.userFeedback.fatigue ?? 0,
          voiceMode: options?.voiceMode,
        },
        {
          onDelta: (delta) => {
            if (!login() || visibleThread.current !== tid || prevHandRef.current !== currentHand) return;
            fullStreamed += delta;
            if (!shouldAutoSpeak) {
              setStreamingText(fullStreamed);
            } else if (speaker) {
              if (!usedStreamSpeaker) {
                usedStreamSpeaker = true;
                // 兜底：若第一段 TTS 超过 4 秒仍未开播，自动放行文字不让界面干等
                releaseGuardTimer = window.setTimeout(startSyncedTypewriter, 4000);
              }
              speaker.pushDelta(delta);
            }
          },
        }
      );

      if (!login() || visibleThread.current !== tid || prevHandRef.current !== currentHand) {
        clearSyncTimers(); speaker?.cancel(); setBusy(false); return;
      }
      if (cloud && speaker && usedStreamSpeaker) {
        speaker.finish();
      } else if (!cloud) {
        speaker?.cancel();
        clearSyncTimers();
        usedStreamSpeaker = false;
        cloud = await requestCloudChat({
          handedness: currentHand,
          threadId: tid,
          message: query,
          calibratedFingers, memoryRevision: memory.enabled ? memory.revision : 0,
          history: historyTurns,
          rollingSummary: rollingSummary || null,
          activePlanSummary: activePlanSummaryText,
          availableMinutes,
          recentScores,
          latestAssessment: latestRecord?.assessment,
          fatigue: options?.fatigue ?? latestRecord?.assessment.userFeedback.fatigue ?? 0,
          voiceMode: options?.voiceMode,
        });
      }

      if (cloud) {
        setHealth((prev) =>
          prev.reachable && (cloud!.generatedBy !== "llm_rag" || prev.llmConfigured)
            ? prev
            : {
                ...prev,
                reachable: true,
                llmConfigured: prev.llmConfigured || cloud!.generatedBy === "llm_rag",
                llmModel: cloud!.model ?? prev.llmModel,
              }
        );
        let guideCard: CareGuideCard | undefined;
        if (cloud.guideCard) {
          guideCard = {
            title: cloud.guideCard.title,
            subtitle: cloud.guideCard.subtitle,
            steps: cloud.guideCard.bullets,
          };
        }
        replyMsg = {
          id: replyId,
          role: "assistant",
          sourceLabel:
            cloud.generatedBy === "llm_rag"
              ? `云端智能体 · ${cloud.model ?? health.llmModel}`
              : "云端规则引擎",
          text: cloud.reply,
          card: cloud.card,
          planCard: cloud.prescriptionCard ?? undefined,
          guideCard,
          uiBlocks: cloud.uiBlocks && cloud.uiBlocks.length > 0 ? cloud.uiBlocks : undefined,
          citations: cloud.citations,
          safetyTriggered: cloud.safetyTriggered,
        };
        fullStreamed = cloud.reply;
        streamDone = true;
        pendingFinalizeMsg = shouldAutoSpeak && usedStreamSpeaker ? decorate(replyMsg) : null;

        if (shouldAutoSpeak && usedStreamSpeaker) {
          // 若文字已等语音同步展开完毕则立即落定，否则交由同步打字机/语音结束自动落定
          if (revealStarted && revealedLen >= fullStreamed.length) {
            finishVisual();
          }
          streamSpeakerRef.current = null;
          return;
        }
      }
      clearSyncTimers();
      revealCleanupRef.current = null;
      streamSpeakerRef.current = null;
    }

    if (!login() || visibleThread.current !== tid || prevHandRef.current !== currentHand) {
      setBusy(false); return;
    }
    replyMsg = decorate(replyMsg ?? local);
    setBusy(false);
    setStreamingText("");
    commitMessages([...withUser, replyMsg], tid, currentHand);

    if (shouldAutoSpeak && !usedStreamSpeaker) {
      setSpeakingId(replyMsg.id);
      speakText(replyMsg.text, () => {
        setSpeakingId((cur) => (cur === replyMsg!.id ? null : cur));
      });
    }
  };

  // 点击手部模型上的某一根手指 → 打开"专属小训练"弹层
  const handleSelectFinger = (finger: FingerTileItem) => {
    setHandSheetOpen(false);
    setFingerSheet(finger);
  };

  const askFingerViaAi = (finger: FingerTileItem) => {
    setFingerSheet(null);
    const handZh = handLabelZh(hand);
    void appendAndQuery(`我想练${handZh}${finger.name}，有哪些可用的单指练习？`);
  };

  // 本次训练感受 → 联动训练强度
  const handleFeelOption = (level: "none" | "mild" | "pain") => {
    setFeelSheetOpen(false);
    const flash = (t: string) => {
      setFeelToast(t);
      window.setTimeout(() => setFeelToast(null), 2200);
    };
    if (level === "none") {
      flash("当前方案保持不变");
    } else if (level === "mild") {
      flash("先查看轻柔档建议，确认后生效");
      void handleChooseDifficulty(1);
    } else {
      flash("已停止加量，先休息，避免硬撑");
      void appendAndQuery(
        "我训练时感到疼痛，请立刻告诉我该怎么做，并把方案降到最轻柔、最安全",
        { fatigue: 5, autoSpeak: true }
      );
    }
  };

  const handleChooseDifficulty = async (level: 1 | 2 | 3) => {
    setDifficultySheetOpen(false);
    if (!latestAssessment && !baseline) {
      void appendAndQuery("请帮我调整训练方案");
      return;
    }
    if (messages.some(m => m.safetyTriggered) || (latestAssessment?.userFeedback.fatigue ?? 0) >= 4) {
      setVoiceToast("刚才提到不适，本轮先不调档");
      return;
    }
    const tierLabel = level === 1 ? "轻柔" : level === 2 ? "常规" : "进阶";
    await appendAndQuery(`把${handLabelZh(hand)}训练方案调整为${tierLabel}档`);
  };

  const handleExplainReport = () => {
    void appendAndQuery(`请帮我解读最近一次${handLabelZh(hand)}训练报告`);
  };

  const updateMessage = (msg: AssistantMessage, patch: Partial<AssistantMessage>) =>
    commitMessages(messages.map(m => m.id === msg.id ? {...m, ...patch} : m));

  const activate = (msg: AssistantMessage, action: "start" | "detail" | "adopt") => {
    if (busy || !login() || !canActivate(msg, hand, planBlocked)) {
      setVoiceToast("当前状态已变化，请重新询问后确认");
      return;
    }
    if (msg.planCard) {
      if (action === "adopt") void handleAdoptInline(msg.planCard);
      if (action === "detail") onOpenPlanDetail(msg.planCard);
      return;
    }
    if (!isAndroidHostAvailable()) {
      setVoiceToast("需要在手机端使用摄像头，桌面仿真不能建立个人记录");
      return;
    }
    if (msg.card?.view === "table_tennis") return navigate("/table-tennis?hand="+hand);
    if (!msg.card?.finger) return onStartAssessment?.();
    navigate("/twin?mode=single_finger&entry=train&hand=" + hand + "&finger=" + msg.card.finger);
  };

  // Open the report for the same hand without uploading a new message or
  // asking the patient to type the question again.
  const openedReport = useRef(false);
  useEffect(() => {
    if (!reviewOnOpen || openedReport.current || !latestRecord) return;
    openedReport.current = true;
    const report = buildOfflineReply("查看报告", hand, currentPlan, latestAssessment, baseline, latestRecord.assessment);
    if (report.safetyTriggered) invalidateCards(hand);
    commitMessages([...messages, report]);
    navigate("/assistant", {replace:true});
  }, [reviewOnOpen, latestRecord, hand, currentPlan, latestAssessment, baseline, commitMessages, messages]);

  const resetVoiceInput = () => {
    setVoicePhase("idle");
    setHoldMode(false);
    setCancelArmed(false);
    cancelArmedRef.current = false;
  };

  const beginVoiceInput = (hold: boolean) => {
    const started = startVoiceInput(
      {
        onStart: () => setVoicePhase("recording"),
        onLevel: (rms) => {
          voiceLevelRef.current = Math.min(1, rms * 5);
        },
        onTranscribing: () => setVoicePhase("transcribing"),
        onResult: (finalText) => {
          resetVoiceInput();
          void appendAndQuery(finalText, { autoSpeak: true, voiceMode: true });
        },
        onError: (reason) => {
          resetVoiceInput();
          setVoiceToast(reason);
          setVoicePhraseSheetOpen(true);
        },
        onNoSpeech: () => {
          resetVoiceInput();
          setVoiceToast("没有识别到您说的话哦");
        },
        onEnd: resetVoiceInput,
      },
      { hold }
    );

    if (!started) {
      setVoicePhraseSheetOpen(true);
      return;
    }
    setVoicePhase("opening");
  };

  const clearPressTimer = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  // 长按进入“按住说话”：松手发送，上滑进入取消区；短按则是“点一下开始、再点一下结束”
  const handleVoicePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (busy || voicePhase !== "idle") return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 个别宿主不支持指针捕获：松手事件仍落在按钮上
    }
    pointerStartYRef.current = event.clientY;
    holdActiveRef.current = false;
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      holdActiveRef.current = true;
      setHoldMode(true);
      beginVoiceInput(true);
    }, LONG_PRESS_MS);
  };

  // 按住期间手指上滑超过阈值进入“取消区”（变红），移回则恢复
  const handleVoicePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!holdActiveRef.current || voicePhase !== "recording") return;
    const armed = pointerStartYRef.current - event.clientY > CANCEL_SLIDE_PX;
    if (armed !== cancelArmedRef.current) {
      cancelArmedRef.current = armed;
      setCancelArmed(armed);
    }
  };

  const handleVoicePointerUp = () => {
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      ignoreClickRef.current = true;
      if (voicePhase === "recording") {
        if (cancelArmedRef.current) {
          cancelVoiceInput();
          resetVoiceInput();
        } else {
          finishVoiceInput();
        }
      } else {
        // 还在等权限弹窗时松手：转为点按模式继续
        setHoldMode(false);
      }
      return;
    }
    clearPressTimer();
  };

  const handleVoiceButtonClick = () => {
    if (ignoreClickRef.current) {
      ignoreClickRef.current = false;
      return;
    }
    if (voicePhase === "recording") {
      finishVoiceInput();
      return;
    }
    if (voicePhase === "opening") {
      cancelVoiceInput();
      resetVoiceInput();
      return;
    }
    if (voicePhase === "transcribing") return;
    beginVoiceInput(false);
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
    const res = await syncAllForCurrentUser();
    setSyncingArchive(false);
    setSyncFeedback(res.reachable ? `已上传 ${res.uploadedCount} 条，下载 ${res.pulledCount} 条` : "当前仅保存到本机");
  };

  const cloudOnline = !isOfflineOnlySession() && health.reachable && health.llmConfigured;
  const userTurnCount = messages.filter((m) => m.role === "user").length;
  const hasSavedMemory = memory.enabled && Boolean(memoryLabel(memory));

  return (
    <div className="p5a">
      {/* 极简顶栏（参考蚂蚁阿福）：标题 + 左右手切换 | 右侧白色胶囊工具组 */}
      <header className="p5a-header">
        <div className="p5a-header-top">
          <div className="p5a-title-row">
            <h1>AI 康复管家</h1>
            <div className="p5a-hand-switch" role="tablist" aria-label="切换左手右手">
              <button
                type="button"
                disabled={busy}
                role="tab"
                aria-selected={hand === "left"}
                className={hand === "left" ? "is-active" : ""}
                onClick={() => onSelectHand("left")}
              >
                左手
              </button>
              <button
                type="button"
                disabled={busy}
                role="tab"
                aria-selected={hand === "right"}
                className={hand === "right" ? "is-active" : ""}
                onClick={() => onSelectHand("right")}
              >
                右手
              </button>
            </div>
          </div>

          <div className="p5a-toolbar-pill" role="toolbar" aria-label="对话工具">
            <button
              type="button"
              className="p5a-toolbar-btn"
              disabled={busy}
              aria-label="开启新对话"
              onClick={handleStartNewThread}
            >
              <Plus size={18} />
            </button>
            <button
              type="button"
              className="p5a-toolbar-btn"
              disabled={busy}
              aria-label="打开会话记录与云端设置"
              onClick={() => {
                setConfirmDeleteId(null);
                setConfirmClearAll(false);
                setDrawerOpen(true);
              }}
            >
              <History size={17} />
              {!cloudOnline && <i className="p5a-toolbar-dot" aria-hidden="true" />}
            </button>
            {ttsSupported && (
              <button
                type="button"
                className={`p5a-toolbar-btn ${autoSpeakEnabled ? "is-on" : ""}`}
                aria-label={autoSpeakEnabled ? "关闭自动播报" : "开启自动播报"}
                onClick={() => {
                  const next = !autoSpeakEnabled;
                  setAutoSpeakEnabled(next);
                  if (!next) {
                    streamSpeakerRef.current?.cancel();
                    revealCleanupRef.current?.();
                    stopSpeaking();
                    setSpeakingId(null);
                  }
                }}
              >
                {autoSpeakEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* 主滚动区：空会话展示一张清爽欢迎卡，开始对话后只保留自然气泡流 */}
      <div className="p5a-stream">
        {userTurnCount === 0 && (
          <section className="p5a-hero-card" aria-label="手部康复小助手">
            <div className="p5a-hero-kicker">
              <Sparkles size={14} />
              <span>{welcomeGreeting.badge}</span>
            </div>
            <div className="p5a-hero-inner">
              <h2>{welcomeGreeting.headline}</h2>
              <p>{welcomeGreeting.message}</p>
              <div className="p5a-hero-prompts">
                {welcomeGreeting.quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={busy}
                    onClick={() => void appendAndQuery(prompt)}
                  >
                    <span>{prompt}</span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* 对话与可操作卡片流 */}
        {messages.map((msg) => {
          const isSpeaking = speakingId === msg.id;
          const isAdopted = !!msg.planCard && adopted?.prescriptionId === msg.planCard.prescriptionId;
          const actionable = !!msg.card && ["task", "calibration"].includes(msg.card.kind);
          const active = actionable && !isAdopted && canActivate(msg, hand, planBlocked);
          const card = msg.card;
          const hasMetricSpotlight = Boolean(
            msg.uiBlocks?.some((b) => b.type === "metric_spotlight")
          );
          const showCardHeader =
            !!card &&
            ["safety", "task", "calibration", "review"].includes(card.kind) &&
            !(hasMetricSpotlight && card.kind === "review");
          const citeOpen = expandedCiteMsgId === msg.id;
          const showFootSpeak = ttsSupported && msg.role === "assistant";
          return (
            <div
              key={msg.id}
              className={`p5a-msg ${msg.role === "user" ? "is-user" : "is-bot"}`}
            >
              {msg.role === "assistant" ? (
                <div
                  className={`p5a-bubble ${msg.safetyTriggered ? "is-safety" : ""}`}
                >
                  {msg.safetyTriggered && (
                    <div className="p5a-safety-banner">
                      <ShieldAlert size={16} />
                      <span>疼痛、麻木或抽筋时请立刻停止并休息</span>
                    </div>
                  )}

                  {showCardHeader && card && (
                    <div className={`coach-title is-${card.kind}`}>
                      <span>{{safety:"安全", calibration:"校准", task:"练习", knowledge:"知识", review:"复盘"}[card.kind]}</span>
                      <strong>{card.title}</strong>
                    </div>
                  )}
                  {showCardHeader && card?.basis && <small className="coach-basis">{card.basis}</small>}
                  <FormattedSpeechText text={msg.text} />
                  {!hasMetricSpotlight && msg.card?.kind === "review" && !!msg.card.evidence.length &&
                    <small className="coach-basis">依据为最近一次同侧训练记录</small>}

                  {showFootSpeak && (
                    <div className="p5a-bubble-foot">
                      <button
                        type="button"
                        className={`p5a-speak-chip ${isSpeaking ? "is-speaking" : ""}`}
                        onClick={() => handleToggleSpeak(msg)}
                        aria-label={isSpeaking ? "停止朗读" : "朗读这条建议"}
                      >
                        {isSpeaking ? <VolumeX size={13} /> : <Volume2 size={13} />}
                        <span>{isSpeaking ? "停止" : "朗读"}</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p5a-bubble">{msg.text}</div>
              )}

              {msg.role === "assistant" && msg.uiBlocks && msg.uiBlocks.length > 0 && (
                <IntelligentUiRenderer
                  blocks={msg.uiBlocks}
                  busy={busy}
                  checkinAnswered={msg.checkinAnswered}
                  fallbackHand={hand}
                  fallbackFingerStatus={latestRecord?.assessment?.fingerStatus ?? null}
                  onQuickReply={(sendText) => {
                    updateMessage(msg, { checkinAnswered: true });
                    void appendAndQuery(sendText);
                  }}
                  onCta={(cta, finger) => {
                    if (cta === "archive") {
                      navigate("/archive");
                    } else if (cta === "calibrate") {
                      onStartAssessment?.();
                    } else if (cta === "single_finger" && finger) {
                      navigate(`/twin?mode=single_finger&entry=train&hand=${hand}&finger=${finger}`);
                    }
                  }}
                />
              )}

              {!hasMetricSpotlight && card?.kind === "review" && card.actions.includes("archive") &&
                <button type="button" className="coach-link" onClick={() => navigate("/archive")}>查看训练档案</button>}
              {card?.kind === "knowledge" && card.actions.includes("change_hand") &&
                <button type="button" className="coach-link" disabled={busy} onClick={() => onSelectHand(hand === "left" ? "right" : "left")}>切换手别</button>}
              {active && !msg.planCard && <div className="coach-actions">
                <button type="button" disabled={busy} onClick={() => activate(msg,"start")}>
                  {card?.kind === "calibration" ? card.finger ? "打开单指校准跟练" : "去校准"
                    : card?.view === "table_tennis" ? "选择难度与落点" : "开始单指跟练"}</button>
              </div>}
              {actionable && !active && <small className="coach-basis">{msg.dismissed ? "已跳过本次建议" : isAdopted ? "已采纳到首页" :
                planBlocked ? "已暂停训练操作" : "记录或偏好有变化，请重新询问"}</small>}
              {msg.planCard && active && (
                <div className="p5a-embed-plan">
                  <div className="p5a-embed-head">
                    <span className="p5a-embed-badge">
                      <Calendar size={14} />
                      {handLabelZh(msg.planCard.handedness ?? hand)}个性化康复方案
                    </span>
                    <button
                      type="button"
                      className="p5a-embed-detail-link"
                      disabled={busy} onClick={() => activate(msg,"detail")}
                    >
                      详情
                      <ChevronRight size={16} />
                    </button>
                  </div>
                  <strong>{msg.planCard.planSummary.title}</strong>
                  <div className="p5a-embed-tags">
                    <span>目标 ≥ {Math.round(msg.planCard.targetFlexionDeg)}°</span>
                    <span>预计 {msg.planCard.planSummary.durationMin} 分钟</span>
                    <span>{msg.planCard.planSummary.intensityLabel}档</span>
                  </div>
                  <div className="p5a-embed-actions">
                    <button
                      type="button"
                      className="p5a-embed-btn is-secondary"
                      disabled={busy} onClick={() => activate(msg,"detail")}
                    >
                      调细节
                    </button>
                    <button
                      type="button"
                      className={`p5a-embed-btn is-primary ${isAdopted ? "is-done" : ""}`}
                      disabled={busy} onClick={() => activate(msg,"adopt")}
                    >
                      <Check size={16} />
                      {isAdopted ? "已同步到首页" : "一键采纳"}
                    </button>
                  </div>
                </div>
              )}

              {msg.guideCard && !msg.safetyTriggered && !careQuestion(msg.guideCard.title) && (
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
                </div>
              )}

              {active && <button className="coach-link" type="button" disabled={busy}
                onClick={()=>updateMessage(msg,{dismissed:true})}>这次先不选</button>}
              {msg.preference &&
                !msg.safetyTriggered &&
                msg.preference.reason !== "discomfort" &&
                !msg.preferenceHandled &&
                memory.enabled &&
                msg === messages.at(-1) &&
                <div className="coach-save">
                  <strong>下次还记得吗？</strong>
                  <span>{memoryLabel(msg.preference)}</span>
                  <small>只保存上面的选项，随时可以清除。</small>
                  <div className="coach-actions">
                    <button type="button" disabled={busy} onClick={()=>{
                      updateMemory(hand,msg.preference!);
                      updateMessage(msg,{preferenceHandled:true,preference:undefined,
                        contextKey:active ? actionContext(hand) : msg.contextKey});
                    }}>记住这次反馈</button>
                    <button type="button" disabled={busy} onClick={()=>updateMessage(msg,{preferenceHandled:true,preference:undefined})}>不用记</button>
                  </div>
                </div>}

              {msg.citations && msg.citations.length > 0 && (
                <div className="p5a-ref-box">
                  <button
                    type="button"
                    className="p5a-ref-toggle"
                    aria-expanded={citeOpen}
                    onClick={() =>
                      setExpandedCiteMsgId((prev) => (prev === msg.id ? null : msg.id))
                    }
                  >
                    <span>参考 {msg.citations.length} 篇康复资料</span>
                    {citeOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>
                  {citeOpen && (
                    <ol className="p5a-ref-list">
                      {msg.citations.map((c) => (
                        <li key={c.docId}>
                          <strong>{c.title}</strong>
                          <p>{c.snippet}</p>
                          {c.source && <small>{c.source}</small>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {busy && streamingText ? (
          <div className="p5a-msg is-bot">
            <div className="p5a-bubble">
              <FormattedSpeechText text={`${streamingText} ▍`} />
              {speakingId && (
                <div className="p5a-bubble-foot">
                  <button
                    type="button"
                    className="p5a-speak-chip is-speaking"
                    onClick={() => {
                      streamSpeakerRef.current?.cancel();
                      stopSpeaking();
                      setSpeakingId(null);
                      revealCleanupRef.current?.();
                    }}
                  >
                    <VolumeX size={13} />
                    <span>停止</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          busy && (
            <div className="p5a-msg is-bot">
              <div className="p5a-bubble is-thinking">
                <Loader2 size={17} className="p5a-spin" />
                <span>正在整理回复…</span>
              </div>
            </div>
          )
        )}

        <div ref={bottomRef} />
      </div>

      {/* 语音提示条：只在出错或没有识别到说话时显示文字 */}
      {voiceToast && (
        <div className="p5a-voice-banner" role="status">
          {voiceToast}
        </div>
      )}

      {/* 录音舞台：底部光晕 + 横条声纹 + 一行提示，仅在录音与识别期间出现 */}
      {voicePhase !== "idle" && (
        <VoiceWaveStage
          mode={
            cancelArmed
              ? "cancel"
              : voicePhase === "transcribing"
                ? "processing"
                : voicePhase === "opening"
                  ? "opening"
                  : "listening"
          }
          hint={
            voicePhase === "opening"
              ? "正在开启麦克风…"
              : voicePhase === "transcribing"
                ? "正在识别…"
                : holdMode
                  ? cancelArmed
                    ? "松开取消"
                    : "松手发送，上滑取消"
                  : "说完自动结束，或点一下结束"
          }
          levelRef={voiceLevelRef}
        />
      )}

      {/* 底部横向快捷芯片栏（单行可横滑，参考蚂蚁阿福输入栏上方） */}
      <div className="p5a-chip-strip" role="region" aria-label="快捷功能">
        <button
          type="button"
          className="p5a-chip-btn"
          disabled={busy}
          onClick={() => setHandSheetOpen(true)}
        >
          <Hand size={15} className="is-blue" />
          <span>手部状态</span>
        </button>
        <button
          type="button"
          className="p5a-chip-btn"
          disabled={busy}
          onClick={handleExplainReport}
        >
          <BarChart3 size={15} className="is-emerald" />
          <span>报告解读</span>
        </button>
        <button
          type="button"
          className="p5a-chip-btn"
          disabled={busy}
          onClick={() => setDifficultySheetOpen(true)}
        >
          <SlidersHorizontal size={15} className="is-violet" />
          <span>方案与记忆</span>
          {hasSavedMemory && <i className="p5a-chip-dot" aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="p5a-chip-btn"
          disabled={busy}
          onClick={() => setFeelSheetOpen(true)}
        >
          <HeartHandshake size={15} className="is-rose" />
          <span>不适反馈</span>
        </button>
        <button
          type="button"
          className="p5a-chip-btn"
          disabled={busy || planBlocked}
          onClick={() => navigate("/games?hand=" + hand)}
        >
          <Gamepad2 size={15} className="is-amber" />
          <span>趣味游戏</span>
        </button>
      </div>

      {/* 底部悬浮圆角输入栏：默认打字问答（左语音切换，右发送/+常问） */}
      {composerMode === "voice" ? (
        <div className="p5a-composer is-voice-first">
          <button
            type="button"
            className="p5a-mode-toggle"
            aria-label="切换为打字输入"
            disabled={busy || voicePhase === "transcribing"}
            onClick={() => {
              cancelVoiceInput();
              resetVoiceInput();
              setComposerMode("text");
            }}
          >
            <Keyboard size={20} />
          </button>

          <button
            type="button"
            className={`p5a-voice-main ${cancelArmed ? "is-cancel" : listening ? "is-listening" : ""} ${voicePhase === "transcribing" ? "is-transcribing" : ""}`}
            disabled={busy || voicePhase === "transcribing"}
            onPointerDown={handleVoicePointerDown}
            onPointerMove={handleVoicePointerMove}
            onPointerUp={handleVoicePointerUp}
            onPointerCancel={handleVoicePointerUp}
            onContextMenu={(event) => event.preventDefault()}
            onClick={handleVoiceButtonClick}
          >
            {voicePhase === "transcribing" ? (
              <Loader2 size={18} className="p5a-spin" />
            ) : listening ? (
              <Square size={18} />
            ) : (
              <Mic size={20} />
            )}
            <span>
              {voicePhase === "opening"
                ? "正在开启麦克风…"
                : voicePhase === "recording"
                  ? holdMode
                    ? cancelArmed
                      ? "松开取消录音"
                      : "松开发送"
                    : "点一下结束"
                  : voicePhase === "transcribing"
                    ? "正在识别…"
                    : "点一下，或按住说话"}
            </span>
          </button>

          <button
            type="button"
            className="p5a-composer-circle"
            aria-label="查看常用问题"
            disabled={busy}
            onClick={() => setVoicePhraseSheetOpen(true)}
          >
            <Plus size={20} />
          </button>
        </div>
      ) : (
        <form
          className="p5a-composer is-pill"
          onSubmit={(e) => {
            e.preventDefault();
            void appendAndQuery(input);
          }}
        >
          <button
            type="button"
            className="p5a-composer-circle"
            aria-label="切换为语音说话"
            onClick={() => setComposerMode("voice")}
          >
            <Mic size={19} />
          </button>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="有手部康复问题尽管问我…"
            aria-label="输入康复问题"
            disabled={busy}
          />
          {input.trim() ? (
            <button
              type="submit"
              className="p5a-send is-pill"
              disabled={busy}
              aria-label="发送"
            >
              <Send size={17} />
            </button>
          ) : (
            <button
              type="button"
              className="p5a-composer-circle"
              aria-label="查看常用问题"
              disabled={busy}
              onClick={() => setVoicePhraseSheetOpen(true)}
            >
              <Plus size={20} />
            </button>
          )}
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

              {currentUser && onLogout && (
                <button
                  type="button"
                  className="p5a-drawer-clear"
                  onClick={() => {
                    setDrawerOpen(false);
                    onLogout();
                  }}
                >
                  <LogOut size={15} />
                  退出账号（{currentUser.username}）
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* 抽屉 0：五指状态概览（原固定占屏手模移入此处，点击手指可打开专属小训练） */}
      <BottomSheet
        open={handSheetOpen}
        title={`${handLabelZh(hand)} · 五指状态概览`}
        onClose={() => setHandSheetOpen(false)}
      >
        <InteractiveHandModel
          hand={hand}
          fingers={fingerTiles}
          disabled={busy}
          onSelectFinger={handleSelectFinger}
          onGoAssess={
            planBlocked || !onStartAssessment
              ? undefined
              : () => {
                  setHandSheetOpen(false);
                  onStartAssessment();
                }
          }
        />
      </BottomSheet>

      {/* 抽屉 1：适老化训练难度 3 档大按钮选择 */}
      <BottomSheet
        open={difficultySheetOpen}
        title="训练方案与个人记忆"
        onClose={() => setDifficultySheetOpen(false)}
      >
        <div className="p5a-tier-list">
          <CoachMemoryPanel memory={memory} hand={hand} />
          <LearningPrivacy />
          {DIFFICULTY_TIERS.map((tier) => (
            <button
              key={tier.level}
              type="button"
              className={`p5a-tier-card ${currentPlan.difficulty === tier.level ? "is-current" : ""}`}
              onClick={() => void handleChooseDifficulty(tier.level)}
            >
              <div className="p5a-tier-head">
                <strong>{tier.title}</strong>
                <span>{availableMinutes ? "预计不超过 " + availableMinutes + " 分钟" : "先预览"}</span>
              </div>
              <p>{tier.desc}</p>
            </button>
          ))}
        </div>
      </BottomSheet>

      {/* 抽屉 1.5：本次训练感受 → 联动训练强度 */}
      <BottomSheet
        open={feelSheetOpen}
        title="本次训练感受"
        onClose={() => setFeelSheetOpen(false)}
      >
        <p className="sheet-lead">选一个最接近的感受，我会帮你调整训练强度</p>
        <div className="p5a-feel-list">
          <button
            type="button"
            className="p5a-feel-btn is-none"
            onClick={() => handleFeelOption("none")}
          >
            <span className="p5a-feel-emoji">😊</span>
            <span>
              <strong>无明显不适</strong>
              <small>保持当前强度，继续保持</small>
            </span>
          </button>
          <button
            type="button"
            className="p5a-feel-btn is-mild"
            onClick={() => handleFeelOption("mild")}
          >
            <span className="p5a-feel-emoji">😮‍💨</span>
            <span>
              <strong>轻微酸胀</strong>
              <small>自动调低一档，更轻松</small>
            </span>
          </button>
          <button
            type="button"
            className="p5a-feel-btn is-pain"
            onClick={() => handleFeelOption("pain")}
          >
            <span className="p5a-feel-emoji">⚠️</span>
            <span>
              <strong>疼痛，立刻休息</strong>
              <small>停止加量，先休息、避免硬撑</small>
            </span>
          </button>
        </div>
      </BottomSheet>

      {/* 抽屉 1.6：手指专属小训练 */}
      <BottomSheet
        open={fingerSheet !== null}
        title={fingerSheet ? `${fingerSheet.name} · 专属小训练` : "专属小训练"}
        onClose={() => setFingerSheet(null)}
      >
        {fingerSheet && (
          <div className="p5a-finger-sheet">
            <p className="p5a-finger-meta">
              {fingerSheet.romDeg !== null
                ? `当前伸展约 ${Math.round(fingerSheet.romDeg)}°`
                : "还未评估"}
              {" · "}
              {fingerSheet.status === "red"
                ? "明显受限"
                : fingerSheet.status === "yellow"
                  ? "有待加强"
                  : fingerSheet.status === "green"
                    ? "状态良好"
                    : "待评估"}
            </p>
            <ol className="p5a-finger-steps">
              <li>轻柔打开：{fingerSheet.name}慢慢伸展到最大，停 2 秒，做 3 次。</li>
              <li>指根放松：用另一只手轻揉指根约 20 秒。</li>
              <li>
                {fingerSheet.index === 0
                  ? "对指轻触：拇指指尖依次轻触其余四指，做 3 次。"
                  : `对指轻触：${fingerSheet.name}指尖轻触拇指，做 3 次。`}
              </li>
            </ol>
            <p className="p5a-rom-safety">
              <span aria-hidden="true">⚠</span> 全程以不痛为准，出现刺痛立即停止。
            </p>
            <div className="sheet-actions">
              <button
                type="button"
                className="sheet-btn"
                onClick={() => setFingerSheet(null)}
              >
                知道了
              </button>
              <button
                type="button"
                className="sheet-btn is-primary"
                onClick={() => askFingerViaAi(fingerSheet)}
              >
                让 AI 定制这根手指
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {feelToast && <div className="p2-toast is-visible">{feelToast}</div>}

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
            {health.reachable && (
              <span>
                语音：
                {health.voiceConfigured
                  ? `云端拟人语音已接入（${health.voiceTtsVoice ?? ""}）`
                  : "服务器未配置语音 Key，使用系统语音"}
              </span>
            )}
          </div>

          <label className="p5a-cloud-field">
            <span>后端服务器地址</span>
            <input
              type="url"
              value={serverUrlInput}
              onChange={(e) => setServerUrlInput(e.target.value)}
              placeholder={DEFAULT_SERVER_URL}
            />
          </label>

          <div className="p5a-cloud-presets">
            <button
              type="button"
              onClick={() => setServerUrlInput(DEFAULT_SERVER_URL)}
            >
              默认云服务器 (134.175.40.66/handrehab)
            </button>
            <button
              type="button"
              onClick={() => setServerUrlInput(USB_DEBUG_SERVER_URL)}
            >
              USB 本地调试 (127.0.0.1:8000)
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
            说明：新安装默认直连云服务器，4G/5G 或任意 WiFi
            下开箱即连。插数据线联调时在电脑执行 <code>adb reverse tcp:8000 tcp:8000</code>{" "}
            并选择「USB 本地调试」即可免 WiFi 直连。
          </p>
        </div>
      </BottomSheet>
    </div>
  );
}
