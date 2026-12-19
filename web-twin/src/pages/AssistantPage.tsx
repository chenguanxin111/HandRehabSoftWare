import { choices, readMinutes, rememberMinutes } from "../storage/coachPreferences";
import { hasDiscomfort, careQuestion } from "../training/triage";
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
  ChevronRight,
  Cloud,
  CloudOff,
  Flame,
  HeartHandshake,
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
  requestCloudChatStream,
  requestCloudPrescription,
  saveServerUrl,
  syncLocalSessionsToCloud,
  type BackendHealthStatus,
  USB_DEBUG_SERVER_URL,
} from "../adapters/backendClient";
import {
  cancelVoiceInput,
  createStreamingSpeaker,
  finishVoiceInput,
  isTtsAvailable,
  playCoachClip,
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
  buildFingerSpecificOfflineReply,
  buildOfflineReply,
  buildReportExplainOfflineReply,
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
  markSessionsSynced,
  saveAdoptedPrescription,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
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
    desc: "适合日常稳定锻炼，五指开合搭配抓取苹果",
  },
  {
    level: 3,
    title: "进阶强化档",
    desc: "适合基础活动度良好、想提升灵活度与速度时",
  },
];

export function AssistantPage({
  hand,
  currentUser,
  onLogout,
  onSelectHand,
  onOpenPlanDetail,
  onStartAssessment,
}: {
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
  const latestAssessment = latestRecord?.assessment ?? null;
  const recentScores = useMemo(
    () => handRecords.slice(0, 6).map((r) => r.assessment.overall),
    [handRecords]
  );
  const baseline = useMemo(() => loadBaseline(hand), [hand]);

  const [, refreshPreferences] = useState(0);
  const [expandedCiteKey, setExpandedCiteKey] = useState<string | null>(null);
  const availableMinutes = readMinutes(hand);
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

  const [composerMode, setComposerMode] = useState<"voice" | "text">("voice");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [autoSpeakEnabled, setAutoSpeakEnabled] = useState(true);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [adoptedIds, setAdoptedIds] = useState<Record<string, boolean>>({});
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

  // 弹窗：难度快捷调节 & 云端连接设置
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

  const planBlocked = messages.some(m => m.safetyTriggered) || (latestAssessment?.userFeedback.fatigue ?? 0) >= 4;
  const handleAdoptInline = (rx: RehabPrescription) => {
    if (planBlocked || (!latestAssessment && !baseline) || rx.handedness !== hand) return;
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

    const historyTurns = extractRecentHistoryTurns(messages);
    const rollingSummary = buildRollingSummary(messages);
    const withUser = [...messages, userMsg];

    commitMessages(withUser, tid, currentHand);
    setInput("");
    setBusy(true);
    setStreamingText("");

    const shouldAutoSpeak = (options?.autoSpeak ?? autoSpeakEnabled) && ttsSupported;
    let replyMsg: AssistantMessage | null = null;
    const replyId = `cloud_${Date.now()}`;
    let usedStreamSpeaker = false;

    if (planBlocked && /方案|计划|强度|调整|加量|接着练|继续练/.test(trimmed)) {
      replyMsg = { id: replyId, role: "assistant", safetyTriggered: true, sourceLabel: "端侧提示",
        text: "当前有不适或高疲劳记录，先暂停练习，本轮不生成新方案。" };
    }
    if (!replyMsg && health.reachable && !hasDiscomfort(trimmed) && !careQuestion(trimmed)) {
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
          message: trimmed,
          history: historyTurns,
          rollingSummary: rollingSummary || null,
          activePlanSummary: activePlanSummaryText,
          availableMinutes,
          recentScores,
          latestAssessment,
          fatigue: options?.fatigue ?? latestAssessment?.userFeedback.fatigue ?? 0,
          voiceMode: options?.voiceMode,
        },
        {
          onDelta: (delta) => {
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

      if (cloud && speaker && usedStreamSpeaker) {
        speaker.finish();
      } else if (!cloud) {
        speaker?.cancel();
        clearSyncTimers();
        usedStreamSpeaker = false;
        cloud = await requestCloudChat({
          handedness: currentHand,
          threadId: tid,
          message: trimmed,
          history: historyTurns,
          rollingSummary: rollingSummary || null,
          activePlanSummary: activePlanSummaryText,
          availableMinutes,
          recentScores,
          latestAssessment,
          fatigue: options?.fatigue ?? latestAssessment?.userFeedback.fatigue ?? 0,
          voiceMode: options?.voiceMode,
        });
      }

      if (cloud) {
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
          citations: cloud.citations,
          safetyTriggered: cloud.safetyTriggered,
        };
        fullStreamed = cloud.reply;
        streamDone = true;
        pendingFinalizeMsg = replyMsg;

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

    if (!replyMsg) {
      replyMsg = options?.offlineFallback && !hasDiscomfort(trimmed) && !careQuestion(trimmed) && (latestAssessment?.userFeedback.fatigue ?? 0) < 4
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
    setFingerSheet(finger);
  };

  const askFingerViaAi = (finger: FingerTileItem) => {
    setFingerSheet(null);
    const handZh = handLabelZh(hand);
    const degLabel =
      finger.romDeg !== null ? `（约 ${Math.round(finger.romDeg)}°）` : "";
    const statusHint =
      finger.status === "red"
        ? "明显受限"
        : finger.status === "yellow"
          ? "有待加强"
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
        fatigue: latestAssessment?.userFeedback.fatigue ?? 0,
        difficultyOverride: level,
        availableMinutes,
        userNote: `用户手动选择${tierLabel}档训练强度`,
      });
    }
    if (!rx) {
      rx = generateOfflinePrescription({
        hand: currentHand,
        latestAssessment,
        baseline,
        difficultyOverride: level,
        availableMinutes,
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
          // 0ms 播放内置预制百炼暖声等待语，零等待且与后续回复音色完全一致
          playCoachClip("wait_moment", "好的，您稍等。");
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

          <div className="p5a-header-right">
            {ttsSupported && (
              <button
                type="button"
                className={`p5a-autospeak-btn ${autoSpeakEnabled ? "is-on" : ""}`}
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
            onClick={() => setFeelSheetOpen(true)}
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

                  {msg.card && <strong>{msg.card.title}</strong>}
                  <FormattedSpeechText text={msg.text} />
                  {msg.card?.kind === "review" && !!msg.card.evidence.length &&
                    <small>依据为最近一次同侧训练记录</small>}
                </div>
              ) : (
                <div className="p5a-bubble">{msg.text}</div>
              )}

              {msg.card?.kind === "calibration" && onStartAssessment && (
                <button type="button" className="sheet-btn is-primary" onClick={onStartAssessment}>去校准</button>
              )}
              {msg.planCard && msg.planCard.handedness === hand && (latestAssessment || baseline) && !planBlocked
                && (!msg.card?.expiresAt || msg.card.expiresAt > Date.now()) && (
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
                    <span>预计 {msg.planCard.planSummary.durationMin} 分钟</span>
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

              {msg.planCard &&
                msg.planCard.handedness === hand &&
                (planBlocked ? (
                  <small style={{ color: "#b91c1c", fontSize: 12 }}>
                    安全保护生效中，已隐藏训练启动入口
                  </small>
                ) : msg.card?.expiresAt && msg.card.expiresAt <= Date.now() ? (
                  <small style={{ color: "#64748b", fontSize: 12 }}>
                    该历史方案建议已过期，仅作回看
                  </small>
                ) : null)}

              {msg.citations && msg.citations.length > 0 && (
                <div className="p5a-cites">
                  {msg.citations.map((c) => {
                    const key = `${msg.id}:${c.docId}`;
                    const open = expandedCiteKey === key;
                    return (
                      <div key={c.docId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <button
                          type="button"
                          className="p5a-cite-pill"
                          aria-expanded={open}
                          style={{ cursor: "pointer", textAlign: "left" }}
                          onClick={() =>
                            setExpandedCiteKey((prev) => (prev === key ? null : key))
                          }
                        >
                          依据 · {c.title}
                        </button>
                        {open && (
                          <div
                            style={{
                              fontSize: 12.5,
                              lineHeight: 1.45,
                              padding: "7px 10px",
                              borderRadius: 10,
                              background: "#f1f5f9",
                              color: "#334155",
                              border: "1px solid #cbd5e1",
                            }}
                          >
                            {c.snippet}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {busy && streamingText ? (
          <div className="p5a-msg is-bot">
            <div className="p5a-bubble">
              <div className="p5a-bubble-bar">
                <span className="p5a-source-tag">
                  {cloudOnline
                    ? `云端智能体 · ${health.llmModel}`
                    : "AI 康复管家"}
                </span>
                {speakingId ? (
                  <button
                    type="button"
                    className="p5a-speak-btn is-speaking"
                    onClick={() => {
                      streamSpeakerRef.current?.cancel();
                      stopSpeaking();
                      setSpeakingId(null);
                      revealCleanupRef.current?.();
                    }}
                  >
                    <VolumeX size={15} />
                    停止
                  </button>
                ) : (
                  <span className="p5a-stream-pill">
                    <Loader2 size={12} className="p5a-spin" />
                    回复中
                  </span>
                )}
              </div>
              <FormattedSpeechText text={`${streamingText} ▍`} />
            </div>
          </div>
        ) : (
          busy && (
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

      {/* 底部输入栏：默认「语音优先」大按钮（点一下启停，或按住说话），一键切键盘 */}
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
            placeholder={`问问${handLabelZh(hand)}记录、动作或可用时间…`}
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

      {/* 抽屉 1：适老化训练难度 3 档大按钮选择 */}
      <BottomSheet
        open={difficultySheetOpen}
        title={`调整${handLabelZh(hand)}训练难度`}
        onClose={() => setDifficultySheetOpen(false)}
      >
        <div className="p5a-tier-list">
          <label className="sheet-note">
            {handLabelZh(hand)}常用时间（本机记住，可随时清除）{" "}
            <select aria-label="常用时间" style={{ minHeight: 48 }} value={availableMinutes ?? ""}
              onChange={e => {
                if (!rememberMinutes(hand, Number(e.target.value) || null)) setVoiceToast("当前设备无法保存偏好");
                refreshPreferences(v => v + 1);
              }}>
              <option value="">不记忆 / 清除</option>
              {choices.map(n => <option key={n} value={n}>{n} 分钟</option>)}
            </select>
          </label>
          <small>用于之后生成的候选方案。本次对话说出的时间优先，已采纳方案保持原样。</small>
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
            并选择「USB 本地调试」即可免 WiFi 直连。所有建议仅供居家康复参考，不构成医疗诊断。
          </p>
        </div>
      </BottomSheet>
    </div>
  );
}
