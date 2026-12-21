"use strict";
const $ = (s) => document.querySelector(s);
for (const id of ["#mark", "#logo"])
  $(id).append($("#brand").content.cloneNode(true));
const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const labels = {
  rom: "活动度",
  smoothness: "流畅度",
  synergy: "协同性",
  compensation: "代偿控制",
  completion: "完成度",
};
const states = {
  draft: "待复核",
  sent: "待采纳",
  adopted: "已采纳",
  rejected: "未采纳",
  revoked: "已撤回",
  superseded: "已替换",
  obsolete: "已失效",
  observe: "继续观察",
  duplicate: "已合并",
  candidate: "已生成",
  live: "已启用",
  paused: "样本变化，暂停",
  rolled_back: "已回退",
  expired: "试点已结束",
  replaced: "已替代",
};
const kinds = {
  review: "维持方案",
  start: "首次建议",
  volume: "完成次数",
  tracking: "追踪中断",
  time: "时长偏好",
  pace: "节奏偏好",
  calibrate: "待校准",
  risk: "安全拦截",
  missing: "记录不足",
  quality: "动作质量",
};
const paths = [
  "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  "M16 21v-2a5 5 0 00-5-5H7a5 5 0 00-5 5v2M9 3a4 4 0 110 8 4 4 0 110-8M17 4a4 4 0 010 7M18 14q4 1 4 7",
  "M9 4H5v17h14V4h-4M9 2h6v4H9z M8 13l3 3 5-6",
  "M2 16l6-6 4 4 9-9M15 5h6v6M3 21h18",
  "M9 5a3 3 0 106 0 3 3 0 10-6 0M2 18a3 3 0 106 0 3 3 0 10-6 0M16 18a3 3 0 106 0 3 3 0 10-6 0M10 8l-4 7m8-7 4 7M8 18h8",
  "M3 4h18v16H3z M8 4v16M12 10h5M12 14h4",
];
const views = [
  "智能体总览",
  "患者画像",
  "决策复核",
  "群体学习",
  "知识图谱",
  "知识库",
];
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const loginAllowed = local || location.protocol === "https:";
const preview =
  !loginAllowed || new URLSearchParams(location.search).has("demo");
let sample;
function icon(i, size = 22) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>`;
}
paths.push(
  "M12 2L14 8Q14.6 9.4 16 10L22 12 16 14Q14.6 14.6 14 16L12 22 10 16Q9.4 14.6 8 14L2 12 8 10Q9.4 9.4 10 8Z M20 2v4m-2-2h4",
  "M2 12h5l3-9 4 18 3-9h5",
  "M21 10a9 9 0 10-2 8M21 4v6h-6",
  "M20 12a8 8 0 11-8-8v8z M15 2v7h7a8 8 0 00-7-7Z",
  "M4 12h16m-6-6 6 6-6 6",
  "M3 10a7 7 0 1014 0 7 7 0 10-14 0M15 15l6 6",
);
const badge = (s, c = "") => `<span class="badge ${c}">${esc(s)}</span>`;
const state = (s) =>
  badge(
    states[s] || s,
    ["draft", "sent"].includes(s) ? "pending" : s === "revoked" ? "risk" : "",
  );
const date = (t) =>
  t
    ? new Date(t).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—";
const num = (n, unit = "") => (n == null ? "—" : n + unit);
const pct = (a, b) => (b ? Math.round((a * 100) / b) + "%" : "—");
const side = (h) => (h === "left" ? "左手" : "右手");
const source = (s) => (s === "vision_front" ? "前置" : "后置");
const btn = (act, name, param = "", cls = "") =>
  `<button type="button" class="${cls}" data-act="${act}" data-val="${esc(param)}">${esc(name)}</button>`;
const empty = (s) => `<div class="empty">${esc(s)}</div>`;
const card = (title, content, extra = "") =>
  `<section class="card"><div class="between"><h2>${esc(title)}</h2>${extra}</div>${content}</section>`;
const table = (head, body) =>
  body.length
    ? `<div class="table"><table><thead><tr>${head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : empty("暂无记录");
const options = (list, selected) =>
  list
    .map(
      ([v, n]) =>
        `<option value="${esc(v)}" ${v === selected ? "selected" : ""}>${esc(n)}</option>`,
    )
    .join("");
let user,
  token = "",
  overview,
  profile,
  detail,
  study,
  kb,
  uid = "",
  hand = "right",
  view = 0,
  topic = "pace",
  seq = 0;
const panel = $("#panel");
const msg = (s) =>
  (($("#drawer[open] [role=status]") || $("#message")).textContent = s);
async function api(path, body) {
  if (preview) {
    if (body || !Object.hasOwn(sample, path)) throw Error("演示模式仅供浏览");
    return sample[path];
  }
  const r = await fetch(new URL("../api/" + path, location.href), {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    cache: "no-store",
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    if (r.status === 401 && user) reset();
    const d = await r.json().catch(() => ({}));
    throw Error(
      {
        pending_delivery: "已有待采纳的方案，请先处理。",
        history_changed: "患者记录已有变化，请刷新。",
        safety_review_required: "请先核对安全反馈及校准结果。",
        insufficient_time: "时长无法满足动作保持要求。",
        stale_policy: "试点或样本已变化，请刷新核对。",
      }[d.detail] ||
        {
          401: "登录已过期或账号密码错误。",
          403: "当前账号没有访问权限。",
          409: "状态已变化，请刷新查看。",
          422: "请检查输入范围。",
        }[r.status] ||
        "服务暂时不可用。",
    );
  }
  return r.json();
}
function reset() {
  seq++;
  token = "";
  user = overview = profile = detail = study = kb = null;
  uid = "";
  hand = "right";
  view = 0;
  delete document.body.dataset.view;
  panel.innerHTML = "";
  $("#tools").innerHTML = "";
  $("#identity").innerHTML = "";
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#auth").reset();
}
async function enter(t) {
  token = t;
  user = await api("auth/me");
  if (!["reviewer", "demo_reviewer"].includes(user.role)) {
    await api("auth/logout", {});
    reset();
    throw Error("请使用复核工作台账号。");
  }
  $("#login").hidden = true;
  $("#app").hidden = false;
  $("#identity").innerHTML =
    esc(user.displayName) +
    "<small>" +
    (user.role === "demo_reviewer" ? "演示复核员" : "复核工作台") +
    "</small>";
  await show();
}
$("#auth").onsubmit = async (e) => {
  e.preventDefault();
  $("#error").textContent = "";
  const f = e.target;
  try {
    if (!loginAllowed || preview) return;
    const data = await api("auth/login", Object.fromEntries(new FormData(f)));
    f.reset();
    await enter(data.token);
  } catch (err) {
    $("#error").textContent = err.message;
  }
};
$("#logout").onclick = async () => {
  const request = api("auth/logout", {});
  reset();
  await request.catch(() => {});
};
const patientPath = () => encodeURIComponent(uid) + "/" + hand;
function toolbar() {
  $("#title").textContent = views[view];
  $("#eyebrow").textContent =
    !preview && user?.username === "studio_demo" ? "演示数据" : "";
  document.body.dataset.view = view;
  $("nav").innerHTML = views
    .map((label, i) =>
      i === 3 && user.role !== "reviewer"
        ? ""
        : `<button data-act="view" data-val="${i}" class="${i === view ? "on" : ""}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>${label}</button>`,
    )
    .join("");
  $("#tools").innerHTML =
    ([1, 2].includes(view) && uid
      ? `<select aria-label="选择患者" id="patient">${options(
          overview.patients.map((p) => [p.id, p.name]),
          uid,
        )}</select>${["left", "right"].map((h) => btn("hand", side(h), h, h === hand ? "on" : "")).join("")}`
      : "") +
    (view === 1 && uid ? btn("inspect", "训练明细") : "") +
    (view === 0 && overview.isAdmin && !preview
      ? btn("account", "＋ 新建训练账号")
      : "") +
    (preview
      ? ""
      : `<button aria-label="刷新" class="refresh" data-act="refresh">${icon(8, 20)}</button>`);
}
async function show(next = view) {
  const turn = ++seq;
  view = next;
  msg("");
  panel.innerHTML = empty("正在读取云端记录…");
  try {
    const data = await api("studio/overview");
    if (turn !== seq) return;
    overview = data;
    if (!data.patients.some((p) => p.id === uid)) {
      uid = data.patients[0]?.id || "";
      hand = data.patients[0]?.pendingHand || "right";
    }
    toolbar();
    if (!uid) profile = detail = null;
    if ([1, 2].includes(view) || (view === 0 && uid)) {
      if (!uid) {
        panel.innerHTML = empty("暂无分配的患者");
        return;
      }
      const result = await Promise.all([
        api("studio/profile/" + patientPath()),
        api("care/patients/" + patientPath()),
      ]);
      if (turn !== seq) return;
      [profile, detail] = result;
    } else if (view === 3) {
      const result = await api("studio/experience");
      if (turn !== seq) return;
      study = result;
    } else if (view >= 4) {
      const result = await api("studio/knowledge");
      if (turn !== seq) return;
      kb = result;
    }
    panel.innerHTML = [
      dashboard,
      portrait,
      decisions,
      learning,
      graph,
      library,
    ][view]();
    if ([1, 2, 3].includes(view)) {
      panel.insertAdjacentHTML(
        "beforeend",
        `<dialog id="drawer"><div class="between"><h2></h2>${btn("close", "关闭")}</div><div role="status"></div><div id="content"></div></dialog>`,
      );
    }
    if (view === 0) {
      const modal = $("#drawer");
      modal.onclose = () => modal.querySelector("#content").replaceChildren();
      modal.oncancel = (e) => {
        if (modal.querySelector("#issue button:disabled")) e.preventDefault();
      };
      chooseFinger(profile?.story?.focus ?? 1);
      renderHand($("#twin"), hand === "left", chooseFinger);
    }
    if (preview) {
      panel
        .querySelectorAll(
          "form,[data-act=analyze],[data-act=revoke],[data-act=approve],[data-act=rollback],[data-act=start],[data-act=promote],[data-act=stop]",
        )
        .forEach((el) => el.remove());
    }
    window.scrollTo(0, 0);
  } catch (e) {
    if (turn === seq) {
      msg(e.message);
      panel.innerHTML = btn("refresh", "重新加载");
    }
  }
}
const nameOf = (p) => esc(p?.name ?? "");
function people(query = "") {
  const ps = overview.patients.filter(
    (p) =>
      p.name.toLowerCase().includes(query.trim().toLowerCase()) ||
      p.id.includes(query.trim()),
  );
  return table(
    ["患者", "训练次数", "最近训练", "方案状态", ""],
    ps.map((p) => [
      `<button class="name flat" data-act="open" data-val="${esc(p.id)}"><span class="avatar">${esc(p.name.match(/[0-9]{2}$/)?.[0] || p.name.slice(0, 1))}</span>${nameOf(p)}</button>`,
      p.sessions + " 次",
      date(p.last),
      p.drafts ? badge("待复核", "pending") : badge("无待审", "muted"),
      btn("open", "画像", p.id, "flat") + btn("review", "复核", p.id, "flat"),
    ]),
  );
}
const fingerNames = ["拇指", "食指", "中指", "无名指", "小指"];
function chooseFinger(i) {
  const angle = profile?.latest?.fingers?.[i],
    label = fingerNames[i],
    v = num(angle, "°");
  $("#angle").textContent = v;
  $("#digit").textContent = label + "活动度";
  Object.assign($("#twin").dataset, { finger: i, label: label + "  " + v });
  document
    .querySelectorAll("[data-act=finger]")
    .forEach((el, j) => el.setAttribute("aria-pressed", j === i));
}
function historyLine() {
  const values = (profile?.curve || [])
    .map((r) => r.scores.rom)
    .filter(Number.isFinite)
    .slice(-16);
  if (values.length < 2) return "";
  const min = Math.min(...values) - 4,
    max = Math.max(...values) + 4;
  const pts = values.map((v, i) => [
    4 + (252 * i) / (values.length - 1),
    69 - (61 * (v - min)) / (max - min),
  ]);
  let path = "M" + pts[0].join(",");
  pts.slice(1).forEach(([x, y], i) => {
    const [a, b] = pts[i],
      m = (a + x) / 2;
    path += ` C${m} ${b} ${m} ${y} ${x} ${y}`;
  });
  return `<div class="trend-label">整手活动度评分 <span>近 ${values.length} 次</span></div><svg class="history" viewBox="0 0 260 78" role="img" aria-label="整手活动度评分趋势">
 <defs><linearGradient id="mist" x2="0" y2="1"><stop stop-color="#52eaff" stop-opacity=".35"/><stop offset="1" stop-color="#2687ff" stop-opacity="0"/></linearGradient></defs>
 <path d="${path} V78 H4 Z" fill="url(#mist)"/><path d="${path}" fill="none" stroke="#69e9ff" stroke-width="2.3"/>
 ${pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === pts.length - 1 ? 3.8 : 2}" fill="#dbffff"><title>${values[i]} 分</title></circle>`).join("")}</svg>`;
}
// Display-only examples. Never attach these messages to a reviewed plan.
const support = {
  lost: {
    label: "上次有追踪中断",
    tone: "温和引导",
    focus: "先稳住取景，减轻中断带来的挫败感",
    lines: [
      "上次画面断过，别着急。今天先让整只手都出现在画面里。",
      "画面跟丢了也没关系，停一下，看看指尖还在不在画面里。",
      "辛苦了，漏记的动作不用急着补。先放松一下手。",
    ],
  },
  partial: {
    label: "上次未完成任务",
    tone: "小步鼓励",
    focus: "肯定已完成的动作，淡化次数压力",
    lines: [
      "最近有些练习没做完，今天我们先专心做眼前这一下。",
      "每一次认真尝试都算数，不用赶进度。",
      "谢谢你今天的投入。还有没做完的也没关系，说说现在的感受吧。",
    ],
  },
  done: {
    label: "上次完整达标",
    tone: "积极肯定",
    focus: "肯定稳定表现，保持熟悉的节奏",
    lines: [
      "最近一周有记录的目标都达到了，今天就按熟悉的节奏来。",
      "做得好，留意每次张开和合拢的感觉。",
      "这一组结束了，给自己一点掌声。现在感觉累吗？",
    ],
  },
  rest: {
    tone: "安心陪伴",
    focus: "先倾听不适，暂停训练提醒",
    lines: [
      "看到你的反馈了，今天先不着急练。现在感觉怎么样？",
      "如果正在练，先停下来。谢谢你及时说出感受。",
      "今天就先到这里，不需要补做。请把现在的感受告诉复核人员。",
    ],
  },
  initial: {
    tone: "轻松熟悉",
    focus: "先了解感受，逐步熟悉训练流程",
    lines: [
      "今天感觉怎么样？我们先一起看看示范。",
      "不用和别人比，按自己的节奏来。",
      "谢谢你愿意尝试，愿意说说哪里最费力吗？",
    ],
  },
};

const hasDraft = (kind) =>
  detail.reviews.some((r) => r.state === "draft" && r.proposal.kind === kind);

function companion() {
  if (preview && profile.story)
    return {
      tone: "温和鼓励",
      lines: [
        "上次您的中指表现很棒！今天咱们慢慢来，多照顾一下拇指。",
        "就差一点啦！别急，给拇指一点时间，按自己的节奏来。",
        "这一组辛苦啦！放松一下手，今天的每一点进步都值得开心。",
      ],
    };
  const w = profile.week;
  if (hasDraft("risk") || w.fatigue >= 4) return support.rest;
  if (hasDraft("tracking") || w.interruptions) return support.lost;
  if (w.attempts > w.achieved) return support.partial;
  return w.attempts ? support.done : support.initial;
}

function dashboard() {
  const strategy = uid ? companion() : null;
  const d = overview,
    ps = d.patients,
    review =
      detail?.reviews?.find((r) => r.state === "draft") || detail?.reviews?.[0],
    pr = review?.proposal;
  const diff = adjustments(review);
  const insight = pr
    ? kinds[pr.kind] || "方案分析"
    : uid
      ? profile?.total
        ? "等待分析"
        : "等待首次训练"
      : "连接训练账号";
  const text =
    pr?.reason ||
    (!uid
      ? d.isAdmin
        ? "创建编号账号后，在 App 登录并完成一次训练。"
        : "当前没有分配的训练账号。"
      : profile?.summary || "同步后将在这里显示训练结果。");
  const patientSelect = uid
    ? `<select aria-label="选择患者" id="patient">${options(
        ps.map((p) => [p.id, p.name]),
        uid,
      )}</select><div class="sides">${["left", "right"].map((h) => btn("hand", side(h), h, h === hand ? "on" : "")).join("")}</div>`
    : "";
  const metrics = [
    ["患者人数", ps.length, 1],
    ["训练次数", ps.reduce((sum, p) => sum + p.sessions, 0), 7],
    ["智能体分析", d.analyses, 6],
    ["待复核方案", d.counts.draft || 0, 2],
  ];
  return `<div class="atlas">
  <div class="focus"><div class="subject">${patientSelect}</div>
   <div class="measure"><span id="digit"></span><strong id="angle"></strong></div>
   <div class="digits">${fingerNames.map((n, i) => btn("finger", n, i)).join("")}</div>
   ${historyLine()}
  </div>
  <div class="projection"><canvas id="twin" aria-label="三维手部示意图，可拖动旋转或选择手指"></canvas>
   <div class="playback"><button data-mode></button><i></i><button data-play></button></div>
  </div>
  <div class="inference">
   <div class="beacon">${icon(6, 25)} 智能体洞察</div>
   <h2>${profile?.story ? "拇指活动度偏弱<br>建议温和强化" : esc(insight)}</h2>
   <p>${profile?.story ? "中指表现出色，拇指还需多一点耐心。" : esc(text)}</p>
   ${diff.map(changeLine).join("")}
   ${strategy ? voiceBubble(strategy) : ""}
   ${uid ? `<button class="advance" data-act="view" data-val="2">${review?.state === "draft" ? "复核调整方案" : "查看决策记录"} ${icon(10, 20)}</button>` : '<a class="advance" href="?demo=1" target="_blank" rel="noopener">浏览演示案例 →</a>'}
   ${pr?.kind && Object.hasOwn(kinds, pr.kind) ? btn("reason", "查看决策路径  ↗", pr.kind, "reason") : ""}
  </div></div>
  <div class="pulse">${metrics.map(([n, v, i]) => `<div>${icon(i, 26)}<span>${n}</span><b>${v}</b></div>`).join("")}
  <button data-act="directory">全部患者 ${icon(10, 18)}</button></div>
  <dialog id="drawer"><div class="between"><h2>患者与动态</h2>${btn("close", "关闭")}</div><div id="content"></div></dialog>`;
}
function accountForm() {
  return `<form id="issue"><p>系统生成随机编号和密码，供训练者登录 App。</p>
 <label><input type="checkbox" name="review"> 将新账号分配给我复核，允许我查看训练记录</label>
 <p>不勾选时，智能体直接向训练者发送建议。</p>
 <button class="solid">生成账号</button><p role="alert"></p></form>`;
}
document.addEventListener("submit", async (e) => {
  const f = e.target;
  if (f.id !== "issue") return;
  e.preventDefault();
  const submit = f.querySelector("button");
  submit.disabled = true;
  try {
    const result = await api("studio/accounts", {
      review: f.elements.review.checked,
    });
    if (!f.isConnected) return;
    $("#content").innerHTML = `<p>请保存以下登录信息，密码只显示一次。</p>
  App 账号<code>${esc(result.username)}</code>密码<code>${esc(result.password)}</code>
  <p>${result.review ? "已分配给我复核" : "智能体自动发送建议"}</p>${btn("close", "完成", "", "solid")}`;
    if (result.review) {
      uid = result.username;
      hand = "right";
      $("#drawer").addEventListener("close", () => show(0), { once: true });
    }
  } catch (err) {
    f.querySelector("p").textContent = err.message;
    submit.disabled = false;
  }
});
function directory() {
  const d = overview,
    ps = d.patients;
  const actions = {
    review: "保持当前方案",
    start: "已生成初始方案",
    tracking: "建议检查手部取景",
    pace: "建议延长组间休息",
    time: "建议缩短训练时长",
    volume: "建议调整每组次数",
    quality: "建议复查动作质量",
    risk: "有疲劳或不适反馈",
    calibrate: "等待手部校准",
    missing: "等待训练记录",
  };
  return `<div class="split">${card("患者列表", `<div id="people">${people()}</div>`, `<label class="search">${icon(11, 18)}<input type="search" id="patient-search" aria-label="搜索患者" placeholder="搜索患者"></label>`)}
 ${card(
   "AI 分析动态",
   [...d.recent]
     .sort(
       (a, b) =>
         Number(b.kind === "risk") - Number(a.kind === "risk") ||
         Number(b.outcome === "draft") - Number(a.outcome === "draft"),
     )
     .slice(0, 8)
     .map((e) => {
       const p = ps.find((p) => p.id === e.patient);
       return `<button class="event ${e.kind === "risk" ? "alert" : ""}" data-act="event" data-val="${esc(e.patient)}" data-hand="${esc(e.hand)}"><span class="event-icon">${icon(e.kind === "risk" ? 7 : e.kind === "review" ? 2 : 6, 18)}</span><span><span class="between"><b>${nameOf(p)} · ${side(e.hand)}</b><time>${date(e.created).slice(-5)}</time></span><span>${esc(actions[e.kind] || kinds[e.kind])}</span></span></button>`;
     })
     .join("") || empty("暂无分析记录"),
 )}</div>`;
}
const fields = {
  targetFlexionDeg: ["握拳角度 °", 20, 90],
  holdMs: ["保持 ms", 200, 3000],
  repsPerSet: ["每组次数", 1, 12],
  cycles: ["组数", 1, 5],
  restSec: ["休息 s", 0, 120],
  durationSec: ["有效上限 s", 180, 1200],
};
function vals(p) {
  return p ? { ...p, cycles: p.planSummary?.cycles ?? p.cycles } : {};
}
function docs(list) {
  return list
    .map(
      (d) =>
        `<div class="linked"><b>${esc(d.title)}</b><p>${esc(d.snippet || d.summary)}</p><small>${esc(d.source)} · ${esc(d.version)}</small></div>`,
    )
    .join("");
}
function reviewDetails() {
  const list = detail.reviews.filter((r) => r.state !== "obsolete");
  return (
    card(
      "当前方案",
      `<p>${detail.active ? "V" + detail.active.version + " · " + esc(detail.active.planSummary?.title) : "暂无已采纳方案"}　·　${detail.baselineAt ? "校准于 " + date(detail.baselineAt) : "未完成校准"}</p><p>${esc(profile.summary)}</p>`,
      btn("analyze", "重新分析", "", "solid"),
    ) +
    (list
      .map((r, i) => {
        const q = r.proposal,
          b = vals(r.plan || q.parameters),
          draft = r.state === "draft";
        return card(
          (kinds[q.kind] || "方案") + " · " + date(r.at),
          `<details ${i === 0 || draft ? "open" : ""}><summary>${esc(q.reason)}</summary>

 ${q.kind === "risk" ? badge("已阻止下发", "risk") : ""}

 ${adjustments(r).map(changeLine).join("")}
 ${
   r.plan
     ? `<p>实际下发 · ${Object.entries(fields)
         .map(([k, [n]]) => n + " " + esc(num(b[k])))
         .join("　")}</p>`
     : ""
 }
 <details class="info"><summary>查看分析依据</summary>
 <p>${esc(q.engine)} · ${esc(q.action || "历史方案")}</p>${docs(q.citations || [])}
 ${q.professionalRefs?.length ? `<p>专业参考</p>${q.professionalRefs.map((id) => btn("doc", "查阅 " + id, id, "flat")).join("")}` : ""}
 </details>
 ${r.note ? `<p>复核说明 · ${esc(r.note)}</p>` : ""}
 ${
   draft && q.parameters
     ? `<form data-id="${esc(r.id)}"><div class="editor">${Object.entries(
         fields,
       )
         .map(
           ([k, [n, min, max]]) =>
             `<label>${n}<input name="${k}" required type="number" min="${min}" max="${max}" step="${k === "targetFlexionDeg" ? 0.1 : 1}" value="${esc(b[k])}"></label>`,
         )
         .join("")}</div>
 <label>给患者的说明<textarea name="note" maxlength="180" required placeholder="写下本次调整的原因"></textarea></label><p>整手开合 · 采纳后生效</p><button class="solid">确认并下发</button></form>`
     : ""
 }
 ${["sent", "adopted", "draft"].includes(r.state) ? btn("revoke", draft ? "关闭草稿" : "撤回方案", r.id, "warn") : ""}</details>`,
          state(r.state),
        );
      })
      .join("") || empty("暂无建议。训练回传后将自动分析。")) +
    card(
      "操作记录",
      detail.audit
        .slice(0, 12)
        .map(
          (a) =>
            `<div class="list">${date(a.at)}　${esc(states[a.action] || { read: "查看档案", portrait: "查看画像", analyze: "生成建议", result: "结果回传" }[a.action] || a.action)} ${a.version ? "V" + a.version : ""}</div>`,
        )
        .join(""),
    )
  );
}
function docCard(d) {
  const kind = {
    product: "项目规则",
    reviewed: "库内已审核",
    pending: "待审核",
    reference: "专业参考",
  }[d.status];
  return `<div class="list"><div class="between"><b>${esc(d.title)}</b>${badge(kind, d.status === "pending" ? "pending" : "")}</div>
 <p>${esc(d.summary)}</p><details class="info"><summary>来源与适用范围</summary><small>${esc(d.source)} · ${esc(d.version)} · ${esc(d.id)}</small><p>适用范围 · ${esc(d.scope.map((s) => ({ plan: "方案", chat: "对话", internal: "内部资料", professional: "专业复核" })[s] || s).join("、"))} ${d.excludes.length ? " / 排除 " + esc(d.excludes.map((k) => (k === "discomfort" ? "不适反馈" : k)).join("、")) : ""}</p></details></div>`;
}
function library() {
  return card(
    "知识检索",
    `<div class="row"><input type="search" aria-label="检索知识" id="search" placeholder="标题、标签、来源或编号"><select id="scope" aria-label="审核状态">${options(
      [
        ["", "全部状态"],
        ["product", "项目规则"],
        ["reviewed", "库内已审核"],
        ["reference", "专业参考"],
        ["pending", "待审核"],
      ],
    )}</select></div><div id="docs">${kb.documents.map(docCard).join("")}</div>`,
    badge(kb.documents.length + " 条"),
  );
}
function filter() {
  const q = $("#search").value.trim().toLowerCase(),
    s = $("#scope").value;
  $("#docs").innerHTML =
    kb.documents
      .filter(
        (d) =>
          (!s || s === d.status) && JSON.stringify(d).toLowerCase().includes(q),
      )
      .map(docCard)
      .join("") || empty("未找到条目");
}

document.addEventListener("input", (e) => {
  if (e.target.id === "patient-search")
    $("#people").innerHTML = people(e.target.value);
  if (e.target.id === "search") filter();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "scope") filter();
  if (e.target.id === "patient") {
    uid = e.target.value;
    hand = overview.patients.find((p) => p.id === uid)?.pendingHand || "right";
    show();
  }
});
async function mutate(path, body = {}) {
  const v = seq;
  msg("正在处理，请稍候…");
  try {
    await api(path, body);
    if (seq === v) await show();
  } catch (e) {
    if (seq === v) msg(e.message);
  }
}
document.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-act]");
  if (!button) return;
  const { act, val } = button.dataset;
  if (act === "inspect") {
    const modal = $("#drawer");
    modal.querySelector("h2").textContent = views[view];
    modal.querySelector("[role=status]").textContent = "";
    $("#content").innerHTML = [
      null,
      profileDetails,
      reviewDetails,
      trialDetails,
    ][view]();
    if (preview)
      modal
        .querySelectorAll("form,[data-act=analyze],[data-act=revoke]")
        .forEach((el) => el.remove());
    modal.showModal();
    return;
  }
  if (act === "finger") return chooseFinger(+val);
  if (act === "directory" || act === "account") {
    const modal = $("#drawer");
    modal.querySelector("h2").textContent =
      act === "directory" ? "患者与动态" : "新建训练账号";
    $("#content").innerHTML = act === "directory" ? directory() : accountForm();
    modal.showModal();
    return;
  }
  if (act === "close") {
    if (!$("#issue button:disabled")) $("#drawer").close();
    return;
  }
  if (act === "view") {
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
    return show(+val);
  }
  if (act === "refresh") return show();
  if (act === "event") {
    uid = val;
    hand = button.dataset.hand;
    return show(2);
  }
  if (act === "open" || act === "review") {
    uid = val;
    hand = overview.patients.find((p) => p.id === uid)?.pendingHand || "right";
    return show(act === "review" ? 2 : 1);
  }
  if (act === "hand") {
    hand = val;
    return show();
  }
  if (act === "reason") {
    topic = val;
    return show(4);
  }
  if (act === "topic") {
    topic = val;
    panel.innerHTML = graph();
    return;
  }
  if (act === "doc") {
    await show(5);
    if ($("#search")) {
      $("#search").value = val;
      filter();
    }
    return;
  }
  button.disabled = true;
  try {
    if (act === "analyze")
      await mutate("care/patients/" + patientPath() + "/analyze");
    if (act === "revoke" && confirm("确认关闭或撤回这份方案？"))
      await mutate("care/reviews/" + encodeURIComponent(val) + "/revoke");
    if (view !== 3) return;
    const version = study.trial.version;
    if (act === "start")
      await mutate(
        "cohort/training/0/start?group=" +
          encodeURIComponent($("#group").value),
      );
    if (act === "promote")
      await mutate("cohort/training/" + version + "/promote?arm=" + val);
    if (act === "stop" && confirm("停止本次试点及关联策略？"))
      await mutate("cohort/training/" + version + "/rollback");
    if (act === "approve" || act === "rollback") {
      const g = (act === "approve" ? study.groups : study.policies)[+val];
      await mutate("studio/experience", {
        trial: g.trial,
        context: g.context,
        arm: g.candidate ?? g.arm,
        rollbackId: g.id ?? null,
      });
    }
  } finally {
    button.disabled = false;
  }
});
panel.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const data = Object.fromEntries(new FormData(form));
  for (const k of Object.keys(fields)) data[k] = Number(data[k]);
  if (!data.note.trim()) {
    msg("请填写复核说明");
    return;
  }
  const send = form.querySelector("button");
  send.disabled = true;
  await mutate(
    "care/reviews/" + encodeURIComponent(form.dataset.id) + "/send",
    data,
  );
  send.disabled = false;
});
async function openSample() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  $("#logout").hidden = true;
  $("#identity").textContent = "样本库";
  panel.innerHTML = empty("正在加载案例…");
  try {
    const response = await fetch("./sample.json", { cache: "no-store" });
    if (!response.ok) throw Error();
    sample = await response.json();
    user = { role: "reviewer" };
    await show();
  } catch {
    panel.innerHTML = empty("加载失败，请刷新重试。");
  }
}
const fragment = location.hash.slice(1);
if (preview) openSample();
else if (!fragment.startsWith("demo=") || !local) $("#login").hidden = false;
if (
  !preview &&
  fragment.startsWith("demo=") &&
  ["localhost", "127.0.0.1"].includes(location.hostname)
) {
  history.replaceState(null, "", location.pathname);
  enter(fragment.slice(5)).catch((e) => {
    $("#login").hidden = false;
    $("#error").textContent = e.message;
  });
}
