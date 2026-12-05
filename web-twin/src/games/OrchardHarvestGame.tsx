/**
 * P03 趣味游戏训练：《抓取苹果》（高刷 Canvas 2D 运动学小手 + 空间对准抓取）：
 * 动作机制：
 *   1. 苹果在舞台中心附近温和随机位置生成（幅度适中，不跑出视野）；
 *   2. 用户移动手掌将 2D 小手掌心对准苹果，握拳达到处方目标（默认 55°）保持 350ms 抓住苹果；
 *   3. 张开手掌（≤ 28°）-> 苹果落入果篮记 +1 分并刷新下一颗随机位置苹果；
 *   4. 摘满目标或点击「结束并结算」-> 调用端侧五维评估并跳转 P04 结算报告。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronLeft,
  Eye,
  Info,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from "lucide-react";

import { androidHostActions } from "../adapters/androidBridge";
import { webLog } from "../adapters/webLog";
import { useFrameSourceApi } from "../app/FrameSourceContext";
import { BottomSheet, InfoList } from "../components/BottomSheet";
import { evaluateFiveDim } from "../evaluator/fiveDimEvaluator";
import {
  loadAdoptedPrescription,
  setPendingSettlement,
} from "../storage/localArchive";
import { handLabelZh, loadBaseline } from "../training/baselineStore";
import { handFlexion, isFrameTrackable } from "../training/fingerMetrics";
import type { HandStateFrame, TrainingHand } from "../types/protocol";
import {
  LiveHand2DCanvas,
  type LiveHand2DVisualState,
  type StagePos,
} from "./LiveHand2D";
import { OrchardAppleSvg, OrchardBasketSvg } from "./OrchardArtwork";

const DEFAULT_TARGET_APPLES = 12;
const HOLD_TARGET_MS = 350;
const OPEN_RELEASE_DEG = 28;
const FRAME_STALE_MS = 900;
const MAX_RECORDED_FRAMES = 900;
const RECORD_INTERVAL_MS = 65;
/** HUD 数字与进度环的节流刷新周期（手部 Canvas 自身以 60/120fps 零 React 渲染运行）。 */
const HUD_REFRESH_MS = 90;
/** 掌心对准苹果的判定半径（舞台百分比坐标系，宽松舒适便于康复训练）。 */
const ALIGN_RADIUS_PCT = 21;
const WRONG_HAND_DEBOUNCE_FRAMES = 4;

type AppleStage = "hanging" | "held" | "falling";

/** 在舞台中心柔和区域随机生成下一颗苹果的位置（避免紧贴上一颗）。 */
function spawnNextApplePos(prev: StagePos | null): StagePos {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const xPct = 28 + Math.random() * 44; // 28% ~ 72%
    const yPct = 26 + Math.random() * 34; // 26% ~ 60%
    if (!prev || Math.hypot(xPct - prev.xPct, yPct - prev.yPct) >= 15) {
      return { xPct, yPct };
    }
  }
  return { xPct: 50, yPct: 40 };
}

/** 将归一化 wristPos [-1, 1] 映射到舞台掌心百分比坐标。 */
function mapWristToStagePos(wx: number, wy: number): StagePos {
  const cx = Math.max(-0.85, Math.min(0.85, wx));
  const cy = Math.max(-0.85, Math.min(0.85, wy));
  return {
    xPct: 50 + cx * 36,
    yPct: 50 - cy * 30,
  };
}

export function OrchardHarvestGame({
  expectedHand,
  onSwitchExpectedHand,
  onBack,
  onCompleteToReport,
}: {
  expectedHand: TrainingHand;
  onSwitchExpectedHand: (hand: TrainingHand) => void;
  onBack: () => void;
  onCompleteToReport: () => void;
}) {
  const source = useFrameSourceApi();
  const handText = handLabelZh(expectedHand);
  const otherHand: TrainingHand = expectedHand === "left" ? "right" : "left";
  const otherHandText = handLabelZh(otherHand);
  const prescription = useMemo(
    () => loadAdoptedPrescription(expectedHand),
    [expectedHand]
  );
  const baseline = useMemo(() => loadBaseline(expectedHand), [expectedHand]);

  const targetFlexDeg = useMemo(() => {
    const raw = prescription?.targetFlexionDeg ?? 55;
    return Math.round(Math.max(45, Math.min(65, raw)));
  }, [prescription]);

  const targetApples = useMemo(() => {
    const cycles = prescription?.planSummary.cycles;
    if (!cycles) return DEFAULT_TARGET_APPLES;
    return Math.max(6, Math.min(16, cycles * 4));
  }, [prescription]);

  const [paused, setPaused] = useState(false);
  const [pipVisible, setPipVisible] = useState(true);
  const [voiceOn, setVoiceOn] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const [harvested, setHarvested] = useState(0);
  const [stage, setStage] = useState<AppleStage>("hanging");
  const [applePos, setApplePos] = useState<StagePos>(() =>
    spawnNextApplePos(null)
  );
  const [aligned, setAligned] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [flexDeg, setFlexDeg] = useState<number | null>(null);
  const [tracked, setTracked] = useState(false);
  const [wrongHand, setWrongHand] = useState(false);
  const [plusOneKey, setPlusOneKey] = useState(0);

  // 高频手部位置与状态仅保存在 ref，由 LiveHand2DCanvas 在 60/120fps RAF 中直接绘制
  const targetPosRef = useRef<StagePos>({ xPct: 50, yPct: 56 });
  const visualStateRef = useRef<LiveHand2DVisualState>({
    tracked: false,
    grasping: false,
    wrongHand: false,
    holdProgress: 0,
    stage: "hanging",
  });
  const appleElRef = useRef<HTMLDivElement | null>(null);

  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const stageRef = useRef<AppleStage>("hanging");
  const applePosRef = useRef<StagePos>(applePos);
  applePosRef.current = applePos;
  const alignedRef = useRef(false);
  const trackedRef = useRef(false);
  const wrongHandRef = useRef(false);
  const wrongHandStreakRef = useRef(0);
  const lastHudSyncMsRef = useRef(0);
  const lastHudFlexRef = useRef<number | null>(null);
  const lastHudHoldRef = useRef(0);
  const holdSinceRef = useRef<number | null>(null);
  const harvestedRef = useRef(0);
  const finishedRef = useRef(false);
  const startedAtRef = useRef(Date.now());
  const recordedFramesRef = useRef<HandStateFrame[]>([]);
  const lastRecordTsRef = useRef(0);
  const lastFrameSeenMsRef = useRef(0);
  const voiceOnRef = useRef(false);
  voiceOnRef.current = voiceOn;

  useEffect(() => {
    webLog.info("P03 OrchardHarvestGame mount");
    androidHostActions.setCaptureActive(true);
    androidHostActions.setCameraPreviewVisible(true);
    return () => {
      webLog.info("P03 OrchardHarvestGame unmount -> setCaptureActive(false)");
      androidHostActions.setCaptureActive(false);
    };
  }, []);

  useEffect(() => {
    androidHostActions.setCameraPreviewVisible(pipVisible);
  }, [pipVisible]);

  const { isAndroidHost, setLocalMockPattern } = source;
  useEffect(() => {
    if (isAndroidHost) return;
    setLocalMockPattern("fist");
  }, [isAndroidHost, setLocalMockPattern]);

  const finishAndEvaluate = (completedCount: number) => {
    if (finishedRef.current) return;
    finishedRef.current = true;

    const durationSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000);
    const sessionId = `orchard_${Date.now()}`;
    const frames = recordedFramesRef.current;
    const assessment = evaluateFiveDim({
      sessionId,
      mode: "game_orchard",
      frames,
      baseline,
      durationSec,
      taskMetrics: {
        completedReps: completedCount,
        targetReps: targetApples,
      },
    });

    setPendingSettlement({
      assessment,
      handedness: expectedHand,
      completedReps: completedCount,
      targetReps: targetApples,
      frames,
      createdAt: Date.now(),
    });
    onCompleteToReport();
  };

  // 切换目标手别时重置本局录制与错误手别提示
  useEffect(() => {
    wrongHandStreakRef.current = 0;
    wrongHandRef.current = false;
    visualStateRef.current.wrongHand = false;
    setWrongHand(false);
    recordedFramesRef.current = [];
    lastRecordTsRef.current = 0;
    startedAtRef.current = Date.now();
  }, [expectedHand]);

  const finishRef = useRef(finishAndEvaluate);
  finishRef.current = finishAndEvaluate;

  // 事件驱动帧订阅：高频视觉态直接写 ref（零 React 重渲染），仅离散事件/节流 HUD 更新 React state
  useEffect(() => {
    const unsub = source.subscribe((frame) => {
      if (pausedRef.current || finishedRef.current) return;
      if (!isFrameTrackable(frame)) {
        holdSinceRef.current = null;
        visualStateRef.current.holdProgress = 0;
        if (lastHudHoldRef.current !== 0) {
          lastHudHoldRef.current = 0;
          setHoldProgress(0);
        }
        return;
      }

      const nowMs = Date.now();
      lastFrameSeenMsRef.current = nowMs;

      const isMockStream = frame.source === "mock_glove";
      const nextHandPos = isMockStream
        ? applePosRef.current
        : mapWristToStagePos(frame.wristPos[0], frame.wristPos[1]);
      targetPosRef.current = nextHandPos;

      // 校验当前手别是否为目标手（仿真流跳过校验）
      const mismatch =
        !isMockStream &&
        (frame.handedness === "left" || frame.handedness === "right") &&
        frame.handedness !== expectedHand;
      if (mismatch) {
        wrongHandStreakRef.current += 1;
        if (wrongHandStreakRef.current >= WRONG_HAND_DEBOUNCE_FRAMES) {
          holdSinceRef.current = null;
          visualStateRef.current.tracked = true;
          visualStateRef.current.wrongHand = true;
          visualStateRef.current.grasping = false;
          visualStateRef.current.holdProgress = 0;
          if (!trackedRef.current) {
            trackedRef.current = true;
            setTracked(true);
          }
          if (!wrongHandRef.current) {
            wrongHandRef.current = true;
            setWrongHand(true);
          }
          if (alignedRef.current) {
            alignedRef.current = false;
            setAligned(false);
          }
          if (lastHudHoldRef.current !== 0) {
            lastHudHoldRef.current = 0;
            setHoldProgress(0);
          }
          return;
        }
      } else {
        wrongHandStreakRef.current = 0;
        visualStateRef.current.wrongHand = false;
        if (wrongHandRef.current) {
          wrongHandRef.current = false;
          setWrongHand(false);
        }
      }

      if (
        frame.ts - lastRecordTsRef.current >= RECORD_INTERVAL_MS &&
        recordedFramesRef.current.length < MAX_RECORDED_FRAMES
      ) {
        lastRecordTsRef.current = frame.ts;
        recordedFramesRef.current.push(frame);
      }

      const flex = handFlexion(frame.angles15);
      const flexRounded = Math.round(flex);

      const distPct = Math.hypot(
        nextHandPos.xPct - applePosRef.current.xPct,
        nextHandPos.yPct - applePosRef.current.yPct
      );
      const inRange = isMockStream || distPct <= ALIGN_RADIUS_PCT;

      const curStage = stageRef.current;
      let nextHold = 0;

      if (curStage === "hanging") {
        if (inRange && flex >= targetFlexDeg) {
          if (holdSinceRef.current === null) holdSinceRef.current = frame.ts;
          const elapsed = frame.ts - holdSinceRef.current;
          nextHold = Math.min(1, Math.max(0, elapsed / HOLD_TARGET_MS));
          if (elapsed >= HOLD_TARGET_MS) {
            stageRef.current = "held";
            visualStateRef.current.stage = "held";
            nextHold = 1;
            holdSinceRef.current = null;
            setStage("held");
            lastHudHoldRef.current = 1;
            setHoldProgress(1);
            if (voiceOnRef.current) androidHostActions.speak("抓住了，张开手放进果篮");
          }
        } else {
          holdSinceRef.current = null;
          nextHold = 0;
        }
      } else if (curStage === "held") {
        nextHold = 1;
        if (flex <= OPEN_RELEASE_DEG) {
          // 从当前松手掌心位置无缝交回 CSS 过渡，让苹果自然飞向右下角果篮
          const appleEl = appleElRef.current;
          if (appleEl) {
            appleEl.style.left = `${targetPosRef.current.xPct.toFixed(1)}%`;
            appleEl.style.top = `${targetPosRef.current.yPct.toFixed(1)}%`;
            appleEl.style.transform = "";
            void appleEl.offsetWidth;
          }
          stageRef.current = "falling";
          visualStateRef.current.stage = "falling";
          nextHold = 0;
          setStage("falling");
          lastHudHoldRef.current = 0;
          setHoldProgress(0);

          const nextCount = harvestedRef.current + 1;
          harvestedRef.current = nextCount;
          setHarvested(nextCount);
          setPlusOneKey((k) => k + 1);
          if (voiceOnRef.current) androidHostActions.speak(`太棒了，第${nextCount}个`);

          window.setTimeout(() => {
            if (finishedRef.current) return;
            if (nextCount >= targetApples) {
              finishRef.current(nextCount);
            } else {
              const nextSpot = spawnNextApplePos(applePosRef.current);
              applePosRef.current = nextSpot;
              setApplePos(nextSpot);
              stageRef.current = "hanging";
              visualStateRef.current.stage = "hanging";
              setStage("hanging");
            }
          }, 520);
        }
      }

      visualStateRef.current.tracked = true;
      visualStateRef.current.grasping =
        stageRef.current === "held" || (inRange && flex >= targetFlexDeg);
      visualStateRef.current.holdProgress = nextHold;

      // 仅离散状态变化立即触发 React 更新；连续数字/进度环按 ~11Hz 节流，彻底释放主线程
      if (!trackedRef.current) {
        trackedRef.current = true;
        setTracked(true);
      }
      if (alignedRef.current !== inRange) {
        alignedRef.current = inRange;
        setAligned(inRange);
      }
      if (nowMs - lastHudSyncMsRef.current >= HUD_REFRESH_MS) {
        lastHudSyncMsRef.current = nowMs;
        if (lastHudFlexRef.current !== flexRounded) {
          lastHudFlexRef.current = flexRounded;
          setFlexDeg(flexRounded);
        }
        const roundedHold = Math.round(nextHold * 20) / 20;
        if (lastHudHoldRef.current !== roundedHold) {
          lastHudHoldRef.current = roundedHold;
          setHoldProgress(roundedHold);
        }
      }
    });
    return unsub;
  }, [source, targetFlexDeg, targetApples, expectedHand]);

  // 丢手超时看门狗
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (pausedRef.current) return;
      if (
        lastFrameSeenMsRef.current > 0 &&
        Date.now() - lastFrameSeenMsRef.current >= FRAME_STALE_MS
      ) {
        visualStateRef.current.tracked = false;
        visualStateRef.current.wrongHand = false;
        visualStateRef.current.grasping = false;
        visualStateRef.current.holdProgress = 0;
        wrongHandStreakRef.current = 0;
        if (trackedRef.current) {
          trackedRef.current = false;
          setTracked(false);
        }
        if (wrongHandRef.current) {
          wrongHandRef.current = false;
          setWrongHand(false);
        }
        if (alignedRef.current) {
          alignedRef.current = false;
          setAligned(false);
        }
        if (lastHudFlexRef.current !== null) {
          lastHudFlexRef.current = null;
          setFlexDeg(null);
        }
        if (lastHudHoldRef.current !== 0) {
          lastHudHoldRef.current = 0;
          setHoldProgress(0);
        }
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  const facing = source.bridgeState?.cameraFacing ?? "rear";
  const isMock = source.latestFrame?.source === "mock_glove";

  const cueText = paused
    ? "游戏已暂停，点击继续"
    : !tracked
      ? `请将${handText}置于镜头前`
      : wrongHand
        ? `检测到${otherHandText}，请换用${handText}`
        : stage === "held"
          ? "抓住啦！张开手掌放进果篮"
          : stage === "falling"
            ? "太棒了！苹果落入果篮"
            : !aligned
              ? "移动掌心对准苹果"
              : flexDeg !== null && flexDeg >= targetFlexDeg
                ? "对准了，保持握紧..."
                : `已对准！握拳至 ${targetFlexDeg}° 摘下`;

  const cueTone = wrongHand
    ? "warn"
    : stage === "held" || stage === "falling" || aligned
      ? "ok"
      : "info";

  const reachedNow =
    stage === "held" || (aligned && flexDeg !== null && flexDeg >= targetFlexDeg);

  // 苹果坐标：枝头在随机点；抓住时由 Canvas RAF 同步 translate3d；落篮飞向右下角果篮
  const activeAppleStyle =
    stage === "falling"
      ? { left: "84%", top: "84%" }
      : stage === "held"
        ? undefined
        : { left: `${applePos.xPct}%`, top: `${applePos.yPct}%` };

  return (
    <div className="p3">
      <header className="p2-topbar">
        <button
          type="button"
          className="p2-iconbtn"
          aria-label="返回"
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </button>
        <h1 className="p2-title">抓取苹果 · {handText}</h1>
        <div className="p2-actions">
          {isAndroidHost ? (
            <>
              <button
                type="button"
                className="p2-iconbtn"
                aria-label="切换前后摄像头"
                onClick={() =>
                  androidHostActions.switchCamera(
                    facing === "rear" ? "front" : "rear"
                  )
                }
              >
                <Camera size={18} />
              </button>
              <button
                type="button"
                className={`p2-iconbtn ${pipVisible ? "is-on" : ""}`}
                aria-label={pipVisible ? "折叠相机小窗" : "展开相机小窗"}
                onClick={() => setPipVisible((v) => !v)}
              >
                {pipVisible ? <Eye size={18} /> : <CameraOff size={18} />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`p2-iconbtn ${source.localMockEnabled ? "is-on" : ""}`}
              aria-label="仿真预览"
              onClick={() => source.setLocalMockEnabled(!source.localMockEnabled)}
            >
              <Eye size={18} />
            </button>
          )}
          <button
            type="button"
            className={`p2-iconbtn ${voiceOn ? "is-on" : ""}`}
            aria-label="语音鼓励"
            onClick={() => setVoiceOn((v) => !v)}
          >
            {voiceOn ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <button
            type="button"
            className="p2-iconbtn"
            aria-label="游戏说明"
            onClick={() => setInfoOpen(true)}
          >
            <Info size={18} />
          </button>
        </div>
      </header>

      <div className="p3-cue-wrap">
        <span className={`p3-cue tone-${cueTone}`} aria-live="polite">
          {cueText}
        </span>
        {wrongHand && (
          <button
            type="button"
            className="p3-switch-hand-btn"
            onClick={() => onSwitchExpectedHand(otherHand)}
          >
            改练{otherHandText}
          </button>
        )}
      </div>

      {/* 夜色果园舞台：中心柔和随机苹果 + 高刷 Canvas 2D 运动学小手 + 果篮 */}
      <div className="p3-stage">
        <div className="p3-sky-glow" aria-hidden="true" />

        <svg viewBox="0 0 360 90" className="p3-branch" aria-hidden="true">
          <path
            d="M-10 24 C60 12, 140 34, 210 22 C270 12, 320 26, 370 16"
            fill="none"
            stroke="#5C3D2E"
            strokeWidth="9"
            strokeLinecap="round"
          />
          <path d="M72 22 C56 4, 36 10, 46 28 C54 38, 68 32, 72 22 Z" fill="#15803D" />
          <path d="M150 26 C134 8, 118 12, 126 30 C134 40, 146 36, 150 26 Z" fill="#16A34A" />
          <path d="M235 20 C250 2, 274 6, 264 24 C256 36, 242 30, 235 20 Z" fill="#15803D" />
          <path d="M296 20 C310 4, 330 10, 322 26 C314 36, 302 32, 296 20 Z" fill="#22C55E" opacity="0.85" />
        </svg>

        {/* 目标红苹果（对准时外圈高亮提示） */}
        <div
          ref={appleElRef}
          className={`p3-apple-actor is-${stage} ${aligned && stage === "hanging" ? "is-aligned" : ""}`}
          style={activeAppleStyle}
        >
          {stage === "hanging" && (
            <svg viewBox="0 0 84 84" className="p3-hold-ring" aria-hidden="true">
              <circle
                cx="42"
                cy="42"
                r="36"
                fill="none"
                stroke={aligned ? "rgba(52,211,153,0.45)" : "rgba(255,255,255,0.16)"}
                strokeWidth={aligned ? 3 : 1.5}
                strokeDasharray={aligned ? undefined : "5 5"}
              />
              {holdProgress > 0.02 && (
                <circle
                  cx="42"
                  cy="42"
                  r="36"
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  strokeDasharray={226.2}
                  strokeDashoffset={226.2 * (1 - holdProgress)}
                  transform="rotate(-90 42 42)"
                />
              )}
            </svg>
          )}
          <OrchardAppleSvg />
        </div>

        {plusOneKey > 0 && (
          <div key={plusOneKey} className="p3-plus-one" aria-live="polite">
            +1 达标
          </div>
        )}

        {/* 60/120fps 高刷 Canvas 2D 实时运动学小手（零 React 逐帧重渲染） */}
        <LiveHand2DCanvas
          frameRef={source.liveFrameRef}
          targetPosRef={targetPosRef}
          visualStateRef={visualStateRef}
          appleElRef={appleElRef}
        />

        <div className="p3-basket-wrap" aria-hidden="true">
          <OrchardBasketSvg count={Math.min(harvested, 8)} bounceKey={plusOneKey} />
        </div>
      </div>

      <section className="p3-hud" aria-label="采摘进度">
        <div className="p3-hud-card">
          <span className="p3-hud-label">已摘苹果</span>
          <strong className="p3-hud-val is-green">
            {harvested}
            <small> / {targetApples}</small>
          </strong>
        </div>
        <div className="p3-hud-card">
          <span className="p3-hud-label">当前弯曲角</span>
          <div className="p3-hud-angle-row">
            <strong className="p3-hud-val is-cyan">
              {flexDeg === null ? "--" : `${flexDeg}°`}
            </strong>
            <span className={`p3-chip ${reachedNow ? "is-ok" : ""}`}>
              {reachedNow ? "已达标" : aligned ? "握紧摘果" : "移向苹果"}
            </span>
          </div>
        </div>
      </section>

      <div className="p3-footer">
        <button
          type="button"
          className="p3-btn is-secondary"
          onClick={() => setPaused((v) => !v)}
        >
          {paused ? <Play size={18} /> : <Pause size={18} />}
          {paused ? "继续" : "暂停"}
        </button>
        <button
          type="button"
          className="p3-btn is-primary"
          onClick={() => finishAndEvaluate(harvestedRef.current)}
        >
          结束并结算
        </button>
      </div>

      <BottomSheet
        open={infoOpen}
        title="抓取苹果游戏说明"
        tone="dark"
        onClose={() => setInfoOpen(false)}
      >
        <InfoList
          rows={[
            { label: "数据来源", value: isMock ? "仿真测试源" : `视觉 · ${facing === "front" ? "前置" : "后置"}摄像头` },
            { label: "空间对准", value: "将掌心移至苹果光环内即可触发抓握" },
            { label: "抓握得分", value: `握拳 ≥ ${targetFlexDeg}° 保持 0.35s 抓住，张手 ≤ ${OPEN_RELEASE_DEG}° 落篮` },
            { label: "未接入通道", value: "张力、IMU（纯视觉端侧解算）" },
          ]}
        />
        <p className="sheet-note">结束后自动生成端侧五维生物力学报告，支持本地档案保存与 3D 动作回放。</p>
      </BottomSheet>
    </div>
  );
}
