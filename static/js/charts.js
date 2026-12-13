/* Lightweight SVG charts (no library): growth line chart, sparkline, monthly bars. */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const pct = (v, d = 1) => (v == null ? "—" : (v >= 0 ? "+" : "") + (v * 100).toFixed(d) + "%");
  const fmtDate = (s) => new Date(s + "T00:00:00").toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
  let uid = 0;

  function niceTicks(min, max, n = 5) {
    const span = max - min || 1;
    const step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || mag * 10;
    const out = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }

  function smoothPath(pts) {
    if (pts.length < 2) return "";
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i - 1] || pts[i], [x1, y1] = pts[i], [x2, y2] = pts[i + 1], [x3, y3] = pts[i + 2] || pts[i + 1];
      const t = 0.18;
      d += ` C${x1 + (x2 - x0) * t},${y1 + (y2 - y0) * t} ${x2 - (x3 - x1) * t},${y2 - (y3 - y1) * t} ${x2},${y2}`;
    }
    return d;
  }

  /* ---------------- growth chart ---------------- */
  function line(container, cfg) {
    const state = { hidden: new Set(cfg.hidden || []) };
    const id = ++uid;
    let tip = container.querySelector(".tooltip");
    if (!tip) { tip = document.createElement("div"); tip.className = "tooltip"; container.appendChild(tip); }

    function render(animate) {
      container.querySelectorAll("svg").forEach((s) => s.remove());
      const W = container.clientWidth, H = container.clientHeight;
      if (W < 120 || H < 80) return; // not laid out yet (hidden or resizing)
      const m = { l: 56, r: 18, t: 14, b: 30 };
      const svg = el("svg", { viewBox: `0 0 ${W} ${H}` });
      container.insertBefore(svg, tip);
      const vis = cfg.series.filter((s) => !state.hidden.has(s.key));
      const all = vis.flatMap((s) => s.values).filter((v) => v != null);
      if (!all.length) return;
      let min = Math.min(...all), max = Math.max(...all);
      const pad = (max - min) * 0.08 || 0.05; min -= pad; max += pad;
      const n = cfg.dates.length;
      const X = (i) => m.l + (i / Math.max(1, n - 1)) * (W - m.l - m.r);
      const Y = (v) => m.t + (1 - (v - min) / (max - min)) * (H - m.t - m.b);

      const defs = el("defs", {}, svg);
      cfg.series.forEach((s) => {
        const g = el("linearGradient", { id: `ar${id}${s.key}`, x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
        el("stop", { offset: 0, "stop-color": s.color, "stop-opacity": 0.28 }, g);
        el("stop", { offset: 1, "stop-color": s.color, "stop-opacity": 0 }, g);
      });
      const gGrid = el("g", {}, svg);
      niceTicks(min, max, 5).forEach((v) => {
        el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: "rgba(255,255,255,.07)" }, gGrid);
        const t = el("text", { x: m.l - 10, y: Y(v) + 4, "text-anchor": "end", fill: "#8a7884", "font-size": 11 }, gGrid);
        t.textContent = cfg.yFormat ? cfg.yFormat(v) : v.toFixed(2);
      });
      if (cfg.baseline != null && cfg.baseline > min && cfg.baseline < max)
        el("line", { x1: m.l, x2: W - m.r, y1: Y(cfg.baseline), y2: Y(cfg.baseline), stroke: "rgba(255,255,255,.18)", "stroke-dasharray": "3 5" }, gGrid);
      const every = Math.ceil(n / Math.max(2, Math.floor((W - 80) / 70)));
      cfg.dates.forEach((d, i) => {
        if (i % every && i !== n - 1) return;
        const t = el("text", { x: X(i), y: H - 8, "text-anchor": "middle", fill: "#8a7884", "font-size": 11 }, gGrid);
        t.textContent = fmtDate(d);
      });

      vis.slice().reverse().forEach((s, idx) => {
        const pts = s.values.map((v, i) => [X(i), Y(v)]).filter((p, i) => s.values[i] != null);
        const d = smoothPath(pts);
        if (s.area) {
          const a = el("path", { d: `${d} L${pts[pts.length - 1][0]},${H - m.b} L${pts[0][0]},${H - m.b} Z`, fill: `url(#ar${id}${s.key})` }, svg);
          if (animate) a.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1200, delay: 600, fill: "both" });
        }
        const p = el("path", { d, fill: "none", stroke: s.color, "stroke-width": s.width || 2, "stroke-linejoin": "round", "stroke-linecap": "round", "stroke-dasharray": s.dash || "" }, svg);
        if (s.glow) p.setAttribute("style", `filter:drop-shadow(0 0 6px ${s.color})`);
        if (animate && !s.dash) {
          const L = p.getTotalLength();
          p.style.strokeDasharray = L;
          p.animate([{ strokeDashoffset: L }, { strokeDashoffset: 0 }], { duration: 1500, delay: idx * 120, easing: "cubic-bezier(.65,0,.35,1)", fill: "both" });
        }
        const last = pts[pts.length - 1];
        const end = el("circle", { cx: last[0], cy: last[1], r: s.glow ? 4.5 : 3, fill: s.color }, svg);
        if (animate) end.animate([{ opacity: 0, transform: "scale(0)" }, { opacity: 1, transform: "scale(1)" }], { duration: 500, delay: 1500, fill: "both" });
        end.style.transformBox = "fill-box"; end.style.transformOrigin = "center";
      });

      // hover
      const cross = el("line", { y1: m.t, y2: H - m.b, stroke: "rgba(255,255,255,.25)", "stroke-dasharray": "2 4", opacity: 0 }, svg);
      const dots = vis.map((s) => el("circle", { r: 5, fill: "#0c0309", stroke: s.color, "stroke-width": 2.5, opacity: 0 }, svg));
      const hit = el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: "transparent" }, svg);
      hit.addEventListener("mousemove", (ev) => {
        const r = svg.getBoundingClientRect();
        const x = ((ev.clientX - r.left) / r.width) * W;
        const i = Math.max(0, Math.min(n - 1, Math.round(((x - m.l) / (W - m.l - m.r)) * (n - 1))));
        cross.setAttribute("x1", X(i)); cross.setAttribute("x2", X(i)); cross.setAttribute("opacity", 1);
        vis.forEach((s, k) => { const v = s.values[i]; dots[k].setAttribute("cx", X(i)); dots[k].setAttribute("cy", Y(v)); dots[k].setAttribute("opacity", v == null ? 0 : 1); });
        const rows = vis.map((s) => ({ s, v: s.values[i] })).sort((a, b) => b.v - a.v)
          .map(({ s, v }) => `<div class="tt-r"><span><i style="background:${s.color}"></i>${s.label}</span><b class="num">${cfg.tipFormat ? cfg.tipFormat(v) : v}</b></div>`).join("");
        tip.innerHTML = `<div class="tt-d">${new Date(cfg.dates[i] + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</div>${rows}`;
        const px = (X(i) / W) * r.width;
        tip.style.left = (px > r.width * 0.65 ? px - tip.offsetWidth - 16 : px + 16) + "px";
        tip.style.top = "20px"; tip.style.opacity = 1;
      });
      hit.addEventListener("mouseleave", () => { tip.style.opacity = 0; cross.setAttribute("opacity", 0); dots.forEach((d) => d.setAttribute("opacity", 0)); });
    }
    render(true);
    const ro = new ResizeObserver(() => render(false));
    ro.observe(container);
    return {
      toggle(key) { state.hidden.has(key) ? state.hidden.delete(key) : state.hidden.add(key); render(true); return !state.hidden.has(key); },
    };
  }

  /* ---------------- sparkline ---------------- */
  function spark(container, values, bench, color = "#ff5c8d") {
    const W = 260, H = 90, id = ++uid;
    const all = values.concat(bench || []);
    const min = Math.min(...all), max = Math.max(...all);
    const X = (i, n) => (i / (n - 1)) * W, Y = (v) => 6 + (1 - (v - min) / (max - min || 1)) * (H - 12);
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", width: "100%", height: "100%" });
    const g = el("linearGradient", { id: `sp${id}`, x1: 0, x2: 0, y1: 0, y2: 1 }, el("defs", {}, svg));
    el("stop", { offset: 0, "stop-color": color, "stop-opacity": 0.35 }, g);
    el("stop", { offset: 1, "stop-color": color, "stop-opacity": 0 }, g);
    if (bench) el("path", { d: smoothPath(bench.map((v, i) => [X(i, bench.length), Y(v)])), fill: "none", stroke: "#8a7884", "stroke-width": 1.4, "stroke-dasharray": "3 4", "vector-effect": "non-scaling-stroke" }, svg);
    const pts = values.map((v, i) => [X(i, values.length), Y(v)]);
    const d = smoothPath(pts);
    el("path", { d: `${d} L${W},${H} L0,${H} Z`, fill: `url(#sp${id})` }, svg);
    const p = el("path", { d, fill: "none", stroke: color, "stroke-width": 2.2, "vector-effect": "non-scaling-stroke", "stroke-linecap": "round" }, svg);
    container.appendChild(svg);
    const L = p.getTotalLength();
    p.style.strokeDasharray = L;
    p.animate([{ strokeDashoffset: L }, { strokeDashoffset: 0 }], { duration: 1400, easing: "cubic-bezier(.65,0,.35,1)", fill: "both", delay: 200 });
  }

  /* ---------------- monthly bars ---------------- */
  function bars(container, cfg) {
    container.innerHTML = "";
    const W = container.clientWidth, H = container.clientHeight;
    if (W < 120 || H < 60) return;
    const m = { l: 44, r: 8, t: 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}` }, container);
    const tip = document.createElement("div"); tip.className = "tooltip"; container.appendChild(tip);
    const vals = cfg.a.concat(cfg.b);
    const lim = Math.max(...vals.map(Math.abs)) * 1.1 || 0.05;
    const n = cfg.labels.length, bw = (W - m.l - m.r) / n;
    const Y = (v) => m.t + (1 - (v + lim) / (2 * lim)) * (H - m.t - m.b);
    niceTicks(-lim, lim, 4).forEach((v) => {
      el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: v === 0 ? "rgba(255,255,255,.2)" : "rgba(255,255,255,.06)" }, svg);
      el("text", { x: m.l - 8, y: Y(v) + 4, "text-anchor": "end", fill: "#8a7884", "font-size": 10 }, svg).textContent = (v * 100).toFixed(0) + "%";
    });
    cfg.labels.forEach((lab, i) => {
      const x = m.l + i * bw;
      [[cfg.a[i], cfg.colorA, 0], [cfg.b[i], cfg.colorB, 1]].forEach(([v, c, k]) => {
        const y0 = Y(0), y1 = Y(v);
        const r = el("rect", { x: x + bw * 0.14 + k * bw * 0.37, width: bw * 0.33, y: Math.min(y0, y1), height: Math.max(1, Math.abs(y1 - y0)), rx: 2, fill: c, opacity: k ? 0.45 : 0.95 }, svg);
        r.style.transformBox = "fill-box"; r.style.transformOrigin = v >= 0 ? "bottom" : "top";
        r.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { duration: 700, delay: i * 18, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" });
      });
      if (i % Math.ceil(n / 8) === 0) el("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle", fill: "#8a7884", "font-size": 10 }, svg).textContent = fmtDate(lab);
      const hit = el("rect", { x, y: m.t, width: bw, height: H - m.t - m.b, fill: "transparent" }, svg);
      hit.addEventListener("mouseenter", () => {
        tip.innerHTML = `<div class="tt-d">${fmtDate(lab)}</div><div class="tt-r"><span><i style="background:${cfg.colorA}"></i>${cfg.nameA}</span><b class="num">${pct(cfg.a[i])}</b></div><div class="tt-r"><span><i style="background:${cfg.colorB}"></i>${cfg.nameB}</span><b class="num">${pct(cfg.b[i])}</b></div>`;
        const px = ((x + bw / 2) / W) * container.clientWidth;
        tip.style.left = (px > W * 0.65 ? px - 190 : px + 12) + "px"; tip.style.top = "6px"; tip.style.opacity = 1;
      });
      hit.addEventListener("mouseleave", () => (tip.style.opacity = 0));
    });
  }

  window.Charts = { line, spark, bars, pct, fmtDate };
})();
