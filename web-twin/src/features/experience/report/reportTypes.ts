/**
 * Minimal read-only display props for G71 `SessionSummary` and `ProgressTrend`.
 * Reuses C00 types (`Hand`, `TargetFinger`, `Feedback`, `IntentEvent`, `ViewMode`)
 * from `../../../types/experience` without mutating shared contracts.
 *
 * All statistics, source tags, and comparability flags MUST be supplied by upstream
 * business logic — these components never compute clinical scores or infer efficacy.
 */

import type {
  Feedback,
  Hand,
  IntentEvent,
  TargetFinger,
  ViewMode,
} from "../../../types/experience";

export type SessionRecordKind =
  | "valid"
  | "empty"
  | "simulation"
  | "insufficient"
  | "incomparable";

export interface UncountedReasonItem {
  code: string;
  label: string;
  count: number;
}

export interface SessionSummaryData {
  sessionId: string | null;
  revision: number;
  kind: SessionRecordKind;
  hand: Hand | null;
  finger: TargetFinger | null;
  taskLabel: string | null;
  sourceLabel: string;
  completedReps: number | null;
  targetReps: number | null;
  activeDurationMs: number | null;
  stopReason: string | null;
  qualityNote: string | null;
  uncountedReasons: readonly UncountedReasonItem[];
  syncStatusLabel: string | null;
  initialFeedback?: Feedback | null;
}

export interface SessionSummaryProps {
  data: SessionSummaryData;
  /** True only when upstream allows saving user feedback for this session. */
  canSubmitFeedback?: boolean;
  onIntent: (event: IntentEvent) => void;
}

export type TrendComparability =
  | "comparable"
  | "empty"
  | "simulation"
  | "insufficient"
  | "incomparable";

export interface TrendSamplePoint {
  id: string;
  dateLabel: string;
  /** Externally computed comparable value (e.g. completedReps or observed range deg). */
  value: number;
}

export interface ProgressTrendData {
  comparability: TrendComparability;
  metricLabel: string;
  unit: string;
  sourceLabel: string;
  scopeLabel: string | null;
  reasonText: string | null;
  points: readonly TrendSamplePoint[];
}

export interface ProgressTrendProps {
  data: ProgressTrendData;
}

export const PREFERRED_VIEW_OPTIONS: readonly {
  value: Exclude<ViewMode, "glove_preview">;
  label: string;
}[] = [
  { value: "guided", label: "规范跟练" },
  { value: "table_tennis", label: "慢速回球" },
  { value: "orchard", label: "抓取苹果" },
];
