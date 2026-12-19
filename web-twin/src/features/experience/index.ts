/**
 * Public exports for `web-twin/src/features/experience/` (G00 / UI v1).
 */

export { FingerTargetVisual } from "./FingerTargetVisual";
export type { FingerTargetVisualProps } from "./FingerTargetVisual";

export { TrainingControlBar } from "./TrainingControlBar";
export type { TrainingControlBarProps } from "./TrainingControlBar";

export { TrainingStageCard } from "./TrainingStageCard";
export type { TrainingStageCardProps } from "./TrainingStageCard";

export {
  buildIntentEvent,
  deriveTrainingCardModel,
  FINGER_LABEL_ZH,
  formatRemainingTime,
  HAND_LABEL_ZH,
  VIEW_LABEL_ZH,
} from "./trainingCardModel";
export type {
  BadgeDescriptor,
  CardTheme,
  ControlDescriptor,
  DisabledReasonItem,
  MetricDescriptor,
  StatusTone,
  TrainingCardModel,
  VoiceStatusDescriptor,
} from "./trainingCardModel";

/* G61 exports */
export { VoiceStatusBar } from "./training/VoiceStatusBar";
export type { VoiceStatusBarProps } from "./training/VoiceStatusBar";

export { TrainingControls } from "./training/TrainingControls";
export type { TrainingControlsProps } from "./training/TrainingControls";

export {
  deriveEngineChoices,
  deriveMicControl,
  deriveVoiceState,
  ENGINE_LABELS_ZH,
} from "./training/voiceStatusModel";
export type {
  EngineChoiceDescriptor,
  MicControlDescriptor,
  VoiceEngineOption,
  VoiceStateDescriptor,
} from "./training/voiceStatusModel";

export { deriveTrainingControlsModel } from "./training/trainingControlsModel";
export type {
  G61ControlItem,
  TrainingControlsModel,
} from "./training/trainingControlsModel";

/* G71 exports */
export { SessionSummary } from "./report/SessionSummary";
export { ProgressTrend } from "./report/ProgressTrend";
export { PREFERRED_VIEW_OPTIONS } from "./report/reportTypes";
export type {
  ProgressTrendData,
  ProgressTrendProps,
  SessionRecordKind,
  SessionSummaryData,
  SessionSummaryProps,
  TrendComparability,
  TrendSamplePoint,
  UncountedReasonItem,
} from "./report/reportTypes";

/* G81 / C82 exports */
export { GlovePreview } from "./preview/GlovePreview";
export type { GlovePreviewProps } from "./preview/GlovePreview";
export { SingleFingerPreviewCanvas } from "../../twin/presentation/SingleFingerPreviewCanvas";
export type { SingleFingerPreviewCanvasProps } from "../../twin/presentation/SingleFingerPreviewCanvas";
export { GloveModel20CCanvas } from "../../twin/presentation/GloveModel20CCanvas";
export type {
  GloveModel20CCanvasProps,
  GloveViewPreset,
} from "../../twin/presentation/GloveModel20CCanvas";
export {
  computeGloveSequenceState,
  computeGloveTargetAngles,
  computeSingleFingerPreviewAngles,
  computeSingleFingerProgress,
  describeGloveMotionPhase,
  GLOVE_CYCLE_DURATION_SEC,
  GLOVE_MOTION_TIMING,
  GLOVE_PREVIEW_FINGERS,
  GLOVE_REPS_PER_FINGER,
  GLOVE_SEQUENCE_DURATION_SEC,
  GLOVE_TOTAL_REPS,
} from "../../twin/presentation/singleFingerMotion";
export type {
  GloveMotionPhaseInfo,
  GlovePreviewAction,
  GlovePreviewTarget,
  GloveSequenceState,
} from "../../twin/presentation/singleFingerMotion";

/* G72 exports */
export { TodayPlan } from "./home/TodayPlan";
export { PlanReview } from "./home/PlanReview";
export type {
  PlanComparisonField,
  PlanReviewData,
  PlanReviewProps,
  PlanStatusKind,
  TodayPlanData,
  TodayPlanProps,
  TodayTaskViewItem,
} from "./home/homePlanTypes";
