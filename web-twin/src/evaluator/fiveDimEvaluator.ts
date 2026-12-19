/**
 * 端侧纯 TypeScript 五维生物力学评估引擎（M3 核心自研模块，零网络、纯确定性）：
 *
 * 医学与康复运动学参考口径：
 * - ROM（活动度）：参考 ASSH 总主动活动度（TAM）与 AAOS 手部关节主动屈曲范围，结合单目视觉有效分辨区间计算 5~95 分位有效行程；
 * - Smoothness（流畅度）：参考 Balasubramanian 无量纲对数急动度（LDLJ）思想，对 15-DOF 角度时间序列做幅值与时长归一化；
 * - Synergy（协同性）：整手模式看四指屈伸步调相关性与离散度；对指模式参考手指独立性指数（Individuation Index）衡量非目标指伴随弯曲；
 * - Compensation（抗代偿）：统计腕部平移漂移（wristPos）、掌面异常翻转（palmQuat）及 4~12Hz 震颤频段能量；
 * - Completion（完成度）：基于任务目标达标率与有效保持比例；
 * - ClinicalRef（量表启发式映射）：明确标注为基于运动学特征的启发式参考，不构成医疗诊断。
 */

import type {
  AssessmentEvidence,
  ClinicalRef,
  DataHonesty,
  FingerStatus,
  FiveDimAssessment,
  FiveDimScores,
  HandStateFrame,
  Quat4,
  TaskMode,
  UserFeedback,
} from "../types/protocol";
import { FINGER_NAMES_ZH } from "../twin/handKinematics";
import type { HandBaseline } from "../training/baselineStore";
import {
  FINGER_REFERENCE_ROM_DEG,
  FOUR_FINGERS,
  fingerMeanAngle,
  handFlexion,
  statusFromRatio,
  type FourFinger,
} from "../training/fingerMetrics";

const MIN_EVAL_CONFIDENCE = 0.3;
const MIN_BASELINE_ROM_DEG = 10;

export interface TaskEvaluationMetrics {
  completedReps: number;
  targetReps: number;
  /** 有效保持达标比例（0~1），未提供时按达标率估算。 */
  heldRatio?: number;
  /** 对指模式下的主要目标指（未提供时综合评估 4 指独立性）。 */
  pinchFocusFinger?: FourFinger;
}

export interface EvaluateSessionInput {
  singleFinger?: FiveDimAssessment["singleFinger"];
  sessionId: string;
  mode: TaskMode;
  frames: readonly HandStateFrame[];
  baseline?: HandBaseline | null;
  taskMetrics: TaskEvaluationMetrics;
  durationSec?: number;
  userFeedback?: Partial<UserFeedback>;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(p, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const w = idx - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i];
  return sum / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  let acc = 0;
  for (let i = 0; i < values.length; i += 1) {
    const d = values[i] - avg;
    acc += d * d;
  }
  return Math.sqrt(acc / values.length);
}

/** 两个单位四元数之间的最小夹角（度）。 */
function quatAngleDeg(a: Quat4, b: Quat4): number {
  const dot = Math.abs(
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
  );
  return (2 * Math.acos(clamp(dot, 0, 1)) * 180) / Math.PI;
}

/** 1. 活动度（ROM）：5 指 5%~95% 有效屈伸行程 + 单指状态 + 最弱手指。 */
function computeRomDimension(
  frames: readonly HandStateFrame[],
  baseline: HandBaseline | null | undefined,
  mode: TaskMode
): {
  score: number;
  fingerRom: [number, number, number, number, number];
  fingerStatus: [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ];
  weakestFinger: number;
  evidence: AssessmentEvidence;
} {
  const fingerRom: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  const fingerRatios: number[] = [0, 0, 0, 0, 0];
  const fingerStatus: [
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
    FingerStatus,
  ] = ["green", "green", "green", "green", "green"];

  for (let f = 0; f < 5; f += 1) {
    const series = frames
      .map((fr) => fingerMeanAngle(fr.angles15, f))
      .sort((a, b) => a - b);
    const span = Math.max(0, percentile(series, 0.95) - percentile(series, 0.05));
    fingerRom[f] = round1(span);

    // 对指模式下非目标指本身要求放松，参考基准以 0.72 倍折算避免误伤
    const modeFactor = mode === "twin_pinch" ? 0.72 : 1.0;
    const refRom = FINGER_REFERENCE_ROM_DEG[f] * modeFactor;
    const personal = baseline?.fingerRom[f] ?? 0;
    const targetRom =
      personal > MIN_BASELINE_ROM_DEG
        ? Math.min(refRom, Math.max(refRom * 0.75, personal))
        : refRom;
    const ratio = targetRom > 1e-3 ? span / targetRom : 0;
    fingerRatios[f] = clamp(ratio, 0, 1.15);
    fingerStatus[f] = statusFromRatio(ratio);
  }

  // 选出最弱手指（优先红灯，再黄灯；若全绿则为 -1）
  let weakestFinger = -1;
  let worstRatio = Number.POSITIVE_INFINITY;
  for (let f = 0; f < 5; f += 1) {
    if (fingerStatus[f] !== "green" && fingerRatios[f] < worstRatio) {
      worstRatio = fingerRatios[f];
      weakestFinger = f;
    }
  }

  // 整体 ROM 得分：四指占比 84%，拇指占比 16%（防止拇指单目遮挡过度拉低整手评分）
  const fourAvg =
    (fingerRatios[1] + fingerRatios[2] + fingerRatios[3] + fingerRatios[4]) / 4;
  const weightedRatio = clamp(fourAvg * 0.84 + fingerRatios[0] * 0.16, 0, 1.05);
  const score = round1(clamp(weightedRatio * 96, 15, 100));

  const summary =
    weakestFinger >= 0
      ? `${FINGER_NAMES_ZH[weakestFinger]}有效屈伸幅度偏弱（${fingerRom[weakestFinger]}°），其余手指可达参考范围 ${Math.round(fourAvg * 100)}%。`
      : `五指主动屈伸行程均衡，四指平均达参考范围 ${Math.round(fourAvg * 100)}%。`;

  return {
    score,
    fingerRom,
    fingerStatus,
    weakestFinger,
    evidence: {
      dimension: "rom",
      summary,
      metrics: {
        weakFinger: weakestFinger,
        avgFourRomDeg: round1(
          (fingerRom[1] + fingerRom[2] + fingerRom[3] + fingerRom[4]) / 4
        ),
        thumbRomDeg: fingerRom[0],
      },
    },
  };
}

/** 2. 流畅度（Smoothness）：基于无量纲急动度（LDLJ 思想）与高频抖动抑制。 */
function computeSmoothnessDimension(frames: readonly HandStateFrame[]): {
  score: number;
  evidence: AssessmentEvidence;
} {
  if (frames.length < 6) {
    return {
      score: 70,
      evidence: {
        dimension: "smoothness",
        summary: "有效采样帧数较少，暂以基础流畅度估计。",
        metrics: { validFrames: frames.length },
      },
    };
  }

  // 提取整手屈曲轨迹及其时间步长
  const vals = frames.map((f) => handFlexion(f.angles15));
  const tsSec = frames.map((f) => f.ts / 1000);
  const sorted = [...vals].sort((a, b) => a - b);
  const amplitude = Math.max(12, percentile(sorted, 0.95) - percentile(sorted, 0.05));

  // 一阶速度、二阶加速度、三阶急动度（jerk）
  const vel: number[] = [];
  const dtArr: number[] = [];
  for (let i = 1; i < vals.length; i += 1) {
    const dt = clamp(tsSec[i] - tsSec[i - 1], 0.012, 0.15);
    dtArr.push(dt);
    vel.push((vals[i] - vals[i - 1]) / dt);
  }
  const acc: number[] = [];
  for (let i = 1; i < vel.length; i += 1) {
    const dt = 0.5 * (dtArr[i] + dtArr[i - 1]);
    acc.push((vel[i] - vel[i - 1]) / dt);
  }
  const jerk: number[] = [];
  let jerkSqIntegral = 0;
  let totalDt = 0;
  for (let i = 1; i < acc.length; i += 1) {
    const dt = 0.5 * (dtArr[i] + dtArr[i + 1] || dtArr[i]);
    const j = (acc[i] - acc[i - 1]) / dt;
    jerk.push(j);
    jerkSqIntegral += j * j * dt;
    totalDt += dt;
  }

  // 归一化急动度 RMS 相对于运动幅度（平滑 0.4Hz 正弦 ~ 18~35，剧烈抖动 > 350）
  const rmsJerk = totalDt > 1e-4 ? Math.sqrt(jerkSqIntegral / totalDt) : 0;
  const normJerk = rmsJerk / amplitude;

  // 对数映射：log1p(normJerk) 在平滑运动约 2.8~4.2，顿挫/高频抖动约 5.5~8.5
  const logJerk = Math.log1p(normJerk);
  // 检测相邻帧速度方向高频翻转率（震颤/锯齿特征）
  let signFlips = 0;
  let significantSteps = 0;
  for (let i = 1; i < vel.length; i += 1) {
    if (Math.abs(vel[i]) > 18 && Math.abs(vel[i - 1]) > 18) {
      significantSteps += 1;
      if (vel[i] * vel[i - 1] < 0) signFlips += 1;
    }
  }
  const flipRate = significantSteps > 0 ? signFlips / significantSteps : 0;

  // 平滑基准：logJerk <= 4.3 得 95~98 分，每超出 1.0 扣约 18 分，再叠加抖动翻转惩罚
  const jerkPenalty = Math.max(0, logJerk - 4.2) * 19;
  const flipPenalty = flipRate * 42;
  const score = round1(clamp(97 - jerkPenalty - flipPenalty, 15, 100));

  const summary =
    score >= 82
      ? "动作过渡连贯平稳，急动度处于理想区间。"
      : score >= 62
        ? "动作整体可控，但中段存在轻度停顿或细微抖动。"
        : "检测到明显顿挫或高频颤动，建议放慢节拍循序练习。";

  return {
    score,
    evidence: {
      dimension: "smoothness",
      summary,
      metrics: {
        logNormJerk: round1(logJerk),
        flipRatePct: round1(flipRate * 100),
      },
    },
  };
}

/** 3. 协同性（Synergy）：整手看四指同步性，对指看目标指分离度（防非目标指伴随弯曲）。 */
function computeSynergyDimension(
  frames: readonly HandStateFrame[],
  mode: TaskMode,
  pinchFocusFinger?: FourFinger
): {
  score: number;
  evidence: AssessmentEvidence;
} {
  if (frames.length < 4) {
    return {
      score: 72,
      evidence: {
        dimension: "synergy",
        summary: "有效帧数较少，暂以基础协同分估计。",
        metrics: {},
      },
    };
  }

  if (mode === "twin_pinch") {
    // 对指模式：找出活跃度最高的目标指（或使用指定指），比较其与其余三指的活动分离度
    const fingerSpans = FOUR_FINGERS.map((f) => {
      const s = frames.map((fr) => fingerMeanAngle(fr.angles15, f)).sort((a, b) => a - b);
      return percentile(s, 0.95) - percentile(s, 0.05);
    });
    const fingerMeans = FOUR_FINGERS.map((f) =>
      mean(frames.map((fr) => fingerMeanAngle(fr.angles15, f)))
    );

    let activeIdx = 0;
    if (pinchFocusFinger) {
      activeIdx = FOUR_FINGERS.indexOf(pinchFocusFinger);
    } else {
      for (let i = 1; i < fingerSpans.length; i += 1) {
        if (fingerSpans[i] > fingerSpans[activeIdx]) activeIdx = i;
      }
    }

    const activeSpan = Math.max(12, fingerSpans[activeIdx]);
    const otherSpans = fingerSpans.filter((_, idx) => idx !== activeIdx);
    const otherMeans = fingerMeans.filter((_, idx) => idx !== activeIdx);
    const otherAvgSpan = mean(otherSpans);
    const otherAvgFlex = mean(otherMeans);

    // 伴随运动比（enslaving ratio）：越接近 0 说明分离度越好
    const enslavingRatio = otherAvgSpan / activeSpan;
    const restingFlexPenalty = Math.max(0, otherAvgFlex - 18) * 0.9;
    const score = round1(
      clamp(96 - enslavingRatio * 52 - restingFlexPenalty, 18, 100)
    );

    const summary =
      score >= 80
        ? "对指时其余三指保持良好放松，手指独立分离度理想。"
        : "对指过程中其余手指伴随弯曲较明显，建议放慢并主动放松非目标指。";

    return {
      score,
      evidence: {
        dimension: "synergy",
        summary,
        metrics: {
          enslavingRatio: round1(enslavingRatio),
          nonTargetMeanDeg: round1(otherAvgFlex),
        },
      },
    };
  }

  // 整手模式（五指伸展 / 抓取苹果 / 基线评估）：统计每一帧四指屈曲角之间的标准差均值
  const frameSpreads: number[] = [];
  for (let i = 0; i < frames.length; i += 1) {
    const fAngles = FOUR_FINGERS.map((f) => fingerMeanAngle(frames[i].angles15, f));
    frameSpreads.push(stdDev(fAngles));
  }
  const avgSpread = mean(frameSpreads);
  // 同步四指标准差 <= 5° 得 95+ 分，超过 25° 明显扣分
  const score = round1(clamp(98 - Math.max(0, avgSpread - 3.5) * 2.4, 20, 100));

  const summary =
    score >= 82
      ? "食指至小指屈伸步调一致，整手协同良好。"
      : `四指同步离散度偏大（平均差 ${round1(avgSpread)}°），部分手指滞后。`;

  return {
    score,
    evidence: {
      dimension: "synergy",
      summary,
      metrics: { avgFingerSpreadDeg: round1(avgSpread) },
    },
  };
}

/** 4. 抗代偿（Compensation）：腕部漂移 + 掌面异常翻转 + 4~12Hz 微颤能量。 */
function computeCompensationDimension(frames: readonly HandStateFrame[]): {
  score: number;
  evidence: AssessmentEvidence;
} {
  if (frames.length < 5) {
    return {
      score: 75,
      evidence: {
        dimension: "compensation",
        summary: "有效帧数较少，暂以基础抗代偿分估计。",
        metrics: {},
      },
    };
  }

  // (a) 腕部位置漂移标准差（归一化坐标）
  const wx = frames.map((f) => f.wristPos[0]);
  const wy = frames.map((f) => f.wristPos[1]);
  const wristDrift = Math.hypot(stdDev(wx), stdDev(wy));

  // (b) 掌面姿态偏离中位基准的平均角度（度）
  const refQuat = frames[Math.floor(frames.length / 2)].palmQuat;
  const palmDeviations = frames.map((f) => quatAngleDeg(f.palmQuat, refQuat));
  const palmFlipStd = stdDev(palmDeviations);

  // (c) 高频微颤能量（二阶差分幅值：对 4~12Hz 震颤高敏感，对 0.4Hz 正常慢动作近零）
  const flex = frames.map((f) => handFlexion(f.angles15));
  const secondDiffs: number[] = [];
  for (let i = 1; i < flex.length - 1; i += 1) {
    const d2 = Math.abs(flex[i + 1] - 2 * flex[i] + flex[i - 1]);
    secondDiffs.push(d2);
  }
  const tremorEnergy = mean(secondDiffs);

  const wristPenalty = Math.max(0, wristDrift - 0.14) * 90;
  const palmPenalty = Math.max(0, palmFlipStd - 14) * 1.1;
  const tremorPenalty = Math.max(0, tremorEnergy - 1.4) * 6.5;

  const score = round1(
    clamp(97 - wristPenalty - palmPenalty - tremorPenalty, 15, 100)
  );

  const summary =
    score >= 82
      ? "腕部与前臂稳定，未见明显借力代偿或异常微颤。"
      : tremorPenalty > wristPenalty && tremorPenalty > 10
        ? "检测到动作末段存在高频抖动，建议放松肩肘并缩短单组时长。"
        : "手腕存在一定幅度借力晃动，训练时可将前臂轻靠桌面稳定。";

  return {
    score,
    evidence: {
      dimension: "compensation",
      summary,
      metrics: {
        wristDriftNorm: round1(wristDrift),
        palmFlipStdDeg: round1(palmFlipStd),
        tremorIndex: round1(tremorEnergy),
      },
    },
  };
}

/** 5. 完成度（Completion）：目标完成率 + 有效保持比例。 */
function computeCompletionDimension(metrics: TaskEvaluationMetrics): {
  score: number;
  evidence: AssessmentEvidence;
} {
  const target = Math.max(1, metrics.targetReps);
  const ratio = clamp(metrics.completedReps / target, 0, 1);
  const heldRatio =
    metrics.heldRatio !== undefined
      ? clamp(metrics.heldRatio, 0, 1)
      : Math.min(1, ratio * 0.9 + 0.1);

  const raw = ratio * 82 + heldRatio * 18;
  const score = round1(clamp(raw, metrics.completedReps > 0 ? 25 : 10, 100));

  const summary =
    ratio >= 0.95
      ? `已完成全部目标（${metrics.completedReps}/${target}），达标保持充分。`
      : `已完成 ${metrics.completedReps}/${target} 次有效动作，可循序渐进补足组数。`;

  return {
    score,
    evidence: {
      dimension: "completion",
      summary,
      metrics: {
        completedReps: metrics.completedReps,
        targetReps: target,
        completionPct: round1(ratio * 100),
      },
    },
  };
}

/** 基于五维运动学特征的临床量表启发式映射（明确非医疗诊断）。 */
function mapClinicalReference(
  overall: number,
  dimensions: FiveDimScores
): ClinicalRef {
  const kinematicComposite =
    overall * 0.55 + dimensions.rom * 0.25 + dimensions.synergy * 0.2;

  let brunnstromStage: string;
  if (kinematicComposite >= 88 && dimensions.smoothness >= 80) {
    brunnstromStage = "Ⅵ 期";
  } else if (kinematicComposite >= 74 && dimensions.synergy >= 70) {
    brunnstromStage = "Ⅴ 期";
  } else if (kinematicComposite >= 56) {
    brunnstromStage = "Ⅳ 期";
  } else if (kinematicComposite >= 38) {
    brunnstromStage = "Ⅲ 期";
  } else {
    brunnstromStage = "Ⅱ 期";
  }

  // FMA-UE（满分 66）：将运动学综合分线性保守映射至 [16, 64] 参考区间
  const fmaUeEstimate = Math.round(
    clamp(14 + (kinematicComposite / 100) * 50, 14, 65)
  );

  return {
    brunnstromStage,
    fmaUeEstimate,
    fmaUeMax: 66,
  };
}

function buildDataHonesty(frames: readonly HandStateFrame[]): DataHonesty {
  const sources = new Set<string>();
  let hasTension = false;
  let hasImu = false;
  for (let i = 0; i < frames.length; i += 1) {
    sources.add(frames[i].source);
    if (frames[i].tension5 !== null) hasTension = true;
    if (frames[i].imu !== null) hasImu = true;
  }
  const sourcesUsed = Array.from(sources);
  const missingChannels: string[] = [];
  if (!hasTension) missingChannels.push("tension5");
  if (!hasImu) missingChannels.push("imu");

  const isMockOnly = sourcesUsed.every((s) => s === "mock_glove");
  const note = !sourcesUsed.length ? "没有有效运动帧，不生成评估。" : isMockOnly
    ? "本次评估来源于仿真测试数据流（非真实传感器），仅用于功能演示。"
    : missingChannels.length > 0
      ? "本次评估完全基于端侧视觉 15-DOF 关节角序列计算，未接入实体手套张力与 IMU 通道。"
      : "本次评估结合多模态关节角、张力与 IMU 通道计算。";

  return { sourcesUsed, missingChannels, note };
}

/** 端侧五维生物力学评估主入口（纯函数，确定性输出）。 */
export function evaluateFiveDim(input: EvaluateSessionInput): FiveDimAssessment {
  const validFrames = input.frames.filter(
    (frame) => frame.confidence >= MIN_EVAL_CONFIDENCE
  );

  const computedDuration =
    input.durationSec !== undefined
      ? Math.max(0, input.durationSec)
      : validFrames.length >= 2
        ? Math.max(
            0,
            (validFrames[validFrames.length - 1].ts - validFrames[0].ts) / 1000
          )
        : 0;

  if (input.mode === "twin_single_finger") {
    // Only completion and measured target travel are applicable. Legacy numeric
    // slots remain wire compatible but are never used for scoring or planning.
    const measured = input.singleFinger;
    const spans: FiveDimAssessment["fingerRom"] = [0, 0, 0, 0, 0];
    if (measured?.range) spans[measured.targetFinger] = round1(measured.range.maxFlexDeg - measured.range.minOpenDeg);
    const completion = computeCompletionDimension(input.taskMetrics);
    return {
      sessionId: input.sessionId, mode: input.mode, singleFinger: measured,
      durationSec: round1(computedDuration), overall: completion.score,
      dimensions: { rom: 0, smoothness: 0, synergy: 0, compensation: 0, completion: completion.score },
      fingerRom: spans, fingerStatus: null,
      weakestFinger: -1, clinicalRef: null, evidence: [completion.evidence],
      userFeedback: {fatigue: 0, mood: "unknown", note: "", ...input.userFeedback},
      dataHonesty: buildDataHonesty(validFrames), syncStatus: "local_only",
    };
  }

  const romRes = computeRomDimension(validFrames, input.baseline, input.mode);
  const smoothRes = computeSmoothnessDimension(validFrames);
  const synergyRes = computeSynergyDimension(
    validFrames,
    input.mode,
    input.taskMetrics.pinchFocusFinger
  );
  const compRes = computeCompensationDimension(validFrames);
  const completionRes = computeCompletionDimension(input.taskMetrics);

  const dimensions: FiveDimScores = {
    rom: romRes.score,
    smoothness: smoothRes.score,
    synergy: synergyRes.score,
    compensation: compRes.score,
    completion: completionRes.score,
  };

  const overall = round1(
    clamp(
      dimensions.rom * 0.26 +
        dimensions.smoothness * 0.2 +
        dimensions.synergy * 0.2 +
        dimensions.compensation * 0.16 +
        dimensions.completion * 0.18,
      0,
      100
    )
  );

  const clinicalRef = mapClinicalReference(overall, dimensions);
  const dataHonesty = buildDataHonesty(validFrames);

  return {
    sessionId: input.sessionId,
    mode: input.mode,
    durationSec: round1(computedDuration),
    overall,
    dimensions,
    fingerRom: romRes.fingerRom,
    fingerStatus: romRes.fingerStatus,
    weakestFinger: romRes.weakestFinger,
    clinicalRef,
    evidence: [
      romRes.evidence,
      smoothRes.evidence,
      synergyRes.evidence,
      compRes.evidence,
      completionRes.evidence,
    ],
    userFeedback: {
      fatigue: input.userFeedback?.fatigue ?? 0,
      mood: input.userFeedback?.mood ?? "calm",
      note: input.userFeedback?.note ?? "",
    },
    dataHonesty,
    syncStatus: "local_only",
  };
}

/** 根据五维报告生成 3 条简短、可执行的康复建议（每条不超过 16 字，保持 P04 卡片清爽）。 */
export function buildShortRecommendations(
  assessment: FiveDimAssessment
): [string, string, string] {
  if (assessment.mode === "twin_single_finger") {
    const info = assessment.singleFinger;
    return [
      info ? `本次只记录${FINGER_NAMES_ZH[info.targetFinger]}屈伸` : "旧记录未注明目标指",
      info?.uncountedReasons.length ? "查看未计次原因后再调整取景" : "其他手指未评估，不做强弱比较",
      "记录练后感受，出现不适先暂停",
    ];
  }
  const tips: string[] = [];

  if (assessment.userFeedback.fatigue >= 4) {
    tips.push("体感偏累，下次适当减量休息");
  } else if (assessment.overall >= 82) {
    tips.push("保持当前强度，每日 2 组巩固");
  } else {
    tips.push("放慢动作节奏，优先做全幅度");
  }

  if (assessment.weakestFinger >= 0) {
    tips.push(`加强${FINGER_NAMES_ZH[assessment.weakestFinger]}主动伸展跟练`);
  } else if (assessment.dimensions.synergy < 75) {
    tips.push("对指练习时放松其余三指");
  } else {
    tips.push("结合抓取苹果游戏巩固握持");
  }

  if (assessment.dimensions.compensation < 75) {
    tips.push("前臂轻靠桌面，减少手腕借力");
  } else {
    tips.push("记录练后感受，出现不适先暂停");
  }

  return [tips[0], tips[1], tips[2]];
}

/** 顶卡单行鼓励语。 */
export function buildEncouragementLine(
  assessment: FiveDimAssessment,
  deltaFromLast: number | null
): string {
  if (deltaFromLast !== null && deltaFromLast >= 4) {
    return assessment.weakestFinger >= 0
      ? `${FINGER_NAMES_ZH[assessment.weakestFinger]}比上次更有进步！`
      : "动作比上次更舒展流畅了！";
  }
  if (assessment.overall >= 85) {
    return "五指协调流畅，状态非常棒！";
  }
  if (assessment.weakestFinger >= 0) {
    return `重点多关照${FINGER_NAMES_ZH[assessment.weakestFinger]}，稳步提升！`;
  }
  return "坚持每日轻柔跟练，手感会越来越顺！";
}
