/**
 * Dev-only synthetic sequence scenarios for G61 preview.
 * Built strictly on top of C00 `experienceFixtures`. Never imported by production.
 */

import type { TrainingView } from "../../types/experience";
import { experienceFixtures } from "../fixtures/experience";

export interface G61Scenario {
  key: string;
  label: string;
  snapshot: TrainingView;
  caption: string | null;
  captionSpeaker: "ai" | "user" | "system";
  defaultDetailsOpen?: boolean;
}

export const G61_SEQUENCE: readonly G61Scenario[] = [
  {
    key: "speaking",
    label: "1. 正在播报",
    snapshot: {
      ...experienceFixtures.active,
      revision: 11,
      voice: "speaking",
      engine: "realtime",
      allowed: ["pause", "end", "mute", "change_view", "repeat_demo", "change_engine"],
    },
    caption: "慢慢屈曲食指，保持两秒再舒展打开。",
    captionSpeaker: "ai",
  },
  {
    key: "interrupt",
    label: "2. 用户打断",
    snapshot: {
      ...experienceFixtures.active,
      revision: 12,
      voice: "listening",
      engine: "realtime",
      allowed: ["pause", "end", "mute", "change_view", "repeat_demo", "change_engine"],
    },
    caption: "等一下，我手指有点发麻。",
    captionSpeaker: "user",
  },
  {
    key: "safetyPaused",
    label: "3. 风险暂停",
    snapshot: {
      ...experienceFixtures.safetyPaused,
      revision: 13,
      voice: "off",
      engine: "off",
      allowed: ["end", "feedback"],
    },
    caption: "已风险暂停并冻结计次，请先停止动作并休息。",
    captionSpeaker: "system",
  },
  {
    key: "ended",
    label: "4. 结束",
    snapshot: {
      ...experienceFixtures.complete,
      revision: 14,
      completedReps: 2,
      targetReps: 5,
      remainingMs: 90000,
      hint: "已主动结束休息，可记录本次感受。",
      allowed: ["feedback"],
    },
    caption: "本轮已结束，记录感受后再决定下次安排。",
    captionSpeaker: "system",
  },
];

export const G61_EXTRA_VOICE_STATES: readonly G61Scenario[] = [
  {
    key: "connecting",
    label: "连接中",
    snapshot: {
      ...experienceFixtures.active,
      revision: 21,
      voice: "connecting",
      engine: "realtime",
    },
    caption: null,
    captionSpeaker: "system",
  },
  {
    key: "fallback",
    label: "已回退级联",
    snapshot: {
      ...experienceFixtures.active,
      revision: 22,
      voice: "fallback",
      engine: "cascade",
    },
    caption: "实时语音波动，已切换至级联语音。",
    captionSpeaker: "system",
    defaultDetailsOpen: true,
  },
  {
    key: "offline",
    label: "离线本地",
    snapshot: {
      ...experienceFixtures.offline,
      revision: 23,
    },
    caption: "已离线，保留屏幕暂停与结束。",
    captionSpeaker: "system",
  },
  {
    key: "muted",
    label: "主动关麦",
    snapshot: {
      ...experienceFixtures.active,
      revision: 24,
      voice: "off",
      engine: "off",
      allowed: ["pause", "end", "unmute", "change_view", "repeat_demo", "change_engine"],
    },
    caption: null,
    captionSpeaker: "system",
  },
  {
    key: "paused",
    label: "手动暂停",
    snapshot: {
      ...experienceFixtures.active,
      revision: 25,
      phase: "paused",
      voice: "off",
      engine: "off",
      hint: "已暂停，确认无不适并重新就位后可恢复。",
      allowed: ["request_resume", "end", "unmute", "change_hand"],
    },
    caption: null,
    captionSpeaker: "system",
  },
];
