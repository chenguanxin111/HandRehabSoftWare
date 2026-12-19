/** Synthetic UI fixtures only. Never import from production. */
import type { TrainingView } from "../../types/experience"

export const empty: TrainingView = {
  sessionId: null, revision: 0, hand: "right", finger: 1, view: "guided",
  phase: "idle", sourceLabel: "视觉 · 示例", hint: "先看示范，或校准右手食指",
  goalLabel: null, completedReps: null, targetReps: null, remainingMs: null,
  tracking: "unknown", engine: "off", voice: "off", allowed: ["calibrate", "repeat_demo", "change_hand"]
}
export const active: TrainingView = {
  ...empty, sessionId: "demo-r1", revision: 1, phase: "running", tracking: "ready",
  hint: "跟着示范慢慢松开食指", goalLabel: "右手食指 · 单指屈伸",
  completedReps: 2, targetReps: 5, remainingMs: 90000, engine: "realtime", voice: "listening",
  allowed: ["pause", "end", "mute", "change_view", "repeat_demo", "change_engine"]
}
export const wrongHand: TrainingView = {
  ...active, revision: 2, phase: "tracking_lost", tracking: "wrong_hand",
  hint: "请换回右手", allowed: ["pause", "end", "mute"]
}
export const lost: TrainingView = {
  ...wrongHand, tracking: "lost", hint: "请让指尖回到画面里"
}
export const safetyPaused: TrainingView = {
  ...active, revision: 3, phase: "safety_paused", voice: "off", engine: "off",
  hint: "已暂停，请先休息。可结束并记录不适。", allowed: ["end", "feedback"]
}
export const offline: TrainingView = {
  ...active, engine: "local", voice: "unavailable", hint: "已离线，仍可使用屏幕控制",
  allowed: ["pause", "end", "repeat_demo"]
}
export const preview: TrainingView = {
  ...empty, view: "glove_preview", sourceLabel: "动作预览 · 未连接设备",
  hint: "仅展示动作，不会记录训练", allowed: ["change_hand", "repeat_demo"]
}
export const complete: TrainingView = {
  ...active, phase: "ended", revision: 4, completedReps: 5, remainingMs: 0,
  tracking: "unknown", engine: "off", voice: "off", hint: "已完成本轮", allowed: ["feedback"]
}
export const pendingSync: TrainingView = {
  ...complete, hint: "已保存到本机，待联网同步"
}
export const revoked: TrainingView = {
  ...empty, revision: 5, hint: "该建议已撤回，请重新查看", allowed: []
}
export const experienceFixtures = { empty, active, wrongHand, lost, safetyPaused, offline, preview, pendingSync, revoked, complete } as const
