"use strict";
// Model from @webxr-input-profiles/assets (MIT), bundled with web-twin.
// Project the WebXR hand in its rest pose. The measurements drive labels and selection only.
let geometry;
async function loadHand() {
  const res = await fetch("./hand.glb");
  if (!res.ok) throw Error("model");
  const buffer = await res.arrayBuffer(),
    len = new DataView(buffer).getUint32(12, true);
  const gltf = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 20, len)),
  );
  const attr = (i, T) => {
    const a = gltf.bufferViews[i];
    return new T(
      buffer,
      28 + len + a.byteOffset,
      a.byteLength / T.BYTES_PER_ELEMENT,
    );
  };
  const pos = attr(0, Float32Array),
    tri = attr(5, Uint16Array);
  const point = ([x, y, z]) => [z * 1000, y * 1000 + 28, x * 1000 - 20];
  const vertices = Array.from({ length: pos.length / 3 }, (_, i) =>
    point(pos.subarray(i * 3, i * 3 + 3)),
  );
  const joints = gltf.nodes.slice(0, 25).map((n) => point(n.translation));
  const dust = [];
  for (let i = 0; i < tri.length; i += 3) {
    const [a, b, c] = [
      vertices[tri[i]],
      vertices[tri[i + 1]],
      vertices[tri[i + 2]],
    ];
    for (let j = 0; j < 7; j++) {
      const u = Math.sqrt(Math.random()),
        v = Math.random() * u;
      dust.push(a.map((p, k) => p * (1 - u) + b[k] * (u - v) + c[k] * v));
    }
  }
  return { vertices, tri, joints, dust };
}
async function renderHand(el, mirror, select) {
  const ctx = el.getContext("2d", { willReadFrequently: true }),
    motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  try {
    geometry ??= await loadHand();
  } catch {
    if (el.isConnected) el.replaceWith("手模加载失败，请刷新重试");
    return;
  }
  const { vertices, tri, joints, dust } = geometry;
  const { cos, sin, PI } = Math,
    TAU = 2 * PI;
  const stars = Array.from({ length: 245 }, () => [
    Math.random(),
    Math.random(),
    Math.random(),
  ]);
  let w,
    h,
    cx,
    cy,
    scale,
    t = 0,
    rotation = 0,
    start,
    previous,
    dirty = true,
    wire = true,
    playing = motion,
    last = 0;
  const proj = vertices.map(() => [0, 0]),
    nodes = joints.map(() => [0, 0]);
  const wrap = el.parentNode;
  function ring(x, y, rx, ry, color, width = 1, a = 0, b = TAU, rot = 0) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, rot, a, b);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  function aura(x, y, r, color, aspect = 1) {
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, aspect);
    ctx.fillStyle = g;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.restore();
  }
  function line(points, color, width) {
    ctx.beginPath();
    for (const p of points) ctx.lineTo(...p);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  const mesh = wrap.querySelector("[data-mode]"),
    play = wrap.querySelector("[data-play]");
  function controls() {
    mesh.textContent = wire ? "切换点云" : "切换网格";
    play.textContent = playing ? "暂停旋转" : "自动旋转";
    dirty = true;
  }
  controls();
  mesh.onclick = () => {
    wire = !wire;
    controls();
  };
  play.onclick = () => {
    playing = !playing;
    controls();
  };
  el.onpointerdown = (e) => {
    start = previous = e.clientX;
    el.setPointerCapture(e.pointerId);
  };
  el.onpointermove = (e) => {
    if (start != null) {
      rotation += (e.clientX - previous) * 0.012;
      previous = e.clientX;
      dirty = true;
    }
  };
  el.onpointercancel = () => (start = null);
  el.onpointerup = (e) => {
    const click = start != null && Math.abs(e.clientX - start) < 6;
    start = null;
    if (!click) return;
    let min = Math.max(24, 14 * scale),
      best;
    nodes.forEach(([x, y], i) => {
      if (i % 5 < 1) return;
      const d = Math.hypot(e.offsetX - x, e.offsetY - y);
      if (d < min) {
        min = d;
        best = Math.floor(i / 5);
      }
    });
    if (best != null) select(best);
  };
  function draw() {
    ctx.clearRect(0, 0, w, h);
    const chosen = Number(el.dataset.finger);
    const s = scale,
      base = cy + 103 * s;
    ctx.globalCompositeOperation = "lighter";
    aura(cx, cy, 108 * s, "#1446bc55");
    aura(cx, base, 99 * s, "#1678ffab", 0.16);
    for (const [a, b, c] of stars) {
      ctx.fillStyle = `rgba(111,204,255,${0.32 + 0.3 * sin(t + c * 46)})`;
      ctx.fillRect(
        a * w,
        (b * h - ((t * (4 + c * 7)) % h) + h) % h,
        1.6 * c + 0.35,
        1.6 * c + 0.35,
      );
    }
    // Converging filaments on the projection plane.
    for (let side of [-1, 1]) {
      const band = ctx.createLinearGradient(cx, 0, cx + side * w * 0.5, 0);
      band.addColorStop(0, "#68dfff25");
      band.addColorStop(0.62, side < 0 ? "#13bcff34" : "#9357ff44");
      band.addColorStop(1, "transparent");
      ctx.strokeStyle = band;
      ctx.lineWidth = 0.75;
      for (let j = 0; j < 21; j++) {
        const z = j / 20,
          dy = s * (sin(t * 0.66 + z * 2) * 14 - 18);
        ctx.beginPath();
        ctx.moveTo(cx, base);
        ctx.bezierCurveTo(
          cx + side * w * 0.21,
          base + dy - 52 * s * z,
          cx + side * w * 0.34,
          base + dy + s * (80 * z - 30),
          cx + side * w * 0.5,
          base - s * (40 + z * 22),
        );
        ctx.stroke();
      }
    }
    for (let j = 0; j < 5; j++) {
      const r = (42 + j * 13) * s,
        a = t * (j % 2 ? -0.38 : 0.43) + j * 4;
      ring(cx, base, r, r * 0.175, "#368dff55", j === 1 ? 2 : 0.8);
      ring(
        cx,
        base,
        r,
        r * 0.175,
        j % 2 ? "#71faff" : "#8c84ff",
        1.6,
        a,
        a + 1.25,
      );
      aura(cx + r * cos(a), base + r * 0.175 * sin(a), 8, "#9ffaff");
    }
    for (let i = 0; i < 144; i++) {
      const a = (i * TAU) / 144,
        r = s * (i % 6 ? 93 : 91);
      line(
        [
          [cx + cos(a) * r, base + sin(a) * r * 0.178],
          [cx + cos(a) * s * 95, base + sin(a) * s * 16.91],
        ],
        "#5bbaff91",
        1,
      );
    }
    const yaw = rotation + 0.23 * sin(t * 0.57) - 0.25,
      flip = mirror ? -1 : 1;
    const a = cos(yaw) * flip,
      b = sin(yaw) * flip,
      k = 0.12 * flip;
    const bob = sin(t * 1.35) * s * 1.7;
    function project(p, q) {
      const x = p[0] * a + p[2] * b;
      q[0] = cx + s * (x + p[1] * k);
      q[1] = cy + bob + s * (p[1] - x * k);
    }
    vertices.forEach((p, i) => project(p, proj[i]));
    joints.forEach((p, i) => project(p, nodes[i]));
    const shade = ctx.createLinearGradient(
      cx - 67 * s,
      cy - 70 * s,
      cx + 55 * s,
      cy + 54 * s,
    );
    shade.addColorStop(0, "#62fcff");
    shade.addColorStop(0.45, "#339bff");
    shade.addColorStop(1, "#916aff");
    if (wire) {
      ctx.beginPath();
      for (let i = 0; i < tri.length; i += 3) {
        ctx.moveTo(...proj[tri[i]]);
        ctx.lineTo(...proj[tri[i + 1]]);
        ctx.lineTo(...proj[tri[i + 2]]);
        ctx.closePath();
      }
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = shade;
      ctx.fill();
      ctx.globalAlpha = 0.36;
      ctx.strokeStyle = shade;
      ctx.lineWidth = 0.65;
      ctx.stroke();
    }
    ctx.globalAlpha = wire ? 0.59 : 0.85;
    ctx.fillStyle = shade;
    const point = [0, 0],
      size = wire ? 1.05 : 1.45;
    for (const p of dust) {
      project(p, point);
      ctx.fillRect(point[0], point[1], size, size);
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 5; i++) {
      const chain = [nodes[0], ...nodes.slice(Math.max(1, i * 5), i * 5 + 5)],
        on = i === chosen;
      const tone = on ? "#50fbff" : "#7aaeff";
      line(chain, on ? "#23eafd5a" : "#257bff30", 5 * s);
      line(chain, on ? "#9ff9ff" : "#9ecaff99", 1.45);
      for (const [x, y] of chain.slice(1)) {
        aura(x, y, (on ? 9 : 6) * s, on ? "#17dfffbd" : "#3873ffad");
        ring(x, y, 2.2 * s, 2.2 * s, tone, 1.1);
        ring(x, y, 1, 1, "white", 2);
      }
    }
    const [x, y] = nodes[chosen * 5 + 4];
    aura(x, y, s * 19, "#00caffb0");
    ring(x, y, 6 * s, 6 * s, "#d0ffff", 1.4);
    ring(x, y, 9 * s, 9 * s, "#6ffaff", 2, t, t + 4.1);
    const left = x < cx,
      sign = left ? -1 : 1,
      end = left ? 22 : w - 22,
      ly = y + (y < 62 ? 1 : -1) * Math.min(26, s * 10);
    line(
      [
        [x + sign * 8 * s, y],
        [x + sign * 16 * s, ly],
        [end, ly],
      ],
      "#75e8ffb3",
      1,
    );
    ctx.textAlign = left ? "left" : "right";
    ctx.font = '600 15px "Microsoft YaHei",sans-serif';
    ctx.fillStyle = "#a0fbff";
    ctx.fillText(el.dataset.label, end, ly - 8);
  }
  function tick(now) {
    if (!el.isConnected) return;
    requestAnimationFrame(tick);
    if (document.hidden || now - last < 39) return;
    const ew = el.clientWidth,
      eh = el.clientHeight;
    if (!ew || !eh) return;
    if (w !== ew || h !== eh) {
      const px = Math.min(devicePixelRatio, 1.65);
      w = ew;
      h = eh;
      el.width = w * px;
      el.height = h * px;
      ctx.setTransform(px, 0, 0, px, 0, 0);
      cx = w * 0.5;
      cy = h * 0.47;
      scale = Math.min(w / 219, h / 253);
      dirty = true;
    }
    if (el.dataset.label !== el.dataset.drawn) {
      dirty = true;
      el.dataset.drawn = el.dataset.label;
    }
    if (playing && start == null) {
      t += Math.min(now - last, 80) * 0.001;
      dirty = true;
    }
    last = now;
    if (dirty) {
      draw();
      dirty = false;
    }
  }
  requestAnimationFrame(tick);
}
