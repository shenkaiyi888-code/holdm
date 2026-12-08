/* 九州：代码画的氛围与特效，不用图片、不花钱。
   背景：按玩家所在地点换一种粒子（雪、桃花、风沙、灯笼、鬼火、山雾），一块 canvas，最多 40 个粒子。
   特效：突破、进阶、天劫、收魂、重伤、结局，一次性的 CSS 动画。 */
(function(){
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cv = document.getElementById('bg'), ctx = cv.getContext('2d');
  let W = 0, H = 0, dpr = 1, kind = '', parts = [], raf = 0, lastT = 0;

  const SCENES = [
    [/北原|霜城|雪族|冰原|古妖山/, 'snow'],
    [/桃谷|合欢/, 'petal'],
    [/西漠|落雁|浮屠|须弥|幽冥|鬼域|魂渊|沙/, 'sand'],
    [/万魂|接引殿|幡|墓|乱葬/, 'wisp'],
    [/坊市|天机城|不归城|客栈|城/, 'lantern'],
    [/南疆|赤炎|血魔|火山|血池/, 'ember'],
  ];
  function sceneOf(place, sect){
    const t = String(place || '') + ' ' + String(sect || '');
    for (const [re, k] of SCENES) if (re.test(place || '')) return k;
    for (const [re, k] of SCENES) if (re.test(t)) return k;
    return 'mist';
  }
  const rnd = (a, b) => a + Math.random() * (b - a);
  function spawn(k, init){
    const p = {x: rnd(0, W), y: init ? rnd(0, H) : -10, r: 1, vx: 0, vy: 0, a: 1, ph: rnd(0, 6.28)};
    if (k === 'snow'){ p.r = rnd(1, 2.6); p.vy = rnd(14, 34); p.vx = rnd(-6, 6); p.a = rnd(.35, .8); }
    else if (k === 'petal'){ p.r = rnd(3, 5); p.vy = rnd(16, 30); p.vx = rnd(6, 18); p.a = rnd(.35, .7); }
    else if (k === 'sand'){ p.x = init ? rnd(0, W) : -10; p.y = rnd(0, H); p.r = rnd(.6, 1.4); p.vx = rnd(40, 90); p.vy = rnd(-4, 6); p.a = rnd(.2, .5); }
    else if (k === 'wisp'){ p.y = init ? rnd(0, H) : H + 10; p.r = rnd(2, 4); p.vy = rnd(-18, -8); p.a = rnd(.25, .55); }
    else if (k === 'lantern'){ p.y = init ? rnd(0, H) : H + 10; p.r = rnd(2.5, 4.5); p.vy = rnd(-10, -4); p.a = rnd(.25, .5); }
    else if (k === 'ember'){ p.y = init ? rnd(0, H) : H + 10; p.r = rnd(.8, 1.8); p.vy = rnd(-40, -18); p.vx = rnd(-8, 8); p.a = rnd(.4, .8); }
    else { p.x = init ? rnd(-W * .3, W) : -W * .4; p.y = rnd(H * .2, H); p.r = rnd(60, 140); p.vx = rnd(4, 10); p.a = rnd(.03, .07); }
    return p;
  }
  const COUNT = {snow:40, petal:18, sand:40, wisp:16, lantern:14, ember:30, mist:7};
  const COLOR = {snow:'235,240,255', petal:'240,150,185', sand:'214,180,120', wisp:'150,220,200', lantern:'240,170,80', ember:'255,120,60', mist:'170,150,200'};
  function resize(){
    dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function still(){ draw(lastT); cancelAnimationFrame(raf); raf = 0; }
  function draw(t){
    raf = requestAnimationFrame(draw);
    const dt = Math.min(.05, (t - lastT) / 1000 || 0); lastT = t;
    ctx.clearRect(0, 0, W, H);
    const c = COLOR[kind];
    for (let i = 0; i < parts.length; i++){
      const p = parts[i];
      p.ph += dt;
      p.x += (p.vx + (kind === 'snow' || kind === 'petal' || kind === 'wisp' ? Math.sin(p.ph) * 10 : 0)) * dt;
      p.y += p.vy * dt;
      if (p.y > H + 20 || p.y < -30 || p.x > W + (kind === 'mist' ? 160 : 20)) parts[i] = spawn(kind, false);
      let a = p.a;
      if (kind === 'wisp' || kind === 'lantern') a *= .6 + .4 * Math.sin(p.ph * 2);
      if (kind === 'mist'){
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, `rgba(${c},${a})`); g.addColorStop(1, `rgba(${c},0)`);
        ctx.fillStyle = g; ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2); continue;
      }
      ctx.fillStyle = `rgba(${c},${a})`;
      ctx.beginPath();
      if (kind === 'petal') ctx.ellipse(p.x, p.y, p.r, p.r * .55, p.ph, 0, 6.28);
      else ctx.arc(p.x, p.y, p.r, 0, 6.28);
      ctx.fill();
      if (kind === 'wisp' || kind === 'lantern'){ ctx.fillStyle = `rgba(${c},${a * .18})`; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3.2, 0, 6.28); ctx.fill(); }
    }
  }
  function setScene(place, sect){
    const k = sceneOf(place, sect);
    if (k === kind) return;
    kind = k; parts = Array.from({length: COUNT[k]}, () => spawn(k, true));
    if (reduce){ still(); return; }
    if (!raf) raf = requestAnimationFrame(draw);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden){ cancelAnimationFrame(raf); raf = 0; }
    else if (!reduce && kind){ lastT = performance.now(); raf = requestAnimationFrame(draw); }
  });
  addEventListener('resize', () => { resize(); if (kind){ parts = Array.from({length: COUNT[kind]}, () => spawn(kind, true)); if (reduce) still(); } });
  resize();

  /* ---- one-shot effects ---- */
  const layer = document.getElementById('fx');
  function show(cls, html, ms){
    if (reduce) ms = Math.min(ms, 1200);
    const el = document.createElement('div');
    el.className = 'fx ' + cls; el.innerHTML = html || '';
    layer.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const FX = {
    breakthrough(name){ show('fx-break', `<i></i><i></i><b>${esc(name)}</b>`, 2600); },
    stage(name){ show('fx-stage', `<b>${esc(name)}</b>`, 1600); },
    thunder(){ show('fx-thunder', '<svg viewBox="0 0 100 200" preserveAspectRatio="none"><path d="M58 0 L40 70 L55 72 L30 140 L48 142 L22 200"/></svg>', 1400); },
    souls(n){ show('fx-souls', Array.from({length: Math.min(8, Math.max(1, Math.ceil(n)))}, (_, i) => `<i style="--d:${i * 0.12}s;--x:${Math.round(rnd(-40, 40))}vw"></i>`).join(''), 2200); },
    wound(){ show('fx-wound', '', 1300); },
    ending(name){ show('fx-end', `<b>${esc(name)}</b>`, 5200); },
  };
  window.XiuFx = {setScene, ...FX};
})();
