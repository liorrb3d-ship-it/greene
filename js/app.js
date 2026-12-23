'use strict';
(async () => {
  const $ = id => document.getElementById(id);
  const canvas = $('view');
  const NAMES = ['Morning', 'Mid-morning', 'Noon', 'Afternoon', 'Golden hour', 'Blue hour', 'Night'];
  const SHORT = ['Morn', 'Mid', 'Noon', 'Aft', 'Gold', 'Blue', 'Night'];
  const STORE = 'greene_v2_anchors';
  const params = new URLSearchParams(location.search);
  const mobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) <= 640;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function fail(message) {
    $('loader').hidden = false;
    $('loader').querySelector('div').hidden = true;
    $('loaderText').textContent = message;
  }

  let config, engine;
  try {
    const res = await fetch('assets/config.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('assets/config.json not found - run prepare_assets_v2.py');
    config = await res.json();
    engine = new Engine(canvas, config, { mobile, quality: params.get('q') });
  } catch (e) {
    console.error(e);
    return fail(location.protocol === 'file:' ? 'Open this through start_viewer.bat, not from disk.' : e.message);
  }

  /* smoke: config.smoke is authoritative for the chimney position and the plume's look */
  const SSTORE = 'greene_v2_smoke2';   // new key: saved sliders must not hide new defaults
  const smokeDefaults = Object.assign({ scale: 1, speed: 1, opacity: 0.5, windDrift: 1 }, config.smoke);
  if (config.smoke && config.anchors.chimney_smoke) {
    Object.assign(config.anchors.chimney_smoke, { u: config.smoke.u, v: config.smoke.v });
  }
  const smoke = {};
  for (const k of ['scale', 'speed', 'opacity', 'windDrift']) smoke[k] = smokeDefaults[k];
  try { Object.assign(smoke, JSON.parse(localStorage.getItem(SSTORE) || '{}')); } catch (e) { /* defaults */ }

  /* parked-car lights: each car is a calibration entry - handles 1-4 are the lens ends, a click
     moves its pool of light on the road; sliders tune the selected car */
  const CSTORE = 'greene_v2_carlights2';
  const carLights = JSON.parse(JSON.stringify(config.carLights));
  try {
    const saved = JSON.parse(localStorage.getItem(CSTORE) || '{}');
    if (saved.carLightsOpacity !== undefined) carLights.carLightsOpacity = saved.carLightsOpacity;
    for (const car of carLights.cars) Object.assign(car, (saved.cars || {})[car.id]);
  } catch (e) { /* defaults */ }
  for (const car of config.carLights.cars) {
    config.anchors['car_' + car.id] = { label: `Car: ${car.id} (${car.type})`, u: car.spill[0], v: car.spill[1], dist_m: 0,
                                        quad: car.lamps.flat() };
    if (car.head) {
      config.anchors['car_' + car.id + '_front'] = { label: `Car: ${car.id} (headlight pool)`,
                                                     u: car.head.spill[0], v: car.head.spill[1], dist_m: 0 };
    }
  }

  const defaults = JSON.parse(JSON.stringify(config.anchors));
  const anchors = JSON.parse(JSON.stringify(defaults));
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    for (const k in saved) if (anchors[k]) Object.assign(anchors[k], saved[k]);
  } catch (e) { /* storage blocked: defaults are fine */ }

  /* window quads: browser edits are kept in localStorage until "Reset all" */
  const QSTORE = 'greene_v2_quads';
  const defaultQuads = config.window_quads || [];
  let quads = JSON.parse(JSON.stringify(defaultQuads));
  try {
    const saved = JSON.parse(localStorage.getItem(QSTORE) || 'null');
    if (Array.isArray(saved)) quads = saved;
  } catch (e) { /* storage blocked */ }
  for (const car of carLights.cars) {           // car handles start from the remembered values
    Object.assign(anchors['car_' + car.id], { u: car.spill[0], v: car.spill[1], quad: JSON.parse(JSON.stringify(car.lamps.flat())) });
    if (car.head) Object.assign(anchors['car_' + car.id + '_front'], { u: car.head.spill[0], v: car.head.spill[1] });
  }
  const num = (k, d) => params.has(k) && !Number.isNaN(+params.get(k)) ? +params.get(k) : d;
  const home = () => ({
    yaw: (anchors.initial_view.u - 0.5) * 2 * Math.PI,
    pitch: (0.5 - anchors.initial_view.v) * Math.PI,
    fov: innerWidth < innerHeight ? 86 : 72
  });
  const state = Object.assign(home(), {
    time: clamp(num('t', 6), 0, 6), goal: null, playing: false, rain: params.get('rain') !== '0',   // every load opens wet
    rainAmount: params.get('rain') !== '0' ? 1 : 0,
    liveWindows: true, smoke, lensAmount: params.get('rain') !== '0' ? 1 : 0, sway: !reduced, mode: clamp(num('mode', 0), 0, 5), overlay: params.get('overlay') !== '0',
    anchors, carLights, calibrating: false
  });
  if (params.has('yaw')) state.yaw = num('yaw', 0) * Math.PI / 180;
  if (params.has('pitch')) state.pitch = num('pitch', 0) * Math.PI / 180;
  if (params.has('fov')) state.fov = num('fov', 72);

  try {
    await engine.init(state.time);
  } catch (e) {
    console.error(e);
    return fail('Could not load the panorama: ' + e.message);
  }
  engine.setQuads(quads);
  $('loader').hidden = true;
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); fail('Graphics context lost - reloading…'); });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  /* ------------------------------------------------------------ UI */
  const audio = new Soundscape();
  const slider = $('time');
  $('stops').innerHTML = SHORT.map(n => `<span>${n}</span>`).join('');

  const press = (el, on) => el.setAttribute('aria-pressed', String(on));
  /* launch: auto-play starts with a hold on Night; any pause cancels it, so a later Play just resumes */
  const LAUNCH_HOLD_MS = 3000;
  let holdUntil = null;
  function setPlaying(on) {
    holdUntil = null;
    state.playing = on;
    state.goal = null;
    press($('playBtn'), on);
    $('playBtn').textContent = on ? '❚❚' : '▶';
    $('playBtn').setAttribute('aria-label', on ? 'Pause timelapse' : 'Play timelapse');
    if (!on && state.time > 6) state.goal = state.time > 6.5 ? 7 : 6;
  }
  function goTo(t) {
    setPlaying(false);
    if (state.time > 6) state.time = state.time > 6.5 ? 0 : 6;   // inside the Night -> Morning wrap
    state.goal = clamp(t, 0, 6);
  }
  /* a hand on the slider: stop where the picture is, with no glide to fight the drag */
  function grabTime() { setPlaying(false); state.goal = null; }
  /* launch: the intro rain clears itself once. Its own timer, not tied to the timeline hold;
     any weather choice (button or R) cancels it */
  const LAUNCH_RAIN_MS = 4000;
  let clearRainAt = null;
  function setRain(on) {
    clearRainAt = null;
    state.rain = on;
    press($('rainBtn'), on);
    /* the label names what a click will do */
    $('rainBtn').textContent = on ? 'Clear' : 'Rain';
    $('rainBtn').setAttribute('aria-label', on ? 'Clear rain' : 'Enable rain');
    $('rainBtn').title = on ? 'Clear weather' : 'Turn rain on';
  }

  const stats = config.stats, depth = config.depth, win = config.windows;
  const captions = [
    '',
    `SKY · mask_sky · pixels with no SceneDepth · ${stats.sky_pct}% of the sphere`,
    `DEPTH · 16-bit, ${depth.min_geometry_m}–${depth.max_geometry_m} m · ${DEPTH_SCALE[0]} m <span class="ramp"></span> ${DEPTH_SCALE[1]} m (log) · striped = sky`,
    `GROUND · normal Z + height test, glass-door leaks removed · ${stats.ground_pct}%`,
    `FOLIAGE · cleaned canopy mask, drives wind sway · ${stats.foliage_pct}%`,
    ''
  ];
  function windowCaption() {
    const b = engine.meta.breakdown;
    const added = engine.quads.items.length, hand = quads.length;
    const cells = b.street - b.quads;
    return `WINDOW IDs · ${hand + cells + b.distant} windows: ${cells} street facade + ${hand} hand-mapped`
      + ` · ${b.distant} distant towers · baked atlas` + (added ? ` (${added} live quads)` : '');
  }
  /* picking a map (click or key) shows it as a 50% overlay; the toggle still switches to Raw */
  function setMode(m, picked) {
    if (picked && m) setOverlay(true);
    state.mode = m;
    for (const b of $('modes').children) b.setAttribute('aria-checked', String(+b.dataset.mode === m));
    $('caption').innerHTML = m === 5
      ? windowCaption()
      : captions[m];
    $('caption').hidden = m === 0;
    if (m !== 0) showInspect(true);
  }
  function showInspect(on) {
    if (on && $('inspectBar').hidden) setOverlay(true);
    $('inspectBar').hidden = !on;
    press($('inspectBtn'), on);
    press($('inspectBtn2'), on);
    if (on) showControls(false);
    else if (state.mode) setMode(0);
  }
  function showControls(on) {
    if (on && !$('inspectBar').hidden) showInspect(false);
    $('controls').hidden = !on;
    $('controlsBtn').setAttribute('aria-expanded', String(on));
  }
  function setOverlay(on) {
    state.overlay = on;
    press($('overlayBtn'), on);
    $('overlayBtn').textContent = on ? 'Overlay 50%' : 'Raw';
  }

  $('playBtn').onclick = () => setPlaying(!state.playing);
  for (const type of ['pointerdown', 'mousedown', 'touchstart']) slider.addEventListener(type, grabTime, { passive: true });
  slider.addEventListener('keydown', e => { if (/^(Arrow|Page|Home|End)/.test(e.key)) grabTime(); });
  slider.oninput = slider.onchange = () => { grabTime(); state.time = +slider.value; };
  $('stops').addEventListener('pointerdown', e => { if (e.target !== e.currentTarget) grabTime(); });
  $('stops').onclick = e => {
    const i = [...$('stops').children].indexOf(e.target);
    if (i >= 0) goTo(i);
  };
  $('rainBtn').onclick = () => setRain(!state.rain);
  $('inspectBtn').onclick = $('inspectBtn2').onclick = () => showInspect($('inspectBar').hidden);
  $('controlsBtn').onclick = () => showControls($('controls').hidden);
  $('modes').onclick = e => { const b = e.target.closest('button'); if (b) setMode(+b.dataset.mode, true); };
  $('overlayBtn').onclick = () => setOverlay(!state.overlay);
  $('soundBtn').onclick = () => {
    const on = $('soundBtn').getAttribute('aria-pressed') !== 'true';
    audio.setOn(on);
    press($('soundBtn'), on);
  };
  $('resetBtn').onclick = () => Object.assign(state, home());
  /* Fullscreen: the native API (standard or webkit) where it works; otherwise an immersive mode
     that drops the title and info pills (iPhone Safari, iframes without allow="fullscreen"). */
  const root = document.documentElement;
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  let immersive = false;
  function syncFullscreen() {
    const on = immersive || !!fsElement(), label = on ? 'Exit fullscreen' : 'Enter fullscreen';
    document.body.classList.toggle('immersive', immersive);
    press($('fullBtn'), on);
    $('fullBtn').setAttribute('aria-label', label);
    $('fullBtn').title = label;
  }
  function setImmersive(on) { immersive = on && !fsElement(); syncFullscreen(); }
  function toggleFullscreen() {
    if (fsElement()) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document)?.catch(() => {});
      return;
    }
    if (immersive) return setImmersive(false);
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!request || !(document.fullscreenEnabled ?? document.webkitFullscreenEnabled)) return setImmersive(true);
    try {
      const asked = request.call(root);
      if (asked) asked.catch(() => setImmersive(true));
      else setTimeout(() => setImmersive(true), 600);   // prefixed call: no promise, may do nothing
    } catch (e) { setImmersive(true); }
  }
  $('fullBtn').onclick = toggleFullscreen;
  for (const p of ['', 'webkit']) {
    document.addEventListener(p + 'fullscreenchange', () => { immersive = false; syncFullscreen(); });
    document.addEventListener(p + 'fullscreenerror', () => setImmersive(true));
  }
  setRain(state.rain);
  const startOverlay = state.overlay;
  setMode(state.mode);
  setOverlay(startOverlay);             // ?overlay=0 starts on Raw

  /* ------------------------------------------------------------ look around */
  const pointers = new Map();
  let vel = [0, 0], pinch = 0, down = null, lastTap = null;
  const radPerPx = () => state.fov * Math.PI / 180 / canvas.clientHeight;
  function look(dx, dy) {
    state.yaw += dx;
    state.pitch = clamp(state.pitch + dy, -1.48, 1.48);
  }
  const zoom = f => { state.fov = clamp(state.fov * f, 30, 100); };

  let dragPin = null;            // pointer id while a calibration handle is being dragged
  let dragCorner = null;         // the [u, v] of a signal corner, when that is what is dragged
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    if (state.calibrating && !draft && pointers.size === 0) {
      const corners = anchors[sel.value].quad || [];
      const hit = corners.findIndex(([u, v]) => nearUv(u, v, e.clientX, e.clientY, 12));
      if (hit >= 0) {
        dragPin = e.pointerId;
        dragCorner = corners[hit];
        describe(sel.value.startsWith('car_') ? `drag lens point ${hit + 1}` : `drag corner ${['top-left', 'top-right', 'bottom-right', 'bottom-left'][hit]}`);
        return;
      }
    }
    if (state.calibrating && !draft && pointers.size === 0 && nearPin('chimney_smoke', e.clientX, e.clientY)) {
      dragPin = e.pointerId;
      sel.value = 'chimney_smoke';
      describe('drag to move the smoke source');
      return;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    vel = [0, 0];
    showControls(false);
    if (pointers.size === 1) down = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    else {
      down = null;
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId === dragPin) {
      const { u, w } = pick(e.clientX, e.clientY);
      if (dragCorner) { dragCorner[0] = +u.toFixed(5); dragCorner[1] = +w.toFixed(5); return; }
      Object.assign(anchors.chimney_smoke, { u: +u.toFixed(5), v: +w.toFixed(5) });
      return;
    }
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y, dt = Math.max(8, e.timeStamp - p.t) / 1000;
    Object.assign(p, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (pointers.size === 1) {
      const k = radPerPx();
      look(-dx * k, dy * k);
      vel = [-dx * k / dt, dy * k / dt];
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0 && pinch > 0) zoom(pinch / d);
      pinch = d;
    }
  });
  function release(e) {
    if (e.pointerId === dragPin) {
      dragPin = null;
      if (dragCorner) { dragCorner = null; persist(); describe('corner moved'); return; }
      const a = anchors.chimney_smoke;
      distanceAt(a.u, a.v).then(d => { a.dist_m = d; persist(); describe('smoke source moved'); });
      return;
    }
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (!p) return;
    if (e.timeStamp - p.t > 80 || reduced) vel = [0, 0];
    if (e.type === 'pointerup' && down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8 && e.timeStamp - down.t < 350) {
      vel = [0, 0];
      if (state.calibrating) (draft ? corner : place)(e.clientX, e.clientY);
      else if (lastTap && e.timeStamp - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
        Object.assign(state, home());
        lastTap = null;
      } else lastTap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    }
    down = null;
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false });

  const held = new Set();
  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'SELECT') return;
    const onSlider = e.target === slider;
    if (e.key.startsWith('Arrow')) {
      if (!onSlider) { held.add(e.key); vel = [0, 0]; e.preventDefault(); }
    } else if (e.code === 'Space') {
      if (e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (/^[1-6]$/.test(e.key)) { showInspect(true); setMode(+e.key - 1, true); }
    else if (e.key === 'c' || e.key === 'C') setCalibrating(!state.calibrating);
    else if (e.key === 'r' || e.key === 'R') setRain(!state.rain);
    else if (e.key === ',') goTo(Math.ceil((state.goal ?? state.time) - 1));
    else if (e.key === '.') goTo(Math.floor((state.goal ?? state.time) + 1));
    else if (e.key === '+' || e.key === '=') zoom(0.9);
    else if (e.key === '-') zoom(1.1);
    else if (e.key === 'Escape') { if (draft) return endDraft('quad cancelled'); showControls(false); showInspect(false); setCalibrating(false); setImmersive(false); }
  });
  addEventListener('keyup', e => held.delete(e.key));
  addEventListener('blur', () => held.clear());

  /* ------------------------------------------------------------ calibration */
  const sel = $('anchorSel');
  sel.innerHTML = Object.entries(anchors).map(([k, a]) => `<option value="${k}">${a.label}</option>`).join('');
  let depthPick = null;

  function setCalibrating(on) {
    state.calibrating = on;
    $('calib').hidden = !on;
    document.body.classList.toggle('calibrating', on);
    if (on) { showControls(false); describe(); } else { draft = null; $('pins').textContent = ''; }
  }
  function describe(extra) {
    const a = anchors[sel.value];
    $('readout').textContent = (extra ? extra + '\n' : '') +
      `${sel.value}\nu ${a.u.toFixed(4)}  v ${a.v.toFixed(4)}  dist ${a.dist_m} m`;
  }
  /* distance under a (u,v) point, read from the depth PNG on demand */
  async function distanceAt(u, v) {
    depthPick = depthPick || await engine.tex.image(engine.url('mask_depth_rg.png'));
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    g.drawImage(depthPick, Math.min(4095, Math.floor(u * 4096)), Math.min(2047, Math.floor(v * 2048)), 1, 1, 0, 0, 1, 1);
    const [hi, lo] = g.getImageData(0, 0, 1, 1).data;
    return Math.round(Math.min(hi * 256 + lo, 65534) / 65534 * depth.max_m * 100) / 100;
  }
  function pick(x, y) {
    const r = canvas.getBoundingClientRect();
    const nx = (x - r.left) / r.width * 2 - 1, ny = 1 - (y - r.top) / r.height * 2;
    const th = Math.tan(state.fov * Math.PI / 360), m = state.rot;
    const v = [nx * r.width / r.height * th, ny * th, -1];
    const d = [0, 1, 2].map(i => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);
    const lon = Math.atan2(d[0], -d[2]), lat = Math.asin(d[1] / Math.hypot(...d));
    return { u: (lon / (2 * Math.PI) + 0.5 + 1) % 1, w: 0.5 - lat / Math.PI, lon, lat };
  }
  async function place(x, y) {
    const { u, w, lon, lat } = pick(x, y);
    const a = anchors[sel.value];
    a.u = +u.toFixed(5);
    a.v = +w.toFixed(5);
    a.dist_m = await distanceAt(u, w);
    persist();
    describe(`clicked yaw ${(lon * 180 / Math.PI).toFixed(2)}°  pitch ${(lat * 180 / Math.PI).toFixed(2)}°`);
  }
  function nearPin(key, x, y) { return nearUv(anchors[key].u, anchors[key].v, x, y, 24); }
  function nearUv(u, v_, x, y, within) {
    const r = canvas.getBoundingClientRect(), m = state.rot, th = Math.tan(state.fov * Math.PI / 360);
    const d = dirFromUv(u, v_);
    const v = [0, 1, 2].map(c => m[c * 3] * d[0] + m[c * 3 + 1] * d[1] + m[c * 3 + 2] * d[2]);
    if (v[2] > -0.1) return false;
    const px = r.left + (v[0] / -v[2] / th / (r.width / r.height) + 1) / 2 * r.width;
    const py = r.top + (1 - v[1] / -v[2] / th) / 2 * r.height;
    return Math.hypot(x - px, y - py) < within;
  }
  const smokeInputs = [...document.querySelectorAll('[data-smoke]')];
  function showSmoke() {
    for (const el of smokeInputs) {
      el.value = state.smoke[el.dataset.smoke];
      el.nextElementSibling.textContent = (+el.value).toFixed(2);
    }
  }
  for (const el of smokeInputs) {
    el.oninput = () => {
      state.smoke[el.dataset.smoke] = +el.value;
      el.nextElementSibling.textContent = (+el.value).toFixed(2);
      try { localStorage.setItem(SSTORE, JSON.stringify(state.smoke)); } catch (e) { /* private mode */ }
    };
  }
  showSmoke();
  const qsel = $('quadSel');
  let draft = null;              // {index, pts} while four corners are being clicked
  function listQuads(index) {
    qsel.innerHTML = quads.map((q, i) => `<option value="${i}">${i + 1}. ${String(q.label).replace(/[<&]/g, '')}</option>`).join('');
    qsel.value = String(clamp(index, 0, quads.length - 1));
    const q = quads[+qsel.value];
    $('quadLit').checked = !!(q && q.lit);
    $('quadTv').checked = !!(q && q.tv);
    for (const id of ['quadRedo', 'quadDel', 'quadLit', 'quadTv']) $(id).disabled = !q;
  }
  function saveQuads(index) {
    engine.setQuads(quads);
    try { localStorage.setItem(QSTORE, JSON.stringify(quads)); } catch (e) { /* private mode */ }
    listQuads(index);
    if (state.mode === 5) setMode(5);
  }
  function startDraft(index) {
    if (index === null && engine.quads.items.length >= MAX_QUADS) return describe(`limit of ${MAX_QUADS} live quads reached - re-run bake_windows.py`);
    draft = { index, pts: [] };
    $('readout').textContent = 'click the TOP-LEFT corner of the glass  (Esc cancels)';
  }
  function endDraft(message) { draft = null; describe(message); }
  function corner(x, y) {
    const { u, w } = pick(x, y);
    draft.pts.push([+u.toFixed(5), +w.toFixed(5)]);
    const next = ['TOP-RIGHT', 'BOTTOM-RIGHT', 'BOTTOM-LEFT'][draft.pts.length - 1];
    if (next) { $('readout').textContent = `click the ${next} corner`; return; }
    const i = draft.index === null ? quads.length : draft.index;
    const old = quads[draft.index] || { label: `added ${quads.length + 1}`, lit: 0, tv: 0, v: [0.5], h: [] };
    quads[i] = { ...old, quad: draft.pts };
    draft = null;
    saveQuads(i);
    describe(`quad ${i + 1} saved - tick "lit" if it glows in the night render`);
  }
  $('quadAdd').onclick = () => startDraft(null);
  $('quadRedo').onclick = () => startDraft(+qsel.value);
  $('quadDel').onclick = () => { const i = +qsel.value; quads.splice(i, 1); saveQuads(i); describe(`quad ${i + 1} deleted`); };
  qsel.onchange = () => listQuads(+qsel.value);
  for (const [id, key] of [['quadLit', 'lit'], ['quadTv', 'tv']]) {
    $(id).onchange = () => {
      const i = +qsel.value;
      quads[i] = { ...quads[i], [key]: $(id).checked ? 1 : 0 };
      saveQuads(i);
    };
  }
  listQuads(0);

  const carKeys = ['intensity', 'spill_intensity', 'width_m', 'color_k'];
  const carInputs = [...document.querySelectorAll('[data-car]')];
  const selectedCar = () => carLights.cars.find(c => sel.value === 'car_' + c.id || sel.value === 'car_' + c.id + '_front');
  function showCar() {
    const car = selectedCar();
    for (const el of carInputs) {
      const key = el.dataset.car, from = key === 'carLightsOpacity' ? carLights : key === 'head' ? car?.head : car;
      el.disabled = !from || (key === 'color_k' && car.type !== 'headlight');
      if (!el.disabled) el.value = from[key === 'head' ? 'intensity' : key];
      el.nextElementSibling.textContent = el.disabled ? '-' : String(+el.value);
    }
  }
  function saveCars() {
    for (const car of carLights.cars) {
      const a = anchors['car_' + car.id];
      car.spill = [a.u, a.v];
      car.lamps = car.lamps.map((_, i) => [a.quad[i * 2], a.quad[i * 2 + 1]]);
      const f = anchors['car_' + car.id + '_front'];
      if (car.head && f) car.head.spill = [f.u, f.v];
    }
    const cars = {};                    // only what differs from config.json, so later config edits still show
    carLights.cars.forEach((car, i) => {
      const changed = [...carKeys, 'spill', 'lamps', 'head']
        .filter(k => JSON.stringify(car[k]) !== JSON.stringify(config.carLights.cars[i][k]));
      if (changed.length) cars[car.id] = Object.fromEntries(changed.map(k => [k, car[k]]));
    });
    const out = { cars };
    if (carLights.carLightsOpacity !== config.carLights.carLightsOpacity) out.carLightsOpacity = carLights.carLightsOpacity;
    try { localStorage.setItem(CSTORE, JSON.stringify(out)); } catch (e) { /* private mode */ }
  }
  for (const el of carInputs) {
    el.oninput = () => {
      const key = el.dataset.car, to = key === 'carLightsOpacity' ? carLights : selectedCar();
      if (key === 'head') to.head.intensity = +el.value;
      else to[key] = +el.value;
      el.nextElementSibling.textContent = String(+el.value);
      saveCars();
    };
  }
  showCar();

  function persist() {
    const slim = {};
    for (const [k, a] of Object.entries(anchors)) if (!k.startsWith('car_')) slim[k] = { u: a.u, v: a.v, dist_m: a.dist_m, ...(a.quad && { quad: a.quad }) };
    try { localStorage.setItem(STORE, JSON.stringify(slim)); } catch (e) { /* private mode */ }
    saveCars();
  }
  function drawPins() {
    const box = $('pins'), m = state.rot, r = canvas.getBoundingClientRect();
    const th = Math.tan(state.fov * Math.PI / 360);
    const keys = Object.keys(anchors);
    while (box.children.length < keys.length) box.appendChild(document.createElement('div')).appendChild(document.createElement('span'));
    keys.forEach((k, i) => {
      const d = dirFromUv(anchors[k].u, anchors[k].v), el = box.children[i];
      const v = [0, 1, 2].map(c => m[c * 3] * d[0] + m[c * 3 + 1] * d[1] + m[c * 3 + 2] * d[2]);
      el.hidden = v[2] > -0.1;
      if (el.hidden) return;
      el.style.left = (r.left + (v[0] / -v[2] / th / (r.width / r.height) + 1) / 2 * r.width) + 'px';
      el.style.top = (r.top + (1 - v[1] / -v[2] / th) / 2 * r.height) + 'px';
      el.className = k === sel.value ? 'sel' : '';
      el.firstChild.textContent = k === sel.value ? anchors[k].label : '';
    });
    /* four extra handles when the selected anchor is a signal aperture */
    const corners = anchors[sel.value].quad || [];
    while (box.children.length < keys.length + 4) box.appendChild(document.createElement('div')).appendChild(document.createElement('span'));
    for (let i = 0; i < 4; i++) {
      const el = box.children[keys.length + i];
      el.hidden = !corners[i];
      if (el.hidden) continue;
      const d = dirFromUv(...corners[i]);
      const v = [0, 1, 2].map(c => m[c * 3] * d[0] + m[c * 3 + 1] * d[1] + m[c * 3 + 2] * d[2]);
      el.hidden = v[2] > -0.1;
      el.style.left = (r.left + (v[0] / -v[2] / th / (r.width / r.height) + 1) / 2 * r.width) + 'px';
      el.style.top = (r.top + (1 - v[1] / -v[2] / th) / 2 * r.height) + 'px';
      el.className = 'corner';
      el.firstChild.textContent = '';
    }
    if (corners.length && !sel.value.startsWith('car_')) box.children[keys.indexOf(sel.value)].hidden = true;
  }
  const exportText = () => {
    saveCars();
    const own = Object.fromEntries(Object.entries(anchors).filter(([k]) => !k.startsWith('car_')));   // cars: carLights
    return JSON.stringify({
      ...config, anchors: own, window_quads: quads, carLights,
      smoke: { u: anchors.chimney_smoke.u, v: anchors.chimney_smoke.v, ...state.smoke }
    }, null, 1);
  };
  sel.onchange = () => { describe(); showCar(); };
  $('calibClose').onclick = () => setCalibrating(false);
  $('copyBtn').onclick = async () => {
    const text = exportText();
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch (e) {
      /* clipboard API is unavailable over plain http on a LAN address */
      const t = document.body.appendChild(document.createElement('textarea'));
      t.value = text;
      t.select();
      ok = document.execCommand('copy');
      t.remove();
    }
    describe(ok ? 'config.json copied' : 'copy failed - use Export');
  };
  $('exportBtn').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportText()], { type: 'application/json' }));
    a.download = 'config.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('anchorReset').onclick = () => {
    for (const k in anchors) Object.assign(anchors[k], JSON.parse(JSON.stringify(defaults[k])));
    try { [STORE, QSTORE, SSTORE, CSTORE].forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
    Object.assign(state.smoke, { scale: smokeDefaults.scale, speed: smokeDefaults.speed,
                                 opacity: smokeDefaults.opacity, windDrift: smokeDefaults.windDrift });
    showSmoke();
    Object.assign(carLights, JSON.parse(JSON.stringify(config.carLights)));
    showCar();
    quads = JSON.parse(JSON.stringify(defaultQuads));
    engine.setQuads(quads);
    listQuads(0);
    describe('anchors and window quads reset to config.json');
  };

  /* ------------------------------------------------------------ loop */
  let last = performance.now(), labelShown = '';
  function frame(ms) {
    const dt = clamp((ms - last) / 1000, 0, 0.1), now = ms / 1000;
    last = ms;
    if (clearRainAt !== null && ms >= clearRainAt) setRain(false);   // the engine fades it out
    const moving = state.playing || state.goal !== null;
    if (state.playing) {
      if (holdUntil === null || ms >= holdUntil) {
        holdUntil = null;
        state.time = (state.time + dt / 4.5) % 7;      // 6 -> 7 cross-fades Night into Morning
      }
    } else if (state.goal !== null) {
      const d = state.goal - state.time;
      state.time += clamp(d, -dt * 1.6, dt * 1.6);
      if (Math.abs(d) < 0.001) { state.time = state.goal % 7; state.goal = null; }
    }
    if (held.size) {
      const s = dt * state.fov * Math.PI / 180 * 0.9;
      look(((held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0)) * s,
           ((held.has('ArrowUp') ? 1 : 0) - (held.has('ArrowDown') ? 1 : 0)) * s);
    }
    if (!pointers.size && (vel[0] || vel[1])) {
      look(vel[0] * dt, vel[1] * dt);
      const decay = Math.exp(-dt * 4.5);
      vel = [vel[0] * decay, vel[1] * decay];
      if (Math.abs(vel[0]) + Math.abs(vel[1]) < 0.01) vel = [0, 0];
    }
    engine.render(state, now, dt);
    if (moving) slider.value = Math.min(state.time, 6);   // includes the frame a glide lands on
    const label = state.time > 6.5 ? NAMES[0] : NAMES[Math.min(6, Math.round(state.time))];
    if (label !== labelShown) {
      labelShown = $('timeLabel').textContent = label;
      slider.setAttribute('aria-valuetext', label);
    }
    if (state.calibrating) drawPins();
    const lamp = dirFromUv(anchors.lamp_globe.u, anchors.lamp_globe.v);
    const fwd = [Math.sin(state.yaw) * Math.cos(state.pitch), Math.sin(state.pitch), -Math.cos(state.yaw) * Math.cos(state.pitch)];
    audio.update(state, Math.max(0, lamp[0] * fwd[0] + lamp[1] * fwd[1] + lamp[2] * fwd[2]) ** 6);
    requestAnimationFrame(frame);
  }
  slider.value = state.time;
  requestAnimationFrame(ms => {
    if (!params.has('rain')) clearRainAt = ms + LAUNCH_RAIN_MS;   // ?rain=1 / ?rain=0 hold their weather
    if (!params.has('t')) {             // ?t= is a deep link to a still frame
      setPlaying(true);
      holdUntil = ms + LAUNCH_HOLD_MS;
    }
    frame(ms);
  });
  /* used by info.js before it opens a modal */
  const quiet = () => {
    showControls(false); showInspect(false); setCalibrating(false);
    held.clear(); pointers.clear(); vel = [0, 0]; down = null;
  };
  window.viewer = { state, engine, config, quiet };
})();
