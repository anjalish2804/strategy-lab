/* Background + liquid glass, drawn on one WebGL canvas behind the page.
 *
 *  Pass 1 — particle field: ~90k points on a noisy, slowly turning shell (dark burgundy, additive).
 *           The cursor gently pushes nearby points aside; kept subtle so it does not distract.
 *  Pass 2 — composite: shows the field, and inside every glass element refracts and blurs it.
 *
 * The glass model (edge / rim refraction, corner boost, ripple, Gaussian blur, tint, shape mask) is ported from
 * liquid-glass-js by Armagan Amcalar — https://github.com/dashersw/liquid-glass-js (MIT License,
 * Copyright (c) 2025 Armagan Amcalar). It is adapted here: one shared canvas instead of a canvas per element
 * (browsers cap WebGL contexts at about 16), and it refracts the live particle field instead of a still
 * html2canvas snapshot. Glass regions are read from the DOM every frame (any element matching SELECTOR).
 * If WebGL is unavailable, the CSS gradient background and the CSS glass stay in place.
 */
(function () {
  const MAX = 32;
  const SELECTOR = ".panel, .page-card, .tabs, .menu-toggle, .header-bg, .pf-head, .np-head, .np-actions, .loading-screen > div"; // overlays (open menu) keep CSS glass: the canvas draws behind the DOM
  const GLASS = { edgeIntensity: 0.01, rimIntensity: 0.05, edgeDistance: 0.15, rimDistance: 0.8, cornerBoost: 0.02, rippleEffect: 0.1, blurRadius: 5.0 };
  const THEME = { tint: 0.62, dimHome: 1.0, dimInner: 0.72 };
  const N_POINTS = 150000;

  /* ---------- pass 1: particles ---------- */
  const PVS = `
  precision highp float;
  attribute vec4 a_seed;               // xyz: direction, w: random 0..1
  uniform vec2 u_res;                  // CSS px
  uniform float u_time, u_force, u_scale;
  uniform vec2 u_mouse, u_center;
  uniform float u_radius;
  varying float v_b, v_hot;

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }

  void main() {
    vec3 d = normalize(a_seed.xyz);
    float t = u_time;
    float ry = t * 0.010, c = cos(ry), s = sin(ry);
    d = vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
    float c2 = cos(0.38), s2 = sin(0.38);
    d = vec3(d.x, c2 * d.y - s2 * d.z, s2 * d.y + c2 * d.z);

    float n = fbm(d * 2.3 + vec3(0.0, 0.0, t * 0.012));         // large blotches / the dark bite
    float n2 = fbm(d * 7.0 - vec3(t * 0.007, 0.0, t * 0.010));      // fine filaments
    float shell = 0.86 + 0.26 * (n - 0.5) + 0.07 * pow(a_seed.w, 4.0);
    vec3 pos = d * shell;
    pos += 0.010 * n2 * vec3(sin(t * 0.10 + d.y * 6.0 + n * 9.0), cos(t * 0.08 + d.z * 5.0), sin(t * 0.06 + d.x * 7.0));

    float depth = pos.z + 2.7;                                    // pos.z < 0 is towards the viewer
    vec2 sp = pos.xy * (2.7 / depth);
    vec2 px = u_center + vec2(sp.x, -sp.y) * u_radius;

    // cursor: a gentle push (calmed down so it does not distract)
    vec2 dm = px - u_mouse; float L = length(dm); float R = 475.0 + 90.0 * u_force;   // wider reach so the fainter spotlight still looks as big as before
    float q = L / R; float f = exp(-1.1 * q * q) * (1.0 - smoothstep(0.55, 1.0, q));   // wide, feathered falloff that melts into the field
    vec2 dir = dm / (L + 0.001);
    px += dir * f * (4.0 + 12.0 * u_force) + vec2(-dir.y, dir.x) * f * u_force * 14.0;

    float closeness = -pos.z / shell;                              // 1 = facing the viewer
    float front = smoothstep(-0.15, 0.95, closeness);
    float density = smoothstep(0.30, 0.60, n) * (0.5 + 0.5 * smoothstep(0.25, 0.65, n2));
    float b = density * (1.0 - 0.8 * front) * (0.6 + 0.6 * a_seed.w);
    v_hot = f * (0.06 + 0.12 * u_force);
    v_b = b * (1.0 + v_hot * 0.6);                                 // lift existing dots a little; never light up empty space
    if (v_b < 0.015) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); gl_PointSize = 0.0; return; }
    gl_Position = vec4(px / u_res * 2.0 - 1.0, 0.0, 1.0);
    gl_Position.y = -gl_Position.y;
    gl_PointSize = (0.85 + 1.5 * a_seed.w * a_seed.w + f * 0.15) * u_scale;
  }`;
  const PFS = `
  precision mediump float;
  varying float v_b, v_hot;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = 1.0 - smoothstep(0.18, 0.5, length(c));
    vec3 deep = vec3(0.30, 0.03, 0.12), rose = vec3(0.80, 0.32, 0.50), pale = vec3(0.92, 0.72, 0.82);
    vec3 col = mix(deep, rose, smoothstep(0.05, 0.55, v_b));
    col = mix(col, pale, smoothstep(0.55, 1.0, v_b));
    gl_FragColor = vec4(col * min(1.0, v_b * 1.5) * a * 0.45 * (1.0 + v_hot * 4.0), 1.0);   // spotlight lift applied after the brightness cap so it actually shows   // 0.45 = dot opacity (kept low so the background stays quiet)
  }`;

  /* ---------- pass 2: composite + glass ---------- */
  const CVS = `attribute vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }`;
  const CFS = `
  precision highp float;
  #define MAX ${MAX}
  uniform sampler2D u_scene;
  uniform vec2 u_res;          // canvas px
  uniform float u_scale;       // canvas px per CSS px
  uniform float u_dim;
  uniform vec2 u_mouse;        // canvas px, top-left origin
  uniform int u_count;
  uniform vec4 u_rect[MAX];    // x, y, w, h (canvas px, top-left origin)
  uniform vec4 u_prop[MAX];    // radius, alpha, clipTop, clipBottom
  uniform float u_edgeI, u_rimI, u_edgeD, u_rimD, u_corner, u_ripple, u_blur, u_tint;

  vec3 bg(vec2 p) {
    vec2 uv = clamp(vec2(p.x / u_res.x, 1.0 - p.y / u_res.y), 0.0, 1.0);
    return texture2D(u_scene, uv).rgb;
  }
  void main() {
    vec2 p = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
    vec2 q0 = p / u_res - vec2(0.6, 0.5);
    vec3 base = vec3(0.022, 0.005, 0.014) + vec3(0.05, 0.008, 0.03) * (1.0 - smoothstep(0.0, 0.8, length(q0)));
    vec3 col = (base + bg(p)) * u_dim;
    for (int i = 0; i < MAX; i++) {
      if (i >= u_count) break;
      vec4 r = u_rect[i]; vec4 pr = u_prop[i];
      vec2 local = p - r.xy;
      if (local.x < -2.0 || local.y < -2.0 || local.x > r.z + 2.0 || local.y > r.w + 2.0) continue;
      if (p.y < pr.z || p.y > pr.w) continue;
      vec2 size = r.zw;
      float rad = min(pr.x, min(size.x, size.y) * 0.5);
      vec2 c = size * 0.5;
      vec2 q = abs(local - c) - (c - rad);
      float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;   // library: roundedRectDistance
      float mask = (1.0 - smoothstep(-1.0, 1.0, sd)) * pr.y;
      if (mask < 0.002) continue;

      vec2 coord = local / size;
      vec2 n = normalize(coord - 0.5 + vec2(1e-5));
      float d = max(-sd, 0.0) / u_scale;
      float minDim = min(size.x, size.y) / u_scale;
      float edgeI = exp(-d * u_edgeD), rimI = exp(-d * u_rimD);
      float total = edgeI * u_edgeI + rimI * u_rimI;
      float cornerN = max(min(coord.x, 1.0 - coord.x), min(coord.y, 1.0 - coord.y)) * minDim;
      total += exp(-cornerN * 0.3) * u_corner;
      vec2 perp = vec2(-n.y, n.x);
      vec2 refr = n * total + perp * (sin((d / minDim) * 25.0) * u_ripple * rimI);
      vec2 sp = p + refr * u_res;

      vec3 acc = vec3(0.0); float wsum = 0.0;
      float stepPx = u_blur * u_scale;
      for (int x = -3; x <= 3; x++) {
        for (int y = -3; y <= 3; y++) {
          float dd = length(vec2(float(x), float(y)));
          if (dd > 3.2) continue;
          float w = exp(-(dd * dd) / 4.5);
          acc += bg(sp + vec2(float(x), float(y)) * stepPx) * w; wsum += w;
        }
      }
      vec3 g = (base + acc / wsum * 1.6) * u_dim;
      vec3 tint = mix(vec3(0.11, 0.02, 0.06), vec3(0.04, 0.008, 0.04), coord.y);
      g = mix(g, tint, u_tint);
      float light = max(dot(n, normalize(vec2(-0.55, -0.85))), 0.0);
      g += vec3(1.0, 0.82, 0.9) * rimI * (0.16 + 0.36 * light);
      // cursor glow on the glass under the pointer
      float md = length(p - u_mouse) / u_scale;
      g += vec3(0.85, 0.35, 0.55) * 0.04 * exp(-md * md / 70000.0);
      col = mix(col, g, mask);
    }
    gl_FragColor = vec4(col, 1.0);
  }`;

  function compile(gl, type, src) {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  function program(gl, vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }
  function uniforms(gl, p, names) { const U = {}; names.forEach((k) => (U[k] = gl.getUniformLocation(p, k))); return U; }

  const radiusCache = new WeakMap();
  function radiusOf(el, w, h) {
    let r = radiusCache.get(el);
    if (r == null) {
      const v = getComputedStyle(el).borderTopLeftRadius;
      r = v.endsWith("%") ? (parseFloat(v) / 100) * Math.min(w, h) : parseFloat(v) || 0;
      radiusCache.set(el, r);
    }
    return r;
  }
  function chainOpacity(el) {
    let o = 1;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.visibility === "hidden" || cs.display === "none") return 0;
      o *= parseFloat(cs.opacity);
      if (o < 0.01) return 0;
    }
    return o;
  }
  function clipOf(el) { // nearest scrolling area, so glass never spills past it
    const sc = el.closest("#view.page");
    if (!sc) return [0, innerHeight];
    const r = sc.getBoundingClientRect();
    return [r.top, r.bottom];
  }

  function start(screen) {
    const canvas = document.createElement("canvas");
    canvas.className = "lg-canvas";
    canvas.setAttribute("aria-hidden", "true");
    screen.insertBefore(canvas, screen.firstChild);
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, premultipliedAlpha: false });
    if (!gl) { canvas.remove(); return false; }
    let PP, CP;
    try { PP = program(gl, PVS, PFS); CP = program(gl, CVS, CFS); }
    catch (e) { console.warn("Background disabled:", e); canvas.remove(); return false; }

    // particle seeds: uniform directions on a sphere
    const seeds = new Float32Array(N_POINTS * 4);
    for (let i = 0; i < N_POINTS; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      seeds.set([r * Math.cos(th), r * Math.sin(th), u, Math.random()], i * 4);
    }
    const seedBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf); gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const aSeed = gl.getAttribLocation(PP, "a_seed"), aPos = gl.getAttribLocation(CP, "a_pos");
    const PU = uniforms(gl, PP, ["u_res", "u_time", "u_force", "u_scale", "u_mouse", "u_center", "u_radius"]);
    const CU = uniforms(gl, CP, ["u_scene", "u_res", "u_scale", "u_dim", "u_mouse", "u_count", "u_rect", "u_prop", "u_edgeI", "u_rimI", "u_edgeD", "u_rimD", "u_corner", "u_ripple", "u_blur", "u_tint"]);
    gl.useProgram(CP);
    gl.uniform1f(CU.u_edgeI, GLASS.edgeIntensity); gl.uniform1f(CU.u_rimI, GLASS.rimIntensity);
    gl.uniform1f(CU.u_edgeD, GLASS.edgeDistance); gl.uniform1f(CU.u_rimD, GLASS.rimDistance);
    gl.uniform1f(CU.u_corner, GLASS.cornerBoost); gl.uniform1f(CU.u_ripple, GLASS.rippleEffect);
    gl.uniform1f(CU.u_blur, GLASS.blurRadius); gl.uniform1f(CU.u_tint, THEME.tint); gl.uniform1i(CU.u_scene, 0);

    // offscreen target for the particle field
    const tex = gl.createTexture(), fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    let scale = 1, dim = THEME.dimHome;
    const rects = new Float32Array(MAX * 4), props = new Float32Array(MAX * 4);
    function resize() {
      scale = Math.min(devicePixelRatio || 1, 1.75);
      canvas.width = Math.round(innerWidth * scale); canvas.height = Math.round(innerHeight * scale);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      document.querySelectorAll(SELECTOR).forEach((el) => radiusCache.delete(el));
    }
    addEventListener("resize", resize);
    resize();

    // pointer: eased position, and a "force" that rises with speed and decays
    const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999, force: 0, lx: 0, ly: 0, lt: 0 };
    addEventListener("pointermove", (e) => {
      const now = performance.now(), dt = Math.max(8, now - mouse.lt);
      const speed = Math.hypot(e.clientX - mouse.lx, e.clientY - mouse.ly) / dt; // px per ms
      if (mouse.lt) mouse.force = Math.min(0.6, Math.max(mouse.force, speed / 4));
      if (mouse.tx < -9000) { mouse.x = e.clientX; mouse.y = e.clientY; }
      mouse.tx = e.clientX; mouse.ty = e.clientY; mouse.lx = e.clientX; mouse.ly = e.clientY; mouse.lt = now;
    }, { passive: true });
    document.addEventListener("pointerleave", () => { mouse.tx = mouse.ty = -9999; mouse.x = mouse.y = -9999; });

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let t = 7.0, last = performance.now();

    function collect() {
      const all = [...document.querySelectorAll(SELECTOR)];
      const els = all.filter((e) => !e.closest(".header")).concat(all.filter((e) => e.closest(".header")));
      let n = 0;
      const vh = innerHeight, vw = innerWidth;
      for (const el of els) {
        if (n >= MAX) break;
        const b = el.getBoundingClientRect();
        if (b.width < 4 || b.height < 4 || b.bottom < 0 || b.top > vh || b.right < 0 || b.left > vw) continue;
        const a = chainOpacity(el);
        if (a <= 0) continue;
        const [ct, cb] = clipOf(el);
        rects.set([b.left * scale, b.top * scale, b.width * scale, b.height * scale], n * 4);
        props.set([radiusOf(el, b.width, b.height) * scale, a, ct * scale, cb * scale], n * 4);
        n++;
      }
      return n;
    }

    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      if (!still) t += dt;
      if (mouse.tx > -9000) { mouse.x += (mouse.tx - mouse.x) * 0.07; mouse.y += (mouse.ty - mouse.y) * 0.07; }
      mouse.force *= 0.93;
      const W = innerWidth, H = innerHeight;

      // pass 1: particles → texture
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(PP);
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
      gl.enableVertexAttribArray(aSeed); gl.vertexAttribPointer(aSeed, 4, gl.FLOAT, false, 0, 0);
      gl.uniform2f(PU.u_res, W, H); gl.uniform1f(PU.u_time, t); gl.uniform1f(PU.u_force, mouse.force);
      gl.uniform1f(PU.u_scale, scale); gl.uniform2f(PU.u_mouse, mouse.x, mouse.y);
      const wide = W > 900;
      gl.uniform2f(PU.u_center, W * (wide ? 0.6 : 0.5), H * 0.5);
      gl.uniform1f(PU.u_radius, 0.5 * Math.max(W * (wide ? 0.72 : 1.1), H * 0.95));
      gl.drawArrays(gl.POINTS, 0, N_POINTS);
      gl.disableVertexAttribArray(aSeed);
      gl.disable(gl.BLEND);

      // pass 2: composite + glass → screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(CP);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      const target = screen.classList.contains("inner") ? THEME.dimInner : THEME.dimHome;
      dim += (target - dim) * 0.08;
      const n = collect();
      gl.uniform2f(CU.u_res, canvas.width, canvas.height); gl.uniform1f(CU.u_scale, scale);
      gl.uniform1f(CU.u_dim, dim); gl.uniform2f(CU.u_mouse, mouse.x * scale, mouse.y * scale);
      gl.uniform1i(CU.u_count, n); gl.uniform4fv(CU.u_rect, rects); gl.uniform4fv(CU.u_prop, props);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(aPos);
      requestAnimationFrame(frame);
    }
    document.documentElement.classList.add("lg-on");
    requestAnimationFrame(frame);
    window.LiquidGlass.refreshShapes = () => document.querySelectorAll(SELECTOR).forEach((el) => radiusCache.delete(el));
    return true;
  }

  window.LiquidGlass = {
    init() {
      const screen = document.querySelector("#screen");
      if (!screen || screen.querySelector(".lg-canvas")) return;
      start(screen);
    },
    refreshShapes() {},
  };
})();
