/* Strategy Lab front end: router, dashboard, new-portfolio builder, portfolio results.
 * Nothing here names a market or a strategy: names, portfolios, benchmark and wording come from
 * /api/options (engine/markets.py, engine/strategies.py) and from each portfolio's "meta". */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const view = $("#view");
  const { pct, fmtDate } = Charts;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => (v == null ? "—" : v.toFixed(d));
  const cls = (v) => (v == null ? "" : v >= 0 ? "pos" : "neg");
  const pad2 = (i) => String(i).padStart(2, "0");

  /* colours: the strategy's primary portfolio first, then the rest; benchmark always grey */
  const PAL = ["#ff4f86", "#b07cff", "#6f8cff", "#5fd3c2", "#ffb86b"];
  const BENCH_COLOR = "#9a8a94";
  function ports(meta) {
    const s = meta.strategy, m = meta.market, o = {};
    const ordered = [...s.portfolios].sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0));
    ordered.forEach((p, i) => (o[p.key] = { ...p, color: PAL[i % PAL.length] }));
    o.bench = { key: "bench", label: m.benchmark.name, short: m.benchmark.short, long: `${m.benchmark.name} ${m.benchmark.kind}`, color: BENCH_COLOR };
    return o;
  }

  let OPTS = { markets: [], strategies: [] };
  let status = { ready: false, markets: [] };
  let latestId = null;
  let curMarket = null;                     // market whose data the header shows
  const sel = { market: null, strategy: null };
  const mkt = (id) => OPTS.markets.find((m) => m.id === id);
  const strat = (id) => OPTS.strategies.find((s) => s.id === id);
  const supports = (s, mid) => s.markets === "*" || s.markets.includes(mid);
  const mstatus = (mid) => (status.markets || []).find((m) => m.market === mid) || {};

  async function api(path, opts) {
    const r = await fetch(path, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status, body: j });
    return j;
  }
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 3200); }
  /* page chrome: which nav link is active, and whether the background is pushed back behind an inner page */
  function shell(navKey, inner = true) {
    $$(".nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === navKey));
    $("#screen").classList.toggle("inner", inner);
    $("#screen").classList.remove("home");
    view.className = inner ? "page" : "";
    view.scrollTop = 0;
    closeMenu();
  }
  function revealAll(root = view) { $$(".reveal", root).forEach((e, i) => setTimeout(() => e.classList.add("in"), 60 + i * 70)); }
  function countUp(elm, to, fmt, ms = 1200) {
    const t0 = performance.now();
    const step = (now) => { const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 4); elm.textContent = fmt(to * e); if (t < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  const fmtLong = (s) => (s ? new Date(s + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

  /* ---------------- header: menu, refresh, latest ---------------- */
  const header = $("#header"), toggle = $("#menu-toggle"), navPanel = $("#tablet-navigation");
  const menuVisible = () => getComputedStyle(toggle).display !== "none";
  function syncInert() { if (menuVisible() && !header.classList.contains("menu-open")) navPanel.setAttribute("inert", ""); else navPanel.removeAttribute("inert"); }
  function closeMenu() { header.classList.remove("menu-open"); toggle.setAttribute("aria-expanded", "false"); toggle.setAttribute("aria-label", "Open menu"); syncInert(); }
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = !header.classList.contains("menu-open");
    header.classList.toggle("menu-open", open);
    toggle.setAttribute("aria-expanded", String(open)); toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    syncInert();
    if (open) $(".nav a", navPanel).focus();
  });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && header.classList.contains("menu-open")) { closeMenu(); toggle.focus(); } });
  addEventListener("pointerdown", (e) => { if (header.classList.contains("menu-open") && !header.contains(e.target)) closeMenu(); });
  $$(".nav a").forEach((a) => a.addEventListener("click", closeMenu));
  addEventListener("resize", syncInert); syncInert();
  $("#nav-latest").addEventListener("click", (e) => { e.preventDefault(); location.hash = latestId ? `#/p/${latestId}` : "#/new"; });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest(".js-refresh");
    if (!b) return;
    e.stopPropagation();
    const q = b.dataset.market ? `?market=${encodeURIComponent(b.dataset.market)}` : "";
    try { await api("/api/refresh" + q, { method: "POST" }); status.ready = false; toast("Refreshing market data…"); clearTimeout(pollStatus._t); pollStatus(); } catch (err) { toast("Refresh failed"); }
  });
  async function loadLatest() { try { const l = await api("/api/portfolios"); latestId = l[0] ? l[0].id : null; return l; } catch (e) { return null; } }

  /* ---------------- status → market panels ---------------- */
  const lvl = (s) => (s.bench_last != null ? s.bench_last.toLocaleString(s.locale || undefined, { maximumFractionDigits: 0 }) : "—");
  function marketLine(s) {
    if (s.offline) return { label: "[Server]", value: "Offline" };
    if (s.ready) return { label: `[${s.name}]`, value: `${fmtLong(s.prices_asof)} · ${s.bench_short} ${lvl(s)}` };
    if (s.error) return { label: `[${s.name || "Data"}] load failed`, value: s.error };
    return { label: `[${s.name || "Market data"}] loading`, value: s.stage || "Connecting…" };
  }
  function paintStatus() {
    const s = status.offline ? { offline: true } : mstatus(curMarket);
    const line = marketLine(s);
    $$('[data-tp="panel"]').forEach((e) => { e.classList.toggle("ready", !!s.ready); e.title = s.bench_change != null ? `${s.bench_name} ${pct(s.bench_change, 2)} on the day` : ""; });
    $$('[data-tp="label"]').forEach((e) => (e.textContent = line.label));
    $$('[data-tp="value"]').forEach((e) => (e.textContent = line.value));
    $$('[data-tp="bar"]').forEach((e) => (e.style.width = ((s.progress || 0) * 100).toFixed(0) + "%"));
    $$("[data-mkts]").forEach((box) => {
      box.innerHTML = (status.offline ? [{ offline: true }] : status.markets).map((m) => {
        if (m.offline) return `<div class="mk-row"><div class="mk-name">Server offline</div></div>`;
        const ch = m.bench_change;
        return `<div class="mk-row ${m.ready ? "ready" : ""}">
          <div class="mk-name">${esc(m.name)}<span>${m.ready ? `${m.companies} stocks · ${fmtLong(m.prices_asof)}` : esc(m.error || m.stage)}</span></div>
          ${m.ready ? `<div class="mk-val"><b>${esc(m.bench_short)} ${lvl(m)}</b><span class="${cls(ch)}">${ch == null ? "" : pct(ch, 2)}</span></div>`
                    : `<div class="mk-load"><i style="width:${((m.progress || 0) * 100).toFixed(0)}%"></i></div>`}
        </div>`;
      }).join("");
    });
  }
  async function pollStatus() {
    try { status = await api("/api/status"); document.dispatchEvent(new CustomEvent("status", { detail: status })); }
    catch (e) { status = { ready: false, offline: true, markets: [] }; }
    paintStatus();
    pollStatus._t = setTimeout(pollStatus, status.ready ? 60000 : 1200);
  }
  function whenReady(mid) {
    return new Promise((res) => {
      if (mstatus(mid).ready) return res();
      const h = () => { if (mstatus(mid).ready) { document.removeEventListener("status", h); res(); } };
      document.addEventListener("status", h);
    });
  }
  function loadingScreen(mid) {
    const s = mstatus(mid);
    view.innerHTML = `<div class="loading-screen"><div><div class="label">[Loading ${esc(mkt(mid)?.name || "market")} data]</div><div class="loader-line"><i id="ld-bar" style="width:${(s.progress || 0) * 100}%"></i></div><div id="ld-stage" style="font-size:13px">${esc(s.stage || "Connecting…")}</div></div></div>`;
    const h = () => { const b = $("#ld-bar"), st = $("#ld-stage"); if (!b) return document.removeEventListener("status", h); const m = mstatus(mid); b.style.width = (m.progress || 0) * 100 + "%"; st.textContent = m.error || m.stage; };
    document.addEventListener("status", h);
  }
  async function ensureReady(mid) {
    if (mstatus(mid).ready) return true;
    loadingScreen(mid);
    await whenReady(mid);
    return true;
  }

  /* ---------------- dashboard: one liquid-glass card per page ---------------- */
  const arrowIcon = `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h10M8 3l4 4-4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const goIcon = `<svg width="16" height="16" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h10M8 3l4 4-4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  function cardSpark(el, vals, bench) {
    const W = 200, H = 100, all = vals.concat(bench || []), mn = Math.min(...all), mx = Math.max(...all);
    const X = (i, n) => (i / (n - 1)) * W, Y = (v) => 8 + (1 - (v - mn) / (mx - mn || 1)) * (H - 14);
    const path = (a) => a.map((v, i) => `${i ? "L" : "M"}${X(i, a.length).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
    const d = path(vals);
    el.innerHTML = `<svg class="dv-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="cs${el.dataset.k}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ff7aa5" stop-opacity=".3"/><stop offset="1" stop-color="#ff7aa5" stop-opacity="0"/></linearGradient></defs>
      ${bench ? `<path d="${path(bench)}" fill="none" stroke="rgba(255,255,255,.4)" stroke-width="1.2" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>` : ""}
      <path d="${d} L${W},${H} L0,${H} Z" fill="url(#cs${el.dataset.k})"/><path class="ln" d="${d}" fill="none" stroke="#ffe3ee" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
    const ln = $(".ln", el), L = ln.getTotalLength();
    ln.style.strokeDasharray = L;
    ln.animate([{ strokeDashoffset: L }, { strokeDashoffset: 0 }], { duration: 1500, delay: 900, easing: "cubic-bezier(.65,0,.35,1)", fill: "both" });
  }
  async function dashboard() {
    shell("home", false);
    $("#screen").classList.add("home");
    const brand = $("#header .brand") ? `<span class="brand" aria-hidden="true" style="cursor:default">${$("#header .brand").innerHTML}</span>` : "";   // logo only, not a link
    const card = (i, key, title, desc, art, delay, extra = "") => `
      <a class="page-card ${extra}" href="${key}" data-card style="animation-delay:${delay}ms">
        <div class="pc-head"><span class="tag">[${pad2(i)}]</span><span class="pc-go">${goIcon}</span></div>
        <h2 class="pc-title">${title}</h2><p class="pc-desc">${desc}</p>
        <div class="pc-art">${art}</div></a>`;
    view.innerHTML = `
      <section class="bento">
        <div class="page-card pc-market" style="animation-delay:200ms">
          <div class="pc-head"><span class="tag">[Market data]</span><span style="margin-left:auto">${brand}</span></div>
          <h2 class="pc-title">Strategy Lab</h2>
          <div class="pc-mkts" data-mkts></div>
          <button class="sign-up js-refresh" type="button">Refresh data</button>
        </div>
        ${card(1, "#/new", "New Portfolio", "Choose a market and a strategy, inspect today's scores, then build and test its portfolios.", `<div class="pc-bars">${[0.42, 0.7, 0.55, 0.9, 0.64, 0.82, 1].map((h, i) => `<i style="height:${h * 100}%;animation-delay:${-i * 0.4}s"></i>`).join("")}</div>`, 420)}
        ${card(2, "#/latest", "Latest Results", "Back test and live forward test of your most recent portfolio.", `<div id="pc-latest" class="pc-empty">Loading…</div>`, 520, "pc-tall")}
        ${card(3, "#/portfolios", "My Portfolios", "Every portfolio you've built, with its back-test return.", `<div id="pc-list" class="pc-empty">Loading…</div>`, 620, "pc-wide")}
      </section>`;
    paintStatus();
    const last = $$("[data-card]").pop();
    last && last.addEventListener("animationend", (e) => { if (e.target === last) endMotion(); }, { once: true });
    $("[href='#/latest']").addEventListener("click", (e) => { e.preventDefault(); location.hash = latestId ? `#/p/${latestId}` : "#/new"; });
    $("[href='#/portfolios']").addEventListener("click", (e) => { e.preventDefault(); const r = $(".pc-row"); if (r) r.focus(); else location.hash = "#/new"; });

    const list = (await loadLatest()) || [];
    const lt = $("#pc-latest"), pl = $("#pc-list");
    if (!lt) return;
    if (!list.length) {
      lt.textContent = "No portfolios yet. Create one to see results here.";
      pl.innerHTML = `<span>Nothing here yet.<br>Your portfolios will be listed in this card.</span>`;
      return;
    }
    const p = list[0];
    lt.className = "pc-latest";
    lt.innerHTML = `
      <div class="pl-name">${p.name === `${p.strategy_name} · ${p.market_name}` ? "" : `<span class="tag">[${esc(p.strategy_name)} · ${esc(p.market_name)}]</span>`}<b>${esc(p.name)}</b></div>
      <div><div class="label">${esc(p.primary_label)} · ${p.window.months}-month back test</div><div class="pc-big ${cls(p.total_return)}">${pct(p.total_return, 0)}</div></div>
      <div class="pl-stats">
        <div><span class="label">vs ${esc(p.bench_name)}</span><b class="${cls(p.excess)}">${pct(p.excess, 0)}</b></div>
        <div><span class="label">Sharpe</span><b>${num(p.sharpe)}</b></div>
        <div><span class="label">Window</span><b>${fmtDate(p.window.start)}–${fmtDate(p.window.end)}</b></div>
        <div><span class="label">Created</span><b>${fmtLong(p.created.slice(0, 10))}</b></div>
      </div>
      <div class="pl-chart"><div class="pl-legend"><span><i></i>${esc(p.primary_label)}</span><span><i class="b"></i>${esc(p.bench_name)}</span></div><div class="pc-spark" data-k="L"></div></div>`;
    cardSpark($(".pc-spark", lt), p.spark, p.spark_bench);
    pl.className = "pc-list";
    pl.innerHTML = list.map((q, i) => `
      <div class="pc-row" data-id="${q.id}" style="animation-delay:${800 + i * 60}ms" role="link" tabindex="0">
        <div><div class="nm">${esc(q.name)}</div><div class="dt">${esc(q.strategy_name)} · ${esc(q.market_name)} · ${fmtDate(q.window.start)}–${fmtDate(q.window.end)}</div></div>
        <span data-k="r${i}"></span><span class="rt ${cls(q.total_return)}">${pct(q.total_return, 0)}</span>
        <button class="del" title="Delete portfolio" aria-label="Delete ${esc(q.name)}" data-del="${q.id}">✕</button></div>`).join("");
    $$(".pc-row", pl).forEach((row, i) => {
      const sp = $("[data-k]", row), q = list[i];
      if (sp && q.spark) cardSpark(sp, q.spark, null);
      const go = () => (location.hash = `#/p/${row.dataset.id}`);
      row.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!e.target.closest("[data-del]")) go(); });
      row.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.stopPropagation(); go(); } });
    });
    $$("[data-del]", pl).forEach((b) => b.addEventListener("click", async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!confirm("Delete this portfolio? Its back test and forward-test history will be removed.")) return;
      await api(`/api/portfolios/${b.dataset.del}`, { method: "DELETE" });
      b.closest(".pc-row").animate([{ opacity: 1 }, { opacity: 0, transform: "translateX(12px)" }], { duration: 260, easing: "ease-in", fill: "forwards" }).finished.then(() => dashboard());
    }));
  }
  function endMotion() {
    document.documentElement.classList.remove("motion-pending");
    clearTimeout(window.__motionFallback);
  }

  /* ---------------- new portfolio ---------------- */
  function selectBox(id, options, value) {
    const cur = options.find((o) => o.v === value) || options[0];
    return `<div class="select" id="${id}"><button class="select-btn" type="button" aria-haspopup="listbox"><span class="sv">${esc(cur ? cur.t : "—")}</span><svg class="chev" width="14" height="14" viewBox="0 0 14 14"><path d="M3 5l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      <div class="select-menu" role="listbox">${options.map((o) => `<div class="select-opt ${o.v === value ? "sel" : ""}" role="option" data-v="${esc(o.v)}"><span>${esc(o.t)}${o.sub ? `<small>${esc(o.sub)}</small>` : ""}</span>${o.v === value ? "✓" : ""}</div>`).join("")}</div></div>`;
  }
  function wireSelect(root, onChange) {
    const btn = $(".select-btn", root);
    btn.addEventListener("click", (e) => { e.stopPropagation(); $$(".select.open").forEach((s) => s !== root && s.classList.remove("open")); root.classList.toggle("open"); });
    $$(".select-opt", root).forEach((o) => o.addEventListener("click", () => { root.classList.remove("open"); if (!o.classList.contains("sel")) onChange(o.dataset.v); }));
  }
  document.addEventListener("click", () => $$(".select.open").forEach((s) => s.classList.remove("open")));

  function fixSelection() {
    if (!mkt(sel.market)) sel.market = OPTS.markets[0]?.id;
    const ok = OPTS.strategies.filter((s) => supports(s, sel.market));
    if (!ok.find((s) => s.id === sel.strategy)) sel.strategy = ok[0]?.id || null;
  }

  async function newPortfolio() {
    shell("new");
    fixSelection();
    curMarket = sel.market; paintStatus();
    const M = mkt(sel.market), S = strat(sel.strategy);
    const marketOpts = OPTS.markets.map((m) => ({ v: m.id, t: m.name, sub: m.description }));
    const stratOpts = OPTS.strategies.filter((s) => supports(s, sel.market)).map((s) => ({ v: s.id, t: s.name, sub: s.summary }));
    const pickers = `
      <div class="field"><span class="label">[Market / index]</span>${selectBox("sel-market", marketOpts, sel.market)}</div>
      <div class="field"><span class="label">[Strategy]</span>${stratOpts.length ? selectBox("sel-strat", stratOpts, sel.strategy) : '<div class="foot-note">No strategy supports this market yet.</div>'}</div>`;
    const wirePickers = () => {
      wireSelect($("#sel-market"), (v) => { sel.market = v; newPortfolio(); });
      if ($("#sel-strat")) wireSelect($("#sel-strat"), (v) => { sel.strategy = v; newPortfolio(); });
    };
    if (!S) {
      view.innerHTML = `<div class="np"><aside class="panel np-left reveal">${pickers}</aside><section class="np-right"><div class="panel sec reveal"><div class="h-sub">Pick a market that has a strategy.</div></div></section></div>`;
      wirePickers(); revealAll(); return;
    }
    if (!mstatus(sel.market).ready) { await ensureReady(sel.market); if (!location.hash.startsWith("#/new")) return; }
    view.innerHTML = `<div class="loading-screen"><div><div class="label">[Scoring ${esc(M.name)} · ${esc(S.name)}]</div><div class="loader-line"><i style="width:60%" class="skeleton"></i></div></div></div>`;
    let U;
    try { U = await api(`/api/universe?market=${encodeURIComponent(sel.market)}&strategy=${encodeURIComponent(sel.strategy)}`); }
    catch (e) { view.innerHTML = `<div class="loading-screen">${esc(e.message)}</div>`; return; }
    if (!location.hash.startsWith("#/new")) return;
    if (S.builder !== "factor_ranking") {
      view.innerHTML = `<div class="np"><aside class="panel np-left reveal">${pickers}</aside><section class="np-right"><div class="panel sec reveal"><div class="h-sub">This strategy has no builder page yet.</div></div></section></div>`;
      wirePickers(); revealAll(); return;
    }
    factorBuilder(U, M, S, pickers, wirePickers);
  }

  /* layout for strategies that rank stocks on signals (builder: "factor_ranking") */
  function factorBuilder(U, M, S, pickers, wirePickers) {
    const P = ports({ market: M, strategy: S }), PK = P[S.primary];
    const comps = U.companies, N = comps.length;
    const sig = S.signals;                                    // e.g. [{key:"price"}, {key:"fund"}]
    const sigColor = (i) => PAL[(i + 1) % PAL.length];
    const rankOf = (c, k) => c[`${k}_rank`];
    const primaryRank = (c) => (sig.every((s) => rankOf(c, s.key)) ? sig.reduce((a, s) => a + rankOf(c, s.key), 0) / sig.length : 999);
    let sortKey = S.primary, query = "", selected = U.primary_preview[0] || comps[0].symbol;
    const fmtMeasure = (key, v) => (v == null ? "—" : key === "eps" ? M.currency + v.toFixed(2) : (v * 100).toFixed(2) + "%");
    const sorts = [[S.primary, PK.label], ...sig.map((s) => [s.key, s.short]), ["az", "A–Z"]];

    view.innerHTML = `
      <div class="np">
        <aside class="panel np-left reveal">
          ${pickers}
          <div class="list-head"><span class="label">[Companies · ${N}]</span><div class="sortbar">${sorts.map(([k, t]) => `<button data-sort="${esc(k)}" class="${k === sortKey ? "on" : ""}">${esc(t)}</button>`).join("")}</div></div>
          <input class="search" id="csearch" placeholder="Search company or symbol…" autocomplete="off">
          <div class="clist" id="clist"></div>
        </aside>
        <section class="np-right">
          <div class="np-head reveal"><div><h1 class="h-title" id="np-title">Profit measures</h1><div class="h-sub" id="np-sub"></div></div><span class="chip cyan">Signals as of ${fmtLong(U.asof)}</span></div>
          <div class="mgrid" id="mgrid"></div>
          <div class="panel explain reveal" id="explain"></div>
          <div class="np-actions reveal">
            <input class="name-input" id="pf-name" maxlength="60" placeholder="Portfolio name (optional)">
            <button class="primary-cta wide" id="create-btn" style="margin-top:0;animation:none"><span class="label">Create Portfolio</span><span class="arrow-box">${arrowIcon}</span></button>
          </div>
        </section>
      </div>`;
    wirePickers();
    revealAll();

    function renderList() {
      let rows = comps.filter((c) => (c.symbol + " " + c.name).toLowerCase().includes(query));
      const by = sortKey === "az" ? (a, b) => a.symbol.localeCompare(b.symbol)
        : sortKey === S.primary ? (a, b) => primaryRank(a) - primaryRank(b)
        : (a, b) => (rankOf(a, sortKey) || 999) - (rankOf(b, sortKey) || 999);
      rows = rows.slice().sort(by);
      $("#clist").innerHTML = rows.map((c, i) => `<div class="crow ${c.symbol === selected ? "sel" : ""}" data-s="${esc(c.symbol)}" style="animation-delay:${Math.min(i, 20) * 18}ms">
          <div class="sym">${esc(c.symbol)} ${c.in_primary ? `<span class="twin-star" title="In the ${esc(PK.label)} portfolio today">★</span>` : ""}</div>
          <div class="bars" title="${sig.map((s) => esc(s.label)).join(" / ")} rank">${sig.map((s, k) => `<div class="mbar"><i style="width:${rankOf(c, s.key) ? (1 - (rankOf(c, s.key) - 1) / N) * 100 : 0}%;background:${sigColor(k)}"></i></div>`).join("")}</div>
          <div class="nm">${esc(c.name)}</div></div>`).join("") || '<div class="placeholder-msg">No match</div>';
      $$(".crow").forEach((r) => r.addEventListener("click", () => { selected = r.dataset.s; $$(".crow").forEach((x) => x.classList.toggle("sel", x === r)); renderCompany(); }));
    }
    $$("[data-sort]").forEach((b) => b.addEventListener("click", () => { sortKey = b.dataset.sort; $$("[data-sort]").forEach((x) => x.classList.toggle("on", x === b)); renderList(); }));
    $("#csearch").addEventListener("input", (e) => { query = e.target.value.toLowerCase().trim(); renderList(); });

    function renderCompany() {
      const c = comps.find((x) => x.symbol === selected);
      $("#np-title").innerHTML = `${esc(c.name)} <span style="color:var(--muted);font-weight:500;font-size:16px">${esc(c.symbol)}</span>`;
      $("#np-sub").textContent = `${c.industry} · ${c.n_measures || 0} of ${U.measures.length} profit measures usable · averages over the last ${U.settings.windows.join(", ")} quarters`;
      $("#mgrid").innerHTML = U.measures.map((m, i) => {
        const d = c.details[m.key], s = c.sub[m.key];
        if (!d || s == null) return `<div class="panel mcard na reveal"><div class="mc-top"><div><div class="mc-short">${m.short}</div><div class="mc-name">${m.name}</div></div></div><div class="mc-formula">${m.formula}</div><div class="mc-body" style="align-items:center;color:var(--muted);font-size:12px">Not applicable / no data — skipped</div></div>`;
        const ws = [...U.settings.windows].reverse().map(String).filter((w) => d.avgs[w] != null);
        const vals = ws.map((w) => d.avgs[w]);
        const mx = Math.max(...vals.map(Math.abs)) || 1;
        const trend = d.avgs["1"] != null && d.avgs[ws[0]] != null ? d.avgs["1"] - d.avgs[ws[0]] : null;
        const C = 2 * Math.PI * 22, off = C * (1 - s);
        return `<div class="panel mcard reveal" style="animation-delay:${i * 50}ms">
          <div class="mc-top"><div><div class="mc-short">${m.short}</div><div class="mc-name">${m.name}</div></div>
            <span class="chip ${trend == null ? "" : trend >= 0 ? "green" : "red"}">${trend == null ? "–" : trend >= 0 ? "▲" : "▼"}</span></div>
          <div class="mc-formula">${m.formula}</div>
          <div class="mc-body">
            <svg class="ring-score" viewBox="0 0 54 54"><circle class="track" cx="27" cy="27" r="22"/><circle class="val" cx="27" cy="27" r="22" stroke="${s >= 0.5 ? "#ff4f86" : "#ff9aae"}" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${off}"/><text x="27" y="28">${Math.round(s * 100)}</text></svg>
            <div class="avgbars">${ws.map((w, k) => `<div class="ab" title="Avg of last ${w} qtr: ${fmtMeasure(m.key, d.avgs[w])}"><i class="${d.avgs[w] < 0 ? "neg" : ""}" style="height:${Math.max(4, (Math.abs(d.avgs[w]) / mx) * 100)}%;animation-delay:${k * 70}ms"></i><span>${w}Q</span></div>`).join("")}</div>
          </div>
          <div class="mc-foot"><span>Latest ${fmtMeasure(m.key, d.avgs["1"])}</span><span title="Data source of the latest quarter">${esc(d.source)} · Q ${fmtDate(d.latest_qend)}</span></div></div>`;
      }).join("");
      requestAnimationFrame(() => requestAnimationFrame(() => $$(".ring-score .val").forEach((r) => (r.style.strokeDashoffset = r.dataset.off))));
      revealAll($("#mgrid"));
      renderExplain(c);
    }

    function renderExplain(c) {
      const G = U.settings.groups;
      const groupDots = (g) => `<div class="groupdots">${Array.from({ length: G }, (_, k) => `<i class="${g && k + 1 <= G + 1 - g ? "on" : ""}"></i>`).join("")}</div>`;
      const contrib = U.measures.map((m) => ({ m, v: c.contrib[m.key] })).filter((x) => x.v != null);
      let cum = 0.5; const steps = contrib.map((x) => { const a = cum; cum += x.v; return { ...x, a, b: cum }; });
      const lo = Math.min(0.5, ...steps.map((s) => Math.min(s.a, s.b))) - 0.02, hi = Math.max(0.5, ...steps.map((s) => Math.max(s.a, s.b))) + 0.02;
      const span = Math.max(hi - 0.5, 0.5 - lo);
      const Pp = (v) => 50 + ((v - 0.5) / span) * 48;
      const inP = c.in_primary, PL = esc(PK.label);
      const topPct = Math.round(100 / G);
      const why = inP ? `<b>${esc(c.symbol)}</b> is in the top group on every signal, so the ${PL} portfolio holds it this month.`
        : c.price_group == null ? `Not enough price history for a ${esc(sig[0].label.toLowerCase())} score yet, so it can't enter the ${PL} portfolio.`
        : c.fund_group == null ? `Fewer than ${U.settings.min_measures} usable profit measures, so there is no fundamental score; it can't enter the ${PL} portfolio.`
        : `Needs to be in group 1 (top ${topPct}%) on <i>every</i> signal. Currently ${esc(sig[0].short.toLowerCase())} group ${c.price_group} and ${esc(sig[1].short.toLowerCase())} group ${c.fund_group}.`;
      $("#explain").innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div class="label">[Price trend score]</div><span class="chip ${inP ? "gold" : ""}">${inP ? `★ In ${PL} portfolio` : `Not in ${PL} portfolio`}</span></div>
        <div class="ex-grid">
          <div class="bigscore">
            <div class="bs"><div class="label">${esc(sig[0].label)} · ${U.settings.lookback}-${U.settings.skip} month return</div><div class="v num ${cls(c.price_score)}">${pct(c.price_score)}</div><div class="s">${c.price_rank ? `Rank ${c.price_rank} of ${N} · group ${c.price_group}` : "Insufficient history"}</div>${groupDots(c.price_group)}</div>
            <div class="bs"><div class="label">${esc(sig[1].label)}</div><div class="v num">${c.fund_score == null ? "—" : (c.fund_score * 100).toFixed(1)}</div><div class="s">${c.fund_rank ? `Rank ${c.fund_rank} of ${N} · group ${c.fund_group}` : "Not scored"}</div>${groupDots(c.fund_group)}</div>
          </div>
          <div>
            <div class="wf-row"><div class="wl">Median company</div><div class="wt"><div class="wb" style="left:calc(${Pp(0.5)}% - 1px);width:2px;background:#a89aa3"></div></div><div class="wv">50.0</div></div>
            ${steps.map((s) => `<div class="wf-row"><div class="wl">${s.m.short}</div><div class="wt"><div class="wb" style="left:${Pp(0.5)}%;width:0;background:${s.v >= 0 ? "linear-gradient(90deg,#a3204f,#ff4f86)" : "linear-gradient(90deg,#ff6b7f,#ff9a8a)"}" data-l="${Pp(Math.min(s.a, s.b))}" data-w="${Math.abs(Pp(s.b) - Pp(s.a))}"></div></div><div class="wv ${cls(s.v)}">${s.v >= 0 ? "+" : ""}${(s.v * 100).toFixed(1)}</div></div>`).join("")}
            <div class="wf-row total"><div class="wl">Score</div><div class="wt"><div class="wb" style="left:${Pp(0.5)}%;width:0;background:linear-gradient(90deg,rgba(217,166,255,.4),#d9a6ff)" data-l="${Pp(Math.min(0.5, cum))}" data-w="${Math.abs(Pp(cum) - Pp(0.5))}"></div></div><div class="wv">${c.fund_score == null ? "—" : (c.fund_score * 100).toFixed(1)}</div></div>
            <div class="ex-note">Each measure is scored 0–100 by ranking the company against the other ${N - 1} stocks: its shorter averages against its ${Math.max(...U.settings.windows)}-quarter average (improvement), plus its 4-quarter level (strength). The fundamental score is the average of the measure scores. Because that model is additive, each bar is exactly how much that measure adds to or takes from the score, compared with the median company (50).</div>
          </div>
        </div>
        <div class="verdict ${inP ? "yes" : ""}">${why}</div>`;
      requestAnimationFrame(() => requestAnimationFrame(() => $$("#explain .wb[data-l]").forEach((b, i) => setTimeout(() => { b.style.left = b.dataset.l + "%"; b.style.width = Math.max(0.6, b.dataset.w) + "%"; }, i * 70))));
    }

    renderList(); renderCompany();
    const months = U.settings.test_years * 12, nPorts = S.portfolios.length;
    $("#create-btn").addEventListener("click", () => createPortfolio($("#pf-name").value, [
      `Ranking ${N} stocks across ${months} month-ends…`, `Scoring ${U.measures.length} profit measures point-in-time…`,
      `Splitting into ${U.settings.groups} groups, building ${nPorts} portfolios…`, "Weighting by market value, measuring returns…", "Auditing for look-ahead bias…"]));
  }

  async function createPortfolio(name, msgs) {
    const btn = $("#create-btn"); btn.disabled = true;
    const ov = document.createElement("div"); ov.className = "build";
    ov.innerHTML = `<div class="build-box"><svg viewBox="0 0 340 140"><defs><linearGradient id="bl" x1="0" x2="1"><stop offset="0" stop-color="#ff4f86" stop-opacity=".2"/><stop offset="1" stop-color="#d9a6ff"/></linearGradient></defs><path id="bpath" d="M10 100 L60 98 C80 96 85 70 100 72 C115 74 115 110 135 108 C155 106 160 40 175 42 C190 44 195 120 210 118 C225 116 235 60 255 30 L262 90 C268 110 280 96 330 94" fill="none" stroke="url(#bl)" stroke-width="4" stroke-linecap="round"/><circle id="bdot" r="6" fill="#fff" style="filter:drop-shadow(0 0 8px #d9a6ff)"/></svg><div class="bt">Creating your portfolio</div><div class="bsub" id="bsub">${esc(msgs[0])}</div></div>`;
    document.body.appendChild(ov);
    const p = $("#bpath", ov), dot = $("#bdot", ov), L = p.getTotalLength();
    p.style.strokeDasharray = L;
    let run = true;
    (function loop(t0) { const go = (now) => { if (!run) return; const t = ((now - t0) % 2200) / 2200; const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; p.style.strokeDashoffset = L * (1 - e); const pt = p.getPointAtLength(L * e); dot.setAttribute("cx", pt.x); dot.setAttribute("cy", pt.y); requestAnimationFrame(go); }; requestAnimationFrame(go); })(performance.now());
    let k = 0; const mi = setInterval(() => { const b = $("#bsub", ov); if (b) b.textContent = msgs[++k % msgs.length]; }, 900);
    try {
      const res = await api("/api/portfolios", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, market: sel.market, strategy: sel.strategy }) });
      await new Promise((r) => setTimeout(r, 600));
      location.hash = `#/p/${res.id}`;
    } catch (e) { toast("Could not create: " + e.message); btn.disabled = false; }
    finally { run = false; clearInterval(mi); ov.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 350 }).finished.then(() => ov.remove()); }
  }

  /* ---------------- portfolio page ---------------- */
  async function portfolioPage(id) {
    shell(id === latestId ? "latest" : null);
    view.innerHTML = `<div class="loading-screen"><div><div class="label">[Loading portfolio]</div><div class="loader-line"><i style="width:70%" class="skeleton"></i></div></div></div>`;
    let pf;
    for (;;) {
      try { pf = await api(`/api/portfolios/${id}`); break; }
      catch (e) {
        if (e.status === 503 && e.body?.status?.market) { await ensureReady(e.body.status.market); if (!location.hash.includes(id)) return; continue; }
        view.innerHTML = `<div class="loading-screen"><div>${esc(e.message)}<br><br><a class="btn" href="#/">← Dashboard</a></div></div>`; return;
      }
    }
    curMarket = pf.market; paintStatus();
    const live = pf.forward.status === "live";
    view.innerHTML = `
      <div class="pf-head reveal">
        <div><h1 class="h-title">${esc(pf.name)}</h1>
          <div class="h-sub" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="chip cyan">${esc(pf.meta.market.name)}</span><span class="chip gold">${esc(pf.meta.strategy.name)}</span><span>Created ${fmtLong(pf.created.slice(0, 10))}</span></div></div>
        <div class="tabs" id="tabs"><div class="tab-ind"></div><button class="tab on" data-t="bt">Back test <span class="chip">static</span></button><button class="tab" data-t="fw">${live ? '<span class="live-dot"></span>' : ""}Forward test <span class="chip">monthly</span></button></div>
      </div>
      <div id="tabview"></div>`;
    revealAll();
    const ind = $(".tab-ind");
    const place = (b) => { ind.style.left = b.offsetLeft + "px"; ind.style.width = b.offsetWidth + "px"; };
    const show = (t) => {
      $$(".tab").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); place($(`.tab[data-t="${t}"]`));
      const tv = $("#tabview"); tv.className = ""; void tv.offsetWidth; tv.className = "tabview";
      if (t === "bt") renderResults(tv, pf.backtest, pf.meta, { mode: "bt" });
      else if (pf.forward.status === "waiting") renderWaiting(tv, pf.forward, pf.meta);
      else renderResults(tv, pf.forward, pf.meta, { mode: "fw" });
    };
    $$(".tab").forEach((b) => b.addEventListener("click", () => show(b.dataset.t)));
    requestAnimationFrame(() => show("bt"));
  }

  function renderWaiting(root, f, meta) {
    const days = Math.max(0, Math.ceil((new Date(f.next_rebalance + "T23:59:59") - new Date()) / 86400000));
    root.innerHTML = `
      <div class="panel waiting reveal"><div class="label">[Forward test started ${fmtLong(f.start)}]</div><div class="big num" id="cd">${days}</div><div class="h-sub">day${days === 1 ? "" : "s"} until the first month-end measurement (${fmtLong(f.next_rebalance)}). The picks below are frozen and will be re-ranked at every month end.</div></div>
      <div class="panel sec reveal" style="margin-top:24px"><div class="sec-h"><h3>Opening holdings</h3><span class="chip">weighted by market value</span></div><div id="hold"></div></div>`;
    revealAll(root);
    renderHoldGrid($("#hold"), f.holdings[0], null, meta);
  }

  function renderResults(root, R, meta, { mode }) {
    const P = ports(meta), S = meta.strategy, Mk = meta.market;
    const pk = S.primary, PK = P[pk], B = P.bench;
    const pkeys = S.portfolios.map((p) => p.key), keys = [...pkeys, "bench"];
    const M = R.metrics, mt = M[pk] || {};
    const partial = R.monthly.some((m) => m.partial);
    const win = mode === "bt" ? `${fmtLong(R.window.start)} → ${fmtLong(R.window.end)} · ${R.window.months} monthly rebalances` : `Live since ${fmtLong(R.start)} · updated ${fmtLong(R.asof)}${partial ? " · latest month in progress" : ""}`;
    root.innerHTML = `
      <div class="panel win-line reveal">${win}</div>
      <div class="kpis">
        <div class="panel kpi hero reveal"><div class="kk"><span class="sw" style="background:${PK.color}"></span><span class="label">${esc(PK.label)} total return</span></div><div class="kv num ${cls(mt.total_return)}" data-c="${mt.total_return ?? ""}" data-f="pct">—</div><div class="ks">Avg ${pct(mt.avg_monthly, 2)} / month${mt.cagr != null ? ` · ${pct(mt.cagr)} a year` : ""}</div></div>
        <div class="panel kpi reveal"><div class="kk"><span class="label">vs ${esc(B.label)}</span></div><div class="kv num ${cls(mt.excess_total)}" data-c="${mt.excess_total ?? ""}" data-f="pct">—</div><div class="ks">Beat the benchmark in ${mt.hit_rate != null ? Math.round(mt.hit_rate * 100) : "—"}% of months</div></div>
        <div class="panel kpi reveal"><div class="kk"><span class="label">Sharpe ratio</span></div><div class="kv num" data-c="${mt.sharpe ?? ""}" data-f="n">—</div><div class="ks">${[...pkeys.filter((k) => k !== pk), "bench"].map((k) => `${esc(P[k].short || P[k].label)} ${num(M[k]?.sharpe)}`).join(" · ")}</div></div>
        <div class="panel kpi reveal"><div class="kk"><span class="label">Max drawdown</span></div><div class="kv num neg" data-c="${mt.max_drawdown ?? ""}" data-f="pct">—</div><div class="ks">Worst month ${pct(mt.worst_month)}</div></div>
      </div>
      <div class="panel chart-panel reveal">
        <div class="chart-head"><div><h3>Growth of ${esc(Mk.currency)}1 vs the ${esc(B.label)}</h3><div class="foot-note" style="margin-top:4px">${partial ? "Last point is the current, unfinished month." : "Month-end values, rebalanced monthly, no trading costs."}</div></div><div class="legend" id="legend"></div></div>
        <div class="chart" id="growth"></div>
      </div>
      <div class="two">
        <div class="panel sec reveal"><div class="sec-h"><h3>Performance summary</h3><span class="chip">${mt.months || 0} full months</span></div><div id="mtable"></div></div>
        <div class="panel sec reveal"><div class="sec-h"><h3>Monthly returns</h3><span class="legend"><button><i style="background:${PK.color}"></i>${esc(PK.label)}</button><button><i style="background:${B.color}"></i>${esc(B.label)}</button></span></div><div class="bars-chart" id="mbars"></div></div>
      </div>
      <div class="panel sec reveal" style="margin-bottom:24px"><div class="sec-h"><h3>Holdings each month</h3>${S.fallback_note ? `<span class="foot-note" style="margin:0"><span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--accent2)"></span> = ${esc(S.fallback_note)}</span>` : ""}</div><div class="timeline" id="tl"></div><div id="hold"></div></div>`;
    revealAll(root);
    setTimeout(() => $$("[data-c]", root).forEach((e) => { const v = parseFloat(e.dataset.c); if (isNaN(v)) return; countUp(e, v, e.dataset.f === "pct" ? (x) => pct(x) : (x) => x.toFixed(2)); }), 250);

    const cur = Mk.currency;
    const ch = Charts.line($("#growth"), {
      dates: R.series.dates,
      series: keys.map((k) => ({ key: k, label: P[k].label, color: P[k].color, values: R.series[k], width: k === pk ? 3 : 1.8, area: k === pk, glow: k === pk, dash: "" })),
      baseline: 1, yFormat: (v) => cur + v.toFixed(2), tipFormat: (v) => `${cur}${v.toFixed(3)} <span class="${cls(v - 1)}" style="font-weight:400">(${pct(v - 1)})</span>`,
    });
    $("#legend").innerHTML = keys.map((k) => `<button data-k="${k}"><i style="background:${P[k].color}"></i>${esc(P[k].label)}</button>`).join("");
    $$("#legend button").forEach((b) => b.addEventListener("click", () => b.classList.toggle("off", !ch.toggle(b.dataset.k))));

    const BS = esc(B.short || B.label);
    const rows = [
      ["Total return", "total_return", "pct", 1], ["Average monthly return", "avg_monthly", "pct2", 1], ["Annualised (CAGR)", "cagr", "pct", 1],
      [`Beat / lost to ${BS} (total)`, "excess_total", "pct", 1], [`Avg monthly vs ${BS}`, "excess_avg_monthly", "pct2", 1],
      ["Max drawdown", "max_drawdown", "pct", 1], ["Worst month", "worst_month", "pct", 1], ["Sharpe ratio", "sharpe", "n", 1],
      ["Volatility (annual)", "volatility", "pct", -1], [`% months beating ${BS}`, "hit_rate", "hit", 1],
    ];
    const f = (t, v) => (v == null ? "—" : t === "pct" ? pct(v) : t === "pct2" ? pct(v, 2) : t === "hit" ? Math.round(v * 100) + "%" : v.toFixed(2));
    $("#mtable").innerHTML = `<table class="mtable"><thead><tr><th></th>${keys.map((k) => `<th style="color:${P[k].color}">${esc(P[k].label)}</th>`).join("")}</tr></thead><tbody>${rows.map(([lab, key, t, dir]) => {
      const cand = pkeys.map((k) => M[k]?.[key]).filter((v) => v != null);
      const best = cand.length ? (dir > 0 ? Math.max(...cand) : Math.min(...cand)) : null;
      return `<tr><td>${lab}</td>${keys.map((k) => { const v = M[k]?.[key]; const isB = k === "bench" && (key.startsWith("excess") || key === "hit_rate"); return `<td class="num ${k !== "bench" && v === best && cand.length > 1 ? "best" : ""}">${isB ? "—" : f(t, v)}</td>`; }).join("")}</tr>`;
    }).join("")}</tbody></table><div class="foot-note">Gold = best of the ${pkeys.length} portfolios. Sharpe uses a ${(Mk.risk_free * 100).toFixed(1)}% annual risk-free rate.${partial ? " Summary excludes the unfinished month." : ""}</div>`;

    Charts.bars($("#mbars"), { labels: R.monthly.map((m) => m.end), a: R.monthly.map((m) => m[pk]), b: R.monthly.map((m) => m.bench), colorA: PK.color, colorB: B.color, nameA: PK.label, nameB: B.label });

    const H = R.holdings;
    const mx = Math.max(...R.monthly.map((m) => Math.abs(m[pk]))) || 0.1;
    $("#tl").innerHTML = H.map((h, i) => { const r = R.monthly[i]?.[pk]; return `<button class="tl-m" data-i="${i}" title="Rebalance ${fmtLong(h.date)}">${h.fallback ? '<span class="fb"></span>' : ""}<span class="tlb" style="height:${r == null ? 2 : Math.max(2, (Math.abs(r) / mx) * 26)}px;background:${r == null ? "#5b6779" : r >= 0 ? "var(--pos)" : "var(--neg)"}"></span>${fmtDate(h.date)}</button>`; }).join("");
    const pick = (i) => { $$(".tl-m").forEach((b) => b.classList.toggle("on", +b.dataset.i === i)); renderHoldGrid($("#hold"), H[i], R.monthly[i], meta); };
    $$(".tl-m").forEach((b) => b.addEventListener("click", () => pick(+b.dataset.i)));
    pick(H.length - 1);
    const tl = $("#tl"); tl.scrollLeft = tl.scrollWidth;

    mountChecks(R.checks);
  }

  function renderHoldGrid(root, h, m, meta) {
    const P = ports(meta), S = meta.strategy;
    const span = h.end ? `${fmtLong(h.date)} → ${fmtLong(h.end)}` : `from ${fmtLong(h.date)}`;
    root.innerHTML = `<div class="foot-note" style="margin:0 0 12px">Held ${span}${h.fallback && S.fallback_note ? ` · <span style="color:var(--accent2)">${esc(S.fallback_note)}</span>` : ""}</div><div class="hold-grid">${S.portfolios.map(({ key: k }) => {
      const list = h[k] || [];
      const mxw = Math.max(...list.map((x) => x.weight), 0.01);
      return `<div class="hcol"><h4><span style="color:${P[k].color}">${esc(P[k].long)}</span>${m ? `<span class="num ${cls(m[k])}">${pct(m[k])}</span>` : `<span class="chip">${list.length}</span>`}</h4>
        ${list.map((x, i) => `<div class="hrow" style="animation-delay:${i * 35}ms"><div><div class="hs">${esc(x.symbol)}</div><div class="hn">${esc(x.name)}</div></div><div><div class="num" style="text-align:right">${(x.weight * 100).toFixed(1)}%</div><div class="wbar"><i style="width:${(x.weight / mxw) * 100}%;background:${P[k].color}"></i></div></div><div class="num ${cls(x.ret)}" style="text-align:right">${x.ret == null ? "—" : pct(x.ret)}</div></div>`).join("") || '<div class="foot-note">No holdings</div>'}</div>`;
    }).join("")}</div>`;
  }

  // Quick checks: a small corner button on the portfolio page that opens the checks in a pop-up
  function unmountChecks() { $("#checks-fab")?.remove(); $("#checks-modal")?.remove(); }
  function mountChecks(C) {
    unmountChecks();
    if (!C) return;
    const ok = C.no_lookahead.passed;
    const fab = document.createElement("button");
    fab.id = "checks-fab"; fab.className = `checks-fab ${ok ? "" : "fail"}`;
    fab.setAttribute("aria-haspopup", "dialog");
    fab.innerHTML = `<i></i>Quick checks`;
    const md = document.createElement("div");
    md.id = "checks-modal"; md.className = "checks-modal"; md.hidden = true;
    md.innerHTML = `<div class="cm-card" role="dialog" aria-modal="true" aria-label="Quick checks"><button class="cm-close" aria-label="Close">×</button><div class="cm-body"></div></div>`;
    renderChecks($(".cm-body", md), C);
    const open = () => { md.hidden = false; requestAnimationFrame(() => md.classList.add("open")); $(".cm-close", md).focus(); };
    const close = () => { md.classList.remove("open"); setTimeout(() => { md.hidden = true; }, 220); fab.focus(); };
    fab.addEventListener("click", open);
    $(".cm-close", md).addEventListener("click", close);
    md.addEventListener("click", (e) => { if (e.target === md) close(); });
    md.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    document.body.append(fab, md);
  }

  function renderChecks(root, C) {
    const L = C.no_lookahead;
    root.innerHTML = `
      <div class="sec-h"><h3>Quick checks</h3><span class="chip ${L.passed ? "green" : "red"}">${L.passed ? "All checks passed" : "Check failed"}</span></div>
      <div class="checks">
        <div>
          <div class="check-badge ${L.passed ? "" : "fail"}"><div class="ic"><svg width="22" height="22" viewBox="0 0 22 22"><path d="M4 11.5l4.5 4.5L18 6" fill="none" stroke="${L.passed ? "#45e0a0" : "#ff6b7f"}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></div><div><b>No future data used</b><div class="foot-note" style="margin-top:4px">${esc(L.summary)}</div></div></div>
          <ul class="rules">${L.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
          <details class="acc"><summary>Per-rebalance audit (${L.audit.length} rows)</summary><div class="audit-scroll"><table class="audit-table"><thead><tr><th>Rebalance</th><th>Price window</th><th>Latest result used</th><th>Held to</th><th></th></tr></thead><tbody>${L.audit.map((a) => `<tr><td>${a.rebalance}</td><td>${a.price_window}</td><td>${a.latest_result_used || "—"}</td><td>${a.holding_to}</td><td style="color:${a.ok ? "var(--pos)" : "var(--neg)"}">${a.ok ? "✓" : "✗"}</td></tr>`).join("")}</tbody></table></div></details>
          <details class="acc"><summary>Caveats</summary><ul class="caveats">${C.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></details>
        </div>
        <div>
          <div class="label" style="margin-bottom:8px">[Stocks with missing data · ${C.missing.length}]</div>
          <div style="max-height:430px;overflow:auto;padding-right:6px">${C.missing.map((s) => `<details class="acc"><summary><span><b>${esc(s.symbol)}</b> <span style="color:var(--muted)">${esc(s.name)}</span></span><span class="chip" style="margin-left:auto;margin-right:10px">${s.issues.length}</span></summary><div class="acc-body">${s.issues.map((i) => `<div style="margin-bottom:6px"><b>${esc(i.what)}</b><br>${esc(i.handling)}</div>`).join("")}</div></details>`).join("") || '<div class="foot-note">No missing data.</div>'}</div>
        </div>
      </div>`;
  }

  /* ---------------- router ---------------- */
  function route() {
    unmountChecks();
    const h = location.hash || "#/";
    window.scrollTo({ top: 0 });
    const m = h.match(/^#\/p\/([0-9a-f]{10})/);
    if (m) return portfolioPage(m[1]);
    if (h.startsWith("#/new")) return newPortfolio();
    return dashboard();
  }

  addEventListener("hashchange", route);
  const boot = (async () => {
    try { OPTS = await api("/api/options"); } catch (e) { toast("Server offline"); }
    curMarket = OPTS.markets[0]?.id || null;
    fixSelection();
    pollStatus();
    loadLatest();
  })();
  const start = async () => {
    $("#screen").classList.add("entering");
    if (window.LiquidGlass && !start.glass) { start.glass = true; LiquidGlass.init(); }
    await boot;
    route();
    clearTimeout(window.__motionFallback);
    window.__motionFallback = setTimeout(endMotion, 3500);
    if (!location.hash.match(/^#?\/?$/) && location.hash !== "#/") setTimeout(endMotion, 1200);
  };
  start();
})();
