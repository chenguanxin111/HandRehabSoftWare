// Read-only views over the same review, profile and cohort payloads as Studio.
function adjustments(r) {
  if (!r?.proposal.parameters || r.proposal.kind === "risk") return [];
  const before = vals(r.basis?.active),
    after = vals(r.proposal.parameters);
  return [
    ["targetFlexionDeg", "目标屈曲", "°"],
    ["restSec", "组间休息", "s"],
    ["repsPerSet", "每组次数", "次"],
    ["cycles", "训练组数", "组"],
    ["holdMs", "动作保持", "ms"],
    ["durationSec", "有效上限", "s"],
  ]
    .filter(
      ([k]) =>
        Number.isFinite(before[k]) &&
        Number.isFinite(after[k]) &&
        before[k] !== after[k],
    )
    .map(([k, label, unit]) => ({
      label,
      unit,
      a: before[k],
      b: after[k],
      max: fields[k][2],
    }));
}
function changeLine({ label, unit, a, b, max }) {
  return `<div class="adjust"><span>${label}</span><b>${a}${unit}</b>${icon(10, 28)}<strong>${b}${unit}</strong>
    <svg viewBox="0 0 320 14"><path d="M1 7H319" stroke="#335277" stroke-width="4"/>
    <path d="M1 7H${(b / max) * 318}" stroke="#57deff" stroke-width="5"/>
    <circle cy="7" cx="${(a / max) * 318}" r="4" fill="#ad95ff"/><circle cy="7" cx="${(b / max) * 318}" r="6" fill="#b9ffff"/></svg></div>`;
}
function wave(seed = 0) {
  return `<svg class="wave" viewBox="0 0 240 40" aria-hidden="true">${Array.from(
    { length: 60 },
    (_, i) => {
      const h =
        2 + 16 * Math.pow(Math.sin(i * 0.15 + seed) * Math.cos(i * 1.7), 2);
      return `<path d="M${i * 4 + 2} ${20 - h}v${2 * h}" />`;
    },
  ).join("")}</svg>`;
}
function voiceBubble(c) {
  return `<div class="whisper"><b>心理陪伴 · ${esc(c.tone)} ${wave()}</b>${esc(c.lines[0])}</div>`;
}
function ring(value, suffix, ratio, label, caption, hue = "ice") {
  const ticks = Array.from(
    { length: 80 },
    (_, i) =>
      `<path transform="rotate(${i * 4.5} 120 120)" d="M120 5v${i % 5 ? 5 : 10}"/>`,
  ).join("");
  return `<div class="dial ${hue}"><div><svg viewBox="0 0 240 240">
    <g stroke="currentColor" opacity=".6" stroke-width="1.7">${ticks}</g>
    <circle cx="120" cy="120" r="97" stroke="#1d3459" stroke-width="10"/>
    <circle cx="120" cy="120" r="97" pathLength="100" stroke="currentColor" stroke-linecap="round" stroke-width="10" stroke-dasharray="${Math.min(100, 100 * (ratio || 0))} 101" transform="rotate(-90 120 120)" class="aura"/>
    <circle cx="120" cy="120" r="82" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="2 4"/></svg>
    <strong>${esc(value)}<i>${suffix}</i></strong></div><b>${label}</b><span>${caption}</span></div>`;
}
function heatHand() {
  const fingers = profile.latest?.fingers || [];
  const outline =
    "M245 634 Q246 572 198 520 L105 373 C80 329 107 305 143 336 L213 407 Q230 416 225 379 L191 171 C184 125 232 120 241 162 L275 321 Q282 336 284 314 L280 104 C279 57 333 54 335 101 L339 313 Q341 333 349 313 L379 142 C388 98 437 108 431 151 L405 331 Q404 350 417 331 L466 222 C484 185 527 207 513 246 L453 415 Q434 511 391 562 L387 634";
  const bones = [
    [
      [122, 355],
      [169, 409],
      [225, 460],
      [281, 540],
    ],
    [
      [216, 161],
      [227, 226],
      [241, 289],
      [257, 363],
      [300, 539],
    ],
    [
      [307, 98],
      [308, 176],
      [310, 250],
      [311, 349],
      [317, 538],
    ],
    [
      [406, 141],
      [396, 207],
      [385, 276],
      [371, 355],
      [337, 539],
    ],
    [
      [491, 231],
      [469, 281],
      [446, 336],
      [419, 393],
      [354, 540],
    ],
  ];
  const places = [
    [16, 285],
    [74, 85],
    [312, 24],
    [493, 77],
    [548, 194],
  ];
  const flip = (x) => (hand === "left" ? 640 - x : x);
  const grid = Array.from(
    { length: 24 },
    (_, i) =>
      `<path d="M50 ${70 + i * 24} Q320 ${135 + i * 24} 540 ${70 + i * 24} M${85 + i * 20} 50L${263 + i * 6} 650"/>`,
  ).join("");
  return `<svg viewBox="0 -25 640 715" class="anatomy" role="img" aria-label="最近一次开合的分指活动度">
    <defs><clipPath id="palm"><path d="${outline}Z"/></clipPath>
    <linearGradient id="skin" x2="0" y2="1"><stop stop-color="#26caff" stop-opacity=".25"/><stop offset=".75" stop-color="#295cb6" stop-opacity=".35"/><stop offset="1" stop-color="#4a81de" stop-opacity="0"/></linearGradient></defs>
    ${[195, 246, 275].map((r) => `<circle cx="320" cy="343" r="${r}" fill="none" stroke="#58a8ff" opacity=".23" stroke-dasharray="${r === 246 ? "2 7" : "500 60"}"/>`).join("")}
    <g transform="${hand === "left" ? "translate(640) scale(-1 1)" : ""}">
    <path d="${outline}" fill="url(#skin)" stroke="#5bdfff" stroke-width="2.4" class="aura"/>
    <g clip-path="url(#palm)" stroke="#6de7ff" fill="none" opacity=".23">${grid}</g></g>
    ${bones
      .map((points, i) => {
        const v = fingers[i],
          color =
            v == null
              ? "#809cc6"
              : v < 45
                ? "#ff807b"
                : v < 60
                  ? "#ffc366"
                  : "#52f4d6";
        const [tx, ty] = places[i],
          [x, y] = points[0];
        return `<g color="${color}"><polyline points="${points.map(([a, b]) => flip(a) + "," + b).join(" ")}" fill="none" stroke="currentColor" stroke-opacity=".52" stroke-width="6" stroke-linecap="round"/>
        ${points.map(([a, b], j) => `<g transform="translate(${flip(a)} ${b})" fill="currentColor"><circle r="${j ? 14 : 25}" opacity=".15"/><circle r="${j ? 6 : 12}" class="aura"/><circle r="3" fill="white"/></g>`).join("")}
        <path d="M${flip(x)} ${y}L${flip(tx + 31)} ${ty + 22}H${flip(tx)}" fill="none" stroke="currentColor" stroke-width="1.6"/>
        <text x="${flip(tx + 31)}" y="${ty - 19}" text-anchor="middle" fill="#cbe2ff" font-size="19">${fingerNames[i]}</text>
        <text x="${flip(tx + 31)}" y="${ty + 13}" text-anchor="middle" font-size="32" font-weight="600" fill="currentColor">${num(v, "°")}</text></g>`;
      })
      .join("")}
    ${[105, 156, 199].map((r) => `<ellipse cx="320" cy="623" rx="${r}" ry="${r * 0.125}" fill="none" stroke="#318ddf" class="aura"/>`).join("")}</svg>`;
}
function mean(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length
    ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length)
    : null;
}
function weekly(rows, offset) {
  const end = profile.at - offset * 86400000;
  const slice = rows.filter((r) => r.at <= end && r.at > end - 7 * 86400000);
  return Object.keys(labels).map((k) => mean(slice.map((r) => r.scores[k])));
}
function radar(now, prior) {
  const dot = (v, i) => [
    205 + v * Math.sin(i * Math.PI * 0.4),
    162 - v * Math.cos(i * Math.PI * 0.4),
  ];
  const shape = (vals, attrs) =>
    vals.includes(null)
      ? ""
      : `<polygon points="${vals.map((v, i) => dot(v * 1.22, i)).join(" ")}" ${attrs}/>`;
  return `<svg viewBox="0 0 410 314"><defs><linearGradient id="facet" x2=".6" y2="1"><stop stop-color="#7a55ff"/><stop offset="1" stop-color="#10ebfb" stop-opacity=".32"/></linearGradient></defs>
    ${[20, 40, 60, 80, 100].map((n) => shape(Array(5).fill(n), 'stroke="#385881" fill="none"')).join("")}
    ${Object.values(labels)
      .map((name, i) => {
        const [x, y] = dot(151, i);
        return `<path d="M205 162L${dot(122, i)}" stroke="#3a5885"/><text x="${x}" y="${y + 8}" text-anchor="middle">${name}</text>`;
      })
      .join("")}
    ${shape(now, 'stroke="#55f2ff" stroke-width="3" fill="url(#facet)" class="aura"')}
    ${shape(prior, 'stroke="#d0b1ff" stroke-width="2.5" stroke-dasharray="6 4" fill="none"')}
    ${now.includes(null) ? "" : now.map((v, i) => `<circle cx="${dot(v * 1.22, i)[0]}" cy="${dot(v * 1.22, i)[1]}" r="4" fill="#efffff"/>`).join("")}</svg>`;
}
function trajectory(rows) {
  const scores = rows
    .map((r) => mean(Object.keys(labels).map((k) => r.scores[k])))
    .filter(Number.isFinite);
  if (scores.length < 2) return empty("同版训练记录不足两次");
  const low = Math.max(0, Math.min(...scores) - 6),
    high = Math.max(...scores) + 5;
  const pts = scores.map((n, i) => [
    32 + (i * 426) / (scores.length - 1),
    244 - ((n - low) * 202) / (high - low),
  ]);
  const d = pts
    .map(([x, y], i) => {
      if (!i) return `M${x} ${y}`;
      const [a, b] = pts[i - 1],
        mid = (a + x) / 2;
      return `C${mid} ${b} ${mid} ${y} ${x} ${y}`;
    })
    .join("");
  return `<svg viewBox="0 0 490 300"><defs><linearGradient id="haze" x2="0" y2="1"><stop stop-color="#55eaff" stop-opacity=".6"/><stop offset="1" stop-color="#3247fa" stop-opacity=".02"/></linearGradient></defs>
    ${[60, 120, 180, 240].map((y) => `<path d="M20 ${y}H470" stroke="#648ecc44" stroke-dasharray="3 6"/>`).join("")}
    <path d="${d}V258H32Z" fill="url(#haze)"/><path d="${d}" stroke="#63eeff" stroke-width="4" fill="none" class="aura"/>
    ${pts
      .map(([x, y], i) => {
        const marked = [0, Math.floor(pts.length / 2), pts.length - 1].includes(
          i,
        );
        return `<circle cx="${x}" cy="${y}" r="${marked ? 7 : 3}" fill="#deffff" class="aura"/>${marked ? `<text x="${x}" y="${y - 20}" text-anchor="middle">${scores[i]}</text>` : ""}`;
      })
      .join(
        "",
      )}<text x="16" y="284">第 1 次</text><text x="470" y="284" text-anchor="end">第 ${scores.length} 次</text></svg>`;
}
function portrait() {
  const p = profile,
    now = weekly(p.curve, 0),
    prior = weekly(p.curve, 7);
  const score = now.includes(null) ? null : mean(now),
    delta = score == null || prior.includes(null) ? null : score - mean(prior);
  const f = p.month.fatigue;
  return `<div class="stage portrait">
    <section class="thermal"><h2>分指活动度 <small>最近一次开合</small></h2>${heatHand()}
    <div class="key"><span>●　稳定</span><span>●　关注</span><span>●　偏弱</span></div></section>
    <section class="analysis"><div class="gauges">
    ${ring(score ?? "—", "", score / 100, "综合康复指数", delta == null ? "近 7 天均分" : `${delta < 0 ? "↓" : "↑"} ${Math.abs(delta)} 分 · 较前 7 天`)}
    ${ring(p.month.count, " 次", p.month.count / 30, "近 30 天打卡", "目标达成 " + pct(p.month.achieved, p.month.attempts), "lilac")}
    ${ring(f ?? "—", " /5", f == null ? 0 : f / 5, "平均疲劳度", "近 30 天反馈", "mint")}</div>
    <div class="comment">${icon(6, 26)} ${esc(companion().lines[0])}</div>
    <div class="plots"><section><h2>五维能力 <small>━━ 近 7 天　┄ 前 7 天</small></h2>${radar(now, prior)}</section>
    <section><h2>综合评分趋势 <small>近 30 天 · 同版开合</small></h2>${trajectory(p.curve)}</section></div></section></div>`;
}
function profileDetails() {
  return (
    card(
      "训练小结",
      `<p>${esc(profile.summary)}</p><p>综合指数取同版开合近 7 天五维均分。打卡环以 30 次为满环，按训练次数统计。活动度颜色按 45°、60° 分档，仅用于浏览。</p>`,
    ) +
    card(
      "分指变化",
      fingerNames
        .map(
          (n, i) =>
            `<p>${n}　此前 23 天 ${num(profile.trend.before.fingers[i], "°")}　→　近 7 天 ${num(profile.trend.now.fingers[i], "°")}</p>`,
        )
        .join(""),
    ) +
    card(
      "方案执行",
      profile.versions
        .map(
          (v) =>
            `<p>V${v.version} · ${source(v.source)} · ${v.count} 次训练 · 达标 ${pct(v.achieved, v.attempts)} · 中断 ${v.interruptions} 次</p>`,
        )
        .join(""),
    )
  );
}
function stream() {
  return `<svg viewBox="0 0 130 50" class="stream" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 25H120" stroke="#31558b" stroke-width="2"/>
    <path class="traces" d="M0 25H120"/><path d="M94 15L106 25L94 35M109 15L121 25L109 35" stroke="#6deaff" stroke-width="3" fill="none"/></svg>`;
}
function signalGlyph(index, story) {
  if (!story) return wave(index);
  const values = index
    ? story.fatigue
    : [
        profile.trend.before.fingers[story.focus],
        profile.trend.now.fingers[story.focus],
        profile.latest.fingers[story.focus],
      ];
  return `<svg viewBox="0 0 180 61" aria-label="${index ? "近三次疲劳" : "此前均值、近期均值与最近一次活动度"}">
    ${values
      .map((n, j) => {
        const x = 10 + j * 57,
          h = (n / (index ? 5 : 60)) * 50;
        return `<rect x="${x}" y="${58 - h}" rx="5" width="44" height="${h}" fill="${index ? "#a48cff" : "#54dafa"}" opacity="${0.45 + 0.25 * j}"/>
       <text x="${x + 22}" y="${50 - h}" text-anchor="middle" fill="#d9f7ff" font-size="13">${n}${index ? "/5" : "°"}</text>`;
      })
      .join("")}</svg>`;
}
function decisions() {
  const r =
    detail.reviews.find((x) => x.state === "draft") ||
    detail.reviews.find((x) => x.state !== "obsolete");
  const q = r?.proposal,
    changes = adjustments(r),
    c = companion(),
    w = profile.week;
  const risk = q?.kind === "risk",
    story = profile.story;
  const signals = story
    ? [
        ["拇指活动度", num(profile.latest.fingers[0], "°")],
        ["近三次反馈", "微累"],
      ]
    : [
        ["近 7 天达标", pct(w.achieved, w.attempts)],
        ["平均疲劳", num(w.fatigue, " / 5")],
      ];
  return `<div class="stage decisions"><div class="pipeline">
    <section><h2><i>01</i> 多维数据信号</h2><div class="signals">
    ${signals.map(([name, v], i) => `<div><span>${name}</span><b>${v}</b>${signalGlyph(i, story)}</div>`).join("")}</div>
    <small>${story ? "中指 78° · 拇指需重点关注" : esc(kinds[q?.kind] || "训练表现")}</small></section>
    ${stream()}<section class="model"><h2><i>02</i> 云端模型决策</h2>
    <div class="tuning ${changes.length >= 3 ? "triple" : ""}">${changes.length ? changes.slice(0, 3).map(changeLine).join("") : `<strong>${risk ? "暂停下发" : esc(kinds[q?.kind] || "等待训练记录")}</strong>`}</div>
    ${q && Object.hasOwn(kinds, q.kind) ? btn("reason", "查看推理路径 ↗", q.kind, "reason") : ""}</section>
    ${stream()}<section><h2><i>03</i> 复核下发至 App</h2>
    <div class="device">${icon(2, 60)}</div><b>${risk ? "安全拦截" : r ? esc(states[r.state] || r.state) : "尚无候选方案"}</b>
    ${btn("inspect", preview ? "查看方案详情" : risk ? "查看拦截原因" : "进入复核", "", "solid")}</section>
    </div><div class="voice-head"><h2>个性化心理陪伴</h2>${badge(c.tone, "tone")}<span>历史表现 × 疲劳反馈</span></div>
    <div class="voices">${["开场鼓励", "中途打气", "完组安抚"].map((v, i) => `<section><b>${v}</b>${wave(i + 1)}<p>${esc(c.lines[i])}</p></section>`).join("")}</div></div>`;
}
function lift(rates) {
  const n = (rates[1] - rates[0]) * 100;
  return (n > 0 ? "+" : "") + n.toFixed(1);
}
function learning() {
  const t = study.trial,
    rates = t.rates;
  const groups = [...study.groups, ...(preview ? study.examples || [] : [])];
  const titles = {
    lost: ["动作受挫 / 中断", "温和拆解"],
    partial: ["轻度疲劳 / 坚持困难", "减负打气"],
    done: ["稳步进阶", "正向强化"],
  };
  function arm(i) {
    const v = rates?.[i];
    return `<section>${ring(
      v == null ? "·" : (v * 100).toFixed(1),
      v == null ? "" : "%",
      v,
      i ? (preview ? "B　AI 暖心引导" : "B　引导提示") : "A　普通指令",
      t.counts ? `${t.counts[i].join("/")} 人达标` : "试点话术",
      i ? "ice" : "lilac",
    )}
      <p>“${esc(study.cues[i])}”</p></section>`;
  }
  return `<div class="stage learning"><div class="duel">${arm(0)}
    <div class="gain"><span>${rates ? "B 组较 A 组" : "跟练提示试点"}</span>
    <strong>${rates ? lift(rates) : "A / B"}</strong>
    <b>${rates ? "估计达标率差值 · 百分点" : "两种话术对比"}</b>${btn("inspect", "试点与策略记录 ↗")}</div>${arm(1)}</div>
    <div class="transfer"><h2>患者状态</h2><i></i><h2>匹配陪伴策略</h2><i></i><h2>分组达标率差值</h2>
    ${
      groups
        .map((g) => {
          const [name, tone] = titles[g.context] || [g.label, "个性化引导"];
          const live = study.policies.some(
            (p) =>
              p.state === "live" &&
              p.trial === g.trial &&
              p.context === g.context,
          );
          const metrics =
            g.rates || g.counts.map(([n, total]) => (n + 1) / (total + 2));
          return `<div>${icon(1, 24)} ${esc(preview ? name : g.label)}</div>${stream()}<div>${esc(tone)} ${wave()}</div>${stream()}<div><strong>${lift(metrics)} <small>百分点</small></strong>${badge(live ? "已启用" : g.trial ? "分组对比" : "样本推演", live ? "tone" : "")}</div>`;
        })
        .join("") || `<p>${btn("inspect", "查看试点范围")}</p>`
    }</div></div>`;
}
function trialDetails() {
  const t = study.trial;
  const scope = (g) => side(g.split("/")[0]) + " · " + source(g.split("/")[1]);
  const controls = t.version
    ? (t.candidate != null
        ? btn(
            "promote",
            "批准优先 " + (t.candidate ? "B" : "A"),
            t.candidate,
            "solid",
          )
        : "") + btn("stop", "停止试点", "", "warn")
    : `<select id="group">${options(["right", "left"].flatMap((h) => ["vision_front", "vision_rear"].map((s) => [h + "/" + s, scope(h + "/" + s)])))}</select>${btn("start", "批准对比试点", "", "solid")}`;
  return (
    card(
      "试点范围",
      study.history
        .map(
          (x) =>
            `<p>V${x.version} · ${scope(x.groupName)} · ${date(x.created)} ${state(x.state)}</p>`,
        )
        .join("") + (preview ? "" : controls),
    ) +
    card(
      "分组策略",
      study.groups
        .map((g, i) => {
          const active = study.policies.some(
            (p) =>
              p.trial === g.trial &&
              p.context === g.context &&
              ["live", "paused"].includes(p.state),
          );
          return `<p>${esc(g.label)} · A ${g.counts[0].join("/")} · B ${g.counts[1].join("/")} ${!preview && !active && g.candidate != null ? btn("approve", "批准优先 " + (g.candidate ? "B" : "A"), i, "solid") : ""}</p>`;
        })
        .join("") +
        study.policies
          .map(
            (p, i) =>
              `<p>S${p.id} · V${p.trial} · ${esc(p.label)} · 优先 ${p.arm ? "B" : "A"} · ${date(p.at)} ${state(p.state)} ${p.outcomes ? "达标 " + p.outcomes.join("/") : ""} ${!preview && ["live", "paused"].includes(p.state) ? btn("rollback", "回退", i, "warn") : ""}</p>`,
          )
          .join(""),
    ) +
    card(
      "统计方法",
      "<p>达标要求完成任务、无追踪中断且未报告高疲劳。估计达标率为（达标人数 + 1）÷（人数 + 2）。差值为 B 组减 A 组。</p>" +
        (preview
          ? "<p>本页使用合成案例。后两组为独立样本推演，不计入上方试点。</p>"
          : ""),
    )
  );
}
function graph() {
  const { nodes, edges } = kb;
  const signal = "signal:" + topic,
    action = edges.find((e) => e.source === signal).target;
  const metrics = edges.filter((e) => e.target === signal).map((e) => e.source);
  const refs = edges.filter((e) => e.source === action).map((e) => e.target);
  // Keep at most seven foreground nodes. Remaining links stay in the network.
  const inputs = metrics.slice(0, 3);
  const sources = refs.slice(0, 5 - inputs.length);
  const active = [...inputs, signal, action, ...sources];
  const positions = new Map([
    [signal, [455, 400]],
    [action, [825, 400]],
  ]);
  function branch(ids, x) {
    ids.forEach((id, i) =>
      positions.set(id, [
        x,
        400 +
          (i - (ids.length - 1) / 2) *
            Math.min(172, 320 / Math.max(1, ids.length - 1)),
      ]),
    );
  }
  branch(inputs, 152);
  branch(sources, 1150);
  // Two orbital bands bracket the active route. Only real graph edges are drawn.
  const rest = nodes.filter((n) => !positions.has(n.id));
  rest.forEach((n, i) => {
    const top = i < Math.ceil(rest.length / 2),
      j = top ? i : i - Math.ceil(rest.length / 2);
    const inner = j % 2;
    const x = inner
      ? 275 + Math.floor(j / 2) * 82
      : 72 + Math.floor(j / 2) * 112;
    const y =
      (inner ? 202 : 68) + Math.sin(j * 4.3) * 31 + Math.abs(x - 645) * 0.05;
    positions.set(n.id, [x, top ? y : 800 - y]);
  });
  const routes = edges.map((e) => {
    const [x, y] = positions.get(e.source),
      [a, b] = positions.get(e.target),
      mid = (x + a) / 2;
    const on = active.includes(e.source) && active.includes(e.target);
    const d = `M${x} ${y} C${mid} ${y} ${mid} ${b} ${a} ${b}`;
    return on
      ? `<path d="${d}" stroke="#42cdff" stroke-width="3" class="aura"/><path d="${d}" class="traces"/>`
      : `<path d="${d}" stroke="#558ee5" stroke-opacity=".29"/>`;
  });
  const stars = nodes.map((n) => {
    const [x, y] = positions.get(n.id),
      on = active.includes(n.id),
      core = [signal, action].includes(n.id);
    const radius = core ? 96 : on ? 39 : n.type === "signal" ? 16 : 10;
    const color =
      n.type === "action"
        ? "#987aff"
        : n.type === "document"
          ? "#71abff"
          : "#46eeff";
    return `<g transform="translate(${x} ${y})" color="${color}" opacity="${on ? 1 : 0.56}">
      <title>${esc(n.label)}</title>
      <circle r="${radius * 1.4}" fill="url(#halo)"/>
      <circle r="${radius + 7}" fill="none" stroke="currentColor" stroke-opacity=".55" stroke-dasharray="${on ? "4 6" : "1 3"}"/>
      <circle r="${radius}" fill="url(#planet)" stroke="currentColor" stroke-width="${on ? 2.8 : 1}" class="aura"/>
      ${
        core
          ? `<text y="-16" fill="#bdeaff" font-size="18">${n.id === signal ? "识别信号" : "模型决策"}</text>
      <text y="18" font-size="${Math.min(25, 176 / n.label.length)}" font-weight="600">${esc(n.label)}</text>`
          : `<circle r="${on ? 9 : 4}" fill="currentColor" class="aura"/>
      ${on || (n.type === "signal" && x > 200 && x < 1070) ? `<text y="${radius + 29}" font-size="${on ? 21 : 15}">${esc(n.label)}</text>` : ""}`
      }</g>`;
  });
  return `<div class="stage galaxy"><div class="topics">${nodes
    .filter((n) => n.type === "signal")
    .map((n) =>
      btn("topic", n.label, n.id.slice(7), n.id === signal ? "on" : ""),
    )
    .join("")}</div>
    <div class="cosmos"><svg viewBox="0 0 1300 800" role="img" aria-label="决策知识网络">
    <defs><radialGradient id="planet"><stop stop-color="#0f2751"/><stop offset=".7" stop-color="#123366"/><stop offset="1" stop-color="#286bc4"/></radialGradient>
    <radialGradient id="halo"><stop stop-color="#509dff" stop-opacity=".64"/><stop offset="1" stop-color="#325fff" stop-opacity="0"/></radialGradient></defs>
    ${[270, 350, 390].map((r) => `<ellipse cx="650" cy="400" rx="${r * 1.58}" ry="${r}" fill="none" stroke="#437aca44" stroke-dasharray="3 7"/>`).join("")}
    <g fill="none">${routes.join("")}</g>${stars.join("")}</svg>
    <section class="evidence"><h2>推理依据</h2><p><b>${nodes.length}</b> 节点　<b>${edges.length}</b> 关系</p>
    ${sources
      .map((id, i) => {
        const doc = kb.documents.find((d) => d.id === id);
        return doc
          ? `<button data-act="doc" data-val="${esc(id)}"><b>0${i + 1}　${esc(doc.title)} ↗</b><span>${esc(doc.summary.split("。")[0])}</span></button>`
          : "";
      })
      .join("")}</section></div></div>`;
}
