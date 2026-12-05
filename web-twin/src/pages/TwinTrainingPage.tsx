/**
 * P02 数字孪生评估与训练页（对齐 `AI绕指柔_P02_数字孪生评估.svg`）。
 * 深色沉浸舞台 #0F172A + #00E5FF：实时 3D 手部姿态、顶部状态胶囊、3 项精简指标卡、
 * 数字孪生双训练模式（五指伸展 / 拇指对指捏合）。
 * 摄像头与 MediaPipe 仅在本页开启，离开时自动暂停。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  Eye,
  EyeOff,
  Info,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";

import { androidHostActions } from "../adapters/androidBridge";
import { webLog } from "../adapters/webLog";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import {
  FlipCameraIcon,
  MetricCard,
} from "../components/TwinTrainingWidgets";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import {
  saveCompletedSession,
  setPendingSettlement,
} from "../storage/localArchive";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import { TwinSceneCanvas } from "../twin/TwinSceneCanvas";
import { useGhostTargetAngles } from "../twin/useGhostTargetAngles";
import {
  buildBaseline,
  handLabelZh,
  loadBaseline,
  saveBaseline,
  type HandBaseline,
} from "../training/baselineStore";
import { isFrameTrackable } from "../training/fingerMetrics";
import { DEFAULT_PINCH_CONFIG } from "../training/pinchTracker";
import {
  buildFingerBadge,
  useTwinTraining,
} from "../training/useTwinTraining";
import { TWIN_MODE_LABELS, type TwinMode } from "../training/twinTypes";
import type { HandStateFrame, TrainingHand } from "../types/protocol";

/** 帧超过该时长未更新即视为追踪中断。 */
const FRAME_STALE_MS = 900;
/** 原生提示（如权限被拒）的展示时长。 */
const TIP_VISIBLE_MS = 8000;
const TOAST_VISIBLE_MS = 1200;
const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;

export interface TwinTrainingPageProps {
  entry: "train" | "assess";
  initialMode: TwinMode;
  expectedHand: TrainingHand;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onBack: () => void;
  /** 评估完成后直接开始跟练（切换到训练入口）。 */
  onStartTraining: () => void;
  /** 训练完成结算跳转 P04 五维报告。 */
  onCompleteToReport: () => void;
}

export function TwinTrainingPage({
  entry,
  initialMode,
  expectedHand,
  onSwitchExpectedHand,
  onBack,
  onStartTraining,
  onCompleteToReport,
}: TwinTrainingPageProps) {
  const source = useFrameSourceApi();
  const assessment = entry === "assess";
  const handText = handLabelZh(expectedHand);
  const otherHand: TrainingHand = expectedHand === "left" ? "right" : "left";
  const otherHandText = handLabelZh(otherHand);

  const [mode, setMode] = useState<TwinMode>(initialMode);
  const [ghostVisible, setGhostVisible] = useState(false);
  const [pipVisible, setPipVisible] = useState(true);
  const [voiceOn, setVoiceOn] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [summary, setSummary] = useState<null | "training" | "assessment">(null);
  const [baseline, setBaseline] = useState<HandBaseline | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [tip, setTip] = useState<{ text: string; at: number } | null>(null);
  const handledRef = useRef(false);
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const startedAtRef = useRef(Date.now());

  const focusFinger =
    baseline && baseline.weakestFinger >= 0 ? baseline.weakestFinger : null;
  const { snapshot, feedback, reset } = useTwinTraining(
    source,
    mode,
    focusFinger,
    baseline,
    { assessment, expectedHand }
  );

  useEffect(() => {
    setBaseline(loadBaseline(expectedHand));
  }, [expectedHand]);

  // 评估完成点击“开始跟练”或切换左右手时复位收尾标记并关闭弹窗
  useEffect(() => {
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    setSummary(null);
  }, [entry, expectedHand]);

  // 录制有效关键帧（~15Hz，仅记录目标手别帧，防止另一只手混入评估与回放）
  useEffect(() => {
    const unsub = source.subscribe((frame) => {
      if (!isFrameTrackable(frame)) return;
      if (
        frame.source !== "mock_glove" &&
        (frame.handedness === "left" || frame.handedness === "right") &&
        frame.handedness !== expectedHand
      ) {
        return;
      }
      if (
        frame.ts - lastRecordTsRef.current >= RECORD_INTERVAL_MS &&
        recordedFramesRef.current.length < MAX_RECORDED_FRAMES
      ) {
        lastRecordTsRef.current = frame.ts;
        recordedFramesRef.current.push(frame);
      }
    });
    return unsub;
  }, [source, expectedHand]);

  // 进入 P02 才开启摄像头与推理；离开时自动暂停以省电
  useEffect(() => {
    webLog.info(`P02 mount entry=${entry} mode=${mode} androidHost=${isAndroidHost}`);
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);
    return () => {
      webLog.info("P02 unmount -> setCaptureActive(false)");
      androidHostActions.setCaptureActive(false);
    };
    // 仅在进入/离开页面时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible);
  }, [pipVisible]);

  // 帧陈旧性需要随时间刷新
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 400);
    return () => window.clearInterval(timer);
  }, []);

  // 无 Android 宿主时（桌面浏览器调试）用本地演示流按当前模式驱动
  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    if (isAndroidHost) return;
    setLocalMockPattern(mode === "pinch" ? "pinch" : "fist");
  }, [mode, isAndroidHost, setLocalMockPattern]);

  const coachTip = source.coachTip;

  useEffect(() => {
    if (!coachTip) return;
    setTip({ text: coachTip.text, at: Date.now() });
  }, [coachTip]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), TOAST_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 训练事件 -> 舞台轻提示与可选语音
  useEffect(() => {
    if (!feedback) return;
    let text: string | null = null;
    let speech: string | null = null;
    switch (feedback.kind) {
      case "flexed":
        text = "握拳到位";
        break;
      case "rep":
        text = `伸展达标 ${feedback.count}`;
        speech = "达标";
        break;
      case "set":
        text = `第 ${feedback.count} 组完成`;
        speech = `第${feedback.count}组完成`;
        break;
      case "done":
        speech = "本组训练完成";
        break;
      case "pinch":
        text = `对指成功 ${feedback.count}`;
        speech = "对指成功";
        break;
      case "fingerDone":
        speech = "很好，换下一根手指";
        break;
      case "roundDone":
        text = "一轮对指完成";
        speech = "一轮对指完成";
        break;
      default:
        return;
    }
    if (text) setToast({ id: feedback.id, text });
    if (speech && voiceOn) androidHostActions.speak(speech);
    webLog.info(`P02 feedback kind=${feedback.kind} finger=${feedback.finger} count=${feedback.count}`);
  }, [feedback, voiceOn]);

  const goToSettlementReport = () => {
    const durationSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000);
    const taskMode = mode === "pinch" ? "twin_pinch" : "twin_extension";
    const completedReps =
      mode === "pinch" ? snapshot.pinchTotal : snapshot.totalReps;
    const targetReps =
      mode === "pinch"
        ? DEFAULT_PINCH_CONFIG.repsPerFinger * 4
        : snapshot.repsPerSet * snapshot.targetSets;

    const assessmentObj = evaluateFiveDim({
      sessionId: `${taskMode}_${Date.now()}`,
      mode: taskMode,
      frames: recordedFramesRef.current,
      baseline,
      durationSec,
      taskMetrics: {
        completedReps,
        targetReps,
        pinchFocusFinger: mode === "pinch" ? snapshot.pinchTarget : undefined,
      },
    });
    setPendingSettlement({
      assessment: assessmentObj,
      handedness: expectedHand,
      completedReps,
      targetReps,
      frames: recordedFramesRef.current,
      createdAt: Date.now(),
    });
    onCompleteToReport();
  };

  const settleRef = useRef(goToSettlementReport);
  settleRef.current = goToSettlementReport;

  // 训练或评估自动收尾（每次训练只触发一次）
  useEffect(() => {
    if (handledRef.current) return;
    if (assessment && snapshot.assessRom) {
      handledRef.current = true;
      const rom = snapshot.assessRom;
      const nowMs = Date.now();
      const next = buildBaseline(
        [rom[0], rom[1], rom[2], rom[3], rom[4]],
        nowMs
      );
      saveBaseline(next, expectedHand);
      setBaseline(next);
      // 同步写入本地康复档案（baseline_rom），标明左右手，保证首页与档案严格一致
      const durationSec = Math.max(1, (nowMs - startedAtRef.current) / 1000);
      const assessObj = evaluateFiveDim({
        sessionId: `baseline_${expectedHand}_${nowMs}`,
        mode: "baseline_rom",
        frames: recordedFramesRef.current,
        baseline: next,
        durationSec,
        taskMetrics: {
          completedReps: snapshot.totalReps,
          targetReps: snapshot.repsPerSet,
        },
      });
      void saveCompletedSession({
        assessment: assessObj,
        handedness: expectedHand,
        completedReps: snapshot.totalReps,
        targetReps: snapshot.repsPerSet,
        frames: recordedFramesRef.current,
        createdAt: nowMs,
      });
      setSummary("assessment");
    } else if (!assessment && snapshot.done) {
      handledRef.current = true;
      settleRef.current();
    }
  }, [
    assessment,
    expectedHand,
    snapshot.assessRom,
    snapshot.done,
    snapshot.totalReps,
    snapshot.repsPerSet,
  ]);

  const restartTraining = () => {
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    reset();
    setSummary(null);
  };

  const switchMode = (next: TwinMode) => {
    if (next === mode) return;
    webLog.info(`P02 switchMode ${mode} -> ${next}`);
    handledRef.current = false;
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
    setSummary(null);
    setMode(next);
  };

  const ghostAngles = useGhostTargetAngles(
    ghostVisible && !assessment,
    mode === "pinch" ? "pinch" : "fist",
    mode === "pinch" ? snapshot.pinchTarget : undefined
  );

  const latest = source.latestFrame;
  const fresh = latest !== null && now - latest.ts < FRAME_STALE_MS;
  const isMock = latest?.source === "mock_glove";
  const noInput = !isAndroidHost && !source.localMockEnabled;
  const tracked = fresh && snapshot.tracked;
  const wrongHand = tracked && snapshot.wrongHand;
  const facing = source.bridgeState?.cameraFacing ?? "rear";

  const pillClass = isMock
    ? "is-mock"
    : wrongHand
      ? "is-mock"
      : tracked
        ? "is-tracking"
        : "is-idle";
  const pillText = isMock
    ? `仿真测试 · ${handText}`
    : noInput
      ? "等待画面输入"
      : wrongHand
        ? `手别不符 · 请用${handText}`
        : tracked
          ? `${handText}追踪中`
          : `请伸出${handText}`;
  const badge = buildFingerBadge(snapshot.fingerStatus, snapshot.statusReady, baseline);
  const tipVisible = tip !== null && now - tip.at < TIP_VISIBLE_MS;

  const coachCue = useMemo(() => {
    if (!tracked || summary) return null;
    if (wrongHand) {
      return {
        text: `检测到${otherHandText}，请换用${handText}`,
        tone: "warn" as const,
      };
    }
    if (assessment) return { text: `用${handText}握拳 → 张开，重复 3 次`, tone: "info" as const };
    if (mode === "pinch") {
      return snapshot.relaxHint
        ? { text: "其余手指放松", tone: "warn" as const }
        : {
            text: `拇指与${FINGER_NAMES_ZH[snapshot.pinchTarget]}捏合`,
            tone: snapshot.pinchTouching ? ("ok" as const) : ("info" as const),
          };
    }
    if (snapshot.done) return { text: "训练完成", tone: "ok" as const };
    if (snapshot.phase === "extending") return { text: "张开手掌", tone: "info" as const };
    if (snapshot.phase === "flexed") return { text: "很好，保持", tone: "ok" as const };
    return snapshot.isArmed
      ? { text: "握拳", tone: "info" as const }
      : { text: "请先张开手掌", tone: "info" as const };
  }, [tracked, wrongHand, summary, assessment, mode, snapshot, handText, otherHandText]);

  const handSide =
    latest?.handedness === "left" || latest?.handedness === "right"
      ? latest.handedness
      : expectedHand;

  const actionTitle = assessment
    ? "手部评估"
    : mode === "pinch"
      ? `拇指对指 · ${FINGER_NAMES_ZH[snapshot.pinchTarget]}`
      : "五指伸展";
  const setsLabel = assessment
    ? `${snapshot.totalReps} / ${snapshot.repsPerSet} 次`
    : mode === "pinch"
      ? `${snapshot.pinchCounts[snapshot.pinchTarget]} / ${DEFAULT_PINCH_CONFIG.repsPerFinger} 次`
      : snapshot.done
        ? `${snapshot.targetSets}/${snapshot.targetSets} 组完成`
        : `第 ${snapshot.sets + 1}/${snapshot.targetSets} 组 · ${snapshot.reps}/${snapshot.repsPerSet} 次`;

  const sourceText = isMock
    ? "仿真测试源（非真实传感器）"
    : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头`;

  return (
    <div className="p2">
      <header className="p2-topbar">
        <button
          type="button"
          className="p2-iconbtn"
          aria-label="返回"
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </button>
        <h1 className="p2-title">
          {assessment ? `${handText}评估` : `${handText}训练`}
        </h1>
        <div className="p2-actions">
          {isAndroidHost ? (
            <>
              <button
                type="button"
                className="p2-iconbtn"
                aria-label="切换前后摄像头"
                onClick={() =>
                  androidHostActions.switchCamera(facing === "rear" ? "front" : "rear")
                }
              >
                <FlipCameraIcon facing={facing} />
              </button>
              <button
                type="button"
                className={`p2-iconbtn ${pipVisible ? "is-on" : ""}`}
                aria-label={pipVisible ? "折叠相机小窗" : "展开相机小窗"}
                aria-pressed={pipVisible}
                onClick={() => setPipVisible((value) => !value)}
              >
                {pipVisible ? <Camera size={19} /> : <CameraOff size={19} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`p2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真预览"
              aria-pressed={source.localMockEnabled}
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={19} />
            </button>
          )}
          <button
            type="button"
            className="p2-iconbtn"
            aria-label="数据来源说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={19} />
          </button>
        </div>
      </header>

      <div className="p2-status">
        <span className={`p2-pill ${pillClass}`} role="status">
          <i className="p2-dot" />
          {pillText}
        </span>
        {badge ? (
          <span className={`p2-badge tone-${badge.tone}`}>{badge.label}</span>
        ) : (
          <span className="p2-badge tone-idle">手指状态评估中</span>
        )}
      </div>

      {wrongHand && (
        <div className="p2-banner" role="alert">
          <span>当前检测到{otherHandText}，已暂停计次；请换用{handText}</span>
          <button
            type="button"
            onClick={() => onSwitchExpectedHand(otherHand)}
          >
            改练{otherHandText}
          </button>
        </div>
      )}

      {tipVisible && (
        <div className="p2-banner" role="alert">
          <span>{tip.text}</span>
          {isAndroidHost && (
            <button type="button" onClick={() => androidHostActions.setCaptureActive(true)}>
              重试
            </button>
          )}
        </div>
      )}

      <div className="p2-stage">
        <div className="p2-aura" aria-hidden="true" />
        <div className="p2-base" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <TwinSceneCanvas
          frameRef={source.liveFrameRef}
          handedness={handSide}
          fingerStatus={snapshot.fingerStatus}
          ghostVisible={ghostVisible && !assessment}
          ghostTargetAngles={ghostAngles}
          highlightFinger={mode === "pinch" && !assessment ? snapshot.pinchTarget : null}
          immersive
        />
        {coachCue && (
          <div className={`p2-cue tone-${coachCue.tone}`} aria-live="polite">
            {coachCue.text}
          </div>
        )}
        {toast && <div className="p2-toast is-visible">{toast.text}</div>}
      </div>

      <div className="p2-metrics">
        <MetricCard label="目标指角度" value={snapshot.targetAngle} unit="°" tone="sky" />
        <MetricCard
          label="协同指数"
          value={snapshot.synergy === null ? null : Math.round(snapshot.synergy * 100) / 100}
          tone="cyan"
        />
        <MetricCard
          label="动作流畅"
          value={snapshot.smoothness}
          unit="%"
          tone="green"
        />
      </div>

      <section className="p2-dock" aria-label="训练控制">
        <div className="p2-dock-row">
          <span className="p2-action">当前动作：{actionTitle}</span>
          <span className="p2-sets">{setsLabel}</span>
        </div>
        <div className="p2-progress" aria-hidden="true">
          <i style={{ width: `${Math.round(snapshot.progress * 100)}%` }} />
        </div>

        {assessment ? (
          <p className="p2-hint">缓慢握拳，再完全张开</p>
        ) : (
          <div className="p2-controls">
            <div className="p2-seg" role="tablist" aria-label="训练模式">
              {(["extension", "pinch"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={mode === value}
                  className={`p2-seg-item ${mode === value ? "is-active" : ""}`}
                  onClick={() => switchMode(value)}
                >
                  {TWIN_MODE_LABELS[value]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`p2-toggle ${ghostVisible ? "is-on" : ""}`}
              aria-label="幽灵手示范"
              aria-pressed={ghostVisible}
              onClick={() => setGhostVisible((value) => !value)}
            >
              {ghostVisible ? <Eye size={17} /> : <EyeOff size={17} />}
            </button>
            <button
              type="button"
              className={`p2-toggle ${voiceOn ? "is-on" : ""}`}
              aria-label="语音播报"
              aria-pressed={voiceOn}
              onClick={() => setVoiceOn((value) => !value)}
            >
              {voiceOn ? <Volume2 size={17} /> : <VolumeX size={17} />}
            </button>
          </div>
        )}

        {assessment ? (
          <button type="button" className="p2-cta is-secondary" onClick={restartTraining}>
            <RotateCcw size={18} />
            重新采集
          </button>
        ) : (
          <button
            type="button"
            className="p2-cta"
            onClick={() => {
              handledRef.current = true;
              goToSettlementReport();
            }}
          >
            完成并查看报告
          </button>
        )}
      </section>

      <BottomSheet
        open={summary === "assessment"}
        title="评估完成"
        tone="dark"
        onClose={() => setSummary(null)}
      >
        {baseline && (
          <>
            <p className="sheet-big">
              {baseline.weakestFinger >= 0
                ? `重点训练 · ${FINGER_NAMES_ZH[baseline.weakestFinger]}`
                : "五指状态良好"}
            </p>
            <ul className="finger-chips">
              {baseline.fingerRom.map((rom, finger) => (
                <li key={finger} className={`chip status-${baseline.fingerStatus[finger]}`}>
                  <span>{FINGER_NAMES_ZH[finger]}</span>
                  <strong>{Math.round(rom)}°</strong>
                </li>
              ))}
            </ul>
            <div className="sheet-actions">
              <button type="button" className="sheet-btn" onClick={onBack}>
                返回首页
              </button>
              <button
                type="button"
                className="sheet-btn is-primary"
                onClick={onStartTraining}
              >
                开始跟练
              </button>
            </div>
          </>
        )}
      </BottomSheet>

      <BottomSheet
        open={infoOpen}
        title="数据来源与指标口径"
        tone="dark"
        onClose={() => setInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "数据来源", value: sourceText },
            { label: "采集解算", value: "30 Hz · worldLandmarks · One Euro 平滑" },
            { label: "未接入通道", value: "张力、IMU（未连接实体手套）" },
            { label: "目标指角度", value: "重点手指三关节平均屈曲角" },
            { label: "协同指数", value: "四指步调一致性 / 对指分离度" },
            { label: "动作流畅", value: "由关节角加速度估计" },
            {
              label: "运行信息",
              value: `${source.telemetry.fps.toFixed(1)} Hz · ${source.transportMode}`,
            },
          ]}
        />
        <p className="sheet-note">仅供居家康复参考，不构成医疗诊断。</p>
      </BottomSheet>
    </div>
  );
}
