/* GLSL sources (WebGL2 / GLSL ES 3.00). No external deps. */
window.SHADERS = {};

SHADERS.vsQuad = `#version 300 es
layout(location=0) in vec2 p;
void main(){ gl_Position = vec4(p,0.,1.); }`;

SHADERS.fsMain = `#version 300 es
precision highp float; precision highp int;
out vec4 outCol;

uniform sampler2D uA, uB, uDepth, uSky, uGround;
uniform vec2  uRes;
uniform vec3  uF, uR, uU;
uniform float uTan, uTime, uYaw;
uniform float uS;            // segment progress 0..1
uniform vec3  uTint;         // transition tint
uniform float uBreath, uBloom;
uniform float uRain, uDrops, uRange, uCamH;
uniform float uNight, uSigN, uLampN;
uniform vec3  uCloudCol, uFog;
uniform float uCloudAmt, uDayLum, uZenith, uAtmos;
// lamp
uniform vec3  uLampDir, uLampPos;
uniform float uLampI, uLampGlow, uLampR;
uniform vec3  uSpillP[2];
uniform float uSpillR[2];
uniform float uSpillW[2];
// reflective emitters (lamp + 5 signals)
uniform vec3  uLP[6];
uniform vec3  uLC[6];
// signals
uniform vec3  uSigDir[5];
uniform vec3  uSigC[5];
uniform float uSigR[5];
// tv windows
uniform vec4  uTv[2];
uniform float uTvF[2];

const float PI = 3.14159265359;

float hash11(float p){ p = fract(p*.1031); p *= p+33.33; p *= p+p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec2  hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); p3 += dot(p3,p3.yzx+33.33); return fract((p3.xx+p3.yz)*p3.zy); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x), mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float a=.5, s=0.; for(int i=0;i<4;i++){ s+=a*vnoise(p); p=p*2.03+vec2(17.1,9.7); a*=.5; } return s; }
float lum(vec3 c){ return dot(c, vec3(.2126,.7152,.0722)); }

vec2 equi(vec3 d){ return vec2(atan(d.x,-d.z)/(2.*PI)+.5, .5-asin(clamp(d.y,-1.,1.))/PI); }
vec3 dirUV(vec2 uv){ float th=(uv.x-.5)*2.*PI, ph=(.5-uv.y)*PI; return vec3(sin(th)*cos(ph), sin(ph), -cos(th)*cos(ph)); }

// ---- camera lens droplets (screen space) -------------------------------
vec3 dropLayer(vec2 p, float scale, float t, float seed){
  vec2 g = p*scale; vec2 id = floor(g); vec2 f = fract(g)-.5;
  float h = hash21(id+seed), h2 = hash21(id*1.7+seed+3.1);
  if(h > .30) return vec3(0.);
  float life = fract(t*(.02+.03*h2)+h*3.);
  float slide = smoothstep(.82,1.,life);
  vec2 c = vec2((h2-.5)*.45, (fract(h*17.)-.5)*.35 - slide*.9);
  float r = (.10+.13*h2) * (1.-.35*slide) * smoothstep(0.,.08,life);
  vec2 d = f-c; d.y *= 1.0 + slide*.8;      // elongate while sliding
  float dist = length(d);
  float m = smoothstep(r, r*.72, dist);
  return vec3(-d/max(r,1e-3)*m, m);
}
vec3 drops(vec2 frag){
  vec2 p = frag*vec2(uRes.x/uRes.y,1.);
  vec3 a = dropLayer(p, 7.,  uTime, 1.);
  vec3 b = dropLayer(p+.37, 13., uTime*1.2, 9.);
  return a.z>b.z ? a : b;
}

// ---- rain streak layers (screen space, parallax with yaw) --------------
float streakLayer(vec2 p, float scale, float speed, float len, float slant, float t, float seed){
  p.x += p.y*slant;
  float col = floor(p.x*scale);
  float h = hash11(col+seed), h2 = hash11(col*1.7+seed+4.);
  float fx = fract(p.x*scale) - (.25+.5*h2);
  float w = 1. - smoothstep(0.,.045+.03*h, abs(fx));
  float q = p.y*scale*.12 + t*speed + h*37.;
  float f = fract(q);
  float s = smoothstep(0.,.02,f) * (1.-smoothstep(len*.5,len,f));
  return w*s*step(.35,h2*1.0+h*.5);
}

void main(){
  vec2 frag = gl_FragCoord.xy/uRes;
  vec2 ndc = frag*2.-1.;
  float asp = uRes.x/uRes.y;

  // lens droplets refract the view ray
  vec3 dp = vec3(0.);
  if(uDrops > .5 && uRain > .02){ dp = drops(frag); dp.xy *= dp.z*uRain; ndc += dp.xy*.045; }

  vec3 dir = normalize(uF + uR*ndc.x*uTan*asp + uU*ndc.y*uTan);
  vec2 uv = equi(dir);
  uv.x = clamp(uv.x, 2e-5, 1.-2e-5);   // keep exact seam texel away from wrap edge cases

  // seam-free UV derivatives, computed analytically from the (continuous) view direction
  vec3 ddx = dFdx(dir), ddy = dFdy(dir);
  float r2 = max(dir.x*dir.x+dir.z*dir.z, 1e-6), cy = 1./(PI*sqrt(max(1.-dir.y*dir.y,1e-6)));
  vec2 gx = vec2((-dir.z*ddx.x+dir.x*ddx.z)/r2/(2.*PI), -ddx.y*cy);
  vec2 gy = vec2((-dir.z*ddy.x+dir.x*ddy.z)/r2/(2.*PI), -ddy.y*cy);
  // at the poles the u-footprint explodes (pole pinching): cap it so the mip chain never falls to the dark global average
  gx.x = clamp(gx.x, -.006, .006); gy.x = clamp(gy.x, -.006, .006);

  // data layers (nearest depth)
  vec4 dtx = texture(uDepth, uv);
  bool isSky = dtx.b > .5;
  float dM = isSky ? 9999. : (dtx.r*255.*256. + dtx.g*255.)/65534.*uRange;
  float skyM = texture(uSky, uv).r;
  vec2 tx = 1./vec2(4096.,2048.);
  float gM = (texture(uGround,uv).r*2. + texture(uGround,uv+tx*vec2(1.2,0)).r + texture(uGround,uv-tx*vec2(1.2,0)).r
            + texture(uGround,uv+tx*vec2(0,1.2)).r + texture(uGround,uv-tx*vec2(0,1.2)).r)/6.;
  gM = smoothstep(.15,.85,gM);

  // zenith softening (sky only): blur the stretched pole streaks
  float el = dir.y;
  float zk = 1. + skyM*smoothstep(.45,.95,el)*uZenith;
  vec3 A = textureGrad(uA, uv, gx*zk, gy*zk).rgb;
  vec3 B = textureGrad(uB, uv, gx*zk, gy*zk).rgb;

  // ---- mask driven layered crossfade ---------------------------------
  float nearW = 1. - smoothstep(25., 320., dM);              // 1 = near stuff
  float delay = skyM > .5 ? 0. : mix(.10, .30, nearW);
  delay += gM*.04;
  float env = sin(PI*uS);
  float nz = (fbm(dir.xz*5.+dir.y*3.)-.5)*.09*env;
  float loc = clamp((uS - delay + nz)/.60, 0., 1.);
  float w = loc*loc*(3.-2.*loc);
  vec3 col = mix(A, B, w);

  // sky clouds drift + zenith veil (sky mask only)
  if(skyM > .002){
    vec2 cq = dir.xz/(abs(el)+.32);
    float t = uTime;
    vec2 wnd = vec2(t*.010, t*.004);
    float c1 = fbm(cq*vec2(1.0,3.2) + wnd + 3.);
    float c2 = fbm(cq*vec2(2.1,6.5) - wnd*1.7 + 11.);
    float cir = smoothstep(.46,.82, c1*.65+c2*.45) * smoothstep(.02,.30,el);
    float veil = smoothstep(.55,.98,el) * (.25+.5*fbm(cq*1.3+wnd*.5));
    float amt = (cir*uCloudAmt + veil*.22) * (1.+uRain*1.4);
    col = mix(col, uCloudCol*(1.-uRain*.35), clamp(amt,0.,.8)*skyM*uAtmos);
    // rain: overcast sky strictly inside the mask
    vec3 slate = vec3(lum(col))*vec3(.86,.93,1.05)*.78;
    col = mix(col, slate, uRain*.72*skyM);
  }

  // ---- transition tint + weather grade -------------------------------
  col *= mix(vec3(1.), uTint, env*.8);
  col = mix(col, vec3(lum(col)), .20*uRain);
  col *= mix(vec3(1.), vec3(.88,.94,1.04), uRain) * (1.-.07*uRain);

  // ---- 3D position of this pixel (metres, camera = origin) -----------
  vec3 Pp = dir*dM;

  // ---- faulty streetlamp: halo + synced spill ------------------------
  float I = mix(1., uLampI, uLampN);
  {
    float ang = acos(clamp(dot(dir,uLampDir),-1.,1.));
    float gd = uLampGlow*PI/180.;
    float globe = smoothstep(gd*1.7, gd*1.05, ang);
    float halo = exp(-pow(ang/(gd*3.),2.));
    float bl   = exp(-pow(ang/(gd*8.),2.));
    vec3 warm = vec3(1.,.74,.42);
    float dim = 1.-min(I,1.);
    col *= 1. - dim*(.86*globe + .38*halo*(1.-globe) + .12*bl)*uLampN;
    col += warm*max(I-1.,0.)*(.5*halo+.2*bl)*uLampN;
    if(!isSky){
      for(int j=0;j<2;j++){
        float dd = length(Pp - uSpillP[j]);
        float sp = exp(-pow(dd/uSpillR[j],2.))*uSpillW[j];
        col *= 1. + (I-1.)*vec3(.78,.60,.34)*sp*uLampN;
      }
      float dl = length(Pp - uLampPos);
      col *= 1. + (I-1.)*vec3(.40,.28,.14)*exp(-pow(dl/uLampR,2.))*uLampN;
    }
  }

  // ---- traffic / pedestrian signals ----------------------------------
  for(int i=0;i<5;i++){
    float a = acos(clamp(dot(dir,uSigDir[i]),-1.,1.));
    float r = uSigR[i];
    float disc = smoothstep(r, r*.55, a);
    float halo = exp(-pow(a/(r*3.2),2.));
    col = mix(col, uSigC[i]*1.1, disc*.78*uSigN*step(.001,lum(uSigC[i])));
    col += uSigC[i]*halo*.22*uSigN;
  }

  // ---- night TV glow on apartment windows ----------------------------
  for(int i=0;i<2;i++){
    vec2 q = abs(uv - uTv[i].xy)/uTv[i].zw;
    float box = (1.-smoothstep(.85,1.05,q.x))*(1.-smoothstep(.85,1.05,q.y));
    float gate = smoothstep(.22,.6,lum(col));
    float f = uTvF[i];
    col *= 1. + (f-.5)*.16*box*gate*uNight;
    col += vec3(.40,.62,1.)*(f-.35)*.10*box*gate*uNight;
  }

  // ---- rain: depth mist (foreground stays crisp) ---------------------
  if(!isSky){
    float fog = (1.-exp(-dM*.0055))*uRain*.85;
    col = mix(col, uFog, clamp(fog,0.,.9));
  }

  // ---- wet ground ----------------------------------------------------
  float wet = uRain*gM;
  if(wet > .004 && dir.y < -.004){
    float tG = uCamH/(-dir.y);
    vec3 P = dir*tG;
    // ripple rings in world space (metres)
    float ringSum = 0.; vec2 rn = vec2(0.);
    for(int k=0;k<2;k++){
      float sc = k==0 ? .9 : .55;
      vec2 g = P.xz*sc + vec2(float(k)*17.3);
      vec2 id = floor(g), f = fract(g);
      vec2 hc = hash22(id + float(k)*5.);
      float ph = fract(uTime*(.55+.35*hc.x) + hc.y*7.);
      float rr = length(f - (.2+.6*hc));
      float R = ph*.42;
      float ring = exp(-pow((rr-R)/.035,2.))*(1.-ph)*(1.-ph);
      ring *= 1. - smoothstep(18., 50., tG);
      ringSum += ring;
      rn += normalize(f-(.2+.6*hc)+1e-4)*ring;
    }
    float shimmer = fbm(P.xz*3.1 + vec2(uTime*.35, -uTime*.2));
    vec3 rd = normalize(P + vec3(dir.x,-dir.y,dir.z)*16. + vec3(rn.x*1.6+(shimmer-.5)*.8, 0., rn.y*1.6));
    vec2 ruv = equi(rd);
    vec3 refl = mix(textureLod(uA,ruv,2.6).rgb, textureLod(uB,ruv,2.6).rgb, w);
    float cosT = -dir.y;
    float F = .10 + .75*pow(1.-cosT, 3.);
    col *= 1. - .38*wet;                               // damp, darker stone
    col += refl*F*wet*(.75+.25*shimmer);
    col += vec3(.7,.8,1.)*ringSum*.12*wet*(.3+uDayLum);
    // elongated vertical reflections of lamps & signals
    for(int i=0;i<6;i++){
      vec3 L = uLP[i];
      vec3 Pm = vec3(L.x, -2.*uCamH - L.y, L.z);
      vec3 dm = normalize(Pm);
      vec3 rgt = normalize(cross(vec3(0,1,0), dm));
      vec3 dl = dir - dm;
      float dx = dot(dl, rgt), dy = dl.y;
      float sx = .010 + .006*shimmer;
      float sy = .060 + .02*shimmer;
      float band = .65 + .35*sin(dir.y*260. + uTime*2.7 + shimmer*6.);
      float s = exp(-dx*dx/(sx*sx)) * exp(-dy*dy/(sy*sy)) * band * smoothstep(.0,.02,dm.y*-1.);
      col += uLC[i]*s*wet*1.4;
    }
  }

  // ---- bloom breath on preset jumps ----------------------------------
  {
    vec3 bl = mix(textureLod(uA,uv,4.6).rgb, textureLod(uB,uv,4.6).rgb, w);
    col += max(bl-.32,0.)*(uBreath*.9 + uBloom*.12);
    col *= 1. + uBreath*.06;
  }

  // ---- rain streaks (3 parallax layers) ------------------------------
  if(uRain > .01){
    vec2 p = frag*vec2(asp,1.);
    float yo = uYaw*.02;
    float s1 = streakLayer(p + vec2(yo*1.0,0.),  26., 2.7, .55, .22, uTime, 1.);
    float s2 = streakLayer(p + vec2(yo*.6,0.),   52., 2.0, .45, .20, uTime, 7.);
    float s3 = streakLayer(p + vec2(yo*.3,0.),  110., 1.5, .40, .18, uTime, 13.);
    float k = (.05 + .10*uDayLum);
    col += vec3(.80,.86,1.)*(s1*k*1.3 + s2*k*.85 + s3*k*.5)*uRain;
  }
  // lens droplet specular rim
  if(dp.z > .01){ col += vec3(.9,.95,1.)*pow(dp.z,6.)*.10*uRain; col *= 1.-.08*dp.z*uRain; }

  // vignette + dither
  vec2 vq = frag-.5; col *= 1.-dot(vq,vq)*.38;
  col += (hash21(gl_FragCoord.xy+fract(uTime))-.5)/255.;
  outCol = vec4(clamp(col,0.,1.), 1.);
}`;

/* --------- particles: dust motes (sun / lamp) and steam plumes --------- */
SHADERS.vsPart = `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec4 a0;   // gaussian xyz, rand
layout(location=1) in vec4 a1;   // phase, size, speed, rand2
uniform int   uMode;             // 0 sun motes, 1 lamp motes, 2 steam
uniform float uTime, uAspect, uTan, uCamH, uRange, uVentScale, uPxPerRad;
uniform vec3  uF, uR, uU, uSunDir, uLampPos, uVentPos;
uniform sampler2D uDepth;
out float vA; out float vTw;
const float PI = 3.14159265359;
vec2 equi(vec3 d){ return vec2(atan(d.x,-d.z)/(2.*PI)+.5, .5-asin(clamp(d.y,-1.,1.))/PI); }
void main(){
  float t = uTime;
  vec3 pos; float size; float alpha = 1.;
  if(uMode==0){
    vec3 dir = normalize(uSunDir + a0.xyz*.62);
    float dist = 4. + a1.w*34.;
    pos = dir*dist;
    pos += vec3(sin(t*a1.z+a1.x*6.28), .6*sin(t*a1.z*.7+a1.x*11.), cos(t*a1.z*.9+a1.x*4.))*.7;
    pos.y += mod(t*.04*a1.z*3.+a1.x*5., 2.4) - 1.2;
    size = a1.y*.030;
    if(pos.y < -uCamH+1.2) alpha = 0.;
  } else if(uMode==1){
    pos = uLampPos + a0.xyz*vec3(1.5,1.3,1.5)*(.35+a1.w)
        + vec3(sin(t*a1.z+a1.x*6.28), .5*sin(t*a1.z*.6+a1.x*9.), cos(t*a1.z*.8+a1.x*3.))*.35;
    size = a1.y*.026;
  } else {
    float life = 10.;
    float age = fract(t/life + a1.x);
    float rise = (1.-exp(-age*1.7))*3.4*uVentScale;
    vec3 wind = vec3(.45,0.,.12)*age*life*.22*uVentScale;
    pos = uVentPos + vec3(a0.x*.18*uVentScale*age + sin(age*5.+a1.x*20.)*.14*uVentScale*age, rise, a0.z*.18*uVentScale*age) + wind;
    size = (.28+age*1.5)*uVentScale*(.7+a1.w*.6);
    alpha = sin(PI*age)*pow(1.-age,.6)*smoothstep(0.,.06,age);
  }
  float len = length(pos);
  vec2 uvp = equi(pos/len);
  vec4 d = texelFetch(uDepth, ivec2(clamp(uvp*vec2(4096.,2048.), vec2(0.), vec2(4095.,2047.))), 0);
  float dM = d.b>.5 ? 9999. : (d.r*255.*256.+d.g*255.)/65534.*uRange;
  if(uMode!=2 && len > dM + .3) alpha = 0.;
  if(uMode==2 && len > dM + 6.) alpha = 0.;
  float z = dot(pos,uF), x = dot(pos,uR), y = dot(pos,uU);
  if(z < .05) { gl_Position = vec4(2.,2.,2.,1.); gl_PointSize = 0.; vA = 0.; vTw = 0.; return; }
  gl_Position = vec4(x/(z*uTan*uAspect), y/(z*uTan), 0., 1.);
  float px = size/len * uPxPerRad;
  gl_PointSize = clamp(px, uMode==2 ? 2. : 1.6, uMode==2 ? 140. : 20.);
  vA = alpha;
  vTw = .55 + .45*sin(t*(1.5+a1.z*2.)+a1.x*50.);
}`;

SHADERS.fsPart = `#version 300 es
precision highp float; precision highp int;
uniform int uMode; uniform vec3 uCol; uniform float uAmt;
in float vA; in float vTw;
out vec4 o;
void main(){
  vec2 c = gl_PointCoord*2.-1.;
  float r2 = dot(c,c);
  if(vA <= 0.) discard;
  float soft = exp(-r2*(uMode==2 ? 3.2 : 4.5));
  float a = soft*vA*uAmt*(uMode==2 ? 1. : vTw);
  o = vec4(uCol*a, uMode==2 ? a : 0.);
}`;
