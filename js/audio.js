/* Procedural ambient audio (Web Audio API only, zero audio files). OFF by default. */
window.PanoAudio = (function(){
  let ctx = null, master, roomG, trafficG, rainG, rainG2, buzzG, enabled = false;
  let noiseBuf, brownBuf, nextTraffic = 0, nextDrip = 0, inited = false;

  function mkNoise(c, brown){
    const len = c.sampleRate*3, b = c.createBuffer(1,len,c.sampleRate), d = b.getChannelData(0);
    let last = 0;
    for(let i=0;i<len;i++){
      const w = Math.random()*2-1;
      if(brown){ last = (last + .02*w)/1.02; d[i] = last*3.5; } else d[i] = w;
    }
    return b;
  }
  function loop(buf){ const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; }

  function init(){
    if(inited) return; inited = true;
    ctx = new (window.AudioContext||window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
    noiseBuf = mkNoise(ctx,false); brownBuf = mkNoise(ctx,true);

    // city room tone: low brown rumble + faint air
    roomG = ctx.createGain(); roomG.gain.value = .5; roomG.connect(master);
    const rl = ctx.createBiquadFilter(); rl.type='lowpass'; rl.frequency.value = 240; rl.connect(roomG);
    loop(brownBuf).connect(rl);
    const air = ctx.createBiquadFilter(); air.type='bandpass'; air.frequency.value = 520; air.Q.value = .5;
    const airG = ctx.createGain(); airG.gain.value = .012; loop(noiseBuf).connect(air); air.connect(airG); airG.connect(roomG);
    const lfo = ctx.createOscillator(), lfoG = ctx.createGain(); lfo.frequency.value = .07; lfoG.gain.value = .006;
    lfo.connect(lfoG); lfoG.connect(airG.gain); lfo.start();

    // distant traffic swells
    trafficG = ctx.createGain(); trafficG.gain.value = 0; trafficG.connect(master);
    const tf = ctx.createBiquadFilter(); tf.type='bandpass'; tf.frequency.value = 180; tf.Q.value = .7;
    loop(brownBuf).connect(tf); tf.connect(trafficG);

    // rain bed (hiss + mid patter)
    rainG = ctx.createGain(); rainG.gain.value = 0; rainG.connect(master);
    const hp = ctx.createBiquadFilter(); hp.type='highpass'; hp.frequency.value = 1100;
    const lp = ctx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value = 7500;
    loop(noiseBuf).connect(hp); hp.connect(lp); lp.connect(rainG);
    rainG2 = ctx.createGain(); rainG2.gain.value = 0; rainG2.connect(master);
    const bp = ctx.createBiquadFilter(); bp.type='bandpass'; bp.frequency.value = 2600; bp.Q.value = .6;
    loop(noiseBuf).connect(bp); bp.connect(rainG2);

    // lamp buzz (100/200 Hz, gated by the flicker)
    buzzG = ctx.createGain(); buzzG.gain.value = 0;
    const bf = ctx.createBiquadFilter(); bf.type='lowpass'; bf.frequency.value = 1100; bf.connect(buzzG); buzzG.connect(master);
    [100, 200, 300].forEach((f,i)=>{ const o = ctx.createOscillator(); o.type='sawtooth'; o.frequency.value = f*1.003;
      const g = ctx.createGain(); g.gain.value = [1,.5,.25][i]; o.connect(g); g.connect(bf); o.start(); });
  }

  function burst(freq, q, dur, gain, type){
    if(!ctx) return;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type||'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(), t = ctx.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t+.004);
    g.gain.exponentialRampToValueAtTime(.0001, t+dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random()*2); s.stop(t+dur+.05);
  }

  return {
    setEnabled(on){
      enabled = on;
      if(on){ init(); ctx.resume(); master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setTargetAtTime(.9, ctx.currentTime, .4); }
      else if(ctx){ master.gain.setTargetAtTime(0, ctx.currentTime, .2); }
    },
    get enabled(){ return enabled; },
    crackle(){ if(enabled) burst(2400, 1.2, .05, .05); },
    /* s: {rain 0..1, buzz 0..1 (already includes look-toward), day 0..1, night 0..1} */
    update(s, now){
      if(!enabled || !ctx) return;
      const t = ctx.currentTime;
      roomG.gain.setTargetAtTime(.35 + .35*s.day, t, .5);
      rainG.gain.setTargetAtTime(s.rain*.16, t, .5);
      rainG2.gain.setTargetAtTime(s.rain*.10, t, .5);
      buzzG.gain.setTargetAtTime(s.buzz*.020*s.night, t, .02);
      if(now > nextTraffic){
        nextTraffic = now + 5 + Math.random()*9;
        const g = trafficG.gain, d = 2.5 + Math.random()*2.5;
        g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime((.05+.07*s.day)*(1-.3*s.rain), t+d*.5);
        g.linearRampToValueAtTime(0, t+d);
      }
      if(s.rain > .05 && now > nextDrip){
        nextDrip = now + (.05 + Math.random()*.35)/Math.max(.2,s.rain);
        burst(3000 + Math.random()*3500, 6, .05 + Math.random()*.05, .012*s.rain);
      }
    }
  };
})();
