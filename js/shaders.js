'use strict';
/* GLSL ES 3.00. Equirect convention: u=0.5 is -Z (down Greene St), u grows to the right, v=0 is zenith. */
const COMMON = `
precision highp float;
precision highp int;
const float PI = 3.14159265359;
uniform sampler2D uDepth;      // RG8: high, low byte of 16-bit radial distance
uniform float uMaxM;
vec2 dirToUv(vec3 d){
  return vec2(fract(atan(d.x, -d.z) / (2.0*PI) + 0.5), clamp(0.5 - asin(clamp(d.y,-1.0,1.0)) / PI, 0.0, 1.0));
}
float rawDepth(vec2 uv){
  vec2 b = texture(uDepth, uv).rg * 255.0;
  return floor(b.x + 0.5) * 256.0 + floor(b.y + 0.5);
}
float metres(float raw){ return raw > 65534.5 ? uMaxM : raw / 65534.0 * uMaxM; }
float hash(vec2 p){
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
`;

const PANO_VS = `#version 300 es
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const PANO_FS = `#version 300 es
${COMMON}
out vec4 outColor;
uniform vec2 uRes;
uniform mat3 uRot;
uniform float uTanHalf, uTime;
uniform sampler2D uPanoA, uPanoB, uSkyMask, uGround, uFoliage;
uniform highp sampler2D uIds, uAlpha, uState;   // baked windows: ids + t, coverage + s, per-id state
uniform float uMix;                 // crossfade A -> B
uniform float uAmbient;             // 1 day .. 0.1 night
uniform float uWinReady;
uniform float uRain, uLens, uSway;
uniform float uRainOpacity, uRainSpeed, uCloudSpeed, uCloudOpacity;
uniform vec3 uWind;                  // world direction the wind blows toward
uniform vec3 uCloudLit, uCloudShade, uSmokeTint;
uniform float uLampOn, uFlicker, uNightGlow;
uniform vec3 uLampPos, uSpillPos, uLampDir;
uniform float uLampRad, uSpillRad;
uniform vec2 uChimney;               // u, v of the smoke source
uniform vec4 uSmoke;                 // scale, speed, opacity, windDrift
uniform float uPxRatio, uWinAmt;
uniform vec2 uTint;                  // colour grading of lit windows: distant, mid-ground
uniform float uWinOff, uWinLit;      // how far an off window dims, and the opacity of added light
uniform int uQuadCount;
uniform vec4 uQuadBox[48];           // uMin, vMin, uMax, vMax relative to the first corner
uniform highp sampler2D uQuads;      // one row per quad, 6 RGBA32F texels
uniform vec2 uPed[8];                // aperture corners TL,TR,BR,BL of the two walk signals (uv)
uniform vec3 uPedState;              // hand lit, walking figure lit, unused
uniform vec4 uHalo[8];               // streetlamp globes: direction xyz, distance in metres
uniform float uHaloAmt;
uniform float uCarAmt;               // parked-car lights, 0 by day
uniform vec4 uLampA[12], uLampB[12]; // lens segment ends: direction xyz; A.w radius in metres
uniform vec4 uLampC[12];             // colour, intensity (0 = unused)
uniform vec4 uPool[6], uPoolC[6];    // light on the road: centre x,z and axis; colour, intensity
uniform vec2 uCarH;                  // camera and lamp height above the road
uniform vec4 uBeam[3], uBeamC[3], uBeamS[3];  // forward headlights: bumper x,z + heading; colour, intensity; height, scale, bounce, throw
uniform highp sampler2D uRefl;       // rain reflections, one row per light: mirrored az, el, width, distance | colour, stretch
uniform int uReflCount;
uniform float uCamH, uRipple, uBreakup;
uniform vec3 uSig;                   // red, amber, green intensity
uniform vec2 uSigUv[6];              // red, amber, green lens centres of the two vehicle heads
uniform vec2 uHouse[8];              // their yellow casings, TL,TR,BR,BL (uv)
uniform vec4 uHouseBox[2];           // uMin, vMin, uMax, vMax: canopy sway stays out of here
uniform float uHouseDist;
uniform float uSwayT, uGustT;        // sway and gust clocks, run faster in rain
uniform float uWindRain, uGust;      // rain sway multiplier, gust strength
uniform vec3 uTvColor;
uniform int uMode;                   // 0 beauty 1 sky 2 depth 3 ground 4 foliage 5 window ids
uniform float uMapAlpha;
uniform vec2 uDepthRange;

float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){
  float a = 0.5, s = 0.0;
  for(int i=0;i<4;i++){ s += a*noise(p); p = p*2.03 + 17.1; a *= 0.5; }
  return s;
}
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float disc(vec3 d, vec4 a){
  return 1.0 - smoothstep(a.w*0.65, a.w*1.15, acos(clamp(dot(d, a.xyz), -1.0, 1.0)));
}
vec3 panoMix(vec2 uv, float m){ return mix(texture(uPanoA, uv).rgb, texture(uPanoB, uv).rgb, m); }

vec3 turbo(float x){
  x = clamp(x, 0.0, 1.0);
  vec4 v4 = vec4(1.0, x, x*x, x*x*x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(
    dot(v4, vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234)) + dot(v2, vec2(-152.94239396, 59.28637943)),
    dot(v4, vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333)) + dot(v2, vec2(4.27729857, 2.82956604)),
    dot(v4, vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771)) + dot(v2, vec2(-89.90310912, 27.34824973)));
}

/* noise that repeats every "period" cells in x, for patterns wrapped around an axis */
float pnoise(vec2 p, float period){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  float x0 = mod(i.x, period), x1 = mod(i.x + 1.0, period);
  return mix(mix(hash(vec2(x0,i.y)), hash(vec2(x1,i.y)), f.x), mix(hash(vec2(x0,i.y+1.0)), hash(vec2(x1,i.y+1.0)), f.x), f.y);
}

/* pano pixels from a to uv, across the seam */
vec2 panoPx(vec2 uv, vec2 a){ return vec2(fract(uv.x - a.x + 0.5) - 0.5, uv.y - a.y)*vec2(4096.0, 2048.0); }
vec2 invBilinear(vec2 p, vec2 a, vec2 b, vec2 c, vec2 d);
/* leaves and poles in front of a signal head are at another depth */
bool atHead(vec2 uv){ return abs(metres(rawDepth(uv)) - uHouseDist) < 1.2; }
/* the same test blended over four texels, so a lens cut off by leaves has no stair steps */
float headCover(vec2 uv){
  vec2 t = uv*vec2(4096.0, 2048.0) - 0.5, i = floor(t), f = t - i;
  vec4 s = vec4(0.0);
  for(int k=0;k<4;k++) s[k] = atHead((i + vec2(k & 1, k >> 1) + 0.5)/vec2(4096.0, 2048.0)) ? 1.0 : 0.0;
  return mix(mix(s.x, s.y, f.x), mix(s.z, s.w, f.x), f.y);
}
/* position inside a yellow casing and which head it is; x = -1 outside */
vec3 houseAt(vec2 uv){
  for(int k=0;k<2;k++){
    int o = k*4;
    vec2 p = panoPx(uv, uHouse[o]);
    if(abs(p.x) > 40.0 || abs(p.y) > 60.0) continue;
    vec2 q = invBilinear(p, vec2(0.0), panoPx(uHouse[o+1], uHouse[o]), panoPx(uHouse[o+2], uHouse[o]), panoPx(uHouse[o+3], uHouse[o]));
    if(q.x >= 0.0 && atHead(uv)) return vec3(q, float(k));
  }
  return vec3(-1.0);
}
/* The render was made with the green lamps lit, so green light is baked into the lower casings and
   the lenses. Whatever on a lower casing is greener than the clean yellow of the upper wall takes
   that wall's hue (brightness, and so the shading, is kept); with green off the lens is closed too. */
vec3 signalFix(vec3 c, vec2 uv, float m){
  vec3 h = houseAt(uv);
  float off = 1.0 - uSig.z;
  if(h.x >= 0.0){
    vec2 ref = mix(mix(uHouse[0], uHouse[1], 0.85), mix(uHouse[3], uHouse[2], 0.85), 0.36);
    vec3 wall = panoMix(ref, m);
    float excess = c.g - c.r*wall.g/max(wall.r, 0.05);
    float w = smoothstep(0.38, 0.52, h.y) * smoothstep(-0.01, 0.035, excess);
    vec3 clean = wall/max(luma(wall), 0.05) * luma(c) * (0.96 - 0.55*clamp(excess, 0.0, 0.3));
    c = mix(c, clean, w * mix(0.35, 1.0, off));
  }
  /* each closed green lens is the unlit amber lens of the near head: same size, rim and dark glass */
  if(off > 0.0){
    for(int k=0;k<2;k++){
      vec2 g = uSigUv[k*3+2];
      vec2 e = panoPx(uv, g)/vec2(4.9, 4.3);
      float box = max(abs(e.x), abs(e.y));
      if(box < 1.15){
        vec3 hole = panoMix(uv - (g - uSigUv[1]), m);
        /* the baked lamp's own mint pixels carry the background's depth here and there */
        float mint = smoothstep(0.03, 0.09, c.g - c.r) * smoothstep(-0.05, 0.02, c.b - c.r) * smoothstep(0.14, 0.24, luma(c));
        c = mix(c, hole, (1.0 - smoothstep(0.85, 1.15, box)) * max(headCover(uv), mint) * off);
      }
    }
  }
  return c;
}
/* a lit lens: domed glass set back under its visor, and its bounce on the casing */
vec3 signalLens(vec3 c, vec2 uv, vec2 centre, vec3 tint, float on, float pxTex){
  if(on <= 0.0) return c;
  vec2 e = panoPx(uv, centre)/vec2(3.8, 3.4);
  float d = length(e);
  if(d > 5.0) return c;
  on *= headCover(uv);
  if(houseAt(uv).x >= 0.0){                                   /* bezel around the lens catches its light */
    float k = exp(-pow((d - 1.35)/0.45, 2.0)) * (0.35 + 0.65*smoothstep(0.35, -0.55, e.y));
    c = mix(c, c*(0.55 + 0.75*tint) + tint*0.09, k*on*0.55);
  }
  float aa = max(pxTex/4.0, 0.09);
  vec3 body = tint * (0.46 + 0.50*max(1.0 - d*d, 0.0)) + mix(tint, vec3(1.0), 0.5)*exp(-d*d*4.5)*0.26;
  body *= 1.0 - 0.46*smoothstep(-0.05, 0.85, -e.y);           /* visor shadow */
  body = mix(body, tint*0.16, smoothstep(0.60, 1.0, d));      /* recessed dark edge */
  body += vec3(0.30, 0.28, 0.26) * exp(-dot(e - vec2(-0.30, -0.20), e - vec2(-0.30, -0.20))*24.0);
  body *= 1.0 + (hash(floor(uv*vec2(4096.0, 2048.0)*1.5)) - 0.5)*0.08;
  c = mix(c, body, (1.0 - smoothstep(1.0 - aa*1.5, 1.0 + aa*1.5, d)) * on);
  c *= 1.0 - 0.42*on*exp(-pow((d - 1.10)/0.20, 2.0))*smoothstep(0.15, 0.75, -e.y);   /* visor lip */
  return c + tint * exp(-d*d*0.35) * (0.035 + 0.05*uNightGlow) * on;
}

vec3 uvToDir(vec2 p){
  float lon = (p.x - 0.5)*2.0*PI, lat = (0.5 - p.y)*PI;
  return vec3(cos(lat)*sin(lon), sin(lat), -cos(lat)*cos(lon));
}
float cross2(vec2 a, vec2 b){ return a.x*b.y - a.y*b.x; }
/* position (s,t) of p inside the quad a(TL) b(TR) c(BR) d(BL); -1 when outside */
vec2 invBilinear(vec2 p, vec2 a, vec2 b, vec2 c, vec2 d){
  vec2 e = b-a, f = d-a, g = a-b+c-d, h = p-a;
  float k2 = cross2(g,f), k1 = cross2(e,f) + cross2(h,g), k0 = cross2(h,e);
  float t;
  if(abs(k2) < 1e-4*abs(k1)) t = -k0/k1;
  else {
    float w = k1*k1 - 4.0*k0*k2;
    if(w < 0.0) return vec2(-1.0);
    w = sqrt(w);
    t = (-k1 - w)/(2.0*k2);
    if(t < 0.0 || t > 1.0) t = (-k1 + w)/(2.0*k2);
  }
  vec2 den = e + g*t;
  float s = abs(den.x) > abs(den.y) ? (h.x - f.x*t)/den.x : (h.y - f.y*t)/den.y;
  return (s < 0.0 || s > 1.0 || t < 0.0 || t > 1.0) ? vec2(-1.0) : vec2(s, t);
}

float capsule(vec2 p, vec2 a, vec2 b, float r){
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba*clamp(dot(pa, ba)/dot(ba, ba), 0.0, 1.0)) - r;
}
/* NYC symbols on a unit square, y up */
float box2(vec2 p, vec2 lo, vec2 hi, float r){
  vec2 d = abs(p - (lo + hi)*0.5) - (hi - lo)*0.5 + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}
/* the raised hand: four straight fingers with dark gaps, an angled thumb, a flat palm base */
float handShape(vec2 p){
  float d = box2(p, vec2(0.28, 0.0), vec2(0.82, 0.42), 0.035);
  d = min(d, box2(p, vec2(0.280, 0.30), vec2(0.384, 0.84), 0.045));
  d = min(d, box2(p, vec2(0.426, 0.30), vec2(0.530, 1.00), 0.045));
  d = min(d, box2(p, vec2(0.572, 0.30), vec2(0.676, 0.95), 0.045));
  d = min(d, box2(p, vec2(0.718, 0.30), vec2(0.820, 0.78), 0.045));
  return min(d, capsule(p, vec2(0.33, 0.12), vec2(0.09, 0.47), 0.068));
}
float walkShape(vec2 p){
  float d = length(p - vec2(0.56,0.84)) - 0.08;
  d = min(d, capsule(p, vec2(0.54,0.70), vec2(0.48,0.47), 0.075));
  d = min(d, capsule(p, vec2(0.48,0.47), vec2(0.66,0.30), 0.05));
  d = min(d, capsule(p, vec2(0.66,0.30), vec2(0.66,0.12), 0.045));
  d = min(d, capsule(p, vec2(0.47,0.46), vec2(0.30,0.13), 0.055));
  d = min(d, capsule(p, vec2(0.55,0.66), vec2(0.73,0.52), 0.035));
  return min(d, capsule(p, vec2(0.53,0.66), vec2(0.33,0.54), 0.035));
}
/* The signal face inside its aperture. k = 0 is the front-facing box (blank cream in the render, so
   the whole face is drawn); k = 1 is seen edge-on, so only its own rendered pixels are relit. */
vec3 pedSignal(vec3 col, vec2 uv, int k, float pxRad){
  int o = k*4;
  vec2 a = uPed[o], S = vec2(4096.0, 2048.0);
  vec2 p = vec2(fract(uv.x - a.x + 0.5) - 0.5, uv.y - a.y)*S;
  vec2 b = (uPed[o+1] - a)*S, c = (uPed[o+2] - a)*S, d = (uPed[o+3] - a)*S;
  float w = max(length(b), 1.0), h = max(length(d), 1.0);
  if(length(p - (b + c + d)*0.25) > 2.0*(w + h)) return col;
  float pxTex = pxRad/(2.0*PI/4096.0);                 /* screen pixel, in pano pixels */
  float handOn = uPedState.x, walkOn = uPedState.y;
  vec3 red = vec3(0.851, 0.220, 0.0), hot = vec3(1.0, 0.302, 0.031), white = vec3(0.88, 0.93, 0.98);
  float dim = mix(1.0, 0.86, uAmbient);                 /* glass haze by day */
  if(k == 1){
    vec2 q = invBilinear(p, vec2(0.0), b, c, d);
    if(q.x < 0.0) return col;
    vec2 soft = max(vec2(pxTex/w, pxTex/h)*1.2, vec2(0.08));
    vec2 e = smoothstep(vec2(0.0), soft, min(q, 1.0 - q));
    float lamp = smoothstep(0.25, 0.75, luma(col));
    vec3 lit = col*0.14 + vec3(0.035, 0.024, 0.018) + (mix(red, hot, lamp)*handOn + white*walkOn)*(0.18 + 0.68*lamp)*dim;
    return mix(col, lit, e.x*e.y*mix(0.55, 0.92, lamp));
  }
  /* grow the quad by most of a texel: the blank face bleeds that far into the rim */
  vec2 mid = (b + c + d)*0.25, grow = vec2(1.0 + 1.5/w, 1.0 + 1.5/h);
  vec2 A = mid - mid*grow, B = mid + (b - mid)*grow, C = mid + (c - mid)*grow, D = mid + (d - mid)*grow;
  vec2 q = invBilinear(p, A, B, C, D);
  if(q.x < 0.0) return col;
  float gw = w + 1.5, gh = h + 1.5;
  vec2 px = min(q, 1.0 - q)*vec2(gw, gh);              /* distance to the frame, pano pixels */
  float inside = clamp(min(px.x, px.y)/max(pxTex, 0.45), 0.0, 1.0);

  /* smoked charcoal-brown glass, lighter by day, with a diagonal sheen */
  vec3 face = mix(vec3(0.050, 0.034, 0.028), vec3(0.135, 0.103, 0.082), uAmbient) * (0.82 + 0.30*q.y);
  face += vec3(0.75, 0.80, 0.90) * exp(-pow((q.x*0.9 + q.y*0.55 - 0.62)/0.13, 2.0)) * mix(0.008, 0.032, uAmbient);

  float sc = 0.70*h;                                    /* symbol height, pano pixels */
  vec2 off = vec2((q.x - 0.5)*gw, (0.5 - q.y)*gh)/sc;
  float blur = max(pxTex*0.6, 0.30)/sc;                 /* as soft as the housing around it */
  float hd = handShape(off + vec2(0.44, 0.50)), wd = walkShape(off + vec2(0.52, 0.49));
  float hand = 1.0 - smoothstep(-blur, blur, hd);
  float walk = 1.0 - smoothstep(-blur, blur, wd);
  float dots = 1.0 - smoothstep(0.28, 0.55, length(fract(p/0.62) - 0.5));
  float grid = clamp(1.6 - pxTex*4.0, 0.0, 1.0);        /* the LED grid shows only when zoomed in */
  float led = mix(1.0, 0.80 + 0.30*dots, grid);

  face += vec3(0.085, 0.040, 0.022)*hand*led*(1.0 - handOn);          /* unlit LEDs, a faint ghost */
  face = mix(face, mix(red, hot, smoothstep(0.0, -0.07, hd))*led*dim, hand*handOn);
  face = mix(face, white*led*dim, walk*walkOn);
  face += (red*exp(-max(hd, 0.0)*16.0)*(1.0 - hand)*handOn + white*exp(-max(wd, 0.0)*16.0)*(1.0 - walk)*walkOn)*0.11;
  /* recessed lip and visor shadow, deeper at the top and left */
  face *= mix(0.38, 1.0, smoothstep(0.0, 2.4, q.y*gh)) * mix(0.62, 1.0, smoothstep(0.0, 1.6, q.x*gw));
  face *= mix(0.70, 1.0, smoothstep(0.0, 0.9, min((1.0 - q.x)*gw, (1.0 - q.y)*gh)));
  face += vec3(0.022, 0.019, 0.016)*uAmbient;                           /* haze on the glass */
  face *= 1.0 + (hash(floor(p*1.7)) - 0.5)*0.11;                        /* the render's grain */
  return mix(col, face, inside);
}

/* Hand-mapped panes. Returns the quad index + 1 and fills glass coverage and local coords. */
int quadAt(vec2 uv, float dist, out vec2 st, out float glass, out float pane){
  st = vec2(0.0); glass = 0.0; pane = 0.0;
  for(int i=0;i<48;i++){
    if(i >= uQuadCount) break;
    vec4 t0 = vec4(0.0), box = uQuadBox[i];
    if(uv.y < box.y || uv.y > box.w) continue;
    t0 = texelFetch(uQuads, ivec2(0,i), 0);
    float du = fract(uv.x - t0.x + 0.5) - 0.5;
    if(du < box.x || du > box.z) continue;
    vec4 t1 = texelFetch(uQuads, ivec2(1,i), 0);
    vec2 S = vec2(4096.0, 2048.0);            // work in pano pixels
    vec2 a = vec2(0.0), b = vec2(t0.z - t0.x, t0.w - t0.y)*S;
    vec2 c = vec2(t1.x - t0.x, t1.y - t0.y)*S, d = vec2(t1.z - t0.x, t1.w - t0.y)*S;
    vec2 p = vec2(du, uv.y - t0.y)*S;
    vec2 q = invBilinear(p, a, b, c, d);
    if(q.x < 0.0) continue;
    st = q;
    float wpx = 0.5*(length(b-a) + length(c-d)), hpx = 0.5*(length(d-a) + length(c-b));
    vec2 e = min(q, 1.0-q)*vec2(wpx, hpx);      // distance to the frame, pixels
    pane = smoothstep(0.0, 3.0, e.x) * smoothstep(0.0, 3.0, e.y);
    vec4 vs = texelFetch(uQuads, ivec2(2,i), 0), hs = texelFetch(uQuads, ivec2(3,i), 0);
    float bar = 0.0;
    for(int k=0;k<4;k++){
      if(vs[k] > 0.0) bar = max(bar, 1.0 - smoothstep(1.2, 2.5, abs(q.x - vs[k])*wpx));
      if(hs[k] > 0.0) bar = max(bar, 1.0 - smoothstep(1.2, 2.5, abs(q.y - hs[k])*hpx));
    }
    /* anything clearly in front of the wall plane (railing, leaves, post) stays untouched */
    vec3 plane = texelFetch(uQuads, ivec2(5,i), 0).xyz;    // wall plane: 1/distance = dot(plane, dir)
    float ref = 1.0 / max(dot(plane, uvToDir(uv)), 1e-4);
    pane *= smoothstep(-0.5, -0.25, dist - ref) * (1.0 - texture(uFoliage, uv).r);
    glass = pane * (1.0 - 0.85*bar);
    return i + 1;
  }
  return 0;
}

/* One window, baked or hand-added. lit = current 0..1, natural = lit in 07_night,
   kind 1 street, 2 TV, 3 distant; q = local (s,t); glass excludes the bars, pane does not. */
/* 0 tungsten 2900K, 1 soft warm 3800K, 2 neutral 5000K, 3 cool LED 6500K, 4 fluorescent, 5 pale blue */
vec3 roomTone(float k){
  if(k < 0.5) return vec3(1.00, 0.69, 0.40);
  if(k < 1.5) return vec3(1.00, 0.82, 0.62);
  if(k < 2.5) return vec3(1.00, 0.94, 0.85);
  if(k < 3.5) return vec3(0.83, 0.90, 1.00);
  if(k < 4.5) return vec3(0.83, 0.97, 0.87);
  return vec3(0.68, 0.80, 1.00);
}
vec3 windowLight(vec3 col, float lit, float natural, float kind, float toneId, float fid, vec2 q, float glass, float pane){
  bool tv = kind > 1.5 && kind < 2.5, far = kind > 2.5;
  float d = lit - natural;
  if(d < 0.0){
    /* lamp off: the same glass, only dimmer and a little cooler, so frames and reflections stay */
    float dim = uWinOff * (1.0 + 0.25*smoothstep(0.35, 0.9, luma(col)));
    col *= 1.0 - (-d*pane*uWinAmt) * dim * vec3(1.0, 0.95, 0.80);
  }
  vec3 tone = roomTone(toneId);
  /* rooms already lit in the render: shift their colour temperature, keeping their brightness */
  if(natural > 0.5 && lit > 0.0 && !tv){
    vec3 graded = col * tone / luma(tone);
    float bright = smoothstep(0.16, 0.50, luma(col));
    col = mix(col, graded, lit*glass*bright*uWinAmt*(far ? uTint.x : uTint.y));
  }
  float on = tv ? lit : max(d, 0.0);
  if(on <= 0.001) return col;
  float h2 = hash(vec2(fid, 9.1)), h3 = hash(vec2(fid, 15.7));
  float fall = 1.0 - clamp(length((q - vec2(0.5,0.34))*vec2(1.15,0.85)), 0.0, 1.0);
  vec3 light;
  if(far){
    float blind = q.y < h3*0.6 ? 0.72 : 1.0;
    light = tone * (0.28 + 0.42*h2) * blind * (1.1 - 0.35*q.y);
  } else {
    float side = h3 < 0.45 ? min(q.x, 1.0 - q.x) : (h3 < 0.65 ? q.x : 1.0);     /* curtains: both, one, none */
    float curtain = 1.0 - (1.0 - smoothstep(0.08, 0.30, side)) * (0.30 + 0.14*sin(q.x*75.0 + fid));
    float blind = h3 > 0.78 && q.y < 0.2 + 0.4*h2 ? 0.62 + 0.14*step(0.5, fract(q.y*22.0)) : 1.0;
    float room = 0.82 + 0.36*noise(q*vec2(3.0,4.0) + fid*7.3);
    float furniture = 1.0 - 0.4*smoothstep(0.62, 0.9, q.y + 0.18*noise(vec2(q.x*4.0, fid)));
    light = tone * (0.28 + 0.48*fall) * curtain * blind * room * furniture * (0.75 + 0.4*h2);
    if(tv) light = uTvColor * (0.45 + 0.9*fall) * room * furniture;
  }
  vec3 bright = 1.0 - (1.0 - col) * (1.0 - light);      /* screen: never hides what is rendered */
  return mix(col, bright, on*glass*uWinAmt*uWinLit);
}

/* baked window under uv: id (0 = none), its state and local coords */
int bakedAt(vec2 uv, out vec4 st, out vec2 q, out float glass, out float pane){
  st = vec4(0.0); q = vec2(0.0); glass = 0.0; pane = 0.0;
  if(uWinReady < 0.5) return 0;
  ivec2 size = textureSize(uIds, 0);
  vec3 t = texelFetch(uIds, min(ivec2(uv * vec2(size)), size - 1), 0).rgb * 255.0;
  int id = int(t.r + 0.5) * 256 + int(t.g + 0.5);
  if(id == 0) return 0;
  st = texelFetch(uState, ivec2(id % 64, id / 64), 0) * 255.0;
  if(st.b < 0.5) return 0;                           // deleted or replaced in the browser
  vec3 a = texture(uAlpha, uv).rgb;
  glass = a.r; pane = a.g;
  q = vec2(a.b, t.b / 255.0);
  return id;
}

/* ---- water on the lens. p is the screen in units of its height. Each bead bends the view ray
   (so the whole scene is refracted and inverted inside it) and adds rim, glint and meniscus. */
struct Lens { vec2 bend; float shade, rim, glint, wet, clear, caustic; };

void bead(vec2 q, float r, float strength, inout Lens L){
  if(q.y > 0.0) q.y *= 0.72;                          /* a hanging drop is a little pointed on top */
  vec2 n = q / r;
  n *= 1.0 + 0.09*sin(n.x*3.1 + r*900.0)*sin(n.y*2.7 + r*500.0);      /* never a perfect circle */
  float d2 = dot(n, n);
  if(d2 >= 1.0) return;
  float z = sqrt(1.0 - d2), d = sqrt(d2);             /* hemisphere normal */
  float a = smoothstep(1.0, 0.86, d) * strength;
  L.bend -= n * r * (0.45 + 0.75*d2) * a;               /* sample from the far side: magnified, inverted */
  L.wet = max(L.wet, a);
  float edge = smoothstep(0.62, 0.93, d) * (1.0 - smoothstep(0.93, 1.0, d));
  L.rim += edge * smoothstep(-0.2, 0.9, n.y) * a;
  L.shade += (smoothstep(0.55, 1.0, d) * (0.35 + 0.65*smoothstep(0.3, -0.8, n.y))) * a;
  L.caustic += smoothstep(0.1, -0.75, n.y) * (1.0 - smoothstep(0.6, 0.92, d)) * a;   /* light gathers low in the bead */
  vec2 g = n - vec2(-0.34, 0.42);
  L.glint += exp(-dot(g, g)*38.0) * a * (0.5 + 0.5*z);
}

/* clinging micro-beads that come and go slowly */
void mist(vec2 p, float scale, float density, inout Lens L){
  vec2 g = p*scale, cell = floor(g);
  float h = hash(cell + scale);
  if(h > density) return;
  float life = fract(uTime*(0.018 + 0.02*hash(cell + 2.2)) + h*11.0);
  vec2 c = vec2(hash(cell + 3.1), hash(cell + 7.9))*0.44 + 0.28;
  float r = (0.10 + 0.17*hash(cell + 5.5)) * smoothstep(0.0, 0.04, life) * (1.0 - smoothstep(0.75, 1.0, life));
  if(r <= 0.0) return;
  Lens one = Lens(vec2(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  bead(fract(g) - c, r, 1.0, one);
  L.bend += one.bend/scale; L.shade += one.shade*0.7; L.rim += one.rim*0.8; L.glint += one.glint*0.7;
  L.wet = max(L.wet, one.wet); L.caustic += one.caustic*0.8;
}

/* one sliding drop per column: it sticks, then slips; behind it a wet trail that dries */
void slider(vec2 p, float width, float seed, inout Lens L){
  float col = floor(p.x/width + seed);
  float h = hash(vec2(col, seed*17.0));
  float cycle = uTime*(0.028 + 0.022*hash(vec2(col, 4.0 + seed))) + h*7.0;
  if(hash(vec2(col, floor(cycle) + seed)) > 0.62) return;
  float t = fract(cycle);
  float steps = 9.0 + floor(6.0*hash(vec2(col, 8.0)));
  float k = t*steps;
  float travel = (floor(k) + smoothstep(0.55, 1.0, fract(k) + 0.12*sin(floor(k)*7.3 + h*30.0))) / steps;
  float y = 1.12 - travel*1.3;
  float grown = 0.85 + 0.35*travel + 0.12*step(0.5, hash(vec2(col, floor(k*0.5))));  /* picks up others */
  float r = width*(0.085 + 0.06*h)*grown;
  float base = (col - seed + 0.5 + (hash(vec2(col, floor(cycle))) - 0.5)*0.4)*width;
  float x = base + (sin(p.y*19.0 + h*40.0)*0.6 + sin(p.y*47.0 + h*9.0)*0.4)*width*0.07;
  float dropX = base + (sin(y*19.0 + h*40.0)*0.6 + sin(y*47.0 + h*9.0)*0.4)*width*0.07;
  bead(vec2(p.x - dropX, p.y - y), r, 1.0, L);
  float above = p.y - y;
  if(above > r*0.6){
    float dry = 1.0 - smoothstep(0.04, 0.34, above);
    float across = 1.0 - smoothstep(r*0.30, r*0.62, abs(p.x - x));
    float trail = dry*across*(1.0 - smoothstep(0.93, 1.0, t));
    L.clear = max(L.clear, trail);
    L.bend.x += (x - p.x)*0.35*trail;
    float cy = floor(p.y/(r*1.7));                    /* droplets left behind in the trail */
    float hb = hash(vec2(col, cy + seed*31.0));
    if(hb < 0.45) bead(vec2(p.x - x - (hb - 0.22)*r, (fract(p.y/(r*1.7)) - 0.5)*r*1.7), r*(0.20 + 0.35*hb), dry, L);
  }
}

Lens lensWater(vec2 p){
  Lens L = Lens(vec2(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  mist(p, 34.0, 0.16, L);
  mist(p + 7.3, 17.0, 0.07, L);
  slider(p, 0.17, 0.0, L);
  slider(p, 0.11, 0.5, L);
  return L;
}

/* Lamps, signals and car lights drawn out on the wet road. Each light is mirrored in the ground
   plane; the streak is narrow in azimuth and long in elevation, mostly towards the viewer. Only
   mask_ground pixels whose depth puts them at road or pavement height take it, so anything
   standing in front (cars, bins, poles) covers it. */
vec3 wetStreaks(vec3 col, vec3 dir, float dist, float ground, float fog){
  vec3 P = dir*dist;
  float height = uCamH + P.y;
  float level = 1.0 - smoothstep(0.30, 0.50, height);
  if(level <= 0.0) return col;
  float walk = mix(1.0, 0.45, smoothstep(0.07, 0.12, height));       /* rougher pavement */
  float hd = length(P.xz), az = atan(dir.x, -dir.z), el = asin(dir.y);
  float near = 1.0 - smoothstep(14.0, 45.0, hd);                     /* fine detail would alias far off */
  /* wet cobbles: grain that shifts and breaks the streak, plus a quick wobble from the drops */
  float grain = noise(P.xz*7.0), coarse = noise(P.xz*vec2(2.3, 3.1) + 11.0);
  float wob = noise(vec2(hd*6.0 - uTime*2.6, az*55.0)) - 0.5;
  float shiver = noise(vec2(hd*17.0 + uTime*5.0, az*140.0)) - 0.5;
  float jitter = ((wob*0.011 + shiver*0.005)*uRipple + (grain - 0.5)*0.012*uBreakup) * (0.35 + 0.65*near);
  float broken = mix(1.0, clamp(0.15 + 1.9*grain*(0.45 + 1.1*coarse), 0.0, 1.7), uBreakup*(0.3 + 0.7*near));
  broken *= 1.0 + shiver*0.7*uRipple*near;
  vec3 light = vec3(0.0);
  for(int i=0;i<32;i++){
    if(i >= uReflCount) break;
    vec4 a = texelFetch(uRefl, ivec2(0,i), 0), c = texelFetch(uRefl, ivec2(1,i), 0);
    float de = el - a.y;
    float sig = de < 0.0 ? c.w : c.w*0.35;
    float y = de/sig;
    if(abs(y) > 3.0) continue;
    float daz = mod(az - a.x + PI, 2.0*PI) - PI + jitter;
    float x = daz*cos(el) / (a.z*(1.0 + 0.45*max(-y, 0.0)));
    if(abs(x) > 3.0) continue;
    float inFront = 1.0 - smoothstep(a.w*0.97, a.w*1.12, hd);        /* nothing mirrors behind its source */
    light += c.rgb * exp(-x*x - y*y) * inFront;
  }
  light *= broken * ground * level * walk * (1.0 - 0.4*smoothstep(30.0, 85.0, hd)) * (1.0 - 0.35*fog) * uRain;
  return 1.0 - (1.0 - col)*(1.0 - clamp(light, 0.0, 0.72));
}

void main(){
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  float aspect = uRes.x / uRes.y;
  Lens lens = Lens(vec2(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  if(uLens > 0.001 && uMode == 0){
    lens = lensWater(gl_FragCoord.xy / uRes.y);
    vec2 bend = lens.bend * uLens;                    /* in screen heights */
    ndc += vec2(bend.x/aspect, bend.y) * 2.0;
  }
  vec3 dir = normalize(uRot * vec3(ndc.x*aspect*uTanHalf, ndc.y*uTanHalf, -1.0));
  vec2 uv = dirToUv(dir);
  float raw = rawDepth(uv);
  float dist = metres(raw);
  float sky = texture(uSkyMask, uv).r;

  /* canopy sway: only ever copy foliage pixels, so walls and signs never move */
  vec2 uvS = uv;
  if(uMode == 0 && uSway > 0.0){
    vec3 q = dir*38.0;
    vec2 w = vec2(
      sin(q.x*1.3 + q.y*0.9 + uSwayT*1.25) + 0.6*sin(q.z*2.3 - q.y*1.7 + uSwayT*2.25),
      0.6*sin(q.z*1.1 + q.x*1.9 + uSwayT*1.6));
    float gust = 0.6 + 0.4*sin(uSwayT*0.31 + dir.x*3.0);
    vec2 push = vec2(0.0);
    if(uRain > 0.0){                                  /* rain: stronger, in swells and lulls */
      float swell = 0.55 + 0.70*noise(vec2(uSwayT*0.21 + dir.x*1.7, 3.0 + dir.z*1.7));
      gust = mix(gust, 1.48*0.6*(swell/0.9)*uWindRain, uRain);
      /* gusts roll downwind: quick to build, slow to let go, then a lull */
      vec3 side = normalize(vec3(-dir.z, 0.0, dir.x) + vec3(1e-5, 0.0, 0.0));
      float phase = uGustT/6.5 - dot(dir.xz, uWind.xz)*0.55 + 0.55*noise(vec2(uGustT*0.13, dir.x*2.0 + dir.z*3.0));
      float f = fract(phase);
      float env = smoothstep(0.0, 0.22, f) * (1.0 - smoothstep(0.22, 0.85, f));
      env *= 0.75 + 0.25*sin(uSwayT*3.1 + q.x*0.8 + q.z);
      push = vec2(dot(uWind, side), 0.35*abs(dot(uWind, side))) * env * 2.2 * uGust * uRain;
    }
    /* sample upwind, so the leaves lean downwind */
    vec2 cand = uv + (w * gust * uSway * 0.65 - push) / vec2(4096.0, 2048.0);
    bool guarded = false;
    for(int i=0;i<2;i++){
      vec4 g = uHouseBox[i];
      guarded = guarded || (uv.x > g.x && uv.x < g.z && uv.y > g.y && uv.y < g.w)
                        || (cand.x > g.x && cand.x < g.z && cand.y > g.y && cand.y < g.w);
    }
    if(!guarded && texture(uFoliage, cand).r > mix(0.5, 0.7, uRain) && (texture(uFoliage, uv).r > 0.5 || sky > 0.5)) uvS = cand;
  }

  /* time-of-day crossfade: sky leads, geometry follows as a near-to-far wave */
  float dn = clamp(log(1.0 + dist) / log(1.0 + uMaxM), 0.0, 1.0);
  float mSky = smoothstep(0.0, 1.0, clamp(uMix*1.4, 0.0, 1.0));
  float mGeo = smoothstep(0.0, 1.0, clamp(uMix*1.35 - dn*0.35, 0.0, 1.0));
  float m = mix(mGeo, mSky, sky);
  vec3 col = panoMix(uvS, m);
  if(uMode == 0) col = signalFix(col, uvS, m);

  if(uMode != 0){
    vec3 map = vec3(0.04, 0.05, 0.07);
    if(uMode == 1) map = vec3(sky);
    else if(uMode == 2){
      if(raw > 65534.5){
        float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y)/14.0));
        map = mix(vec3(0.10,0.08,0.16), vec3(0.17,0.13,0.27), stripe);
      } else {
        float x = log(max(dist, uDepthRange.x)/uDepthRange.x) / log(uDepthRange.y/uDepthRange.x);
        map = turbo(0.95 - clamp(x, 0.0, 1.0)*0.85);
      }
    }
    else if(uMode == 3) map = mix(map, vec3(0.10,0.88,0.82), texture(uGround, uv).r);
    else if(uMode == 4) map = mix(map, vec3(0.55,1.0,0.30), texture(uFoliage, uv).r);
    else if(uMode == 5){
      vec2 qst, bq; float glass, pane, bg, bp; vec4 bs;
      int added = quadAt(uv, dist, qst, glass, pane);
      int baked = bakedAt(uv, bs, bq, bg, bp);
      int id = added > 0 ? 2000 + added : baked;
      float cover = added > 0 ? glass : bg;
      if(id > 0 && cover > 0.02){
        float h = fract(float(id)*0.618034);
        vec3 rgb = clamp(abs(mod(h*6.0 + vec3(0,4,2), 6.0) - 3.0) - 1.0, 0.0, 1.0);
        map = mix(uMapAlpha < 1.0 ? col : map, mix(vec3(1.0), rgb, 0.85), min(1.0, 0.25 + cover));
      }
      /* overlay: tint only the mapped panes, leave every other pixel as rendered */
      else if(uMapAlpha < 1.0) map = col;
    }
    outColor = vec4(mix(col, map, uMapAlpha), 1.0);
    return;
  }

  /* apartment windows: baked atlas, plus quads added or moved in the browser (uQuads texel 4) */
  if(uWinAmt > 0.001){
    vec4 st; vec2 q; float glass, pane;
    int id = bakedAt(uvS, st, q, glass, pane);
    if(id > 0 && pane > 0.001)
      col = windowLight(col, st.r/255.0, step(127.0, st.g), st.b, st.a, float(id), q, glass, pane);
    int i = quadAt(uv, dist, q, glass, pane) - 1;
    if(i >= 0 && pane > 0.001){
      vec4 w = texelFetch(uQuads, ivec2(4,i), 0);
      col = windowLight(col, w.x, w.y, w.z > 0.5 ? 2.0 : 1.0, floor(hash(vec2(float(i), 2.0))*3.0), float(2000 + i), q, glass, pane);
    }
  }

  /* soften the thin streaks around the zenith */
  float zen = smoothstep(0.82, 0.97, dir.y) * sky;
  if(zen > 0.001){
    vec3 acc = col; float n = 1.0;
    vec3 t1 = normalize(cross(dir, vec3(0,0,1))), t2 = cross(dir, t1);
    for(int i=0;i<8;i++){
      float a = float(i)*0.785398;
      float r = (i % 2 == 0) ? 0.022 : 0.045;
      vec2 tap = dirToUv(normalize(dir + (t1*cos(a) + t2*sin(a))*r));
      float w = step(0.9, texture(uSkyMask, tap).r);      /* sky only, or rooflines ghost into the blur */
      acc += panoMix(tap, m)*w; n += w;
    }
    col = mix(col, acc/n, zen);
  }

  /* two cloud strata drifting with the wind, sampled from the ray so there is no seam */
  if(sky > 0.01 && dir.y > 0.0){
    vec2 p = dir.xz / (dir.y + 0.28);
    vec2 w = normalize(uWind.xz), side = vec2(-w.y, w.x);
    vec2 a = vec2(dot(p, w), dot(p, side));
    float t = uTime * uCloudSpeed;
    float horizon = smoothstep(0.02, 0.26, dir.y);
    float zenith = 1.0 - 0.6*smoothstep(0.86, 1.0, dir.y);
    float clear = sky * (1.0 - uRain) * horizon * zenith * uCloudOpacity;
    /* high cirrus: thin, stretched along the wind, slower */
    vec2 hp = vec2(a.x - t*0.030, a.y*4.0);
    float high = smoothstep(0.50, 0.80, fbm(hp*vec2(1.1,1.05) + 21.0)) * fbm(vec2(a.x - t*0.030, a.y)*0.7 + 9.0)*1.7;
    col = mix(col, uCloudLit, clamp(high*0.34*clear, 0.0, 1.0));
    /* lower puffs: rounder, faster, shaded underneath */
    vec2 lp = vec2(a.x - t*0.048, a.y*1.25)*1.55;
    float billow = fbm(lp*2.1 + vec2(0.0, t*0.006));
    float body = fbm(lp + billow*0.85);
    float low = smoothstep(0.52, 0.74, body);
    vec3 puff = mix(uCloudShade, uCloudLit, smoothstep(0.30, 0.66, fbm(lp*2.4 + billow + 0.35)));
    col = mix(col, puff, clamp(low*0.52*clear, 0.0, 0.9));
  }

  float groundSoft = 0.0;
  if(uRain > 0.001){
    float L = luma(col);
    /* overcast sky */
    vec2 cp = dir.xz / (abs(dir.y) + 0.22);
    float cl = fbm(cp*1.6 - uWind.xz*uTime*0.07*uCloudSpeed);
    vec3 grey = mix(vec3(0.050,0.062,0.090), vec3(0.50,0.55,0.62), uAmbient) * (1.02 + (cl - 0.47)*1.1*uCloudOpacity);
    col = mix(col, mix(vec3(L)*vec3(0.8,0.86,0.98), grey, 0.72), uRain*sky*0.94);
    /* cool, flat light on geometry */
    col = mix(col, mix(vec3(L), col, 0.68) * vec3(0.86,0.92,1.02), uRain*(1.0-sky)*0.8);

    /* wet stone: 5-tap ground mask closes cobble pinholes */
    vec2 px = vec2(1.6/4096.0, 1.6/2048.0);
    float g0 = texture(uGround, uv).r;
    float g4 = (texture(uGround, uv+vec2(px.x,0)).r + texture(uGround, uv-vec2(px.x,0)).r +
                texture(uGround, uv+vec2(0,px.y)).r + texture(uGround, uv-vec2(0,px.y)).r) * 0.25;
    groundSoft = max(g0, smoothstep(0.45, 0.75, g4));
    float gw = groundSoft * uRain;
    if(gw > 0.001){
      vec3 P = dir*dist;
      float puddle = smoothstep(0.42, 0.66, fbm(P.xz*0.33));
      col *= mix(1.0, mix(0.70, 0.52, puddle), gw);
      /* raindrop rings in world space */
      float ring = 0.0; vec2 slope = vec2(0.0);
      if(dist < 32.0){
        for(int k=0;k<2;k++){
          vec2 g = P.xz/0.55 + float(k)*0.47;
          vec2 cell = floor(g), f = fract(g);
          float h = hash(cell + float(k)*19.3);
          float life = fract(uTime*1.25 + h*7.0);
          vec2 c = 0.3 + 0.4*vec2(hash(cell+2.7), hash(cell+8.1));
          vec2 q = f - c;
          float d = length(q), R = life*0.3;
          float w = exp(-pow((d-R)*30.0, 2.0)) * (1.0-life) * (1.0 - smoothstep(18.0, 32.0, dist));
          ring += w;
          slope += (d > 0.001 ? q/d : vec2(0)) * w;
        }
      }
      /* vertical, shimmering mirror */
      vec3 r = vec3(dir.x, -dir.y, dir.z);
      vec2 ruv = dirToUv(r);
      ruv.x += (noise(vec2(P.x*5.0, P.z*5.0 + uTime*2.0)) - 0.5) * 0.004 + slope.x*0.004;
      ruv.y += (noise(vec2(P.x*3.0 - uTime*1.6, P.z*9.0)) - 0.5) * 0.008 + slope.y*0.006;
      vec3 refl = vec3(0.0); float wsum = 0.0;
      for(int i=-3;i<=3;i++){
        float w = 1.0 - abs(float(i))/4.0;
        vec2 tap = ruv + vec2(0.0, float(i)*0.0042*(1.3-puddle));
        refl += signalFix(panoMix(tap, mSky), tap, mSky) * w;   /* no baked green in the mirror either */
        wsum += w;
      }
      refl /= wsum;
      refl = mix(refl, vec3(luma(refl))*vec3(0.85,0.9,1.0), 0.35);
      float fres = 0.07 + 0.75*pow(1.0 - clamp(-dir.y,0.0,1.0), 4.0);
      col = mix(col, refl, gw * clamp(fres*(0.55 + 0.9*puddle), 0.0, 0.8));
      col += max(refl - 0.55, 0.0) * gw * 0.35;
      col += ring * gw * mix(0.05, 0.15, uAmbient) * (0.4 + puddle);
    }
    /* distance mist */
    float fog = (1.0 - exp(-max(dist - 6.0, 0.0)*0.0075)) * mix(0.72, 0.35, sky);
    vec3 fogCol = mix(vec3(0.060,0.072,0.102), vec3(0.62,0.66,0.72), uAmbient);
    col = mix(col, fogCol, fog*uRain);
    if(gw > 0.01 && uReflCount > 0 && dir.y < -0.02) col = wetStreaks(col, dir, dist, groundSoft, fog);
  }

  /* Rooftop chimney smoke in a flat frame tangent to the sphere at the chimney, so its puffs
     stay round at any yaw or pitch. h runs 0..1 from the rim to where the plume has gone. */
  if(sky > 0.01 && uSmoke.z > 0.0){
    vec3 f = uvToDir(uChimney);
    vec3 right = normalize(cross(f, vec3(0.0,1.0,0.0))), up = cross(right, f);
    float z = dot(dir, f);
    if(z > 0.5){
      float H = 0.30*uSmoke.x;
      vec2 p = vec2(dot(dir, right), dot(dir, up)) / z / H;
      float h = p.y;
      if(h > -0.03 && h < 1.0){
        float t = uTime*uSmoke.y;
        float drift = dot(uWind, right)*uSmoke.w;
        float hp = max(h, 0.0);
        float cx = drift*0.55*pow(hp, 1.6) + (fbm(vec2(hp*3.2 - t*0.55, 3.1)) - 0.47)*0.42*hp;
        float wid = 0.022 + 0.19*pow(hp, 0.9);
        float x = (p.x - cx)/wid;
        if(abs(x) < 2.6){
          vec2 n = vec2(p.x - cx, p.y)*11.0;
          vec2 flow = vec2(drift*0.35, 1.0)*t*1.9;
          vec2 curl = vec2(fbm(n*0.6 - flow*0.6), fbm(n*0.6 - flow*0.6 + 5.2)) - 0.47;
          float puff = fbm(n + curl*2.6 - flow);
          float wisp = mix(1.0, smoothstep(0.30, 0.66, puff)*1.35, smoothstep(0.02, 0.30, hp));
          float dens = exp(-x*x*0.95) * (1.0 - smoothstep(1.7, 2.6, abs(x))) * wisp * smoothstep(-0.02, 0.025, h) * pow(1.0 - hp, 1.35);
          vec3 smoke = uSmokeTint * (0.78 + 0.46*puff);
          col = mix(col, smoke, (1.0 - exp(-dens*3.6)) * uSmoke.z * sky);   /* soft roll-off, no hard edge */
        }
      }
    }
  }

  /* faulty streetlamp: dim the baked light on the globe and on whatever is near it in 3D */
  if(uLampOn > 0.001){
    vec3 P = dir*dist;
    float ang = acos(clamp(dot(dir, uLampDir), -1.0, 1.0));
    float r = ang/uLampRad;
    float off = (1.0 - uFlicker) * uLampOn;
    float nearDist = dist;                  // nearest of 5 taps, so the soft rim dims too
    if(r < 2.0){
      vec2 o = vec2(2.0/4096.0, 2.0/2048.0);
      nearDist = min(nearDist, min(metres(rawDepth(uv + vec2(o.x,0.0))), metres(rawDepth(uv - vec2(o.x,0.0)))));
      nearDist = min(nearDist, min(metres(rawDepth(uv + vec2(0.0,o.y))), metres(rawDepth(uv - vec2(0.0,o.y)))));
    }
    /* globe: only its own near-white pixels at its own depth, so the outline is the globe's */
    float globe = exp(-pow(r/1.25, 6.0)) * smoothstep(0.62, 0.90, luma(col))
                * exp(-pow((nearDist - length(uLampPos))/0.6, 4.0));
    /* wide soft spill on wall and pavement, two gaussians screened together */
    vec3 a = P - uLampPos, b = P - uSpillPos;
    float near = exp(-dot(a,a)/14.0), ground = exp(-dot(b,b)/(uSpillRad*uSpillRad));
    float spill = (1.0 - (1.0-near)*(1.0-ground*0.85)) * (1.0 - sky);
    col *= 1.0 - off*spill*0.52;
    col = mix(col, vec3(0.62,0.47,0.30), off*globe);          /* warm ember, never black */
    /* soft bloom: tight core + wide halo, screen blend */
    float bloom = 0.20*exp(-r*r*0.55) + 0.09*exp(-r*r*0.07);
    col = 1.0 - (1.0 - col) * (1.0 - vec3(1.0,0.76,0.46) * bloom * (1.0 + uRain) * uFlicker*uLampOn);
  }

  /* traffic and pedestrian signals */
  {
    float pxTex = (2.0*uTanHalf/uRes.y)/(2.0*PI/4096.0);
    for(int k=0;k<2;k++){
      col = signalLens(col, uv, uSigUv[k*3], vec3(1.0, 0.13, 0.07), uSig.x, pxTex);
      col = signalLens(col, uv, uSigUv[k*3+1], vec3(1.0, 0.60, 0.06), uSig.y, pxTex);
      col = signalLens(col, uv, uSigUv[k*3+2], vec3(0.30, 0.95, 0.70), uSig.z, pxTex);
    }
    float pxRad = 2.0*uTanHalf/uRes.y;
    col = pedSignal(col, uv, 0, pxRad);
    col = pedSignal(col, uv, 1, pxRad);
  }

  /* Rain in three depths. Streaks are wrapped around the fall axis (world up tilted into the
     wind), so they share one vanishing point and hold still in the world when the view turns. */
  if(uRain > 0.001){
    vec3 axis = normalize(vec3(-uWind.x*0.16, 1.0, -uWind.z*0.16));
    vec3 e1 = normalize(cross(axis, vec3(0.0,0.0,1.0))), e2 = cross(axis, e1);
    float along = dot(dir, axis), sinT = sqrt(max(1.0 - along*along, 1e-4));
    float az = atan(dot(dir, e2), dot(dir, e1)) / (2.0*PI) + 0.5;
    float hgt = along / max(sinT, 0.2);
    float pole = smoothstep(0.16, 0.45, sinT);
    float pxRad = 2.0*uTanHalf/uRes.y;
    float t = uTime*uRainSpeed;
    /* what is behind the drop lights it */
    vec3 bg = (col*2.0 + panoMix(uv + vec2(0.0, 0.006), mSky) + panoMix(uv - vec2(0.0, 0.006), mSky))*0.25;
    float bl = luma(bg);

    /* far: a drifting veil, only over distant things */
    float veil = pnoise(vec2(az*520.0, hgt*16.0 + t*9.0), 520.0)*0.65 + pnoise(vec2(az*240.0, hgt*5.0 + t*3.5), 240.0)*0.35;
    float farW = smoothstep(9.0, 70.0, dist) * pole;
    vec3 veilCol = mix(vec3(0.16,0.19,0.27), vec3(0.74,0.78,0.85), uAmbient);
    col = mix(col, veilCol, clamp(smoothstep(0.38, 0.85, veil)*farW*0.17*uRainOpacity, 0.0, 1.0)*uRain);

    /* mid (k=0) and near (k=1) streaks */
    float acc = 0.0, tip = 0.0;
    for(int k=0;k<2;k++){
      bool isNear = k == 1;
      if(dist < (isNear ? 2.5 : 8.0)) continue;
      float cols = isNear ? 110.0 : 290.0, rows = isNear ? 4.6 : 13.0;
      float x = az*cols;
      float c = floor(x);
      float speed = (isNear ? 2.7 : 1.9) * (0.82 + 0.38*hash(vec2(c, 3.0 + float(k))));
      float y = (hgt + t*speed)*rows + hash(vec2(c, float(k)))*19.0;
      vec2 cell = vec2(c, floor(y));
      float h = hash(cell + float(k)*47.0);
      if(h < (isNear ? 0.86 : 0.66)) continue;
      float len = isNear ? 0.34 + 0.34*hash(cell+1.7) : 0.18 + 0.34*hash(cell+1.7);
      float a = (fract(y) - 0.05 - (0.9 - len)*hash(cell+6.3)) / len;      /* 0 = leading (lower) tip */
      if(a <= 0.0 || a >= 1.0) continue;
      float dx = abs(fract(x) - 0.2 - 0.6*hash(cell+4.0)) * (2.0*PI/cols) * sinT / pxRad;
      float half_ = (isNear ? 0.75 : 0.32) * uPxRatio * (isNear ? 1.0 - 0.55*a : 1.0);
      float line = 1.0 - smoothstep(half_*0.5, half_ + 0.75, dx);
      float shape = isNear ? smoothstep(0.0, 0.07, a) * pow(1.0 - a, 1.2)
                           : smoothstep(0.0, 0.18, a) * (1.0 - smoothstep(0.55, 1.0, a));
      acc += line*shape*(isNear ? 0.62 : 0.55);
      if(isNear) tip += line * (1.0 - smoothstep(0.02, 0.2, a)) * smoothstep(0.0, 0.03, a);
    }
    vec3 tint = mix(vec3(0.30,0.36,0.52), vec3(0.62,0.66,0.74), uAmbient);
    vec3 drop = 1.0 - (1.0 - bg)*(1.0 - tint*0.75);                        /* catches light on dark */
    drop = mix(drop, bg*vec3(0.74,0.77,0.84), smoothstep(0.55, 0.85, bl));  /* reads grey on bright sky */
    float amt = uRain*uRainOpacity*pole;
    col = mix(col, drop, clamp(acc*amt, 0.0, 0.85));
    col += tip*amt*mix(0.10, 0.20, uAmbient)*(1.0 - smoothstep(0.55, 0.85, bl));
  }

  /* a few parked vehicles left lit: soft glow on the lenses, a pool on the road, wet reflections */
  if(uCarAmt > 0.001){
    float pxRad = 2.0*uTanHalf/uRes.y;
    float road = 0.0, roadT = 0.0;
    if(dir.y < -0.03){
      roadT = uCarH.x/-dir.y;
      road = texture(uGround, uv).r * smoothstep(roadT - 1.4, roadT - 0.5, dist);   /* not on what stands on it */
    }
    vec2 G = dir.xz*roadT;
    vec3 light = vec3(0.0);
    for(int i=0;i<12;i++){
      vec4 C = uLampC[i];
      if(C.w <= 0.0) continue;
      vec3 A = uLampA[i].xyz, B = uLampB[i].xyz, mid = normalize(A + B);
      if(length(dir - mid) > 0.3) continue;
      vec3 ab = B - A;
      float ang = length(dir - A - ab*clamp(dot(dir - A, ab)/max(dot(ab, ab), 1e-9), 0.0, 1.0));
      float away = metres(rawDepth(dirToUv(mid)));
      float r = max(uLampA[i].w/max(away, 1.0), pxRad*0.9);
      float seen = smoothstep(away*0.96 - 0.6, away*0.98 - 0.2, dist);              /* nearer things hide it */
      float x = ang/r;
      float glow = exp(-x*x)*0.85 + exp(-x/1.3)*0.30 + exp(-x/5.0)*0.07;
      glow += uRain*(exp(-x/8.0)*0.11 + exp(-x/20.0)*0.035);                        /* mist round the lamp */
      vec3 hot = mix(C.rgb, vec3(1.0), 0.28*exp(-x*x*3.0));
      light += hot * glow * C.w * seen;
    }
    if(road > 0.01){
      for(int i=0;i<6;i++){
        vec4 C = uPoolC[i];
        if(C.w <= 0.0) continue;
        vec2 rel = G - uPool[i].xy, ax = uPool[i].zw;
        float a = dot(rel, ax), b = rel.x*ax.y - rel.y*ax.x;
        float pool = exp(-(a*a/(1.1 + 1.4*uRain) + b*b/0.75));
        light += C.rgb * C.w * pool * road * (0.22 + 0.8*luma(col)) * (1.0 + 0.5*uRain);
      }
    }
    /* headlights whose lenses the car itself hides: a low beam from ahead of the front bumper */
    vec3 P = dir*dist;
    float height = uCamH + P.y, floorG = texture(uGround, uv).r;
    float onRoad = floorG * (1.0 - smoothstep(0.30, 0.50, height));
    for(int i=0;i<3;i++){
      vec4 C = uBeamC[i];
      if(C.w <= 0.0) continue;
      vec2 ax = uBeam[i].zw, rel = P.xz - uBeam[i].xy;
      float a = dot(rel, ax), b = rel.x*ax.y - rel.y*ax.x;
      vec4 q = uBeamS[i];                                  /* lamp height, scale, bounce, throw */
      if(a < 0.0 || a > q.w*3.0) continue;
      float w = (0.75 + 0.17*a)*q.y;
      float lobes = max(exp(-pow((b - 0.62*q.y)/0.45, 2.0)), exp(-pow((b + 0.62*q.y)/0.45, 2.0)));
      float across = mix(lobes, exp(-pow(b/w, 2.0)), smoothstep(0.6, 2.6, a));
      float along = smoothstep(0.1, 1.1, a) * exp(-pow(max(a - 2.0, 0.0)/q.w, 2.0));
      vec3 lit = C.rgb * C.w * (0.17 + 1.6*luma(col));
      light += lit * across * along * onRoad * (1.0 + 0.6*uRain);
      /* what stands in the beam and below its cut-off: the car ahead, a kerbside wall */
      float wall = (1.0 - floorG) * (1.0 - sky) * smoothstep(0.08, 0.22, height)
                 * (1.0 - smoothstep(q.x*q.y + 0.10, q.x*q.y + 0.50, height))
                 * smoothstep(0.25, 0.60, a) * exp(-a/q.w) * exp(-pow(b/(w*1.15), 2.0));
      light += C.rgb * C.w * (0.12 + 1.6*luma(col)) * wall * q.z;
    }
    col = 1.0 - (1.0 - col)*(1.0 - clamp(light*uCarAmt, 0.0, 0.92));
  }

  /* night rain: light from the lamp globes scattering in the wet air */
  if(uHaloAmt > 0.001){
    vec3 glow = vec3(0.0);
    for(int i=0;i<8;i++){
      vec4 lamp = uHalo[i];
      if(lamp.w <= 0.0) continue;
      float ang = length(dir - lamp.xyz);
      if(ang > 0.55) continue;
      float size = clamp(1.6/(1.0 + lamp.w*0.075), 0.36, 1.0);       /* far lamps: smaller and fainter */
      float x = ang/size;
      float core = exp(-x*x/(0.055*0.055))*0.36, mid = exp(-x/0.095)*0.28, wide = exp(-x/0.22)*0.11;
      vec3 c = vec3(1.0,0.70,0.36)*(core + mid) + vec3(0.62,0.60,0.66)*wide + vec3(1.0,0.72,0.40)*wide*0.35;
      /* anything well in front of the lamp hides most of its glow */
      float clearAir = mix(0.3, 1.0, smoothstep(lamp.w - 3.0, lamp.w - 0.5, dist));
      float drizzle = 0.92 + 0.16*noise(vec2(dir.x*90.0 + dir.z*40.0, dir.y*60.0 + uTime*5.0));
      glow += c * clearAir * drizzle * (0.55 + 0.45*size) * (i == 0 ? uFlicker : 1.0) * smoothstep(0.55, 0.3, ang);
    }
    col = 1.0 - (1.0 - col)*(1.0 - clamp(glow*uHaloAmt, 0.0, 0.85));
  }

  if(uLens > 0.001 && uMode == 0){
    float L_ = luma(col);
    vec3 sheen = mix(vec3(0.55,0.65,0.88), vec3(1.0,0.99,0.96), uAmbient);
    /* a faint film of water on the glass, wiped clear where a drop has just passed */
    float film = uLens*0.055*(1.0 - max(lens.clear, lens.wet));
    col = mix(col, vec3(L_)*0.6 + sheen*mix(0.07, 0.38, uAmbient), film);
    col = (col - 0.5)*(1.0 + 0.07*lens.clear*uLens) + 0.5;
    float onSky = smoothstep(0.55, 0.85, L_);          /* a bead against bright sky reads darker at its edge */
    col *= 1.0 + (mix(0.10, -0.07, onSky)*lens.wet - mix(0.17, 0.38, onSky)*min(lens.shade, 1.0))*uLens;
    float shy = 1.0 - 0.75*smoothstep(0.55, 0.85, L_);   /* on bright sky a bead shows by its edge, not by sparkle */
    col += (col*0.22 + sheen*mix(0.035, 0.09, uAmbient)) * min(lens.caustic, 1.0) * uLens * shy;
    col += sheen*(0.22*min(lens.rim, 1.0) + 0.75*min(lens.glint, 1.0)*shy)*(0.22 + 0.78*L_)*uLens;
    col *= 1.0 - 0.14*min(lens.rim + lens.shade*0.5, 1.0)*(1.0 - shy)*uLens;
  }
  col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}`;

/* Billboards (dust, steam) with per-pixel occlusion against the depth map. */
const PART_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPos;    // xyz metres, w radius metres
layout(location=1) in vec2 aLook;   // alpha, seed
uniform mat3 uRot;
uniform float uTanHalf, uAspect, uMinSize;
out vec2 vQ; out vec3 vWorld; out float vAlpha; out float vSeed;
void main(){
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec3 v = transpose(uRot) * aPos.xyz;
  if(v.z > -0.3){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float z = -v.z;
  float r = max(aPos.w, uMinSize * z * uTanHalf);
  vec2 p = (v.xy + q*r) / (z * uTanHalf);
  p.x /= uAspect;
  gl_Position = vec4(p, 0.0, 1.0);
  vQ = q; vAlpha = aLook.x; vSeed = aLook.y;
  vWorld = aPos.xyz + uRot * vec3(q*r, 0.0);
}`;

const PART_FS = `#version 300 es
${COMMON}
in vec2 vQ; in vec3 vWorld; in float vAlpha; in float vSeed;
uniform vec3 uColor;
uniform float uPuff;
out vec4 outColor;
void main(){
  float d = length(vQ);
  if(d > 1.0) discard;
  float a = pow(1.0 - d, uPuff > 0.5 ? 1.3 : 0.8);
  if(uPuff > 0.5){
    vec2 p = vQ*2.3 + vSeed*17.0;
    a *= 0.65 + 0.35*sin(p.x*2.1 + sin(p.y*1.7))*sin(p.y*2.3);
  }
  float scene = metres(rawDepth(dirToUv(normalize(vWorld))));
  a *= clamp((scene - length(vWorld)) / 0.6, 0.0, 1.0);
  outColor = vec4(uColor, a * vAlpha);
}`;
