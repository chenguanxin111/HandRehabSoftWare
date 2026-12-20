/**
 * Declarative Intelligent UI block types.
 * Strictly aligned with backend `app/models/schemas.py` with optional frontend-only
 * extensions documented in `dev-docs/report/intelligent-ui-codex-interface.md`.
 */

import type { FingerStatus, TrainingHand } from "../../types/protocol";

export type VisualId =
  | "finger_rom_arc"
  | "hand_posture_compare"
  | "pinch_o_ring"
  | "neighbor_tendon_coupling"
  | "extension_full_cycle"
  | "camera_framing_guide"
  | "warm_soak_thermometer"
  | "rehab_pathway_flow"
  | "daily_session_rhythm"
  | "recovery_pacing_rhythm"
  | "five_finger_hand_map";

export interface VisualParams {
  hand?: TrainingHand | null;
  finger?: 0 | 1 | 2 | 3 | 4 | null;
  currentDeg?: number | null;
  minOpenDeg?: number | null;
  maxFlexDeg?: number | null;
  targetDeg?: number | null;
  issue?: "distance" | "lighting" | "occlusion" | null;
  /** Optional active stage (1..3) for `rehab_pathway_flow`. */
  stage?: 1 | 2 | 3 | null;
  /** Optional per-finger status colors for `five_finger_hand_map`. */
  fingerStatus?: readonly (FingerStatus | "none")[] | null;
}

export interface MetricHighlight {
  label: string;
  value: string;
}

export interface SingleFingerSpotlight {
  targetFinger: 1 | 2 | 3 | 4;
  minOpenDeg: number;
  maxFlexDeg: number;
}

export interface CheckinOption {
  label: string;
  sendText: string;
}

export interface VisualExplainerBlock {
  type: "visual_explainer";
  visualId: VisualId;
  title: string;
  caption: string;
  params?: VisualParams;
}

export interface MetricSpotlightBlock {
  type: "metric_spotlight";
  title: string;
  hand?: TrainingHand | null;
  highlights?: MetricHighlight[];
  fingerRom?: number[] | null;
  /** Frontend-hydrated per-finger status mirroring 手部状态. */
  fingerStatus?: readonly (FingerStatus | "none")[] | null;
  singleFinger?: SingleFingerSpotlight | null;
  cta?: "archive" | "single_finger" | "calibrate" | null;
  ctaFinger?: 1 | 2 | 3 | 4 | null;
}

export interface QuickCheckinBlock {
  type: "quick_checkin";
  prompt: string;
  options: CheckinOption[];
}

export interface GuidedStepTimerBlock {
  type: "guided_step_timer";
  title: string;
  steps: string[];
  timerSec?: number | null;
  visualId?: VisualId | null;
  params?: VisualParams;
}

export type UiBlock =
  | VisualExplainerBlock
  | MetricSpotlightBlock
  | QuickCheckinBlock
  | GuidedStepTimerBlock;
