/**
 * Minimal read-only display props for G72 `TodayPlan` and `PlanReview`.
 * Reuses C00 types from `../../../types/experience`.
 */

import type {
  Hand,
  IntentEvent,
  TargetFinger,
  ViewMode,
} from "../../../types/experience";

export type PlanStatusKind =
  | "uncalibrated"
  | "adopted"
  | "candidate_diff"
  | "declined"
  | "pending_sync"
  | "conflict"
  | "revoked";

export interface TodayTaskViewItem {
  taskId: string;
  title: string;
  view: Exclude<ViewMode, "glove_preview">;
  targetReps: number;
  completedReps: number;
  estMinutes: number;
  goalLabel: string;
}

export interface TodayPlanData {
  sessionId: string | null;
  revision: number;
  hand: Hand;
  finger: TargetFinger | null;
  status: PlanStatusKind;
  sourceLabel: string;
  planTitle: string;
  preferredMinutes: number | null;
  totalEstMinutes: number | null;
  remainingEstMinutes: number | null;
  note: string | null;
  tasks: readonly TodayTaskViewItem[];
}

export interface TodayPlanProps {
  data: TodayPlanData;
  onIntent: (event: IntentEvent) => void;
}

export interface PlanComparisonField {
  key: string;
  label: string;
  currentValue: string;
  candidateValue: string;
  changed: boolean;
}

export interface PlanReviewData {
  planId: string;
  currentVersion: number | null;
  candidateVersion: number;
  hand: Hand;
  status: PlanStatusKind;
  sourceLabel: string;
  preferredMinutes: number | null;
  reasonText: string;
  fields: readonly PlanComparisonField[];
  evidenceLabel: string | null;
}

export interface PlanReviewProps {
  data: PlanReviewData;
  onIntent: (event: IntentEvent) => void;
  onRequestLighter?: () => void;
}
