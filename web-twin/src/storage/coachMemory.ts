import { captureLogin, loadAuthSession, scopedStorageKey } from "./authStore";
import { loadServerUrl, getCloudAuthHeaders } from "../adapters/backendClient";
import { rememberMinutes, statedMinutes, choices, readMinutes } from "./coachPreferences";
import type { TrainingHand } from "../types/protocol";
import type { FourFinger } from "../training/fingerMetrics";
import { hasDiscomfort } from "../training/triage";

export const reasons = { pace: "节奏太快", tracking: "取景困难", time: "时间不足", discomfort: "身体不适" } as const;
export type Preference = {
  view?: "guided" | "table_tennis" | null;
  finger?: FourFinger | null;
  reason?: keyof typeof reasons | null;
  minutes?: number | null;
  source?: "settings" | "chat" | "feedback" | null;
};
export type CoachMemory = Preference & {
  enabled: boolean; revision: number; updatedAt: number; dirty?: boolean;
};
const key = (hand: TrainingHand) => scopedStorageKey("handrehab.coach.memory.v1." + hand);
export function readMemory(hand: TrainingHand): CoachMemory {
  try {
    const raw = localStorage.getItem(key(hand));
    if (raw) return JSON.parse(raw);
  } catch { /* private browser */ }
  return { enabled: true, revision: 0, updatedAt: 0, minutes: readMinutes(hand) };
}

function persist(hand: TrainingHand, next: CoachMemory) {
  localStorage.setItem(key(hand), JSON.stringify(next));
  rememberMinutes(hand, next.enabled ? next.minutes ?? null : null);
  window.dispatchEvent?.(new Event("coach-memory"));
}

export function updateMemory(hand: TrainingHand, patch: Preference | "clear" | "disable" | "enable") {
  const old = readMemory(hand);
  if (!old.enabled && typeof patch !== "string") return;
  const next = typeof patch === "string" ? { enabled: patch === "enable" || (patch === "clear" && old.enabled) }
    : { ...old, ...patch };
  persist(hand, { ...next, revision: old.revision, updatedAt: Date.now(), dirty: true });
  void syncMemory(hand);
}

// The server owns the revision. On conflict a deletion wins, but stale values
// must not silently restore preferences cleared on another device.
const queues = new Map<string, Promise<void>>();
export function syncMemory(hand: TrainingHand) {
  const scope = key(hand);
  const current = captureLogin();
  const job = (queues.get(scope) ?? Promise.resolve()).then(() => {
    if (current()) return syncOne(hand, current);
  }).finally(() => {
    if (queues.get(scope) === job) queues.delete(scope);
  });
  queues.set(scope, job);
  return job;
}

async function syncOne(hand: TrainingHand, current: () => boolean) {
  if (loadAuthSession()?.loginMode !== "cloud") return;
  const before = localStorage.getItem(key(hand));
  const { dirty, ...snapshot } = readMemory(hand);
  const url = loadServerUrl() + "/api/agent/preferences/" + hand;
  const headers = { ...getCloudAuthHeaders(), "Content-Type": "application/json" };
  const unchanged = () => current() && before === localStorage.getItem(key(hand));
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 7000);
  try {
    const put = (revision: number) => fetch(url, {method:"PUT", headers,
      body: JSON.stringify({...snapshot, revision}), signal:controller.signal});
    const get = () => fetch(url, {headers, signal:controller.signal});
    let res = await (dirty ? put(snapshot.revision) : get());
    if (!current()) return;
    if (res.status === 409 && unchanged()) {
      res = await get();
      if (res.ok && !snapshot.source) {
        const remote = await res.json() as CoachMemory;
        if (!unchanged()) return;
        res = await put(remote.revision);
      }
    }
    if (!res.ok) return;
    const saved: CoachMemory = await res.json();
    if (!current()) return;
    if (unchanged() && (dirty || saved.revision > snapshot.revision)) {
      persist(hand, dirty ? {...saved, updatedAt:snapshot.updatedAt} : saved);
    } else if (dirty && !unchanged()) {
      const latest = readMemory(hand);
      if (latest.dirty && latest.revision === snapshot.revision) {
        persist(hand, {...latest, revision: saved.revision});
      }
    }
  } catch { /* Keep offline edits pending until reconnection. */ }
  finally { window.clearTimeout(timer); }
}

export function preferenceFromText(text: string): Preference | null {
  if (/别记|不记|不用记|不要记|不保存|不喜欢|不想打/.test(text)) return null;
  const next: Preference = {};
  if (hasDiscomfort(text)) return { reason: "discomfort", source: "feedback" };
  if (/太快|慢一点|跟不上/.test(text)) next.reason = "pace";
  else if (/取景失败|追踪不到|总是丢手|画面不全/.test(text)) next.reason = "tracking";
  else if (/时间不够|时间不足|没时间/.test(text)) next.reason = "time";
  if (/喜欢|更想|偏好|以后|记住/.test(text)) {
    if (/打球|乒乓|回球/.test(text)) next.view = "table_tennis";
    else if (/跟练|安静/.test(text)) next.view = "guided";
    const n = statedMinutes(text);
    if (choices.some(v => v === n)) next.minutes = n;
    const finger = fingerFromText(text);
    if (finger) next.finger = finger;
  }
  return Object.keys(next).length ? { ...next, source: "chat" } : null;
}

export function fingerFromText(text: string): FourFinger | undefined {
  const i = ["食指","中指","无名指","小指"].findIndex(name => text.includes(name));
  return i < 0 ? undefined : (i + 1) as FourFinger;
}

export function memoryLabel(m: Preference) {
  return [m.view === "table_tennis" ? "指尖乒乓" : m.view ? "安静跟练" : "",
    m.finger && ["", "食指","中指","无名指","小指"][m.finger],
    m.minutes && m.minutes + " 分钟", m.reason && reasons[m.reason]].filter(Boolean).join(" · ");
}
