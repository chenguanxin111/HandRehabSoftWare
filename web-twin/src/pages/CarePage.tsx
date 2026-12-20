import { useCallback, useEffect, useState } from "react";
import { careRequest } from "../adapters/backendClient";
import { captureLogin, loadAuthSession } from "../storage/authStore";
import { adoptPlan } from "../storage/cloudSync";
import {
  discardPrescription,
  loadAdoptedPrescription,
} from "../storage/localArchive";
import type {
  RehabPrescription as Plan,
  TaskExecution,
  TrainingHand,
} from "../types/protocol";
import { handLabelZh } from "../training/baselineStore";
import "../styles/care.css";

const labels = {
  targetFlexionDeg: ["握拳角度 °", 20, 90],
  holdMs: ["保持 ms", 200, 3000],
  repsPerSet: ["每组次数", 1, 12],
  cycles: ["组数", 1, 5],
  restSec: ["组间休息 s", 0, 120],
  durationSec: ["有效上限 s", 180, 1200],
} as const;
type Field = keyof typeof labels;
const fields = Object.keys(labels) as Field[];
type Params = Record<Field, number | null>;
type Review = {
  id: string;
  state: string;
  hand: TrainingHand;
  reviewer: string;
  at: number;
  note?: string;
  plan?: Plan;
  proposal: { engine: string; reason: string; parameters?: Params };
  basis?: HistoryData;
};
type HistoryData = {
  baselineAt: number | null;
  active: Plan | null;
  reason?: string;
  preferenceVersion: number;
  records: {
    id: string;
    task: string;
    done: number;
    target: number;
    fatigue: number | null;
    at: number;
    run: Partial<TaskExecution>;
  }[];
};
type Detail = HistoryData & {
  reviews: Review[];
  audit: { action: string; ref: string; at: number; version: number }[];
};
type Patient = { id: string; name: string; state?: string };
type Inbox = {
  reviews: {
    id: string;
    hand: TrainingHand;
    state: string;
    plan?: Plan;
    note?: string;
  }[];
};
const states: Record<string, string> = {
  draft: "待复核",
  sent: "待患者采纳",
  adopted: "已采纳",
  rejected: "已拒绝",
  revoked: "已撤回",
  superseded: "已替代",
  obsolete: "旧草稿",
  result: "结果回传",
  analyze: "生成建议",
  read: "查看档案",
  tested: "已离线验证",
  live: "试点中",
  rolled_back: "已回退",
};
const date = (ts: number) => new Date(ts).toLocaleString("zh-CN");
const message = (e: unknown) => (e instanceof Error ? e.message : "请求失败");
const url = encodeURIComponent;
function values(plan?: Plan | null): Partial<Params> {
  return plan
    ? {
        ...plan,
        cycles: plan.planSummary.cycles,
        restSec: plan.restSec ?? 15,
        repsPerSet: plan.repsPerSet ?? 3,
      }
    : {};
}
function PlanDiff({
  active,
  params,
}: {
  active: Plan | null;
  params: Partial<Params>;
}) {
  const prior = values(active);
  return (
    <div className="care-grid">
      {fields.map((key) => (
        <div key={key}>
          <small>{labels[key][0]}</small>
          {prior[key] != null && prior[key] !== params[key] && (
            <del>{prior[key]} → </del>
          )}
          <b>{params[key] ?? "待填写"}</b>
        </div>
      ))}
    </div>
  );
}

export function PlanSuggestion({
  onHand,
}: {
  onHand: (h: TrainingHand) => void;
}) {
  const [items, setItems] = useState<Inbox["reviews"]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const account = loadAuthSession();
  useEffect(() => {
    if (account?.loginMode !== "cloud") return;
    const current = captureLogin();
    let live = true,
      loading = false;
    async function refresh() {
      if (!live || loading || !current() || document.hidden) return;
      loading = true;
      try {
        const data = await careRequest<Inbox>("care/inbox");
        if (!live || !current()) return;
        for (const r of data.reviews) {
          if (["revoked", "superseded"].includes(r.state))
            discardPrescription(r.hand, r.id);
        }
        setItems(data.reviews.filter((r) => r.state === "sent" && r.plan));
      } catch {
        // A cached suggestion cannot be accepted offline.
      } finally {
        loading = false;
      }
    }
    if (!busy) void refresh();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [account?.token, account?.loginMode, busy]);
  const item = items[0];
  const plan = item?.plan;
  if (!plan || account?.loginMode !== "cloud") return null;
  const currentPlan = loadAdoptedPrescription(item.hand);
  const diff = currentPlan
    ? fields.filter((k) => values(currentPlan)[k] !== values(plan)[k])
    : [];
  async function decide(accept: boolean, suggestion: Plan) {
    const current = captureLogin();
    setBusy(true);
    setError("");
    try {
      if (accept) {
        if ((await adoptPlan(item.hand, suggestion)) !== "synced")
          throw Error();
        if (current()) onHand(item.hand);
      } else
        await careRequest("care/reviews/" + url(item.id) + "/reject", "POST");
      if (current()) setItems((prev) => prev.filter((r) => r.id !== item.id));
    } catch {
      if (current()) setError("未能确认，请检查网络和最新方案后重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="care-card care-inbox" aria-label="新的训练建议">
      <h3>
        {handLabelZh(item.hand)} ·{" "}
        {currentPlan ? "训练调整建议" : "新的训练建议"}
      </h3>
      <p>{plan.rationale}</p>
      {item.note && <p>{item.note}</p>}
      {diff.length > 0 && (
        <p>
          {diff
            .map(
              (k) =>
                labels[k][0] +
                " " +
                values(currentPlan)[k] +
                " → " +
                values(plan)[k],
            )
            .join("，")}
        </p>
      )}
      <div className="suggestion-dose">
        <b>{plan.planSummary.title}</b> · {plan.planSummary.cycles} 组，每组{" "}
        {plan.repsPerSet} 次
        <br />
        握拳 {plan.targetFlexionDeg}°，保持 {plan.holdMs / 1000} 秒
        {plan.planSummary.cycles > 1 && <>，组间休息 {plan.restSec} 秒</>}
        <br />
        有效训练上限 {Math.floor(plan.durationSec / 60)} 分钟
        {plan.durationSec % 60 ? (plan.durationSec % 60) + " 秒" : ""}
      </div>
      <small>
        采纳后用于{handLabelZh(item.hand)}跟练，结果自动同步。
        {plan.safetyNotice}
      </small>
      <div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => void decide(true, plan)}
        >
          采纳方案
        </button>
        <button disabled={busy} onClick={() => void decide(false, plan)}>
          不采纳
        </button>
      </div>
      {error && <p role="status">{error}</p>}
    </section>
  );
}

export function LearningPrivacy() {
  const [choices, setChoices] = useState<{
    consent: boolean;
    training: boolean;
  }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const user = loadAuthSession();
    if (user?.loginMode !== "cloud") return;
    const current = captureLogin();
    void careRequest<{
      epoch: string | null;
      training: boolean;
      excluded: boolean;
    }>("cohort/consent")
      .then((d) => {
        if (current() && !d.excluded)
          setChoices({ consent: !!d.epoch, training: d.training });
      })
      .catch(() => {});
  }, []);
  if (!choices) return null;
  async function toggle(key: "consent" | "training", enabled: boolean) {
    const current = captureLogin();
    setBusy(true);
    try {
      await careRequest("cohort/" + key + "?enabled=" + enabled, "PUT");
      if (current()) {
        setChoices((prev) => prev && { ...prev, [key]: enabled });
        setError(false);
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="care-card">
      <summary>隐私 · 自愿参与教学改进</summary>
      <p>
        仅在同意后比较不同提示下的跟练完成、中断与疲劳反馈，或回球首次击球和退出阶段。按输入源及版本分组，后台只展示汇总。退出会删除对应的研究关联或事件，不删除个人训练记录。
      </p>
      <button
        disabled={busy}
        onClick={() => void toggle("training", !choices.training)}
      >
        {choices.training ? "退出跟练提示改进" : "参与跟练提示改进"}
      </button>
      <button
        disabled={busy}
        onClick={() => void toggle("consent", !choices.consent)}
      >
        {choices.consent ? "退出回球教学改进" : "参与回球教学改进"}
      </button>
      {error && <p>更新失败，请重试</p>}
    </details>
  );
}

function Records({ history }: { history: HistoryData }) {
  return (
    <>
      <p>
        校准 {history.baselineAt ? date(history.baselineAt) : "未建立"} · 反馈 V
        {history.preferenceVersion}{" "}
        {(
          {
            tracking: "追踪不稳",
            discomfort: "不适",
            pace: "节奏快",
            time: "时间受限",
          } as Record<string, string>
        )[history.reason ?? ""] ?? "未填写"}
      </p>
      {history.records.map((r) => (
        <div className="care-row" key={r.id}>
          <small>
            {date(r.at)} · {r.task} · {r.id}
          </small>
          <b>
            {r.done}/{r.target} 次 疲劳 {r.fatigue ?? "未填"}
          </b>
          {r.run.stop && (
            <div>
              V{r.run.version ?? "待同步"} · 有效 {(r.run.activeMs ?? 0) / 1000}
              s · 中断 {r.run.interruptions} 次 ·{" "}
              {
                {
                  target: "达标",
                  timeout: "到时",
                  manual: "提前结束",
                  revoked: "撤回",
                  discomfort: "不适",
                }[r.run.stop]
              }
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function Revision({
  review,
  active,
  act,
  busy,
}: {
  review: Review;
  active: Plan | null;
  act: (path: string, body?: unknown) => void;
  busy: boolean;
}) {
  const [params, set] = useState<Partial<Params>>(
    review.proposal.parameters ?? {},
  );
  const [note, setNote] = useState("");
  const draft = review.state === "draft" && !!review.proposal.parameters;
  return (
    <section className="care-card">
      <b>
        {states[review.state]} ·{" "}
        {review.plan ? "V" + review.plan.version : "建议"} {date(review.at)}
      </b>
      <p>{review.proposal.reason}</p>
      <small>
        {review.proposal.engine} · {review.id}
      </small>
      {review.basis && (
        <details>
          <summary>查看生成时的依据</summary>
          <Records history={review.basis} />
        </details>
      )}
      {review.proposal.parameters && (
        <>
          <h4>当前 → 建议</h4>
          <PlanDiff
            active={review.basis?.active ?? active}
            params={review.proposal.parameters}
          />
        </>
      )}
      {review.plan && (
        <>
          <h4>下发版本 · {review.note}</h4>
          <PlanDiff
            active={review.basis?.active ?? null}
            params={values(review.plan)}
          />
        </>
      )}
      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("reviews/" + review.id + "/send", { ...params, note });
          }}
        >
          <h4>复核整手开合参数</h4>
          <div className="care-grid">
            {fields.map((k) => (
              <label key={k}>
                {labels[k][0]}
                <input
                  type="number"
                  required
                  min={labels[k][1]}
                  max={labels[k][2]}
                  step={k === "targetFlexionDeg" ? "any" : 1}
                  value={params[k] ?? ""}
                  onChange={(e) =>
                    set({
                      ...params,
                      [k]: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </label>
            ))}
          </div>
          <input
            required
            maxLength={180}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="复核说明，将展示给患者"
          />
          <button className="primary" disabled={busy || !note.trim()}>
            复核并下发
          </button>
        </form>
      )}
      {["sent", "adopted"].includes(review.state) && (
        <button
          disabled={busy}
          onClick={() => act("reviews/" + review.id + "/revoke")}
        >
          撤回方案
        </button>
      )}
    </section>
  );
}

type Dashboard = {
  training: {
    cues: string[];
    version: number;
    group?: string;
    preferred?: number | null;
    counts?: number[][];
    rates?: number[];
    candidate?: number;
  };
  minUsers: number;
  groups: {
    group: string;
    version: number;
    users: number;
    attempts: number;
    missing: number;
    known: number;
    early: number;
    late: number;
    firstHit: number;
    completed: number;
    repeats: number;
    retries: number;
    hypothesis: string | null;
  }[];
  pilots: {
    version: number;
    state: string;
    group: string;
    validation: {
      eligible: number;
      denominator: number;
      prompt: string;
      passed: boolean;
    };
  }[];
};
function CohortSummary() {
  const [data, setData] = useState<Dashboard>();
  const [group, setGroup] = useState("right/vision_front");
  const trial = data?.training;
  const [error, setError] = useState("");
  const load = useCallback(async (path?: string) => {
    try {
      setError("");
      if (path) await careRequest("cohort/" + path, "POST");
      setData(await careRequest<Dashboard>("cohort"));
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <section className="care-card">
      <h2>数字孪生 · 开合提示对比</h2>
      <p>
        每人只计首次有效跟练。统计无追踪中断、无高疲劳反馈且完成目标的比例。两组各满
        5 人才展示平滑估计，差值至少 10 个百分点才建议调整。仅用于选择提示语。
      </p>
      {trial?.cues.map((text, i) => (
        <p key={i}>
          <b>{i ? "B" : "A"}</b> {text}
          {trial.counts && trial.rates && (
            <span>
              {" "}
              · {trial.counts[i].join("/")} 人 · 估计{" "}
              {(trial.rates[i] * 100).toFixed(1)}%
            </span>
          )}
        </p>
      ))}
      {trial &&
        (trial.version ? (
          <>
            <p>
              V{trial.version} · {trial.group} ·{" "}
              {trial.preferred == null
                ? "等概率比较"
                : "优先 " + (trial.preferred ? "B" : "A") + "（80%）"}
            </p>
            {!trial.counts && <p>有效样本不足，暂不推荐</p>}
            {trial.candidate != null && (
              <button
                onClick={() =>
                  void load(
                    "training/" +
                      trial.version +
                      "/promote?arm=" +
                      trial.candidate,
                  )
                }
              >
                批准优先提示 {trial.candidate ? "B" : "A"}
              </button>
            )}
            <button
              onClick={() =>
                void load("training/" + trial.version + "/rollback")
              }
            >
              停止试点，恢复默认提示
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="试点分组"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            >
              {["right", "left"].flatMap((h) =>
                ["vision_front", "vision_rear"].map((s) => (
                  <option key={h + s} value={h + "/" + s}>
                    {h === "right" ? "右手" : "左手"} ·{" "}
                    {s === "vision_front" ? "前置" : "后置"}
                  </option>
                )),
              )}
            </select>
            <button
              onClick={() => void load("training/0/start?group=" + url(group))}
            >
              批准 A/B 提示试点
            </button>
          </>
        ))}
      <h2>回球教学 · 群体分析</h2>
      <p>
        仅含明确同意的真实账号。每组至少 {data?.minUsers ?? 5}{" "}
        人，排除演示及不可比记录。缺失结局不算退出。
      </p>
      <button onClick={() => void load()}>刷新统计</button>
      {error}
      {data && !data.groups.length && <p>暂无足够样本</p>}
      {data?.groups.map((g) => (
        <div className="care-row" key={g.group + g.version}>
          <strong>
            {g.group} · V{g.version}
          </strong>
          <p>
            {g.users} 人 · {g.attempts} 局 · 缺失 {g.missing} 局
          </p>
          <progress value={g.early} max={g.known || 1} /> 首次击球前退出{" "}
          {g.early}/{g.known}
          <p>
            击球后退出 {g.late}/{g.known} · 完成首次击球 {g.firstHit}/{g.known}{" "}
            · 完局 {g.completed}/{g.known}
          </p>
          <p>
            退出后重试 {g.retries}/{g.users} 人 · 再次选择 {g.repeats}/{g.users}{" "}
            人
          </p>
          {g.hypothesis && !g.version && (
            <>
              <p>建议在发球前增加提示「{g.hypothesis}」</p>
              <button
                onClick={() => void load("validate?group=" + url(g.group))}
              >
                离线验证
              </button>
            </>
          )}
        </div>
      ))}
      {data?.pilots.map((p) => (
        <div className="care-row" key={p.version}>
          <b>
            V{p.version} · {states[p.state]} · {p.group}
          </b>
          <p>{p.validation.prompt}</p>
          <p>
            内容检查{p.validation.passed ? "通过" : "失败"} · 可覆盖{" "}
            {p.validation.eligible}/{p.validation.denominator} 局，效果待观察
          </p>
          {p.state === "tested" && (
            <button onClick={() => void load(p.version + "/approve")}>
              批准 10% 教学试点
            </button>
          )}
          {p.state === "live" && (
            <button onClick={() => void load(p.version + "/rollback")}>
              回退原版
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

export function CarePage({
  demo,
  logout,
}: {
  demo: boolean;
  logout: () => void;
}) {
  const [list, setList] = useState<Patient[]>([]);
  const [id, select] = useState("");
  const [hand, choose] = useState<TrainingHand>("right");
  const [detail, set] = useState<Detail>();
  const [status, info] = useState("");
  const [busy, lock] = useState(false);
  const path = "patients/" + url(id) + "/" + hand;
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    set(undefined);
    lock(true);
    void Promise.all([
      careRequest<Patient[]>("care/patients"),
      id ? careRequest<Detail>("care/" + path) : undefined,
    ])
      .then(([queue, data]) => {
        if (live) {
          setList(queue);
          set(data);
        }
      })
      .catch((e) => {
        if (live) {
          info(message(e));
          setList([]);
        }
      })
      .finally(() => {
        if (live) lock(false);
      });
    return () => {
      live = false;
    };
  }, [id, path, revision]);
  async function act(route: string, body?: unknown) {
    lock(true);
    info("处理中…");
    try {
      await careRequest("care/" + route, "POST", body);
      info("已更新");
    } catch (e) {
      info(message(e));
    } finally {
      refresh((x) => x + 1);
    }
  }
  return (
    <main className="care-shell">
      <header>
        <b>{demo ? "演示复核 · 仅限合成账号" : "康复复核工作台"}</b>
        <button onClick={logout}>退出</button>
      </header>
      <div className="care-wrap">
        <aside>
          <h2>患者列表</h2>
          <button
            disabled={busy}
            onClick={() => {
              select("");
              refresh((x) => x + 1);
            }}
          >
            刷新列表
          </button>
          {!busy && !list.length && <p>暂无分配的患者</p>}
          {list.map((p) => (
            <button
              disabled={busy}
              className={p.id === id ? "primary" : ""}
              key={p.id}
              onClick={() => {
                select(p.id);
                info("");
              }}
            >
              {p.name} · {states[p.state ?? ""] ?? "待分析"}
            </button>
          ))}
        </aside>
        <div>
          <p role="status">{status}</p>
          {detail && (
            <>
              <section className="care-card">
                <h2>{list.find((p) => p.id === id)?.name}</h2>
                {(["left", "right"] as const).map((h) => (
                  <button
                    key={h}
                    disabled={busy}
                    className={h === hand ? "primary" : ""}
                    onClick={() => choose(h)}
                  >
                    {handLabelZh(h)}
                  </button>
                ))}
                <h3>
                  当前方案{" "}
                  {detail.active ? "V" + detail.active.version : "未采纳"}
                </h3>
                {detail.active && (
                  <PlanDiff active={null} params={values(detail.active)} />
                )}
                <Records history={detail} />
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => void act(path + "/analyze")}
                >
                  重新分析
                </button>
              </section>
              {detail.reviews
                .filter((r) => r.state !== "obsolete")
                .map((r) => (
                  <Revision
                    key={r.id}
                    review={r}
                    active={detail.active}
                    act={act}
                    busy={busy}
                  />
                ))}
              <details className="care-card">
                <summary>操作记录</summary>
                {detail.audit.map((a, i) => (
                  <p key={i}>
                    {date(a.at)} · {states[a.action] ?? a.action}{" "}
                    {a.version && "V" + a.version} · {a.ref}
                  </p>
                ))}
              </details>
            </>
          )}
          {!demo && <CohortSummary />}
        </div>
      </div>
    </main>
  );
}
