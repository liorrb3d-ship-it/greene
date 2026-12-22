'use strict';
/* References / Process / Map modals. Native <dialog>: top layer, focus trap, Esc. Nothing loads until first opened. */
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const json = async url => {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  };
  const modals = { refs: $('refsModal'), process: $('processModal'), map: $('mapModal') };
  const box = $('lightbox');
  const openDialog = () => box.open ? box : Object.values(modals).find(d => d.open);

  const built = {};
  function open(name) {
    if (window.viewer) window.viewer.quiet();          // closes Inspect Maps, Controls, calibration; stops inertia
    for (const d of [box, ...Object.values(modals)]) if (d.open) d.close();
    modals[name].showModal();
    built[name] = built[name] || build[name]().catch(e => {
      console.error(e);
      built[name] = null;
      modals[name].querySelector('.body').textContent = 'Could not load this panel.';
    });
    if (name === 'map') built.map.then(track);
  }
  for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => open(b.dataset.open);

  /* close on X, or on a press that both starts and ends on the backdrop */
  for (const d of [box, ...Object.values(modals)]) {
    let from = null;
    d.addEventListener('pointerdown', e => { from = e.target; });
    d.addEventListener('click', e => {
      if (e.target.closest('[data-close]') || (e.target === d && from === d)) d.close();
    });
    d.addEventListener('wheel', e => { if (!e.target.closest('.body')) e.preventDefault(); }, { passive: false });
  }

  /* viewer shortcuts must not act behind a modal; default actions (Tab, Space on a button, Esc) still run */
  addEventListener('keydown', e => {
    const d = openDialog();
    if (!d) return;
    e.stopImmediatePropagation();
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    if (d === box) { e.preventDefault(); show(index + step); }
    else if (d === modals.map && window.viewer) { e.preventDefault(); window.viewer.state.yaw += step * Math.PI / 18; }
  }, true);

  /* ---------------------------------------------------------- references */
  let images = [], index = 0;
  const big = $('lbImage');
  function show(i) {
    index = (i + images.length) % images.length;
    const it = images[index];
    big.src = 'assets/refs/' + it.file;
    big.alt = it.caption || 'Reference image ' + (index + 1);
    $('lbCaption').textContent = it.caption || '';
    $('lbCount').textContent = `${index + 1} / ${images.length}`;
    for (const k of [1, -1]) new Image().src = 'assets/refs/' + images[(index + k + images.length) % images.length].file;
  }
  $('lbPrev').onclick = () => show(index - 1);
  $('lbNext').onclick = () => show(index + 1);
  let swipe = null;
  const stage = $('lbStage');
  stage.addEventListener('pointerdown', e => { swipe = e.isPrimary && !e.target.closest('button') ? { x: e.clientX, y: e.clientY } : null; });
  stage.addEventListener('pointerup', e => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) show(index + (dx < 0 ? 1 : -1));
  });

  /* ---------------------------------------------------------- builders */
  const build = {
    async refs() {
      const m = await json('assets/refs/manifest.json?v=2');
      images = m.images;
      $('refsCredit').textContent = m.credit || '';
      $('refsCount').textContent = images.length + ' images';
      $('refsGrid').replaceChildren(...images.map((it, i) => {
        const b = el('button', { type: 'button', title: it.caption || '' },
          el('img', { src: 'assets/refs/' + (it.thumb || it.file), alt: it.caption || 'Reference image ' + (i + 1), loading: 'lazy', decoding: 'async' }));
        b.onclick = () => { show(i); box.showModal(); };
        return b;
      }));
    },
    async process() {
      const p = (await json('assets/process.json?v=2')).en;
      $('processTitle').textContent = p.title;
      $('processBody').replaceChildren(el('p', { className: 'intro', textContent: p.intro }),
        ...p.sections.map((s, i) => el('section', {},
          el('h3', {}, el('b', { textContent: String(i + 1).padStart(2, '0') }), s.heading),
          el('p', { textContent: s.body }),
          el('ul', {}, ...(s.bullets || []).map(t => el('li', { textContent: t }))))));
    },
    async map() {
      const [info, res] = await Promise.all([json('assets/map.json'), fetch('assets/map.svg', { cache: 'no-cache' })]);
      if (!res.ok) throw new Error('assets/map.svg ' + res.status);
      const holder = $('mapCanvas');
      holder.innerHTML = await res.text();
      const svg = holder.querySelector('svg'), c = info.camera;
      svg.insertAdjacentHTML('beforeend',
        `<g transform="translate(${c.x} ${c.y})"><path id="fov"/><g class="pin"><circle r="11"/><circle r="4.5"/></g></g>`);
      mapInfo = c;
      $('mapCaption').textContent = info.caption;
      $('mapCoords').textContent = `Camera ≈ ${c.lat.toFixed(5)}° N, ${Math.abs(c.lon).toFixed(5)}° W`;
      /* drag on the map to turn the view */
      const aim = e => {
        const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
        const dx = pt.x - c.x, dy = pt.y - c.y;
        if (window.viewer && Math.hypot(dx, dy) > 6) window.viewer.state.yaw = (Math.atan2(dx, -dy) * 180 / Math.PI - c.heading) * Math.PI / 180;
      };
      svg.addEventListener('pointerdown', e => { svg.setPointerCapture(e.pointerId); aim(e); });
      svg.addEventListener('pointermove', e => { if (svg.hasPointerCapture(e.pointerId)) aim(e); });
      $('mapHint').textContent = HINT;
    }
  };

  /* ---------------------------------------------------------- live field-of-view cone */
  const HINT = 'The cone follows your view. Drag on the map or press ← → to turn.';
  const ROSE = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  let mapInfo = null, tracking = false;
  function track() {
    if (tracking || !mapInfo) return;
    tracking = true;
    const frame = () => {
      const cone = $('fov'), v = window.viewer;
      if (!modals.map.open || !cone) { tracking = false; return; }
      const state = v ? v.state : { yaw: 0, fov: 72 };
      const canvas = $('view');
      const half = Math.atan(Math.tan(state.fov * Math.PI / 360) * canvas.clientWidth / canvas.clientHeight);
      const head = mapInfo.heading * Math.PI / 180 + state.yaw, R = 85;
      const at = a => `${(Math.sin(a) * R).toFixed(1)} ${(-Math.cos(a) * R).toFixed(1)}`;
      cone.setAttribute('d', `M0 0L${at(head - half)}A${R} ${R} 0 0 1 ${at(head + half)}Z`);
      const deg = ((Math.round(head * 180 / Math.PI) % 360) + 360) % 360;
      $('mapHeading').textContent = `Heading ${deg}° ${ROSE[Math.round(deg / 22.5) % 16]}`;
      requestAnimationFrame(frame);
    };
    frame();
  }
})();
