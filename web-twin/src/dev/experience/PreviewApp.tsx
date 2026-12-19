/**
 * Isolated Development Preview App (G00 / G61, prepared for G71).
 * Uses C00 read-only fixtures (`experienceFixtures`) and `EXPERIENCE_VERSION = 1`.
 * Never imported by production `App.tsx` or `index.html`.
 */

import { useMemo, useState } from "react";

import {
  deriveTrainingCardModel,
  FingerTargetVisual,
  formatRemainingTime,
  GlovePreview,
  PlanReview,
  ProgressTrend,
  SessionSummary,
  TodayPlan,
  TrainingControls,
  TrainingStageCard,
  VoiceStatusBar,
} from "../../features/experience";
import {
  EXPERIENCE_VERSION,
  type IntentEvent,
  type TrainingView,
} from "../../types/experience";
import { experienceFixtures } from "../fixtures/experience";
import { G61_EXTRA_VOICE_STATES, G61_SEQUENCE, type G61Scenario } from "./g61Fixtures";
import { G71_SCENARIOS, type G71Scenario } from "./g71Fixtures";
import { G72_SCENARIOS, type G72Scenario } from "./g72Fixtures";
import "./preview.css";

type PreviewTab = "g00" | "g61" | "g71" | "g81" | "g72";
type FixtureKey = keyof typeof experienceFixtures;

const PRIMARY_STATES: readonly { key: FixtureKey; label: string }[] = [
  { key: "empty", label: "未校准" },
  { key: "active", label: "正常跟练" },
  { key: "safetyPaused", label: "风险暂停" },
  { key: "preview", label: "设备预览" },
];

const EXTRA_STATES: readonly { key: FixtureKey; label: string }[] = [
  { key: "wrongHand", label: "错手提示" },
  { key: "lost", label: "目标丢失" },
  { key: "offline", label: "完全离线" },
  { key: "complete", label: "本轮完成" },
  { key: "pendingSync", label: "待同步" },
  { key: "revoked", label: "建议撤回" },
];

const ALL_G00_KEYS = new Set<string>([
  ...PRIMARY_STATES.map((s) => s.key),
  ...EXTRA_STATES.map((s) => s.key),
]);

const ALL_G61_MAP = new Map<string, G61Scenario>(
  [...G61_SEQUENCE, ...G61_EXTRA_VOICE_STATES].map((s) => [s.key, s])
);

const ALL_G71_MAP = new Map<string, G71Scenario>(
  G71_SCENARIOS.map((s) => [s.key, s])
);

const ALL_G72_MAP = new Map<string, G72Scenario>(
  G72_SCENARIOS.map((s) => [s.key, s])
);

function getInitialParams() {
  if (typeof window === "undefined") {
    return {
      tab: "g81" as PreviewTab,
      g00Key: "empty" as FixtureKey,
      g61Key: "speaking",
      g71Key: "valid" as G71Scenario["key"],
      g72Key: "uncalibrated" as G72Scenario["key"],
      hand: "right" as "left" | "right",
      finger: 1 as 1 | 2 | 3 | 4,
      view: "guided" as "guided" | "orchard",
      clean: false,
      detailsOpen: false,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawTab = params.get("tab");
  const tab: PreviewTab =
    rawTab === "g00" || rawTab === "g61" || rawTab === "g71" || rawTab === "g81" || rawTab === "g72"
      ? rawTab
      : "g81";
  const rawState = params.get("state") ?? "empty";
  const g00Key = (ALL_G00_KEYS.has(rawState) ? rawState : "empty") as FixtureKey;
  const rawStep = params.get("step") ?? "speaking";
  const g61Key = ALL_G61_MAP.has(rawStep) ? rawStep : "speaking";
  const rawCase = params.get("case") ?? "valid";
  const g71Key = (ALL_G71_MAP.has(rawCase) ? rawCase : "valid") as G71Scenario["key"];
  const rawG72 = params.get("plan") ?? "uncalibrated";
  const g72Key = (ALL_G72_MAP.has(rawG72) ? rawG72 : "uncalibrated") as G72Scenario["key"];
  const hand: "left" | "right" = params.get("hand") === "left" ? "left" : "right";
  const rawF = Number(params.get("finger"));
  const finger = (rawF >= 1 && rawF <= 4 ? rawF : 1) as 1 | 2 | 3 | 4;
  const view: "guided" | "orchard" =
    params.get("view") === "orchard" ? "orchard" : "guided";
  const clean = params.get("mode") === "clean";
  const detailsOpen = params.get("details") === "1";
  return { tab, g00Key, g61Key, g71Key, g72Key, hand, finger, view, clean, detailsOpen };
}

interface LogEntry {
  id: number;
  time: string;
  event: IntentEvent;
}

export function PreviewApp() {
  const initial = useMemo(() => getInitialParams(), []);
  const [tab, setTab] = useState<PreviewTab>(initial.tab);
  const [g00Key, setG00Key] = useState<FixtureKey>(initial.g00Key);
  const [g61Key, setG61Key] = useState<string>(initial.g61Key);
  const [g71Key, setG71Key] = useState<G71Scenario["key"]>(initial.g71Key);
  const [g72Key, setG72Key] = useState<G72Scenario["key"]>(initial.g72Key);
  const [g61View, setG61View] = useState<"guided" | "orchard">(initial.view);
  const [enlargedFont, setEnlargedFont] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [cleanLogOpen, setCleanLogOpen] = useState(false);

  const g00Snapshot: TrainingView = experienceFixtures[g00Key];
  const g00Model = useMemo(() => deriveTrainingCardModel(g00Snapshot), [g00Snapshot]);

  const g61Scenario: G61Scenario =
    ALL_G61_MAP.get(g61Key) ?? G61_SEQUENCE[0];
  const g61Snapshot: TrainingView = useMemo(
    () => ({
      ...g61Scenario.snapshot,
      view: g61View,
      goalLabel:
        g61View === "orchard" ? "整手抓放 · 果园" : g61Scenario.snapshot.goalLabel,
    }),
    [g61Scenario, g61View]
  );

  const g71Scenario: G71Scenario =
    ALL_G71_MAP.get(g71Key) ?? G71_SCENARIOS[0];
  const g72Scenario: G72Scenario =
    ALL_G72_MAP.get(g72Key) ?? G72_SCENARIOS[0];

  const phoneTheme =
    tab === "g00"
      ? g00Model.theme
      : tab === "g71" || tab === "g72"
        ? "light"
        : tab === "g81"
          ? "dark"
          : g61Snapshot.phase === "safety_paused"
            ? "danger"
            : "dark";

  const handleIntent = (event: IntentEvent) => {
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes()
    ).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    setLastSent(event.intent);
    setLogs((prev) => [
      { id: prev.length + 1, time, event },
      ...prev.slice(0, 19),
    ]);
  };

  return (
    <div className={`exp-dev-shell ${initial.clean ? "is-clean" : ""}`}>
      <div className={`exp-dev-phone is-${phoneTheme}`}>
        {/* 顶部开发切换条 */}
        <div className="exp-dev-bar" role="region" aria-label="体验预览切换">
          <div className="exp-dev-bar-meta">
            <span>独立预览 · UI v{EXPERIENCE_VERSION}</span>
            <span>合成数据 · 零网络请求</span>
          </div>

          <div className="exp-dev-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "g81"}
              className={`exp-dev-tab ${tab === "g81" ? "is-active" : ""}`}
              onClick={() => {
                setTab("g81");
                setLastSent(null);
              }}
            >
              G81 预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "g72"}
              className={`exp-dev-tab ${tab === "g72" ? "is-active" : ""}`}
              onClick={() => {
                setTab("g72");
                setLastSent(null);
              }}
            >
              G72 方案
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "g61"}
              className={`exp-dev-tab ${tab === "g61" ? "is-active" : ""}`}
              onClick={() => {
                setTab("g61");
                setLastSent(null);
              }}
            >
              G61 控制
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "g71"}
              className={`exp-dev-tab ${tab === "g71" ? "is-active" : ""}`}
              onClick={() => {
                setTab("g71");
                setLastSent(null);
              }}
            >
              G71 报告
            </button>
          </div>

          {tab === "g00" ? (
            <div className="exp-dev-pills">
              {PRIMARY_STATES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`exp-dev-pill ${g00Key === item.key ? "is-active" : ""}`}
                  aria-pressed={g00Key === item.key}
                  onClick={() => {
                    setG00Key(item.key);
                    setLastSent(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : tab === "g81" ? null : tab === "g72" ? (
            <div className="exp-dev-pills">
              {G72_SCENARIOS.slice(0, 4).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`exp-dev-pill ${g72Key === item.key ? "is-active" : ""}`}
                  aria-pressed={g72Key === item.key}
                  onClick={() => {
                    setG72Key(item.key);
                    setLastSent(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : tab === "g61" ? (
            <div className="exp-dev-pills">
              {G61_SEQUENCE.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`exp-dev-pill ${g61Key === item.key ? "is-active" : ""}`}
                  aria-pressed={g61Key === item.key}
                  onClick={() => {
                    setG61Key(item.key);
                    setLastSent(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : (
            <div
              className="exp-dev-pills"
              style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}
            >
              {G71_SCENARIOS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`exp-dev-pill ${g71Key === item.key ? "is-active" : ""}`}
                  aria-pressed={g71Key === item.key}
                  onClick={() => {
                    setG71Key(item.key);
                    setLastSent(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 主体渲染舞台 */}
        {tab === "g00" ? (
          <main className={`exp-dev-stage ${enlargedFont ? "font-lg" : ""}`}>
            <TrainingStageCard
              snapshot={g00Snapshot}
              onIntent={handleIntent}
              lastSentLabel={lastSent}
            />
          </main>
        ) : tab === "g81" ? (
          <GlovePreview
            initialHand={initial.hand}
            initialFinger={initial.finger}
            onBack={() => setTab("g72")}
          />
        ) : tab === "g72" ? (
          <main className={`exp-dev-stage is-g71 ${enlargedFont ? "font-lg" : ""}`}>
            <TodayPlan data={g72Scenario.plan} onIntent={handleIntent} />
            {g72Scenario.review && (
              <PlanReview
                data={g72Scenario.review}
                onIntent={handleIntent}
                onRequestLighter={() => setG72Key("adopted")}
              />
            )}
          </main>
        ) : tab === "g71" ? (
          <main className={`exp-dev-stage is-g71 ${enlargedFont ? "font-lg" : ""}`}>
            <SessionSummary
              key={g71Scenario.key}
              data={g71Scenario.summary}
              onIntent={handleIntent}
            />
            <ProgressTrend data={g71Scenario.trend} />
          </main>
        ) : (
          <main className={`exp-dev-stage is-g61 ${enlargedFont ? "font-lg" : ""}`}>
            <VoiceStatusBar
              snapshot={g61Snapshot}
              onIntent={handleIntent}
              caption={g61Scenario.caption}
              captionSpeaker={g61Scenario.captionSpeaker}
              compact={g61View === "orchard"}
              defaultDetailsOpen={initial.detailsOpen || Boolean(g61Scenario.defaultDetailsOpen)}
            />

            {/* 模拟画布舞台：验证 G61 紧凑布局下仍留出充足的 3D / 果园操作视野 */}
            <div
              className={`exp-dev-canvas ${g61View === "orchard" ? "is-orchard" : ""} ${
                g61Snapshot.phase === "safety_paused" ? "is-danger" : ""
              }`}
              data-testid="g61-mock-canvas"
            >
              <div className="exp-dev-canvas-top">
                <span className="exp-dev-canvas-tag">
                  {g61View === "orchard" ? "果园抓苹果画布占位" : "3D 孪生手画布占位"}
                </span>
                <button
                  type="button"
                  className="exp-dev-view-switch"
                  onClick={() =>
                    setG61View((v) => (v === "guided" ? "orchard" : "guided"))
                  }
                >
                  {g61View === "guided" ? "预览果园布局" : "预览跟练布局"}
                </button>
              </div>

              <div className="exp-dev-canvas-center">
                {g61View === "orchard" ? (
                  <svg viewBox="0 0 180 120" width="160" height="106" aria-hidden="true">
                    <circle cx="90" cy="46" r="24" fill="#ef4444" opacity="0.92" />
                    <path d="M90 22 Q98 10 108 18 Q98 26 90 22Z" fill="#22c55e" />
                    <rect x="64" y="84" width="52" height="24" rx="8" fill="#b45309" stroke="#fde68a" strokeWidth="2" />
                  </svg>
                ) : (
                  <FingerTargetVisual
                    hand={g61Snapshot.hand}
                    finger={g61Snapshot.finger}
                    tone={g61Snapshot.phase === "safety_paused" ? "danger" : "dark"}
                  />
                )}
                <p className="exp-dev-canvas-note">{g61Snapshot.hint}</p>
              </div>

              <div className="exp-dev-canvas-metrics">
                <span>
                  已完成：{g61Snapshot.completedReps ?? "--"} /{" "}
                  {g61Snapshot.targetReps ?? "--"}
                </span>
                <span>剩余：{formatRemainingTime(g61Snapshot.remainingMs)}</span>
              </div>
            </div>

            <TrainingControls
              snapshot={g61Snapshot}
              onIntent={handleIntent}
              compact={g61View === "orchard"}
            />
          </main>
        )}

        {/* Clean 截图模式下可按需展开日志 */}
        {initial.clean && (
          <>
            <button
              type="button"
              className="exp-dev-mobile-log-toggle"
              onClick={() => setCleanLogOpen((v) => !v)}
            >
              {cleanLogOpen
                ? "收起意图回调日志"
                : `意图回调日志（${logs.length}）`}
            </button>
            {cleanLogOpen && (
              <div className="exp-dev-log" style={{ margin: "0 10px 10px" }}>
                {logs.length === 0 ? (
                  <div className="exp-dev-log-empty">尚未触发按钮意图</div>
                ) : (
                  logs.map((entry) => (
                    <div key={entry.id} className="exp-dev-log-item">
                      [{entry.time}] {JSON.stringify(entry.event)}
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 桌面端辅助控制台 */}
      {!initial.clean && (
        <aside className="exp-dev-inspector" aria-label="开发预览控制台">
          <div>
            <h1>独立体验预览控制台</h1>
            <p className="exp-dev-note">
              复用 C00 只读快照（<code>EXPERIENCE_VERSION = {EXPERIENCE_VERSION}</code>
              ）。按钮仅上报 <code>IntentEvent</code>，无业务请求、无存储写入。
            </p>
          </div>

          {tab === "g00" ? (
            <div className="exp-dev-group">
              <span className="exp-dev-group-title">其余 C00 边界样例</span>
              <div className="exp-dev-extra-grid">
                {EXTRA_STATES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`exp-dev-btn-sm ${g00Key === item.key ? "is-active" : ""}`}
                    onClick={() => {
                      setG00Key(item.key);
                      setLastSent(null);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : tab === "g61" ? (
            <div className="exp-dev-group">
              <span className="exp-dev-group-title">G61 其余语音与控制状态</span>
              <div className="exp-dev-extra-grid">
                {G61_EXTRA_VOICE_STATES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`exp-dev-btn-sm ${g61Key === item.key ? "is-active" : ""}`}
                    onClick={() => {
                      setG61Key(item.key);
                      setLastSent(null);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : tab === "g72" ? (
            <div className="exp-dev-group">
              <span className="exp-dev-group-title">G72 全部方案状态（含冲突/拒绝/撤回）</span>
              <div className="exp-dev-extra-grid">
                {G72_SCENARIOS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`exp-dev-btn-sm ${g72Key === item.key ? "is-active" : ""}`}
                    onClick={() => {
                      setG72Key(item.key);
                      setLastSent(null);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="exp-dev-group">
              <span className="exp-dev-group-title">G71 五态结算与趋势</span>
              <div className="exp-dev-extra-grid">
                {G71_SCENARIOS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`exp-dev-btn-sm ${g71Key === item.key ? "is-active" : ""}`}
                    onClick={() => {
                      setG71Key(item.key);
                      setLastSent(null);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="exp-dev-group">
            <span className="exp-dev-group-title">适老化字号检查</span>
            <div className="exp-dev-toggle-row">
              <button
                type="button"
                className={`exp-dev-btn-sm ${!enlargedFont ? "is-active" : ""}`}
                onClick={() => setEnlargedFont(false)}
              >
                标准字号
              </button>
              <button
                type="button"
                className={`exp-dev-btn-sm ${enlargedFont ? "is-active" : ""}`}
                onClick={() => setEnlargedFont(true)}
              >
                放大字号
              </button>
            </div>
          </div>

          <div className="exp-dev-group">
            <span className="exp-dev-group-title">
              IntentEvent 回调日志（{logs.length}）
            </span>
            <div className="exp-dev-log">
              {logs.length === 0 ? (
                <div className="exp-dev-log-empty">
                  点击左侧手机视图内的按钮，在此检查标准 IntentEvent 载荷
                </div>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className="exp-dev-log-item">
                    [{entry.time}] {JSON.stringify(entry.event)}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
