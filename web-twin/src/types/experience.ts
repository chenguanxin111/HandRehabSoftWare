/** UI v1. Read-only view data, independent of transport and persistence. */
import type { TrainingHand as Hand } from "./protocol"
import type { FourFinger as TargetFinger } from "../training/fingerMetrics"
export type { Hand, TargetFinger }
export type Phase = "idle" | "calibrating" | "ready" | "running" | "resting"
  | "tracking_lost" | "paused" | "safety_paused" | "ended"
export type ViewMode = "guided" | "table_tennis" | "orchard" | "glove_preview"
export type Intent = "archive" | "calibrate" | "adopt" | "decline" | "start" | "pause"
  | "request_resume" | "end" | "mute" | "unmute" | "change_view"
  | "change_hand" | "repeat_demo" | "feedback" | "change_engine"
export type TrainingView = Readonly<{
  sessionId: string | null
  revision: number
  hand: Hand
  finger: TargetFinger | null
  view: ViewMode
  phase: Phase
  sourceLabel: string
  hint: string
  goalLabel: string | null
  completedReps: number | null
  targetReps: number | null
  remainingMs: number | null
  tracking: "unknown" | "ready" | "wrong_hand" | "lost"
  engine: "realtime" | "cascade" | "local" | "off"
  voice: "off" | "connecting" | "listening" | "speaking" | "fallback" | "unavailable"
  allowed: readonly Intent[]
}>

export const EXPERIENCE_VERSION = 1 as const
export type Feedback = Readonly<{
  fatigue?: number | null
  discomfort?: boolean | null
  mood?: string | null
  preferredView?: Exclude<ViewMode, "glove_preview"> | null
  wantsAgain?: boolean | null
  note?: string
}>
type Payloads = {
  change_view: { view: ViewMode }
  change_hand: { hand: Hand }
  change_engine: { engine: TrainingView["engine"] | "auto" }
  adopt: { planId: string; version: number }
  decline: { planId: string; version: number }
  feedback: Feedback
}
export type IntentEvent = {
  [K in Intent]: Readonly<{
    sessionId: string | null
    revision: number
    intent: K
  } & (K extends keyof Payloads ? { payload: Payloads[K] } : { payload?: never })>
}[Intent]
export type TrainingViewProps = Readonly<{
  snapshot: TrainingView
  onIntent: (event: IntentEvent) => void
}>
export type CoachCard = Readonly<{
  hand?: Hand | null
  finger?: TargetFinger | null
  view?: "guided" | "table_tennis" | null
  basis?: string | null
  cardId: string
  kind: "safety" | "calibration" | "task" | "knowledge" | "review"
  title: string
  summary: string
  evidence: readonly string[]
  actions: readonly Intent[]
  expiresAt: number | null
}>
export type GameEvent = Readonly<{
  sessionId: string
  taskId: string
  eventId: string
  cycleId: string
  activeMs: number
  kind: "ready" | "flexed" | "returned" | "rep_valid" | "tracking_lost" | "frozen" | "reset"
}>
export type GameOutcome = Readonly<{
  sessionId: string
  cycleId: string
  outcome: "hit" | "miss" | "cancelled"
}>
export type GameViewProps = TrainingViewProps & Readonly<{
  event: GameEvent | null
  onOutcome: (result: GameOutcome) => void
}>
