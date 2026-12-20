import { roundsKey } from "../src/storage/tennisRounds";
import { generateOfflinePrescription, buildOfflineReply } from "../src/offlineAgent/ruleAssistant";
import { readMemory, updateMemory } from "../src/storage/coachMemory";
import { saveFingerCalibration } from "../src/training/baselineStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearAuthSession,
  saveAuthSession,
} from "../src/storage/authStore";
import {
  adoptPlan, flushPendingPrescriptionConfirms, loadPendingPrescriptionConfirms, queuePendingPrescriptionConfirm,
  compactFramesForCloud,
  hydrateReplayFrames,
  loadPendingDeletes,
  queueCloudDeleteAndFlush,
  syncAllForCurrentUser,
} from "../src/storage/cloudSync";
import {
  saveAdoptedPrescription, loadAdoptedPrescription,
  clearLocalArchive, loadArchiveEntries, saveRound, tennisRounds,
  loadReplayFrames,
  loadSessionRecords,
  saveCompletedSession,
} from "../src/storage/localArchive";
import { loadBaseline } from "../src/training/baselineStore";
import type { FiveDimAssessment, HandStateFrame } from "../src/types/protocol";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

function makeFrame(seq: number): HandStateFrame {
  return {
    v: 1,
    type: "hand_frame",
    ts: 1_760_000_000_000 + seq * 33,
    seq,
    sessionId: null,
    source: "vision_rear",
    handedness: "right",
    confidence: 0.94,
    angles15: [
      [25, 25, 25],
      [60, 60, 60],
      [65, 65, 65],
      [60, 60, 60],
      [55, 55, 55],
    ],
    palmQuat: [0, 0, 0, 1],
    wristPos: [0.5, 0.7, 0],
    landmarks21: Array.from({ length: 21 }, () => [0.5, 0.5, 0]),
    tension5: null,
    imu: null,
  };
}

function makeAssessment(sessionId: string, overall = 82): FiveDimAssessment {
  return {
    sessionId,
    mode: "twin_extension",
    durationSec: 20,
    overall,
    dimensions: {
      rom: 80,
      smoothness: 85,
      synergy: 82,
      compensation: 84,
      completion: 100,
    },
    fingerRom: [30, 62, 66, 60, 54],
    fingerStatus: ["green", "green", "green", "green", "green"],
    weakestFinger: -1,
    clinicalRef: { brunnstromStage: "V", fmaUeEstimate: 54, fmaUeMax: 66 },
    evidence: [],
    userFeedback: { fatigue: 2, mood: "calm", note: "" },
    dataHonesty: {
      sourcesUsed: ["vision_rear"],
      missingChannels: ["tension5", "imu"],
      note: "纯视觉模式",
    },
    syncStatus: "local_only",
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("cloudSync bidirectional archive sync", () => {
  beforeEach(() => {
    const ls = new MemoryStorage();
    vi.stubGlobal("window", {
      localStorage: ls,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal("localStorage", ls);
    clearAuthSession();
    saveAuthSession({
      token: "hrt_test",
      user: {
        userId: "patient01",
        username: "patient01",
        displayName: "康复用户 01",
        role: "patient",
      },
      loginMode: "cloud",
      loggedInAt: Date.now(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("discards a late response after switching logins without touching either queue", async () => {
    const login = (id: string) => saveAuthSession({ token:id, loginMode:"cloud", loggedInAt:1,
      user:{ userId:id, username:id, role:"patient", displayName:id } });
    const plan = generateOfflinePrescription({hand:"right"});
    login("a");
    saveAdoptedPrescription(plan,"right");
    queuePendingPrescriptionConfirm("right",plan,"evt-a");
    let finish!: (r: Response) => void;
    vi.stubGlobal("fetch",()=>new Promise<Response>(resolve=>{ finish=resolve; }));
    const pending = flushPendingPrescriptionConfirms();
    login("b");
    queuePendingPrescriptionConfirm("right",{...plan,prescriptionId:"other"},"evt-b");
    finish(Response.json({confirmed:true,version:2}));
    await pending;
    expect(loadAdoptedPrescription("right")).toBeNull();
    expect(loadPendingPrescriptionConfirms().map(q=>q.clientEventId)).toEqual(["evt-b"]);
    login("a");
    expect(loadPendingPrescriptionConfirms().map(q=>q.clientEventId)).toEqual(["evt-a"]);
  });

  it("does not activate rejected plans or keep a revoked pending plan", async ()=>{
    const plan = generateOfflinePrescription({hand:"right"});
    const old = {...plan,prescriptionId:"old"};
    saveAdoptedPrescription(old,"right");
    vi.stubGlobal("fetch",async()=>new Response(null,{status:409}));
    expect(await adoptPlan("right",plan)).toBe("revoked");
    expect(loadAdoptedPrescription("right")?.prescriptionId).toBe("old");
    saveAdoptedPrescription(plan,"right");
    queuePendingPrescriptionConfirm("right",plan,"evt");
    await flushPendingPrescriptionConfirms();
    expect(loadAdoptedPrescription("right")).toBeNull();
    expect(loadPendingPrescriptionConfirms()).toHaveLength(0);
  });

  it("offers only calibrated, consented finger tasks and forgets them on clear", ()=>{
    saveAuthSession({ token:"",loginMode:"offline",loggedInAt:1,
      user:{userId:"offline",username:"offline",displayName:"offline",role:"patient"} });
    const plan = generateOfflinePrescription({hand:"right"});
    const ask = (text:string)=>buildOfflineReply(text,"right",plan);
    expect(ask("我只能练食指，今天只有3分钟").card?.kind).toBe("calibration");
    updateMemory("right",{source:"chat",finger:1,view:"table_tennis",reason:"pace"});
    expect(readMemory("left").view).toBeUndefined();
    saveFingerCalibration({hand:"right",finger:1,minOpenDeg:12,maxFlexDeg:60,capturedAt:1,source:"vision_front"});
    expect(ask("今天练什么").card).toMatchObject({kind:"task",view:"table_tennis",basis:expect.stringContaining("太快")});
    expect(ask("我想打球").card?.finger).toBeUndefined();
    expect(ask("只能练食指，想打球").card?.actions).not.toContain("start");
    expect(ask("手麻，可以热敷吗").card?.kind).toBe("safety");
    expect(ask("手麻，可以热敷吗").card?.actions).not.toContain("start");
    updateMemory("right","clear");
    expect(ask("今天练什么").card?.kind).toBe("calibration");
    updateMemory("right","disable");
    updateMemory("right",{view:"guided"});
    expect(readMemory("right").view).toBeUndefined();
  });

  it("compacts replay frames and strips landmarks21 for lightweight cloud upload", () => {
    const raw = Array.from({ length: 300 }, (_, i) => makeFrame(i));
    const compact = compactFramesForCloud(raw, 100);
    expect(compact).toHaveLength(100);
    expect(compact[0].landmarks21).toBeNull();
    expect(compact[99].seq).toBe(299);
  });

  it("pushes unsynced local records, pulls remote records/baselines, and honors delete tombstones", async () => {
    // 1. 本地离线保存 1 条记录
    await saveCompletedSession({
      assessment: makeAssessment("sess_local_01", 78),
      handedness: "right",
      completedReps: 3,
      targetReps: 3,
      frames: [makeFrame(0), makeFrame(1)],
      createdAt: 1_760_000_001_000,
    });

    // 2. 断网删除一条历史记录 -> 进入墓碑队列
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    await queueCloudDeleteAndFlush(["sess_deleted_01"]);
    expect(loadPendingDeletes()).toEqual(["sess_deleted_01"]);

    // 3. 恢复联网后双向同步：先删墓碑 -> 上传 sess_local_01 -> 拉取云端新记录 sess_remote_02 与基线
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (method === "DELETE" && url.includes("sess_deleted_01")) {
        return jsonResponse(200, { deleted: true });
      }
      if (method === "POST" && url.endsWith("/api/sessions/sync")) {
        const body = JSON.parse(String(init?.body)) as {
          sessions: { sessionId: string }[];
        };
        return jsonResponse(200, {
          syncedCount: body.sessions.length,
          results: body.sessions.map((s) => ({
            sessionId: s.sessionId,
            status: "created",
            frameCount: 2,
          })),
        });
      }
      if (url.includes("/api/sessions/games?")) return jsonResponse(200,{sessions:[],deleted:[],nextCursor:null});
      if (method === "GET" && url.includes("/api/sessions?")) {
        return jsonResponse(200, [
          {
            sessionId: "sess_remote_02",
            userId: "patient01",
            mode: "twin_pinch",
            handedness: "left",
            createdAt: 1_760_000_050_000,
            frameCount: 40,
            completedReps: 12,
            targetReps: 12,
            overallScore: 88,
            assessment: makeAssessment("sess_remote_02", 88),
          },
          // 即使云端还没彻底移除，客户端也不会复活
        ]);
      }
      if (method === "GET" && url.includes("/api/baseline") && url.includes("handedness=left")) {
        return jsonResponse(200, {
          userId: "patient01",
          handedness: "left",
          fingerRom: [34, 65, 68, 60, 52],
          fingerMinExtension: [0, 0, 0, 0, 0],
          source: "vision_rear",
          createdAt: 1_760_000_060_000,
        });
      }
      if (method === "GET" && url.includes("/api/baseline")) {
        return jsonResponse(200, null);
      }
      if (method === "GET" && url.includes("/api/agent/prescription/latest")) {
        return jsonResponse(200, null);
      }
      return jsonResponse(200, {});
    });

    const result = await syncAllForCurrentUser();
    expect(result.reachable).toBe(true);
    expect(result.uploadedCount).toBe(1);
    expect(result.pulledCount).toBe(1);
    expect(result.pendingCount).toBe(0);
    expect(loadPendingDeletes()).toEqual([]);

    const all = loadSessionRecords();
    expect(all.map((r) => r.sessionId)).toEqual([
      "sess_remote_02",
      "sess_local_01",
    ]);
    expect(all.every((r) => r.assessment.syncStatus === "synced")).toBe(true);
    expect(loadBaseline("left")?.fingerRom[0]).toBe(34);
    expect(calls.some((c) => c.startsWith("DELETE "))).toBe(true);
  });

  it("migrates local tennis once, syncs in batches and restores paginated game history without clinical scores", async () => {
    const round = {
      at: 1720000000000,
      hand: "left",
      difficulty: "normal",
      landing: "random",
      activeMs: 27102.5,
      counts: { good: 3, net: 1, out: 0, miss: 1 },
    } as const;
    localStorage.setItem(roundsKey(), JSON.stringify([round, round]));
    expect(loadArchiveEntries()).toHaveLength(1);
    expect(localStorage.getItem(roundsKey())).toBeNull();
    expect(loadSessionRecords()).toEqual([]);
    for (let n = 1; n < 32; n++) saveRound({ ...round, at: round.at + n });
    const remote: { sessionId: string }[] = [];
    let removed: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/sessions/sync")) {
        const body = JSON.parse(String(init?.body));
        remote.push(...body.sessions);
        return jsonResponse(200, {
          results: body.sessions.map((r: { sessionId: string }) => ({
            sessionId: r.sessionId,
            status: "created",
          })),
        });
      }
      if (url.includes("/sessions/games?")) {
        return jsonResponse(
          200,
          url.includes("after=page1")
            ? { sessions: remote.slice(10), deleted: removed, nextCursor: null }
            : {
                sessions: remote.slice(0, 10),
                deleted: [],
                nextCursor: "page1",
              },
        );
      }
      if (url.includes("/sessions?"))
        return jsonResponse(200, remote.slice(0, 2));
      return jsonResponse(200, null);
    });
    expect((await syncAllForCurrentUser()).uploadedCount).toBe(32);
    expect(remote[0]).toMatchObject({
      mode: "game_table_tennis",
      frames: [],
      game: { counts: round.counts },
    });
    expect(remote[0]).not.toHaveProperty("assessment");
    expect(tennisRounds().every((r) => r.synced)).toBe(true);
    await clearLocalArchive();
    expect((await syncAllForCurrentUser()).pulledCount).toBe(32);
    expect(tennisRounds()).toHaveLength(32);
    expect(tennisRounds()[31]).toMatchObject({ ...round, synced: true });
    removed = [remote[0].sessionId];
    await syncAllForCurrentUser();
    expect(tennisRounds()).toHaveLength(31);
    expect(loadSessionRecords()).toEqual([]);
  });

  it("discards a stale offline game when another device already deleted it", async () => {
    const record = saveRound({
      at: 1700000000000,
      hand: "right",
      difficulty: "easy",
      landing: "fixed",
      activeMs: 18000,
      counts: { good: 1, net: 1, out: 1, miss: 2 },
    });
    expect(record).toBeTruthy();
    vi.stubGlobal("fetch", async (url: string) =>
      jsonResponse(
        200,
        url.endsWith("/sync")
          ? { results: [{ sessionId: record?.sessionId, status: "deleted" }] }
          : null,
      ),
    );
    const result = await syncAllForCurrentUser();
    expect([result.uploadedCount, result.pendingCount]).toEqual([0, 0]);
    expect(loadArchiveEntries()).toHaveLength(0);
  });

  it("hydrates missing replay frames on demand from cloud and caches them locally", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        sessionId: "sess_cloud_replay",
        frames: [makeFrame(0), makeFrame(1), makeFrame(2)],
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const frames1 = await hydrateReplayFrames("sess_cloud_replay");
    expect(frames1).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 第二次直接命中本地缓存，不再请求网络
    const frames2 = await loadReplayFrames("sess_cloud_replay");
    expect(frames2).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
