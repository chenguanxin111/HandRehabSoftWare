import { afterEach, expect, it, vi } from "vitest";
import { syncLocalSessionsToCloud, requestCloudChat, requestCloudPrescription } from "../src/adapters/backendClient";
import type { HandStateFrame, LocalSessionRecord } from "../src/types/protocol";

afterEach(() => vi.unstubAllGlobals());

it("sends structured training data without replay or free text for a numbered account", async () => {
  const userId = "hrp_68ad3400e781";
  const localStorage = {
    getItem: (key: string) => key === "handrehab2027.auth.v1"
      ? JSON.stringify({ token: "test", user: { userId }, loginMode: "cloud" })
      : key === "handrehab2027.server_url.v1" ? "http://127.0.0.1:9911" : null,
  };
  vi.stubGlobal("window", { localStorage, setTimeout, clearTimeout });
  vi.stubGlobal("localStorage", localStorage);
  let sent = "";
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    sent = String(init.body);
    if (!_.endsWith("/sync")) return { ok: false };
    return { ok: true, json: async () => ({ results: [{ sessionId: "s1", status: "created" }] }) };
  });
  const entry = {
    sessionId: "s1", mode: "twin_extension", handedness: "right",
    assessment: {
      mode: "twin_extension", sessionId: "s1",
      userFeedback: { note: "private", fatigue: 4, mood: "tired" },
      clinicalRef: { note: "private" }, evidence: [{ label: "private" }],
      dataHonesty: { sourcesUsed: ["vision_front"], missingChannels: ["imu"], note: "private" },
      execution: { stop: "discomfort" },
    },
  } as unknown as LocalSessionRecord;
  const frames = [{ seq: 7, deviceId: "private" }] as unknown as HandStateFrame[];
  const result = await syncLocalSessionsToCloud([entry], new Map([["s1", frames]]));
  expect(result?.syncedIds).toEqual(["s1"]);
  expect(sent).not.toContain("private");
  expect(JSON.parse(sent).sessions[0]).toMatchObject({
    userId, frames: [], assessment: {
      userFeedback: { fatigue: 4 }, execution: { stop: "discomfort" },
      dataHonesty: { sourcesUsed: ["vision_front"] },
    },
  });
  const params = { handedness: entry.handedness, latestAssessment: entry.assessment };
  await requestCloudChat({ ...params, message: "test" });
  expect(JSON.parse(sent).latestAssessment.userFeedback.note).toBe("");
  expect(sent).not.toContain("private");
  await requestCloudPrescription(params);
  expect(JSON.parse(sent).latestAssessment.userFeedback.fatigue).toBe(4);
  expect(sent).not.toContain("private");
  expect(entry.assessment.userFeedback.note).toBe("private");
});
