/* Greene St & W Houston St — 360° viewer. Pure WebGL2, no external deps. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const DEG = Math.PI/180, TAU = Math.PI*2;
const clamp = (x,a,b) => Math.min(b,Math.max(a,x));
const lerp = (a,b,t) => a+(b-a)*t;
const sstep = (a,b,x) => { const t = clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const LS_KEY = 'greene360.cfg.v1';
const DEBUG = /[?&]debug/.test(location.search);

function fatal(msg){ const f = $('fatal'); f.hidden = false; f.innerHTML = msg; $('loader').classList.add('done'); }
const canvas = $('gl');
const gl = canvas.getContext('webgl2', { antialias:false, alpha:false, powerPreference:'high-performance', preserveDrawingBuffer:DEBUG });
if(!gl){ fatal('This viewer needs WebGL 2.<br>Please use a current Chrome, Edge, Firefox or Safari.'); return; }
const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
if(maxTex < 4096){ fatal('GPU max texture size is '+maxTex+' (&lt; 4096). Cannot display the panorama.'); return; }
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');

/* ------------------------------------------------------------------ shaders */
function compile(type, src){
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if(!gl.getShaderParameter(s, gl.COMPILE_STATUS)){ const l = gl.getShaderInfoLog(s); console.error('Shader compile error:\n'+l); throw new Error('Shader compile error: '+l); }
  return s;
}
function program(vs, fs){
  const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p, gl.LINK_STATUS)){ const l = gl.getProgramInfoLog(p); console.error('Link error:\n'+l); throw new Error('Program link error: '+l); }
  const cache = {};
  p.u = n => (n in cache) ? cache[n] : (cache[n] = gl.getUniformLocation(p, n));
  return p;
}
let progMain, progPart;
try{
  progMain = program(SHADERS.vsQuad, SHADERS.fsMain);
  progPart = program(SHADERS.vsPart, SHADERS.fsPart);
}catch(e){ fatal('Shader error — see console.<pre style="text-align:left;white-space:pre-wrap;font-size:11px">'+String(e.message).slice(0,1500)+'</pre>'); return; }

const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
const vaoQuad = gl.createVertexArray(); gl.bindVertexArray(vaoQuad);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);

// particle attribute buffer (shared by sun motes / lamp motes / steam)
const NP = 520;
const pdata = new Float32Array(NP*8);
const gauss = () => { let u=0,v=0; while(!u) u=Math.random(); v=Math.random(); return Math.sqrt(-2*Math.log(u))*Math.cos(TAU*v); };
for(let i=0;i<NP;i++){
  const o = i*8;
  pdata[o]=gauss(); pdata[o+1]=gauss()*.7; pdata[o+2]=gauss(); pdata[o+3]=Math.random();
  pdata[o+4]=Math.random(); pdata[o+5]=.5+Math.random()*1.5; pdata[o+6]=.15+Math.random()*.5; pdata[o+7]=Math.random();
}
const vaoPart = gl.createVertexArray(); gl.bindVertexArray(vaoPart);
const pbuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pbuf); gl.bufferData(gl.ARRAY_BUFFER, pdata, gl.STATIC_DRAW);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,4,gl.FLOAT,false,32,0);
gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,4,gl.FLOAT,false,32,16);
gl.bindVertexArray(null);

/* ------------------------------------------------------------------ config */
let cfg = null, cfgDefault = null;
async function loadConfig(){
  const r = await fetch('assets/config.json'); cfgDefault = await r.json();
  cfg = JSON.parse(JSON.stringify(cfgDefault));
  try{ const o = JSON.parse(localStorage.getItem(LS_KEY)||'null'); if(o && o.version === cfg.version) cfg = o; }catch(e){}
}

/* ------------------------------------------------------------------ textures */
const tex4 = [], tex8 = [], loading8 = new Set();
let texDepth, texSky, texGround, depth16 = null, DW = 4096, DH = 2048;
let loadedCount = 0, loadTotal = 8;
function progress(label){ loadedCount++; $('ldBar').style.width = (loadedCount/loadTotal*100)+'%'; if(label) $('ldNote').textContent = label; }
async function bitmap(url){
  const r = await fetch(url); if(!r.ok) throw new Error('HTTP '+r.status+' '+url);
  return createImageBitmap(await r.blob(), { colorSpaceConversion:'none', premultiplyAlpha:'none' });
}
function upload(bmp, { mips, filter, wrapS }){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS || gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if(mips){
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if(aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  } else {
    const f = filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  }
  return t;
}
async function loadAssets(){
  const ids = cfg.presets.map(p => p.id);
  // data layers first (depth is also read back on the CPU for anchors / calibration)
  const dbmp = await bitmap('assets/mask_depth_rg.png');
  DW = dbmp.width; DH = dbmp.height;
  const c = document.createElement('canvas'); c.width = DW; c.height = DH;
  const cx = c.getContext('2d', { willReadFrequently:true, colorSpace:'srgb' }); cx.drawImage(dbmp, 0, 0);
  const px = cx.getImageData(0, 0, DW, DH).data;
  depth16 = new Uint16Array(DW*DH);
  for(let i=0;i<DW*DH;i++) depth16[i] = px[i*4+2] > 127 ? 65535 : (px[i*4] << 8) | px[i*4+1];
  texDepth = upload(dbmp, { mips:false, filter:'nearest' }); dbmp.close(); progress('depth');
  const sb = await bitmap('assets/mask_sky.png'); texSky = upload(sb, { mips:false, filter:'linear' }); sb.close(); progress('sky mask');
  const gb = await bitmap('assets/mask_ground.png'); texGround = upload(gb, { mips:false, filter:'linear' }); gb.close(); progress('ground mask');
  const order = [2,3,1,0]; // golden first
  await Promise.all(order.map(async i => {
    const b = await bitmap('assets/pano_'+ids[i]+'_4k.webp');
    tex4[i] = upload(b, { mips:true }); b.close(); progress(ids[i]);
  }));
}
const texFor = i => tex8[i] || tex4[i];

let hd = false;
async function syncHD(a, b){
  if(!hd) return;
  const need = new Set([a,b]);
  for(let i=0;i<4;i++) if(!need.has(i) && tex8[i]){ gl.deleteTexture(tex8[i]); tex8[i] = null; }
  for(const i of need){
    if(tex8[i] || loading8.has(i)) continue;
    loading8.add(i);
    try{
      const bm = await bitmap('assets/pano_'+cfg.presets[i].id+'_8k.webp');
      if(hd && !tex8[i]) tex8[i] = upload(bm, { mips:true });
      bm.close();
    }catch(e){ console.warn('8K load failed', e); }
    loading8.delete(i);
  }
}

/* ------------------------------------------------------------------ depth helpers / anchors */
function metresAt(u, v, minSearch){
  if(!depth16) return 100;
  const x0 = Math.floor(((u%1)+1)%1*DW), y0 = clamp(Math.floor(v*DH), 0, DH-1);
  let best = 65535; const r = minSearch ? 2 : 0;
  for(let dy=-r; dy<=r; dy++) for(let dx=-r; dx<=r; dx++){
    const x = (x0+dx+DW)%DW, y = clamp(y0+dy, 0, DH-1), d = depth16[y*DW+x];
    if(d < best) best = d;
  }
  return best === 65535 ? 150 : best/65534*cfg.depthRangeM;
}
const dirUV = (u,v) => { const th=(u-.5)*TAU, ph=(.5-v)*Math.PI; return [Math.sin(th)*Math.cos(ph), Math.sin(ph), -Math.cos(th)*Math.cos(ph)]; };
const mul = (d,k) => [d[0]*k, d[1]*k, d[2]*k];
const dot3 = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function norm3(a){ const l = Math.hypot(a[0],a[1],a[2])||1; return [a[0]/l,a[1]/l,a[2]/l]; }
function cross3(a,b){ return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; }

const A = {}; // derived anchors (3D, metres)
function rebuild(){
  const L = cfg.lamp;
  A.lampDir = dirUV(L.globe.u, L.globe.v); A.lampDist = metresAt(L.globe.u, L.globe.v, true); A.lampPos = mul(A.lampDir, A.lampDist);
  A.spill = L.spill.map(s => mul(dirUV(s.u,s.v), metresAt(s.u,s.v,false)));
  A.sig = cfg.signals.map(s => { const d = dirUV(s.u,s.v); return { dir:d, pos: mul(d, metresAt(s.u,s.v,true)) }; });
  A.steam = cfg.steam.map(s => { const d = dirUV(s.u,s.v); const m = metresAt(s.u,s.v,false); return { dir:d, dist:m, pos: mul(d,m) }; });
  A.sun = cfg.presets.map(p => dirUV(p.sun.u, p.sun.v));
}

/* ------------------------------------------------------------------ state */
const S = {
  yaw: cfg_default_yaw(), pitch: 3, fov: 72, vyaw: 0, vpitch: 0, vfov: 0,
  pos: 2.0,                 // timeline position 0..4 (0 morning,1 noon,2 golden,3 night, 4=wrap to morning)
  playing: false, rain: 0, rainTarget: 0, breath: 0, anim: null,
  opt: { drops:false, motes:true, clouds:true, steam:true, micro:true, bloom:.35, speed:7, scale:1 },
  time: 0, override: null
};
function cfg_default_yaw(){ return 0; }

const TOD = {
  cloudCol:[[1,.93,.9],[1,1,1],[1,.78,.62],[.5,.58,.78]],
  cloudAmt:[.30,.30,.34,.16],
  fog:[[.62,.66,.74],[.72,.76,.82],[.6,.54,.52],[.07,.09,.16]],
  dayLum:[.7,1,.75,.25],
  sunMotes:[.9,.06,1,0],
  lampMotes:[0,0,.15,1],
  steam:[1,.3,.55,.9],
  steamCol:[[.80,.82,.86],[.88,.90,.92],[.90,.72,.55],[.34,.28,.24]],
  moteCol:[[1,.85,.65],[1,.95,.85],[1,.70,.40],[0,0,0]],
  lampN:[0,0,.35,1], nightN:[0,0,.15,1], sigN:[.28,.22,.5,1],
  segTint:[[1,.99,.97],[1.07,.96,.82],[.88,.92,1.1],[1,.92,.90]]
};
const mix = (a,b,t) => Array.isArray(a) ? a.map((x,i)=>lerp(x,b[i],t)) : lerp(a,b,t);
function seg(pos){ const p = ((pos%4)+4)%4, a = Math.floor(p)%4; return { a, b:(a+1)%4, s:p-Math.floor(p) }; }
function todAt(pos){
  const { a, b, s } = seg(pos), t = s*s*(3-2*s);
  const o = { a, b, s };
  for(const k of ['cloudCol','cloudAmt','fog','dayLum','sunMotes','lampMotes','steam','steamCol','moteCol','sigN']) o[k] = mix(TOD[k][a], TOD[k][b], t);
  const td = sstep(.30,.95,s);                  // lights come alive a beat after the sky
  o.lampN = lerp(TOD.lampN[a], TOD.lampN[b], td);
  o.nightN = lerp(TOD.nightN[a], TOD.nightN[b], td);
  o.tint = TOD.segTint[a];
  const sa = cfg.presets[a].sun, sb = cfg.presets[b].sun;
  o.sunDir = norm3(mix(A.sun[a], A.sun[b], t));
  return o;
}
const mins = () => { const m = cfg.presets.map(p=>p.minutes); m.push(m[0]+1440); return m; };
function posToMin(pos){ const { a, s } = seg(pos), m = mins(); return m[a] + (m[a+1]-m[a])*s; }
function minToPos(mn){ const m = mins(); for(let a=0;a<3;a++) if(mn <= m[a+1]) return a + (mn-m[a])/(m[a+1]-m[a]); return 3; }
const fmtClock = mn => { mn = ((Math.round(mn)%1440)+1440)%1440; return String(Math.floor(mn/60)).padStart(2,'0')+':'+String(mn%60).padStart(2,'0'); };

/* ------------------------------------------------------------------ micro animation sims */
const lamp = { I:1, target:1, seq:null, segEnd:0, idx:0, nextBurst:4 };
function rnd(a,b){ return a + Math.random()*(b-a); }
function simLamp(t, dt){
  if(lamp.seq){
    if(t >= lamp.segEnd){
      lamp.idx++;
      if(lamp.idx >= lamp.seq.length){ lamp.seq = null; lamp.target = 1; lamp.nextBurst = t + rnd(cfg.lamp.flickerMinS, cfg.lamp.flickerMaxS); }
      else { const sg = lamp.seq[lamp.idx]; lamp.target = sg.v; lamp.segEnd = t + sg.d; PanoAudio.crackle(); }
    }
  } else if(t >= lamp.nextBurst){
    const n = 6 + Math.floor(Math.random()*9), seq = [];
    for(let i=0;i<n;i++) seq.push({ d: rnd(.025,.15), v: Math.random()<.55 ? rnd(.03,.35) : rnd(.7,1.18) });
    seq.push({ d:.2, v:1 }); lamp.seq = seq; lamp.idx = 0; lamp.target = seq[0].v; lamp.segEnd = t + seq[0].d; PanoAudio.crackle();
  }
  lamp.I += (lamp.target - lamp.I) * (1 - Math.exp(-dt*70));
  lamp.I = Math.max(0, lamp.I + (Math.sin(t*37)*.004));
}
const SIG = { green:[.25,1,.5], amber:[1,.75,.15], red:[1,.14,.1], hand:[1,.52,.12], walk:[.85,.95,1] };
function sigColor(i, t){
  const s = cfg.signals[i], ph = ((t + s.phase) % 26 + 26) % 26;
  if(s.kind === 'ped'){
    if(ph < 12) return ph > 9 && (Math.floor(t*3)%2) ? [0,0,0] : SIG.hand;   // hand, blinking at the end
    return SIG.walk;
  }
  if(ph < 12) return SIG.green;
  if(ph < 14) return (Math.floor(t*2)%2) ? SIG.amber : [SIG.amber[0]*.4,SIG.amber[1]*.4,SIG.amber[2]*.4];
  return SIG.red;
}
const tv = [{ f:.5, target:.5, next:0 }, { f:.5, target:.5, next:0 }];
function simTV(t, dt){
  tv.forEach((w,i) => {
    if(t > w.next){ w.target = rnd(.05,1); w.next = t + rnd(.25,1.4); }
    w.f += (w.target - w.f) * (1 - Math.exp(-dt*7));
  });
}

/* ------------------------------------------------------------------ camera */
function basis(){
  const y = S.yaw*DEG, p = S.pitch*DEG, cp = Math.cos(p);
  const f = [Math.sin(y)*cp, Math.sin(p), -Math.cos(y)*cp];
  const r = [Math.cos(y), 0, Math.sin(y)];
  const u = cross3(r, f);
  return { f, r, u };
}
function screenToDir(px, py){
  const w = canvas.clientWidth, h = canvas.clientHeight, t = Math.tan(S.fov*DEG/2), b = basis();
  const nx = (px/w*2-1)*t*(w/h), ny = -(py/h*2-1)*t;
  return norm3([b.f[0]+b.r[0]*nx+b.u[0]*ny, b.f[1]+b.r[1]*nx+b.u[1]*ny, b.f[2]+b.r[2]*nx+b.u[2]*ny]);
}
function dirToScreen(d){
  const w = canvas.clientWidth, h = canvas.clientHeight, t = Math.tan(S.fov*DEG/2), b = basis();
  const z = dot3(d,b.f); if(z <= .02) return null;
  return [ (dot3(d,b.r)/(z*t*(w/h))*.5+.5)*w, (1-(dot3(d,b.u)/(z*t)*.5+.5))*h ];
}
const dirToUV = d => [ Math.atan2(d[0], -d[2])/TAU+.5, .5-Math.asin(clamp(d[1],-1,1))/Math.PI ];
function resetView(){ S.yaw = cfg.view.yawDeg; S.pitch = cfg.view.pitchDeg; S.fov = cfg.view.fov; S.vyaw = S.vpitch = S.vfov = 0; }

/* ------------------------------------------------------------------ resize */
let dpr = 1;
function resize(){
  dpr = Math.min(window.devicePixelRatio||1, matchMedia('(pointer:coarse)').matches ? 1.5 : 2) * S.opt.scale;
  const w = Math.max(2, Math.floor(canvas.clientWidth*dpr)), h = Math.max(2, Math.floor(canvas.clientHeight*dpr));
  if(canvas.width !== w || canvas.height !== h){ canvas.width = w; canvas.height = h; }
}
addEventListener('resize', resize);

/* ------------------------------------------------------------------ input */
const ptrs = new Map(); let pinch0 = 0, fov0 = 0, downPos = null, moved = 0;
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x:e.clientX, y:e.clientY });
  canvas.classList.add('drag'); downPos = [e.clientX, e.clientY]; moved = 0; S.vyaw = S.vpitch = 0;
  if(ptrs.size === 2){ const [a,b] = [...ptrs.values()]; pinch0 = Math.hypot(a.x-b.x, a.y-b.y); fov0 = S.fov; }
});
canvas.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId); if(!p) return;
  const dx = e.clientX-p.x, dy = e.clientY-p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx)+Math.abs(dy);
  if(ptrs.size === 2){
    const [a,b] = [...ptrs.values()]; const d = Math.hypot(a.x-b.x, a.y-b.y);
    S.fov = clamp(fov0*pinch0/Math.max(d,1), cfg.view.fovMin, cfg.view.fovMax); return;
  }
  const dpp = S.fov/canvas.clientHeight;
  S.yaw -= dx*dpp; S.pitch = clamp(S.pitch + dy*dpp, -89, 89);
  S.vyaw = lerp(S.vyaw, -dx*dpp*60, .5); S.vpitch = lerp(S.vpitch, dy*dpp*60, .5);
});
const endPtr = e => {
  ptrs.delete(e.pointerId); if(!ptrs.size) canvas.classList.remove('drag');
  if(downPos && moved < 5 && !$('calib').hidden && e.type === 'pointerup') calPick(e.clientX, e.clientY);
  downPos = null;
};
canvas.addEventListener('pointerup', endPtr); canvas.addEventListener('pointercancel', endPtr);
canvas.addEventListener('wheel', e => { e.preventDefault(); S.vfov += Math.sign(e.deltaY)*Math.min(Math.abs(e.deltaY),120)*.012; }, { passive:false });
canvas.addEventListener('dblclick', () => { if($('calib').hidden) resetView(); });
const keys = new Set();
addEventListener('keydown', e => {
  if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
  const k = e.key.toLowerCase();
  if(k.startsWith('arrow')){ keys.add(k); e.preventDefault(); return; }
  if(k === ' ' ){ e.preventDefault(); togglePlay(); }
  else if(k === '+' || k === '=') S.vfov -= 2; else if(k === '-' || k === '_') S.vfov += 2;
  else if(k === 'r' || k === '0') resetView();
  else if(k === 'f') toggleFull();
  else if(k === 'w') setWeather(S.rainTarget ? 0 : 1);
  else if(k === 'm') toggleSound();
  else if(k === 'h') toggleDock();
  else if(k === 'c') toggleCal();
  else if('1234'.includes(k) && k.length === 1) gotoPreset(+k-1);
});
addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
function toggleFull(){ const d = document.documentElement; if(!document.fullscreenElement) (d.requestFullscreen||d.webkitRequestFullscreen).call(d).catch(()=>{}); else document.exitFullscreen(); }

/* ------------------------------------------------------------------ UI */
function buildUI(){
  const box = $('presets');
  cfg.presets.forEach((p,i) => {
    const b = document.createElement('button'); b.dataset.i = i; b.innerHTML = '<b>'+p.label+'</b><small>'+p.time+'</small>';
    b.onclick = () => gotoPreset(i); box.appendChild(b);
  });
  const sl = $('tod'); sl.min = cfg.presets[0].minutes; sl.max = cfg.presets[3].minutes;
  sl.addEventListener('input', () => { S.anim = null; S.playing = false; syncPlay(); S.pos = minToPos(+sl.value); });
  $('btnPlay').onclick = togglePlay;
  $('btnFull').onclick = toggleFull;
  $('btnSet').onclick = () => { $('drawer').hidden = !$('drawer').hidden; $('help').hidden = true; };
  $('btnHelp').onclick = () => { $('help').hidden = !$('help').hidden; $('drawer').hidden = true; };
  $('dockToggle').onclick = toggleDock; $('dockOpen').onclick = toggleDock;
  document.querySelectorAll('#weatherSeg button').forEach(b => b.onclick = () => setWeather(+b.dataset.w));
  $('btnSound').onclick = toggleSound;
  $('optHD').onchange = e => { hd = e.target.checked; if(hd){ const s = seg(S.pos); syncHD(s.a, s.b); } else { for(let i=0;i<4;i++) if(tex8[i]){ gl.deleteTexture(tex8[i]); tex8[i] = null; } } };
  if(maxTex < 8192){ $('optHD').disabled = true; $('hdNote').textContent = 'GPU max '+maxTex+'px'; }
  else if(matchMedia('(pointer:coarse)').matches) $('hdNote').textContent = 'May crash phones';
  const bind = (id, key, isBool) => { const el = $(id); el.oninput = el.onchange = () => { S.opt[key] = isBool ? el.checked : +el.value; if(key==='scale') resize(); }; };
  bind('optDrops','drops',1); bind('optMotes','motes',1); bind('optClouds','clouds',1); bind('optSteam','steam',1); bind('optMicro','micro',1);
  bind('optBloom','bloom'); bind('optSpeed','speed'); bind('optScale','scale');
  $('btnCal').onclick = toggleCal;
  buildCal();
}
function syncPlay(){ $('icoPlay').hidden = S.playing; $('icoPause').hidden = !S.playing; }
function togglePlay(){ S.playing = !S.playing; S.anim = null; syncPlay(); }
function toggleDock(){ const d = $('dock'); const c = d.classList.toggle('collapsed'); $('dockOpen').classList.toggle('hidden', !c); }
function setWeather(w){
  S.rainTarget = w;
  document.querySelectorAll('#weatherSeg button').forEach(b => b.classList.toggle('on', +b.dataset.w === w));
}
function toggleSound(){
  PanoAudio.setEnabled(!PanoAudio.enabled);
  $('btnSound').querySelector('span').textContent = PanoAudio.enabled ? 'Sound on' : 'Sound off';
  $('btnSound').classList.toggle('on', PanoAudio.enabled);
}
function gotoPreset(i){
  S.playing = false; syncPlay();
  const cur = ((S.pos%4)+4)%4; let to = i;
  S.anim = { from:cur, to, t0:performance.now()/1000, dur: 1.9 };
}
function updateDock(){
  const mn = posToMin(S.pos); $('clock').textContent = fmtClock(mn);
  const sl = $('tod'); if(document.activeElement !== sl || S.playing || S.anim) sl.value = clamp(mn, +sl.min, +sl.max);
  const p = ((S.pos%4)+4)%4;
  document.querySelectorAll('#presets button').forEach((b,i) => b.classList.toggle('on', Math.abs(p-i) < .06));
}

/* ------------------------------------------------------------------ calibration / pin mode */
let calPickUV = null, calPins = true;
const CAL_FIELDS = [];
function calTargets(){
  const t = [['lamp.globe','Lamp globe'], ['lamp.spill.0','Lamp spill: '+cfg.lamp.spill[0].name], ['lamp.spill.1','Lamp spill: '+cfg.lamp.spill[1].name]];
  cfg.signals.forEach((s,i) => t.push(['signals.'+i, 'Signal: '+s.name]));
  cfg.steam.forEach((s,i) => t.push(['steam.'+i, 'Steam vent: '+s.name]));
  cfg.tv.forEach((s,i) => t.push(['tv.'+i, 'TV window: '+s.name+' (centre)']));
  cfg.presets.forEach((s,i) => t.push(['sun.'+i, 'Sun dir: '+s.label]));
  return t;
}
function buildCal(){
  const sel = $('calTarget'); sel.innerHTML = '';
  calTargets().forEach(([v,l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o); });
  const box = $('calSliders'); box.innerHTML = '';
  const add = (label, obj, key, min, max, step) => {
    const l = document.createElement('label'); l.className = 'rg'; const s = document.createElement('span'); s.textContent = label+': '+(+obj[key]).toFixed(2);
    const i = document.createElement('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = obj[key];
    i.oninput = () => { obj[key] = +i.value; s.textContent = label+': '+(+i.value).toFixed(2); saveCfg(); rebuild(); };
    l.append(s, i); box.appendChild(l);
  };
  add('Lamp intensity', cfg.lamp, 'intensity', 0, 1.5, .01); add('Lamp glow (deg)', cfg.lamp, 'glowDeg', .3, 3, .05); add('Lamp spill radius (m)', cfg.lamp, 'radiusM', 2, 16, .1);
  cfg.signals.forEach(s => add('Signal size: '+s.name, s, 'sizeDeg', .2, 1.5, .05));
  cfg.steam.forEach(s => { add('Steam intensity: '+s.name, s, 'intensity', 0, 2, .05); add('Steam scale: '+s.name, s, 'scale', .3, 8, .1); });
  cfg.tv.forEach(s => add('TV intensity: '+s.name, s, 'intensity', 0, 2, .05));
}
function saveCfg(){ try{ localStorage.setItem(LS_KEY, JSON.stringify(cfg)); }catch(e){} }
function toggleCal(){ const c = $('calib'); c.hidden = !c.hidden; $('drawer').hidden = true; if(c.hidden) $('marks').innerHTML = ''; }
function calPick(px, py){
  const d = screenToDir(px, py), uv = dirToUV(d); calPickUV = uv;
  const m = metresAt(uv[0], uv[1], false);
  $('calRead').textContent =
    'u = '+uv[0].toFixed(4)+'   v = '+uv[1].toFixed(4)+'\nyaw = '+((uv[0]-.5)*360).toFixed(2)+'°   pitch = '+((.5-uv[1])*180).toFixed(2)+'°\n'+
    'depth = '+(m>=cfg.depthRangeM*.999?'sky':m.toFixed(2)+' m')+'\npixel(8K) = '+Math.floor(uv[0]*8192)+', '+Math.floor(uv[1]*4096);
}
$('calApply').onclick = () => {
  if(!calPickUV) return;
  const v = $('calTarget').value; const [u0, v0] = calPickUV; const r4 = x => Math.round(x*1e4)/1e4;
  if(v === 'lamp.globe'){ cfg.lamp.globe.u = r4(u0); cfg.lamp.globe.v = r4(v0); }
  else if(v.startsWith('lamp.spill.')){ const s = cfg.lamp.spill[+v.split('.')[2]]; s.u = r4(u0); s.v = r4(v0); }
  else if(v.startsWith('signals.')){ const s = cfg.signals[+v.split('.')[1]]; s.u = r4(u0); s.v = r4(v0); }
  else if(v.startsWith('steam.')){ const s = cfg.steam[+v.split('.')[1]]; s.u = r4(u0); s.v = r4(v0); }
  else if(v.startsWith('tv.')){ const s = cfg.tv[+v.split('.')[1]]; s.u = r4(u0); s.v = r4(v0); }
  else if(v.startsWith('sun.')){ const s = cfg.presets[+v.split('.')[1]].sun; s.u = r4(u0); s.v = r4(v0); }
  saveCfg(); rebuild();
};
$('calPins').onclick = e => { calPins = !calPins; e.target.classList.toggle('on', calPins); if(!calPins) $('marks').innerHTML = ''; };
$('calReset').onclick = () => { localStorage.removeItem(LS_KEY); cfg = JSON.parse(JSON.stringify(cfgDefault)); rebuild(); buildCal(); };
const cfgText = () => JSON.stringify(cfg, null, 2);
$('calCopy').onclick = async () => { try{ await navigator.clipboard.writeText(cfgText()); $('calCopy').textContent = 'Copied ✓'; }catch(e){ const t = document.createElement('textarea'); t.value = cfgText(); document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); $('calCopy').textContent = 'Copied ✓'; } setTimeout(()=>$('calCopy').textContent='Copy config.json',1500); };
$('calDl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([cfgText()], { type:'application/json' })); a.download = 'config.json'; a.click(); };
function drawMarks(){
  if($('calib').hidden || !calPins){ return; }
  const pts = [['lamp', A.lampDir], ...A.spill.map((p,i)=>['spill '+cfg.lamp.spill[i].name, norm3(p)]),
    ...A.sig.map((s,i)=>[cfg.signals[i].name, s.dir]), ...A.steam.map((s,i)=>['steam '+cfg.steam[i].name, s.dir]),
    ...cfg.tv.map((t,i)=>['tv '+t.name, dirUV(t.u,t.v)])];
  const m = $('marks'); if(m.children.length !== pts.length+ (calPickUV?1:0)){ m.innerHTML = ''; for(let i=0;i<pts.length+(calPickUV?1:0);i++){ const e = document.createElement('i'); e.appendChild(document.createElement('b')); m.appendChild(e); } }
  if(calPickUV) pts.push(['picked', dirUV(calPickUV[0], calPickUV[1])]);
  pts.forEach(([n,d],i) => { const e = m.children[i]; const s = dirToScreen(d); if(!s){ e.style.display = 'none'; return; } e.style.display = ''; e.style.left = s[0]+'px'; e.style.top = s[1]+'px'; e.firstChild.textContent = n; });
}

/* ------------------------------------------------------------------ frame */
const f3 = (loc, a) => gl.uniform3f(loc, a[0], a[1], a[2]);
let lastT = 0, fpsAcc = 0, fpsN = 0, lastSeg = '';
const flat = arr => Float32Array.from(arr.flat());

function frame(nowMs){
  const now = nowMs/1000; let dt = Math.min(.1, now-lastT); lastT = now;
  tick(now, dt); render(now);
  if(!DEBUG || !window.__stop) requestAnimationFrame(frame);
}
let simT = 0;
function tick(now, dt){
  simT = S.override != null ? S.override : now; S.time = simT;
  // camera inertia
  const k = (keys.has('arrowleft')?-1:0) + (keys.has('arrowright')?1:0), kv = (keys.has('arrowup')?1:0) + (keys.has('arrowdown')?-1:0);
  const speed = S.fov*.9;
  if(k || kv){ S.yaw += k*speed*dt; S.pitch = clamp(S.pitch + kv*speed*dt, -89, 89); S.vyaw = S.vpitch = 0; }
  if(!ptrs.size){
    S.yaw += S.vyaw*dt; S.pitch = clamp(S.pitch + S.vpitch*dt, -89, 89);
    const damp = Math.exp(-dt*4.2); S.vyaw *= damp; S.vpitch *= damp; if(Math.abs(S.vyaw)<.01) S.vyaw = 0; if(Math.abs(S.vpitch)<.01) S.vpitch = 0;
  }
  S.yaw = ((S.yaw+180)%360+360)%360-180;
  if(S.vfov){ S.fov = clamp(S.fov + S.vfov*.35, cfg.view.fovMin, cfg.view.fovMax); S.vfov *= Math.exp(-dt*8); if(Math.abs(S.vfov)<.01) S.vfov = 0; }
  // timeline
  S.breath *= Math.exp(-dt*1.8);
  if(S.anim){
    const k2 = clamp((performance.now()/1000 - S.anim.t0)/S.anim.dur, 0, 1), e = k2*k2*(3-2*k2);
    S.pos = lerp(S.anim.from, S.anim.to, e); S.breath = Math.max(S.breath, Math.sin(Math.PI*k2)*.55);
    if(k2 >= 1){ S.pos = S.anim.to; S.anim = null; }
  } else if(S.playing){
    S.pos = ((S.pos + dt/S.opt.speed)%4+4)%4;
  }
  S.rain += (S.rainTarget - S.rain) * (1 - Math.exp(-dt*1.1));
  simLamp(simT, dt); simTV(simT, dt);
  updateDock();
  const sg = seg(S.pos); const key = sg.a+','+sg.b; if(key !== lastSeg){ lastSeg = key; syncHD(sg.a, sg.b); }
  // fps
  fpsAcc += dt; fpsN++; if(fpsAcc > .5){ $('fps').textContent = Math.round(fpsN/fpsAcc)+' fps · '+canvas.width+'×'+canvas.height; fpsAcc = fpsN = 0; }
}

function render(now){
  resize();
  const W = canvas.width, H = canvas.height, T = simT;
  const tod = todAt(S.pos), b = basis(), tanH = Math.tan(S.fov*DEG/2);
  gl.viewport(0,0,W,H); gl.disable(gl.BLEND);
  gl.useProgram(progMain); gl.bindVertexArray(vaoQuad);
  const u = progMain.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texFor(tod.a)); gl.uniform1i(u('uA'), 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texFor(tod.b)); gl.uniform1i(u('uB'), 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texDepth); gl.uniform1i(u('uDepth'), 2);
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texSky); gl.uniform1i(u('uSky'), 3);
  gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, texGround); gl.uniform1i(u('uGround'), 4);
  gl.uniform2f(u('uRes'), W, H);
  f3(u('uF'), b.f); f3(u('uR'), b.r); f3(u('uU'), b.u);
  gl.uniform1f(u('uTan'), tanH); gl.uniform1f(u('uTime'), T); gl.uniform1f(u('uYaw'), S.yaw);
  gl.uniform1f(u('uS'), tod.s); f3(u('uTint'), tod.tint);
  gl.uniform1f(u('uBreath'), S.breath); gl.uniform1f(u('uBloom'), S.opt.bloom);
  gl.uniform1f(u('uRain'), S.rain); gl.uniform1f(u('uDrops'), S.opt.drops ? 1 : 0);
  gl.uniform1f(u('uRange'), cfg.depthRangeM); gl.uniform1f(u('uCamH'), cfg.camHeightM);
  const micro = S.opt.micro ? 1 : 0;
  gl.uniform1f(u('uNight'), tod.nightN*micro); gl.uniform1f(u('uSigN'), tod.sigN*micro); gl.uniform1f(u('uLampN'), tod.lampN*micro);
  f3(u('uCloudCol'), tod.cloudCol); f3(u('uFog'), tod.fog);
  gl.uniform1f(u('uCloudAmt'), tod.cloudAmt*(S.opt.clouds?1:0)); gl.uniform1f(u('uDayLum'), tod.dayLum);
  gl.uniform1f(u('uZenith'), S.opt.zen ?? 7); gl.uniform1f(u('uAtmos'), S.opt.clouds ? 1 : 0);
  // lamp
  const Leff = 1 + (lamp.I-1)*cfg.lamp.intensity;
  f3(u('uLampDir'), A.lampDir); f3(u('uLampPos'), A.lampPos);
  gl.uniform1f(u('uLampI'), Leff); gl.uniform1f(u('uLampGlow'), cfg.lamp.glowDeg); gl.uniform1f(u('uLampR'), cfg.lamp.radiusM);
  gl.uniform3fv(u('uSpillP'), flat(A.spill));
  gl.uniform1fv(u('uSpillR'), Float32Array.from(cfg.lamp.spill.map(s=>s.radiusM)));
  gl.uniform1fv(u('uSpillW'), Float32Array.from(cfg.lamp.spill.map(s=>s.weight)));
  // signals + reflective emitters
  const sc = cfg.signals.map((s,i) => { const c = sigColor(i, T); return c; });
  gl.uniform3fv(u('uSigDir'), flat(A.sig.map(s=>s.dir)));
  gl.uniform3fv(u('uSigC'), flat(sc));
  gl.uniform1fv(u('uSigR'), Float32Array.from(cfg.signals.map(s => s.sizeDeg*DEG)));
  const warm = [1,.72,.4], lampRefl = warm.map(x => x*Math.min(Leff,1.3)*tod.lampN*micro*.9);
  gl.uniform3fv(u('uLP'), flat([A.lampPos, ...A.sig.map(s=>s.pos)]));
  gl.uniform3fv(u('uLC'), flat([lampRefl, ...sc.map(c => c.map(x => x*.55*tod.sigN*micro))]));
  gl.uniform4fv(u('uTv'), flat(cfg.tv.map(t => [t.u, t.v, t.hw, t.hh])));
  gl.uniform1fv(u('uTvF'), Float32Array.from(tv.map((w,i) => .35 + (w.f-.35)*cfg.tv[i].intensity)));
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // ---- particles
  gl.useProgram(progPart); gl.bindVertexArray(vaoPart); const p = progPart.u;
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texDepth); gl.uniform1i(p('uDepth'), 2);
  gl.uniform1f(p('uTime'), T); gl.uniform1f(p('uAspect'), W/H); gl.uniform1f(p('uTan'), tanH);
  gl.uniform1f(p('uCamH'), cfg.camHeightM); gl.uniform1f(p('uRange'), cfg.depthRangeM);
  gl.uniform1f(p('uPxPerRad'), H/(2*tanH));
  f3(p('uF'), b.f); f3(p('uR'), b.r); f3(p('uU'), b.u); f3(p('uSunDir'), tod.sunDir); f3(p('uLampPos'), A.lampPos);
  gl.enable(gl.BLEND);
  if(S.opt.steam){
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform1i(p('uMode'), 2);
    f3(p('uCol'), tod.steamCol);
    A.steam.forEach((v,i) => {
      f3(p('uVentPos'), v.pos); gl.uniform1f(p('uVentScale'), cfg.steam[i].scale);
      gl.uniform1f(p('uAmt'), .20*tod.steam*cfg.steam[i].intensity*(1+.5*S.rain));
      gl.drawArrays(gl.POINTS, 0, 70);
    });
  }
  if(S.opt.motes){
    gl.blendFunc(gl.ONE, gl.ONE);
    const wSun = tod.sunMotes*(1-.6*S.rain), wLamp = tod.lampMotes*micro;
    if(wSun > .01){ gl.uniform1i(p('uMode'), 0); f3(p('uCol'), tod.moteCol); gl.uniform1f(p('uAmt'), .65*wSun); gl.drawArrays(gl.POINTS, 0, 500); }
    if(wLamp > .01){ gl.uniform1i(p('uMode'), 1); f3(p('uCol'), [1,.78,.5]); gl.uniform1f(p('uAmt'), .8*wLamp*clamp(Leff,.15,1.2)); gl.drawArrays(gl.POINTS, 0, 200); }
  }
  gl.disable(gl.BLEND); gl.bindVertexArray(null);

  // audio + overlay
  const look = Math.max(0, dot3(b.f, A.lampDir));
  PanoAudio.update({ rain: S.rain, buzz: clamp(lamp.I,0,1.2)*(.25+.75*Math.pow(look,6)), day: tod.dayLum, night: clamp(tod.lampN*1.2,0,1) }, T);
  drawMarks();
  const err = gl.getError(); if(err && !render.warned){ render.warned = true; console.warn('GL error', err); }
}

/* ------------------------------------------------------------------ boot */
async function boot(){
  try{
    await loadConfig();
    Object.assign(S, { pitch: cfg.view.pitchDeg, fov: cfg.view.fov, yaw: cfg.view.yawDeg });
    buildUI();
    await loadAssets();
    rebuild();
    // self-check of the depth pack (R+G decode / 520 m range): nadir row must equal camera height
    const nadir = metresAt(.5, 1-.5/DH, false), skyFrac = (() => { let n=0; for(let i=0;i<depth16.length;i+=7) if(depth16[i]===65535) n++; return n/(depth16.length/7); })();
    console.log('[viewer] depth self-check: nadir = '+nadir.toFixed(2)+' m (camera height '+cfg.camHeightM+' m), sky fraction '+skyFrac.toFixed(3)+', range '+cfg.depthRangeM+' m, MAX_TEXTURE_SIZE '+maxTex);
    console.log('[viewer] anchors (m): lamp '+A.lampDist.toFixed(1)+', steam '+A.steam.map(s=>s.dist.toFixed(1)).join('/'));
    updateDock(); syncPlay(); resize();
    $('loader').classList.add('done');
    requestAnimationFrame(t => { lastT = t/1000; requestAnimationFrame(frame); });
    window.__ready = true;
  }catch(e){
    console.error(e);
    fatal('Could not load the environment.<br><small>'+String(e.message)+'</small><br><br>Open the viewer through <b>start_viewer.bat</b> (a local web server) — browsers block WebGL textures on <code>file://</code>.');
  }
}
window.__pano = { S, get cfg(){ return cfg; }, A, lamp, gl, seg, todAt, setPos(p){ S.anim = null; S.playing = false; S.pos = p; }, setRain(v){ S.rain = S.rainTarget = v; },
  setView(y,p,f){ S.yaw = y; S.pitch = p; if(f) S.fov = f; }, step(t){ S.override = t; tick(t, .016); render(t); }, calPick, metresAt };
boot();
})();
