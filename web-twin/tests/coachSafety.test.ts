import { expect, it } from "vitest";
import cases from "../../protocol/samples/rehab-v2/risk.json";
import { hasDiscomfort } from "../src/training/triage";
import { statedMinutes } from "../src/storage/coachPreferences";

it("shares the risk corpus with the server", () => {
  for (const item of cases) expect(hasDiscomfort(item.message), item.message).toBe(item.risk);
});
it("reads Mandarin time budgets", () => {
  expect(statedMinutes("十二分钟")).toBe(12);
  expect(statedMinutes("只有两分钟")).toBe(2);
  expect(statedMinutes("3 分钟")).toBe(3);
});
