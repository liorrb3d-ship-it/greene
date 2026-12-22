'use strict';
/* WebGL2 renderer: textures (sliding window), window timers, particles, living effects. */

const DEPTH_SCALE = [4, 250];   // metres covered by the Depth heatmap colours
/* per time stop, morning .. night */
const CLOUD_LIT = [[1.0, 0.91, 0.84], [1.0, 0.98, 0.96], [0.98, 0.99, 1.0], [1.0, 0.95, 0.88], [1.0, 0.76, 0.50], [0.52, 0.50, 0.66], [0.22, 0.26, 0.39]];
const CLOUD_SHADE = [[0.64, 0.64, 0.74], [0.66, 0.73, 0.84], [0.62, 0.70, 0.83], [0.60, 0.64, 0.74], [0.60, 0.42, 0.44], [0.20, 0.23, 0.36], [0.07, 0.09, 0.16]];
const SMOKE_TINT = [[0.86, 0.81, 0.79], [0.82, 0.83, 0.86], [0.80, 0.82, 0.86], [0.82, 0.80, 0.79], [0.80, 0.62, 0.48], [0.56, 0.50, 0.53], [0.37, 0.40, 0.49]];

function dirFromUv(u, v) {
  const lon = (u - 0.5) * 2 * Math.PI, lat = (0.5 - v) * Math.PI;
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), -Math.cos(lat) * Math.cos(lon)];
}
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
/* colour of a lamp of colour temperature k */
const kelvin = k => k < 4300
  ? [1, lerp(0.76, 0.90, clamp((k - 3000) / 1300, 0, 1)), lerp(0.48, 0.74, clamp((k - 3000) / 1300, 0, 1))]
  : [lerp(1, 0.90, clamp((k - 4300) / 1700, 0, 1)), lerp(0.90, 0.95, clamp((k - 4300) / 1700, 0, 1)), lerp(0.74, 1, clamp((k - 4300) / 1700, 0, 1))];
/* value of a per-stop table at time t in [0,7); stop 7 wraps to stop 0 */
function atTime(table, t) {
  const i = Math.floor(t) % 7, f = t - Math.floor(t);
  return lerp(table[i], table[(i + 1) % 7], f);
}

/* ---------------------------------------------------------------- textures */
class Textures {
  constructor(gl, scale) {
    this.gl = gl;
    this.scale = scale;            // 1 = 4096x2048, 0.5 = low tier
    this.blobs = new Map();        // url -> Promise<Blob> (compressed bytes only)
    this.live = new Map();         // url -> {tex, bytes}
  }
  blob(url) {
    if (!this.blobs.has(url)) {
      const p = fetch(url).then(r => {
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        return r.blob();
      });
      p.catch(() => this.blobs.delete(url));
      this.blobs.set(url, p);
    }
    return this.blobs.get(url);
  }
  async image(url) {
    const src = URL.createObjectURL(await this.blob(url));
    try {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(src);
    }
  }
  /* kind: 'color' | 'r' | 'rg'; data textures are NEAREST and never mipmapped */
  upload(url, img, kind, nearest) {
    if (this.live.has(url)) return this.live.get(url).tex;
    const gl = this.gl;
    let source = img, w = img.naturalWidth, h = img.naturalHeight;
    if (this.scale < 1) {
      w = Math.round(w * this.scale); h = Math.round(h * this.scale);
      source = document.createElement('canvas');
      source.width = w; source.height = h;
      const c = source.getContext('2d');
      c.imageSmoothingEnabled = !nearest;
      c.drawImage(img, 0, 0, w, h);
    }
    const [internal, format, bpp] = {
      color: [gl.RGBA8, gl.RGBA, 4], r: [gl.R8, gl.RED, 1], rg: [gl.RG8, gl.RG, 2]
    }[kind];
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, format, gl.UNSIGNED_BYTE, source);
    const filter = nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.live.set(url, { tex, bytes: w * h * bpp });
    return tex;
  }
  async load(url, kind, nearest) {
    if (this.live.has(url)) return this.live.get(url).tex;
    return this.upload(url, await this.image(url), kind, nearest);
  }
  drop(url) {
    const e = this.live.get(url);
    if (e) { this.gl.deleteTexture(e.tex); this.live.delete(url); }
  }
  get bytes() { let n = 0; for (const e of this.live.values()) n += e.bytes; return n; }
}

/* ---------------------------------------------------------------- windows */
/* The baked atlas: one RGBA8 texel per window id holds lit, natural and kind. */
class AtlasWindows {
  constructor(gl, meta, targetLit) {
    this.gl = gl;
    this.target = targetLit;
    this.data = new Uint8Array(64 * 64 * 4);
    this.items = [];
    for (let id = 1; id <= meta.count; id++) {
      const natural = meta.lit[id], kind = meta.kind[id], far = kind === 3;
      const on = Math.random() < this.chance(kind, natural) ? 1 : 0;    /* already a lived-in mix on arrival */
      this.items.push({ id, natural, kind, far, tone: meta.tone[id], enabled: true, lit: on, goal: on,
                        next: 1 + Math.random() * (far ? 90 : 35), rate: 1 / (1.5 + Math.random() * 2.5) });
    }
    this.baked = new Map(meta.quads.map(q => [JSON.stringify(q.quad), this.items[q.id - 1]]));
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
  /* lit rooms mostly stay lit, dark ones mostly stay dark */
  chance(kind, natural) { return kind === 2 ? 0.8 : clamp(this.target + (natural ? 0.35 : -0.2), 0, 1); }
  /* Apply the quad list: unchanged baked quads keep their pixels (with live lit/TV flags),
     deleted or moved ones are switched off. Returns the quads the shader must draw itself. */
  match(quads) {
    for (const w of this.baked.values()) w.enabled = false;
    return quads.filter(q => {
      const w = this.baked.get(JSON.stringify(q.quad));
      if (!w || w.enabled) return true;
      const natural = q.lit ? 1 : 0, kind = q.tv ? 2 : 1;
      if (w.natural !== natural || w.kind !== kind) {
        w.natural = natural;
        w.kind = kind;
        w.goal = q.lit || q.tv ? 1 : 0;
        w.next = performance.now() / 1000 + 8 + Math.random() * 20;
      }
      w.enabled = true;
      return false;
    });
  }
  update(now, dt, liveOn) {
    for (const w of this.items) {
      if (now > w.next) {
        w.goal = Math.random() < this.chance(w.kind, w.natural) ? 1 : 0;
        w.next = now + (w.far ? 30 + Math.random() * 150 : 8 + Math.random() * 45);
      }
      const goal = liveOn ? w.goal : w.natural;
      w.lit += clamp(goal - w.lit, -dt * w.rate, dt * w.rate);
      const o = w.id * 4;
      this.data[o] = Math.round(w.lit * w.lit * (3 - 2 * w.lit) * 255);
      this.data[o + 1] = w.natural * 255;
      this.data[o + 2] = !w.enabled ? 0 : (w.kind === 2 && !liveOn ? 1 : w.kind);
      this.data[o + 3] = w.tone;
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, this.data);
  }
}

/* Hand-mapped panes: each has its own slow on/off timer and a row of float data. */
const MAX_QUADS = 48;
class QuadWindows {
  constructor(gl, quads, targetLit, distanceAt) {
    this.gl = gl;
    this.distanceAt = distanceAt;
    this.target = targetLit;
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 6, MAX_QUADS, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.data = new Float32Array(6 * MAX_QUADS * 4);
    this.box = new Float32Array(MAX_QUADS * 4);
    this.items = [];
    this.set(quads);
  }
  /* chance of being on: lit panes mostly stay lit, dark ones mostly stay dark */
  roll(q) { return Math.random() < (q.tv ? 0.75 : clamp(this.target + (q.lit ? 0.35 : -0.1), 0, 1)) ? 1 : 0; }
  set(quads) {
    const old = new Map(this.items.map(w => [w.q, w]));
    this.items = quads.slice(0, MAX_QUADS).map((q, i) => {
      const was = old.get(q);
      const lit = q.lit || q.tv ? 1 : 0;
      return was || { q, lit, goal: lit, natural: q.lit ? 1 : 0,
                      next: 2 + (i * 7 % 19) + Math.random() * 6, rate: 1 / (1.5 + Math.random() * 2.5) };
    });
    this.items.forEach((w, i) => {
      w.natural = w.q.lit ? 1 : 0;
      const c = w.q.quad, o = i * 24;
      const du = c.map(p => ((p[0] - c[0][0] + 1.5) % 1) - 0.5), v = c.map(p => p[1]);
      this.box.set([Math.min(...du), Math.min(...v), Math.max(...du), Math.max(...v)], i * 4);
      const u = du.map(d => c[0][0] + d);
      this.data.set([u[0], v[0], u[1], v[1], u[2], v[2], u[3], v[3]], o);
      this.data.set(this.wallPlane(u, v), o + 20);
      for (let k = 0; k < 4; k++) {
        this.data[o + 8 + k] = (w.q.v || [])[k] || 0;
        this.data[o + 12 + k] = (w.q.h || [])[k] || 0;
      }
    });
  }
  /* Plane of the wall around a pane, fitted to opaque frame/brick just outside the glass.
     For a plane, 1/distance is linear in the ray direction, so solve m in dot(m, dir) = 1/dist
     and down-weight samples that see through the glass or hit something in front. */
  wallPlane(u, v) {
    const cu = (u[0] + u[1] + u[2] + u[3]) / 4, cv = (v[0] + v[1] + v[2] + v[3]) / 4;
    const samples = [];
    for (let e = 0; e < 4; e++) {
      const n = (e + 1) % 4;
      for (let k = 0; k < 6; k++) {
        const t = k / 6, pu = lerp(u[e], u[n], t), pv = lerp(v[e], v[n], t);
        const du = (pu - cu) * 4096, dv = (pv - cv) * 2048, grow = 1 + 7 / Math.max(1, Math.hypot(du, dv));
        const su = cu + du * grow / 4096, sv = cv + dv * grow / 2048;
        samples.push({ d: dirFromUv(su, sv), r: 1 / Math.max(0.5, this.distanceAt(su, sv)), w: 1 });
      }
    }
    let m = [0, 0, 0];
    const det = a => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
      + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    for (let pass = 0; pass < 8; pass++) {
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
      for (const s of samples) {
        for (let i = 0; i < 3; i++) {
          b[i] += s.w * s.d[i] * s.r;
          for (let j = 0; j < 3; j++) A[i][j] += s.w * s.d[i] * s.d[j];
        }
      }
      const D = det(A);
      m = [0, 1, 2].map(c => det(A.map((row, i) => row.map((x, j) => (j === c ? b[i] : x)))) / D);
      for (const s of samples) {
        const miss = Math.abs(1 / (s.d[0] * m[0] + s.d[1] * m[1] + s.d[2] * m[2]) - 1 / s.r);
        s.w = 1 / (1 + (miss / 0.15) ** 2);
      }
    }
    return [m[0], m[1], m[2], 0];
  }
  update(now, dt, liveOn) {
    this.items.forEach((w, i) => {
      if (now > w.next) {
        w.goal = this.roll(w.q);
        w.next = now + 7 + Math.random() * 30;
      }
      const goal = liveOn ? w.goal : w.natural;
      w.lit += clamp(goal - w.lit, -dt * w.rate, dt * w.rate);
      const s = w.lit * w.lit * (3 - 2 * w.lit);
      this.data.set([s, w.natural, w.q.tv && liveOn ? 1 : 0, 0], i * 24 + 16);
    });
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 6, MAX_QUADS, gl.RGBA, gl.FLOAT, this.data);
  }
}

/* ---------------------------------------------------------------- particles */
class Particles {
  constructor(gl, mobile) {
    this.gl = gl;
    this.nDust = mobile ? 90 : 240;
    this.data = new Float32Array(this.nDust * 6);
    this.vao = gl.createVertexArray();
    this.buf = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    this.dust = Array.from({ length: this.nDust }, () => ({
      a: Math.random() * Math.PI * 2, r: 1.8 + Math.random() ** 1.5 * 12,
      y: -5 + Math.random() * 9, p: Math.random() * 100, s: 0.004 + Math.random() * 0.01
    }));
  }
  draw(count) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, count * 6);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }
  fillDust(t) {
    this.dust.forEach((d, i) => {
      const a = d.a + Math.sin(t * 0.05 + d.p) * 0.12 + t * 0.006;
      const y = ((d.y + t * 0.07 + Math.sin(t * 0.4 + d.p) * 0.15 + 5) % 9) - 5;
      const tw = 0.5 + 0.5 * Math.sin(t * (0.6 + d.s * 60) + d.p);
      this.data.set([Math.sin(a) * d.r, y, -Math.cos(a) * d.r, d.s, 0.15 + 0.6 * tw * tw, 0], i * 6);
    });
    return this.nDust;
  }
}

/* ---------------------------------------------------------------- engine */
class Engine {
  constructor(canvas, config, opts) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This viewer needs WebGL 2.');
    this.gl = gl;
    this.canvas = canvas;
    this.config = config;
    this.mobile = opts.mobile;
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const low = opts.quality === 'low' || (opts.quality !== 'high' && (navigator.deviceMemory || 8) <= 4 && opts.mobile);
    this.scale = Math.min(1, max / 4096, low ? 0.5 : 1);
    this.tex = new Textures(gl, this.scale);
    this.pano = this.program(PANO_VS, PANO_FS);
    this.part = this.program(PART_VS, PART_FS);
    this.emptyVao = gl.createVertexArray();
    this.windows = null;          // built in init() from window_clean_meta.json
    this.allQuads = config.window_quads || [];
    this.particles = new Particles(gl, opts.mobile);
    this.quads = null;            // needs the depth map, built in init()
    this.pair = null;             // [a, b] shot indices currently bound
    this.pairLoading = null;
    this.winTex = null;
    this.winLoading = false;
    this.flicker = { value: 1, until: 0, target: 1, queue: [] };
    this.blank = this.solid([0, 0, 0, 255]);
    this.refl = new Float32Array(32 * 8);
    this.reflTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.reflTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, 32, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link: ' + gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  solid(rgba) {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    return t;
  }

  url(name) { return 'assets/' + name + (this.config.build ? '?v=' + this.config.build : ''); }
  shotUrl(i) { return this.url(this.config.shots[i].file); }

  async init(t) {
    const masks = await Promise.all([
      this.tex.load(this.url('mask_sky.png'), 'r', false),
      this.tex.load(this.url('mask_depth_rg.png'), 'rg', true),
      this.tex.load(this.url('mask_ground.png'), 'r', false),
      this.tex.load(this.url('mask_foliage.png'), 'r', false)
    ]);
    [this.skyTex, this.depthTex, this.groundTex, this.foliageTex] = masks;
    const img = await this.tex.image(this.url('mask_depth_rg.png'));
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data, max = this.config.depth.max_m;
    const distanceAt = (u, v) => {
      const x = Math.floor((u - Math.floor(u)) * c.width), y = clamp(Math.floor(v * c.height), 0, c.height - 1);
      const i = (y * c.width + x) * 4;
      return Math.min(px[i] * 256 + px[i + 1], 65534) / 65534 * max;
    };
    const res = await fetch(this.url('window_clean_meta.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error('window_clean_meta.json not found - run bake_windows.py');
    this.meta = await res.json();
    const target = this.config.windows.target_lit_fraction;
    this.windows = new AtlasWindows(this.gl, this.meta, target);
    this.quads = new QuadWindows(this.gl, [], target, distanceAt);
    this.setQuads(this.allQuads);
    await this.ensurePair(t);
  }

  /* baked quads are driven through the atlas; only new or moved ones use the live shader path */
  setQuads(quads) {
    this.allQuads = quads;
    this.quads.set(this.windows.match(quads));
  }

  /* Keep exactly the two panoramas that bracket t. */
  ensurePair(t) {
    const a = Math.floor(t) % 7, b = (a + 1) % 7;
    const have = this.pair;
    if (have && have[0] === a && have[1] === b) return Promise.resolve();
    if (this.pairLoading) return this.pairLoading;
    this.pairLoading = (async () => {
      const urls = [this.shotUrl(a), this.shotUrl(b)];
      const imgs = await Promise.all(urls.map(u => this.tex.live.has(u) ? null : this.tex.image(u)));
      /* free the textures we are leaving before allocating the new ones */
      for (const i of this.pair || []) {
        if (i !== a && i !== b) this.tex.drop(this.shotUrl(i));
      }
      urls.forEach((u, k) => { if (imgs[k]) this.tex.upload(u, imgs[k], 'color', false); });
      this.pair = [a, b];
      for (const n of [(a + 6) % 7, (b + 1) % 7]) this.tex.blob(this.shotUrl(n)).catch(() => {});
    })().finally(() => { this.pairLoading = null; });
    return this.pairLoading;
  }

  /* window textures exist only while they can be seen */
  manageWindows(needed, release) {
    const files = [['window_clean_ids.png', 'color', true], ['window_clean_alpha.png', 'color', false]];
    if (needed && !this.winTex && !this.winLoading) {
      this.winLoading = true;
      Promise.all(files.map(f => this.tex.load(this.url(f[0]), f[1], f[2])))
        .then(t => { this.winTex = t; })
        .catch(e => console.warn('window maps unavailable', e))
        .finally(() => { this.winLoading = false; });
    } else if (release && this.winTex) {
      files.forEach(f => this.tex.drop(this.url(f[0])));
      this.winTex = null;
    }
  }

  /* long calm stretches; now and then a double blink or a dropout with a slow warm-up */
  updateFlicker(now, dt) {
    const f = this.flicker;
    if (now > f.until) {
      if (!f.queue.length) {
        const r = Math.random(), j = () => 0.8 + Math.random() * 0.4;
        const calm = [1, 6 + Math.random() * 11];
        f.queue = r < 0.55 ? [[0.25, 0.07 * j()], [0.95, 0.11 * j()], [0.15, 0.09 * j()], [0.8, 0.2], calm]
          : r < 0.8 ? [[0.3, 0.1 * j()], calm]
            : [[0.05, 0.7 * j()], [0.55, 0.06], [0.2, 0.15 * j()], [0.6, 0.45], [0.82, 0.5], calm];
        if (!f.until) f.queue = [calm];
      }
      const [target, hold] = f.queue.shift();
      f.target = target;
      f.until = now + hold;
    }
    f.value += (f.target - f.value) * Math.min(1, dt * (f.target < f.value ? 30 : 11));
    return f.value;
  }

  /* every light the wet road can mirror: streetlamps, signals, car lamps. World metres, camera at
     x = z = 0; h is height above the road. */
  reflections(state, now, { rain, t, lampOn, flicker, sig, hand, walk }) {
    const gl = this.gl, u = this.pano.u, cfg = this.config, L = state.carLights, A = state.anchors;
    const K = cfg.rainReflections || {}, H = L.camera_height_m, data = this.refl;
    let n = 0;
    const add = (x, h, z, colour, strength, radius, stretch) => {
      const D = Math.hypot(x, z);
      if (n >= 32 || strength <= 0.003 || D < 0.5 || h <= 0) return;
      const s = (K.verticalStretch ?? 1) * stretch;
      data.set([Math.atan2(x, -z), Math.atan2(-(H + h), D), Math.max(radius / D, 0.0035), D,
                colour[0] * strength, colour[1] * strength, colour[2] * strength, Math.max(s, 0.005)], n++ * 8);
    };
    const at = (uu, v, dist) => { const d = dirFromUv(uu, v); return [d[0] * dist, H + d[1] * dist, d[2] * dist]; };
    if (rain > 0.001) {
      const lamp = (K.lampStrength ?? 1) * lampOn;
      (cfg.halos?.lamps || []).forEach((l, i) => {
        const p = i === 0 ? A.lamp_globe : l;
        add(...at(p.u, p.v, l.dist_m), [1, 0.66, 0.30], lamp * 0.62 * (i === 0 ? flicker : 1), 0.30, 0.085);
      });

      const night = atTime([0, 0, 0, 0, 0.35, 0.85, 1], t);
      const signal = (K.trafficLightStrength ?? 1) * lerp(K.daytimeSignalFactor ?? 0.12, 1, night);
      const RED = [1, 0.10, 0.05], AMBER = [1, 0.62, 0.08], GREEN = [0.10, 1, 0.62], ORANGE = [1, 0.28, 0.02], WHITE = [0.85, 0.92, 1];
      for (const s of cfg.signalLights || []) {
        const a = s.anchor ? A[s.anchor] : s;
        const p = at(a.u, a.v, s.dist_m ?? a.dist_m);
        if (s.follows === 'car_cycle') add(...p, sig[0] ? RED : sig[1] ? AMBER : GREEN, signal * 0.55, 0.20, 0.07);
        else if (s.follows === 'static_green') add(...p, GREEN, signal * 0.40, 0.18, 0.07);
        else if (s.follows === 'ped_cycle') add(...p, walk ? WHITE : ORANGE, signal * (walk || hand) * 0.50, 0.20, 0.06);
        else add(...p, WHITE, signal * 0.24, 0.18, 0.05);
      }

      const car = (K.carStrength ?? 1) * atTime([0, 0, 0, 0, 0, 0.6, 1], t) * L.carLightsOpacity;
      for (const c of L.cars) {
        const level = c.intensity * (c.type === 'hazard' ? this.blink(now) : 1);
        const colour = c.type === 'headlight' ? kelvin(c.color_k ?? 4000) : c.type === 'hazard' ? [1, 0.56, 0.08] : [1, 0.085, 0.045];
        for (const [a, b] of c.lamps) {
          const d = dirFromUv((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), k = (L.lamp_height_m - H) / Math.min(d[1], -0.02);
          add(d[0] * k, L.lamp_height_m, d[2] * k, colour, car * level * (c.type === 'headlight' ? 0.55 : 0.65), 0.16, 0.05);
        }
        if (c.head) {
          const g = this.beam(L, c), side = [-g.ax[1], g.ax[0]];
          for (const s of [-1, 1]) {
            add(g.x + side[0] * 0.62 * s * c.head.scale, c.head.height_m, g.z + side[1] * 0.62 * s * c.head.scale,
                kelvin(c.head.color_k), car * c.head.intensity * 0.55, 0.16, 0.055);
          }
        }
      }
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, this.reflTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 32, gl.RGBA, gl.FLOAT, data);
    }
    gl.uniform1i(u.uReflCount, n);
    this.reflCount = n;
    if (u.uCamH) gl.uniform1f(u.uCamH, H);
    if (u.uRipple) gl.uniform1f(u.uRipple, K.rippleAmount ?? 1);
    if (u.uBreakup) gl.uniform1f(u.uBreakup, clamp(K.roughnessBreakup ?? 0.6, 0, 1));
  }

  blink(now) { return clamp(Math.sin(now * 2 * Math.PI) * 1.6 + 0.35, 0, 1); }   // 1 Hz, soft edges

  /* front bumper and heading of a car: from its rear lamps towards the pool it throws ahead */
  beam(L, car) {
    const flat = (uv, h) => { const d = dirFromUv(...uv), k = (L.camera_height_m - h) / Math.max(-d[1], 0.02); return [d[0] * k, d[2] * k]; };
    const pts = car.lamps.flat().map(p => flat(p, L.lamp_height_m + 0.15));
    const rear = [0, 1].map(k => pts.reduce((s, p) => s + p[k], 0) / pts.length);
    const to = flat(car.head.spill, 0);
    const len = Math.hypot(to[0] - rear[0], to[1] - rear[1]) || 1;
    const ax = [(to[0] - rear[0]) / len, (to[1] - rear[1]) / len];
    return { x: rear[0] + ax[0] * car.head.length_m, z: rear[1] + ax[1] * car.head.length_m, ax };
  }

  /* lamps of the parked vehicles left switched on */
  carLights(L, now, night) {
    const gl = this.gl, u = this.pano.u, amount = night * L.carLightsOpacity;
    gl.uniform1f(u.uCarAmt, amount);
    if (amount <= 0) return;
    const F = new Float32Array(12), FC = new Float32Array(12), FS = new Float32Array(12);
    L.cars.filter(c => c.head).slice(0, 3).forEach((car, i) => {
      const g = this.beam(L, car), h = car.head;
      F.set([g.x, g.z, ...g.ax], i * 4);
      FC.set([...kelvin(h.color_k), h.intensity], i * 4);
      FS.set([h.height_m, h.scale, h.bounce, h.throw_m], i * 4);
    });
    gl.uniform4fv(u['uBeam[0]'], F);
    gl.uniform4fv(u['uBeamC[0]'], FC);
    gl.uniform4fv(u['uBeamS[0]'], FS);
    const A = new Float32Array(48), B = new Float32Array(48), C = new Float32Array(48);
    const P = new Float32Array(24), PC = new Float32Array(24);
    const blink = this.blink(now);
    const onRoad = (uv, height) => {
      const d = dirFromUv(...uv), t = (L.camera_height_m - height) / Math.max(-d[1], 0.02);
      return [d[0] * t, d[2] * t];
    };
    let n = 0;
    L.cars.slice(0, 6).forEach((car, c) => {
      const colour = car.type === 'headlight' ? kelvin(car.color_k ?? 4000)
        : car.type === 'hazard' ? [1, 0.56, 0.08] : [1, 0.085, 0.045];
      const level = car.intensity * (car.type === 'hazard' ? blink : 1);
      for (const [a, b] of car.lamps) {
        if (n >= 12) break;
        A.set([...dirFromUv(...a), car.width_m], n * 4);
        B.set([...dirFromUv(...b), 0], n * 4);
        C.set([...colour, level], n * 4);
        n++;
      }
      const mid = [0, 1].map(k => car.lamps.reduce((s, l) => s + l[0][k] + l[1][k], 0) / (car.lamps.length * 2));
      const from = onRoad(mid, L.lamp_height_m), to = onRoad(car.spill, 0);
      const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      P.set([to[0], to[1], (to[0] - from[0]) / len, (to[1] - from[1]) / len], c * 4);
      PC.set([...colour, car.spill_intensity * (car.type === 'hazard' ? blink : 1)], c * 4);
    });
    gl.uniform4fv(u['uLampA[0]'], A);
    gl.uniform4fv(u['uLampB[0]'], B);
    gl.uniform4fv(u['uLampC[0]'], C);
    gl.uniform4fv(u['uPool[0]'], P);
    gl.uniform4fv(u['uPoolC[0]'], PC);
    gl.uniform2f(u.uCarH, L.camera_height_m, L.lamp_height_m);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.mobile ? 1.6 : 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  anchorPos(a) {
    const d = dirFromUv(a.u, a.v);
    return d.map(x => x * a.dist_m);
  }

  render(state, now, dt) {
    const gl = this.gl;
    this.resize();
    const t = state.time;
    this.ensurePair(t).catch(e => { state.error = e.message; });
    let mix = 0;
    if (this.pair) {
      const a = Math.floor(t) % 7;
      mix = this.pair[0] === a ? t - Math.floor(t) : (this.pair[1] === a ? 1 : 0);
    }
    if (!this.pair) return;

    const ambient = atTime([0.75, 1, 1, 0.95, 0.68, 0.24, 0.07], t);
    const lampOn = atTime([0, 0, 0, 0, 0, 1, 1], t);
    const glow = atTime([0, 0, 0, 0, 0.1, 0.7, 1], t);
    this.manageWindows(state.mode === 5 || t > 3.6, t < 2.8 && state.mode !== 5);
    this.windows.update(now, dt, state.liveWindows);
    this.quads.update(now, dt, state.liveWindows);

    state.rainAmount += clamp((state.rain ? 1 : 0) - state.rainAmount, -dt * 0.6, dt * 0.6);
    const rain = state.rainAmount;
    /* lens droplets follow the weather: quick to arrive with rain, about 3 s to dry off */
    const lensStep = dt * (state.rain ? 1.2 : 0.33);
    state.lensAmount += clamp((state.rain ? 1 : 0) - state.lensAmount, -lensStep, lensStep);
    const flicker = this.updateFlicker(now, dt);

    /* 40 s signal cycle: green, amber, red for cars */
    const phase = now % 40;
    const sig = phase < 20 ? [0, 0, 1] : phase < 23 ? [0, 1, 0] : [1, 0, 0];
    /* NYC pedestrian cycle: walking figure, then the flashing hand, then the steady hand */
    const walk = phase >= 23.5 && phase < 30 ? 1 : 0;
    const hand = walk ? 0 : (phase >= 30 && phase < 38 ? ((phase % 1) < 0.5 ? 1 : 0) : 1);

    const A = state.anchors;
    const fov = state.fov * Math.PI / 180;
    const tanHalf = Math.tan(fov / 2);
    const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
    const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    const rot = new Float32Array([cy, 0, sy, -sy * sp, cp, cy * sp, -sy * cp, -sp, cy * cp]);
    state.rot = rot;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.pano.p);
    gl.bindVertexArray(this.emptyVao);
    const u = this.pano.u;
    const win = this.winTex;
    const units = {
      uPanoA: this.tex.live.get(this.shotUrl(this.pair[0])).tex,
      uPanoB: this.tex.live.get(this.shotUrl(this.pair[1])).tex,
      uSkyMask: this.skyTex, uDepth: this.depthTex, uGround: this.groundTex, uFoliage: this.foliageTex,
      uIds: win ? win[0] : this.blank, uAlpha: win ? win[1] : this.blank,
      uState: this.windows.tex, uQuads: this.quads.tex, uRefl: this.reflTex
    };
    Object.entries(units).forEach(([name, tex], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (u[name]) gl.uniform1i(u[name], i);
    });
    const set1 = (n, v) => u[n] && gl.uniform1f(u[n], v);
    const set3 = (n, v) => u[n] && gl.uniform3fv(u[n], v);
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniformMatrix3fv(u.uRot, false, rot);
    set1('uTanHalf', tanHalf);
    set1('uTime', now % 3600);
    set1('uMaxM', this.config.depth.max_m);
    set1('uMix', mix);
    set1('uAmbient', ambient);
    set1('uWinReady', win ? 1 : 0);
    set1('uRain', rain);
    set1('uLens', state.lensAmount);
    const cfg = this.config, rainCfg = cfg.rain || {}, cloudCfg = cfg.clouds || {}, smoke = state.smoke;
    const az = ((cfg.wind && cfg.wind.azimuth_deg) ?? 110) * Math.PI / 180;
    set3('uWind', [Math.sin(az), 0, -Math.cos(az)]);
    set1('uRainOpacity', rainCfg.rainOpacity ?? 1);
    set1('uRainSpeed', rainCfg.rainSpeed ?? 1);
    set1('uCloudSpeed', cloudCfg.cloudSpeed ?? 1);
    set1('uCloudOpacity', cloudCfg.cloudOpacity ?? 1);
    const tone = table => [0, 1, 2].map(c => atTime(table.map(rgb => rgb[c]), t));
    set3('uCloudLit', tone(CLOUD_LIT));
    set3('uCloudShade', tone(CLOUD_SHADE));
    set3('uSmokeTint', tone(SMOKE_TINT));
    if (u.uSmoke) gl.uniform4f(u.uSmoke, smoke.scale, smoke.speed, smoke.opacity, smoke.windDrift);
    set1('uSway', state.sway ? 1.7 : 0);
    /* clocks are integrated, so a change of weather changes the speed without a jump */
    const W = cfg.wind || {};
    this.swayT = (this.swayT ?? now % 3600) + dt * lerp(1, W.foliageWindRainSpeed ?? 1.35, rain);
    set1('uSwayT', this.swayT);
    set1('uGustT', this.swayT);
    set1('uWindRain', W.foliageWindRainMultiplier ?? 1.6);
    set1('uGust', W.foliageGustStrength ?? 1);
    set1('uLampOn', lampOn);
    set1('uFlicker', flicker);
    set1('uNightGlow', glow);
    set3('uLampPos', this.anchorPos(A.lamp_globe));
    set3('uSpillPos', this.anchorPos(A.lamp_spill));
    set3('uLampDir', dirFromUv(A.lamp_globe.u, A.lamp_globe.v));
    set1('uLampRad', A.lamp_globe.radius_deg * Math.PI / 180);
    set1('uSpillRad', A.lamp_spill.radius_m);
    if (u['uPed[0]']) gl.uniform2fv(u['uPed[0]'], [...A.ped_right.quad.flat(), ...A.ped_left.quad.flat()]);
    set3('uPedState', [hand, walk, 0]);
    set3('uSig', sig);
    /* two vehicle heads: the near one from the draggable anchors, the FLOS-side one from config */
    const flos = this.config.signalLights.find(l => l.id === 'traffic_flos');
    const lenses = [A.signal_red, A.signal_amber, A.signal_green].map(a => [a.u, a.v]).concat(flos.lenses);
    const houses = [A.signal_amber.quad, flos.quad];
    if (u['uSigUv[0]']) gl.uniform2fv(u['uSigUv[0]'], lenses.flat());
    if (u['uHouse[0]']) gl.uniform2fv(u['uHouse[0]'], houses.flat(2));
    const mu = 3 / 4096, mv = 3 / 2048;
    if (u['uHouseBox[0]']) gl.uniform4fv(u['uHouseBox[0]'], houses.flatMap(h => {
      const hu = h.map(p => p[0]), hv = h.map(p => p[1]);
      return [Math.min(...hu) - mu, Math.min(...hv) - mv, Math.max(...hu) + mu, Math.max(...hv) + mv];
    }));
    set1('uHouseDist', A.signal_amber.dist_m);
    const beat = Math.floor(now * 3.1), k = Math.sin(beat * 91.7) * 0.5 + 0.5;
    set3('uTvColor', [0.16 + 0.09 * k, 0.25 + 0.13 * k, 0.38 + 0.22 * Math.abs(Math.sin(beat * 12.9))]);
    gl.uniform2f(u.uChimney, A.chimney_smoke.u, A.chimney_smoke.v);
    set1('uWinOff', cfg.windows.off_strength ?? 0.42);
    set1('uWinLit', cfg.windows.lit_opacity ?? 0.6);
    if (u.uTint) gl.uniform2f(u.uTint, cfg.windows.distant_tint ?? 0.75, cfg.windows.mid_tint ?? 0.3);
    /* halos need both rain and a lit lamp; the first one is the faulty lamp and follows its stutter */
    const halos = cfg.halos || { strength: 1, lamps: [] }, data = new Float32Array(32);
    halos.lamps.slice(0, 7).forEach((l, i) => {
      const p = i === 0 ? A.lamp_globe : l;
      data.set([...dirFromUv(p.u, p.v), l.dist_m], (i) * 4);
    });
    if (u['uHalo[0]']) gl.uniform4fv(u['uHalo[0]'], data);
    set1('uHaloAmt', rain * lampOn * halos.strength);
    this.carLights(state.carLights, now, atTime([0, 0, 0, 0, 0, 0.6, 1], t));
    this.reflections(state, now, { rain, t, lampOn, flicker, sig, hand, walk });
    set1('uPxRatio', this.canvas.width / Math.max(1, this.canvas.clientWidth));
    set1('uWinAmt', atTime([0, 0, 0, 0, 0, 0.85, 1], t));
    gl.uniform1i(u.uQuadCount, this.quads.items.length);
    gl.uniform4fv(u['uQuadBox[0]'], this.quads.box);
    gl.uniform1i(u.uMode, state.mode);
    set1('uMapAlpha', state.overlay ? 0.5 : 1);
    gl.uniform2f(u.uDepthRange, DEPTH_SCALE[0], DEPTH_SCALE[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (state.mode === 0) this.renderParticles(rot, tanHalf, now, { rain, t });
    state.fx = { lampOn, flicker, rain, ambient };
  }

  renderParticles(rot, tanHalf, now, fx) {
    const gl = this.gl, u = this.part.u;
    gl.useProgram(this.part.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.uniform1i(u.uDepth, 0);
    gl.uniform1f(u.uMaxM, this.config.depth.max_m);
    gl.uniformMatrix3fv(u.uRot, false, rot);
    gl.uniform1f(u.uTanHalf, tanHalf);
    gl.uniform1f(u.uAspect, this.canvas.width / this.canvas.height);
    gl.uniform1f(u.uMinSize, 1.6 / this.canvas.height);
    gl.enable(gl.BLEND);

    const dust = atTime([0.55, 0.45, 0.4, 0.55, 0.85, 0.22, 0.14], fx.t) * (1 - fx.rain);
    if (dust > 0.01) {
      const warm = atTime([0.7, 0.2, 0.05, 0.35, 1, 0.1, 0.2], fx.t);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform3f(u.uColor, dust, dust * lerp(0.95, 0.72, warm), dust * lerp(0.9, 0.42, warm));
      gl.uniform1f(u.uPuff, 0);
      this.particles.draw(this.particles.fillDust(now));
    }
  }
}
