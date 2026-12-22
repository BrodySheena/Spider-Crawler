// Crawler engine: renders a document model and animates the spider reading it.
// model = { name, sections:[{ title, paras:[[{text,kw,hot}]], tags:[string] }], onDone?():boolean(hold) }
window.Crawler = (() => {
  const doc = document.getElementById('doc');
  const cv = document.getElementById('fx');
  const ctx = cv.getContext('2d');
  const tagsEl = document.getElementById('tags');
  const hud = document.getElementById('hud');
  const cardEl = document.getElementById('card');
  const doneEl = document.getElementById('done');
  const ORANGE = '#f7a57c', PURPLE = '#8b6cf0', LILAC = '#a99bff';
  let LEG = '#eef545', LEG_RGB = '238,245,69';   // spider colour (default from the second reference video); change with Crawler.setColor()
  function setColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return;
    const n = parseInt(m[1], 16); LEG = '#' + m[1]; LEG_RGB = (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255);
    document.documentElement.style.setProperty('--spider', LEG);
    document.documentElement.style.setProperty('--spider-rgb', LEG_RGB);
  }
  const fmt = n => n.toLocaleString('en-US');

  let model = null, words = [], secs = [], TOTAL = 0, mult = 0.35;
  let W = 0, H = 0, DPR = 1;

  // ---------- spider (8 legs, evenly spaced every 45 degrees) ----------
  const REACH = 92, MAXD = 116, NL = 8, L1 = 46, L2 = 72;   // foot slot radius / hard limit on foot distance from body / upper + lower leg segment
  const spider = { x: 0, y: 0, vx: 0, vy: 0, tilt: 0, bob: 0 };
  const legs = Array.from({ length: NL }, (_, i) => ({
    i, ang: (i + 0.5) * (Math.PI * 2 / NL), sa: (i + 0.5) * (Math.PI * 2 / NL),   // ang: fixed hip slot (22.5, 67.5, ...); sa: slot the foot aims for, which sways so legs sweep across each other
    fx: 0, fy: 0, tx: 0, ty: 0, ox: 0, oy: 0, t: 1, word: -1, hold: 0, cool: 0
  }));
  // where this leg's foot would ideally stand; `lead` seconds ahead of the body so a planted foot stays useful for longer
  const legGoal = (l, lead) => {
    const k = 0.5 + (lead || 0) / 0.15 * 1;   // spider.vx/vy are scaled by 0.15/0.12 of the real velocity
    let x = spider.x + Math.cos(l.sa) * REACH + spider.vx * k, y = spider.y + Math.sin(l.sa) * REACH + spider.vy * k;
    const dx = x - spider.x, dy = y - spider.y, d = Math.hypot(dx, dy), m = MAXD - 8;
    if (d > m) { x = spider.x + dx / d * m; y = spider.y + dy / d * m; }
    return { x, y };
  };
  // The words array is in reading order, so y never goes backwards: binary-search to the band around y, then scan it.
  // Returns the word a foot should plant on: closest to (x,y), preferring this leg's own sector and words no other foot is on.
  const MINR = 20;
  const angDiff = (a, b) => { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
  function nearestWord(x, y, R, leg, lim) {
    let lo = 0, hi = TOTAL;
    while (lo < hi) { const m = (lo + hi) >> 1; if (words[m].y < y - R) lo = m + 1; else hi = m; }
    let best = null, bs = 1e9;
    for (let j = lo; j < TOTAL && words[j].y <= y + R; j++) {
      const w = words[j];
      const d = Math.hypot(w.x - x, w.y - y); if (d > R) continue;
      const bd0 = Math.hypot(w.x - spider.x, w.y - spider.y); if (bd0 > MAXD || bd0 < MINR) continue;
      if (!w.kw) continue;                                       // feet only ever touch keywords
      if (w.el.classList.contains('pending')) continue;          // untouched keywords are reserved for the touch
      let score = d;
      if (leg) {
        let da = Math.abs(Math.atan2(w.y - spider.y, w.x - spider.x) - leg.sa) % (Math.PI * 2); if (da > Math.PI) da = Math.PI * 2 - da;
        if (da > (lim || 0.55)) continue;                            // each leg keeps a generous territory (about 80 degrees) so the fan stays even, but neighbours may overlap a little
        if (da > Math.PI / NL * 1.3) score += 60;                   // prefer its own slice
        for (const m of legs) { if (m === leg) continue; const px = m.t < 1 ? m.tx : m.fx, py = m.t < 1 ? m.ty : m.fy; if (Math.hypot(w.x - px, w.y - py) < 26) { score += 400; break; } }   // two feet never share a spot
        for (const dlt of [-1, 1]) {                                // mild preference against swapping places with a neighbour (so crossings are rare)
          const m = legs[(leg.i + dlt + NL) % NL], mx = m.t < 1 ? m.tx : m.fx, my = m.t < 1 ? m.ty : m.fy;
          const diff = angDiff(Math.atan2(w.y - spider.y, w.x - spider.x), Math.atan2(my - spider.y, mx - spider.x));
          if (dlt === -1 ? diff < 0.03 : diff > -0.03) { score += 230; break; }
        }
      }
      if (score < bs) { bs = score; best = w; }
    }
    return best;
  }
  function initLegs() { legs.forEach(l => { const g = legGoal(l); l.fx = l.tx = l.ox = g.x; l.fy = l.ty = l.oy = g.y; l.t = 1; });   // start from evenly spread goals so no leg is judged against stale neighbours
    legs.forEach(l => { const g = legGoal(l), w = nearestWord(g.x, g.y, 90, l) || g; l.fx = l.ox = l.tx = w.x; l.fy = l.oy = l.ty = w.y; l.t = 1; l.word = -1; l.hold = 0; }); }

  // ---------- state ----------
  let idx = 0, acc = 0, rate = 0, rateTarget = 120, rateTimer = 0, finished = false, finishT = 0, held = false;
  let tagCount = {}, lastKw = null, scrollCur = 0, running = false, cardT = 0;
  const webs = [], rings = [], links = [];
  let pending = [];   // keyword word-indexes that have been read but not yet touched by a foot
  let forcedCool = 0, gaitCool = 0, lastGroup = 1, lookX = 0, lookY = 0, lastStep = 0;
  let lastLoad = null, speedMul = 1, legMul = 1, paused = false, secDoneN = 0, secEnter = -1, frameN = 0, docL = 0, docR = 0;
  const parts = [], shocks = [], beams = [], trail = [], flashes = [];   // visual effects
  // events for the side panels (panels.js listens): load, restart, section, sectiondone, touch, progress, seek, done
  const emit = (type, d) => { try { window.dispatchEvent(new CustomEvent('crawler', { detail: Object.assign({ type }, d || {}) })); } catch (e) {} };

  function build() {
    doc.textContent = ''; words = []; secs = [];
    doc.dataset.font = model.font || 'sans'; doc.dataset.sample = model.sample ? '1' : '';
    const addWords = (parent, ws, si) => ws.forEach(w => {
      const el = document.createElement('span');
      el.className = 'w' + (w.kw ? ' kw' : '') + (w.hot ? ' hot' : '');
      el.textContent = w.text; parent.append(el, document.createTextNode(' '));
      words.push({ el, sec: si, kw: w.kw, hot: w.hot, text: w.text, x: 0, y: 0, w: 0 });
    });
    model.sections.forEach((s, si) => {
      const first = words.length;
      const sec = document.createElement('section'); sec.className = 'sec';
      const bar = document.createElement('div'); bar.className = 'bar';
      bar.textContent = '¶ ' + (si + 1) + ' ' + s.title;
      sec.append(bar);
      if (model.showHeads && s.pre) {                           // document title above the first section
        const t = document.createElement('div'); t.className = 'h h1 title'; addWords(t, s.pre.words, si); sec.append(t);
      }
      if (model.showHeads && s.heading) {                       // the document's own heading, styled like the original
        const h = document.createElement('div'); h.className = 'h h' + Math.min(4, s.heading.level || 2);
        addWords(h, s.heading.words, si); sec.append(h);
      }
      (s.blocks || s.paras.map(w => ({ type: 'p', words: w }))).forEach(b => {
        if (b.type === 'lines') {                               // short lines that keep their own line breaks
          const wrap = document.createElement('div'); wrap.className = 'lines';
          b.lines.forEach(L => { const d = document.createElement('div'); d.className = 'ln'; addWords(d, L, si); wrap.append(d); });
          sec.append(wrap);
        } else {
          const p = document.createElement('p'); if (b.type === 'li') p.className = 'li';
          addWords(p, b.words, si); sec.append(p);
        }
      });
      doc.append(sec);
      secs.push({ kwFreq: {}, kwCount: 0, first, last: words.length - 1 });
    });
    TOTAL = words.length;
    mult = Math.min(3, Math.max(0.27, TOTAL / (130 * 90)));   // ~35 words/s typical; long docs take at most ~90s
  }

  function measure() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = W * DPR; cv.height = H * DPR; ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const sy = scrollY;
    words.forEach(w => { const r = w.el.getBoundingClientRect(); w.x = r.left + r.width / 2; w.y = r.top + sy + r.height / 2; w.w = r.width; });
    const dr = doc.getBoundingClientRect(); docL = dr.left; docR = dr.left + dr.width;
  }
  addEventListener('resize', () => { if (model) { measure(); initLegs(); } });

  function showTag(text) {
    const el = document.createElement('div'); el.className = 'tag'; el.textContent = '¶ ' + text;
    const left = Math.random() < 0.5;
    el.style.top = (84 + Math.random() * 110) + 'px';
    el.style[left ? 'left' : 'right'] = (6 + Math.random() * 40) + 'px';
    tagsEl.append(el);
    while (tagsEl.children.length > 3) tagsEl.firstChild.remove();
    setTimeout(() => el.classList.add('out'), 2600);
    setTimeout(() => el.remove(), 3200);
  }

  function readWord() {
    const w = words[idx];
    w.el.classList.add('read');
    if (w.kw) { w.el.classList.add('pending'); pending.push(idx); }
    flashes.push({ i: idx, age: 0 }); if (flashes.length > 22) flashes.shift();
    idx++;
  }

  // ---------- effects ----------
  function sparks(x, y, n, hot, speed) {
    for (let i = 0; i < n && parts.length < 220; i++) {
      const a = Math.random() * Math.PI * 2, v = (speed || 60) * (0.4 + Math.random());
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 10, age: 0, max: 0.35 + Math.random() * 0.45, r: 1 + Math.random() * 1.6, hot });
    }
  }
  const shock = (x, y, hot) => { shocks.push({ x, y, age: 0, hot }); if (shocks.length > 10) shocks.shift(); };
  function beam(x, y) { beams.push({ x0: spider.x, y0: spider.y, x1: x, y1: y, age: 0, dur: 0.85 }); }

  // a foot has landed on a keyword: highlight it
  function touch(wi) {
    const w = words[wi], s = secs[w.sec];
    w.el.classList.remove('pending'); w.el.classList.add('touched');
    cardEl.textContent = w.text; cardEl.className = w.hot ? 'pink' : ''; cardT = 1.4;
    const key = w.text.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, '');
    s.kwCount++; s.kwFreq[key] = (s.kwFreq[key] || 0) + 1;
    webs.push({ x: w.x, y: w.y, age: 0, hot: w.hot }); if (webs.length > 14) webs.shift();
    if (lastKw) links.push({ a: lastKw, b: { x: w.x, y: w.y }, age: 0 });
    if (links.length > 20) links.shift();
    lastKw = { x: w.x, y: w.y };
    rings.push({ x: w.x, y: w.y, rx: w.w / 2 + 10, ry: 11, age: 0 }); if (rings.length > 8) rings.shift();
    sparks(w.x, w.y, w.hot ? 22 : 14, w.hot, 120); shock(w.x, w.y, w.hot);
    emit('touch', { wi, x: w.x, y: w.y, hot: w.hot, text: w.text, sec: w.sec, frac: wi / Math.max(1, TOTAL - 1) });
    if (w.hot) {
      const n = (tagCount[w.sec] = (tagCount[w.sec] || 0) + 1) - 1;
      const t = (model.sections[w.sec].tags || [])[n]; if (t) showTag(t);
    }
  }

  function updateHud() {
    if (!TOTAL) return;
    const si = words[Math.min(idx, TOTAL - 1)].sec, s = secs[si];
    const top = Object.entries(s.kwFreq).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]).join(' · ');
    const kw = secs.reduce((a, x) => a + x.kwCount, 0);
    hud.textContent = 'SECTION -- ' + (si + 1) + ' / ' + secs.length +
      '\nREAD ' + String(idx).padStart(4, '0') + ' / ' + fmt(TOTAL) + ' WORDS' +
      '\nKEYWORDS ' + String(kw).padStart(3, '0') + '  ' + top;
  }

  function restart() {
    words.forEach(w => w.el.classList.remove('read', 'pending', 'touched'));
    secs.forEach(s => { s.kwFreq = {}; s.kwCount = 0; });
    idx = 0; acc = 0; finished = false; held = false; pending = []; webs.length = rings.length = links.length = 0;
    lastKw = null; tagCount = {}; tagsEl.textContent = '';
    parts.length = shocks.length = beams.length = trail.length = flashes.length = 0; secDoneN = 0; secEnter = -1;
    doneEl.classList.remove('on'); window.scrollTo(0, 0); scrollCur = 0;
    spider.x = W / 2; spider.y = words[0].y + 28; spider.vx = spider.vy = 0; initLegs();     // start mid-page so all 8 legs have text to stand on
    lookX = words[0].x; lookY = words[0].y; gaitCool = 0; lastStep = 0;
    emit('restart', {});
  }

  // jump the crawl to the start of section si: everything before it counts as already read
  function seek(si) {
    si = Math.max(0, Math.min(secs.length - 1, si | 0));
    restart();
    const stop = secs[si].first, kws = [];
    for (let j = 0; j < stop; j++) {
      const w = words[j]; w.el.classList.add('read');
      if (w.kw) { w.el.classList.add('touched'); const s = secs[w.sec], key = w.text.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, ''); s.kwCount++; s.kwFreq[key] = (s.kwFreq[key] || 0) + 1; kws.push(j); }
    }
    idx = stop; secDoneN = si; pending = [];
    spider.x = W / 2; spider.y = words[stop].y + 28; initLegs();
    lookX = words[stop].x; lookY = words[stop].y;
    scrollCur = Math.max(0, spider.y - H * 0.45); window.scrollTo(0, scrollCur);
    emit('seek', { si, kws, total: TOTAL });
  }

  function load(m) {
    model = m; build(); measure(); restart();
    lastLoad = { name: model.name, total: TOTAL, sample: !!model.sample, sections: model.sections.map((s, i) => ({ title: s.title, note: s.note || null, first: secs[i].first, last: secs[i].last })) };
    emit('load', lastLoad);
    if (!running) { running = true; requestAnimationFrame(frame); }
  }

  // ---------- drawing ----------
  // Leg anatomy copied from the footage: a short stub leaves the body sideways, the knee rides high at a sharp angle,
  // then a long straight shin drops to the foot. (hip -> stub -> knee -> foot; the knee is solved with 2-bone IK.)
  function hip(l) {                                         // hips sit along the body axis, front legs high, rear legs low
    const ux = Math.sin(spider.tilt), uy = -Math.cos(spider.tilt), off = -Math.sin(l.ang) * 10;
    return { x: spider.x + ux * off, y: spider.y + uy * off };
  }
  function stub(l) {                                        // a short stub leaves the body sideways
    const h = hip(l), c = Math.cos(l.ang), sn = Math.sin(l.ang);
    return { x: h.x + (c >= 0 ? 1 : -1) * (9 + Math.abs(c) * 6), y: h.y + sn * 6 };
  }
  function footPos(l) { return { x: l.fx, y: l.fy }; }
  function knee(l) {                                        // the knee rides high and sharp, then a long straight shin drops to the foot
    const h = stub(l), dx = l.fx - h.x, dy = l.fy - h.y, d = Math.hypot(dx, dy) || 1;
    const dd = Math.min(Math.max(d, 26), L1 + L2 - 1), ux = dx / d, uy = dy / d;
    const a = (dd * dd + L1 * L1 - L2 * L2) / (2 * dd), hh = Math.sqrt(Math.max(L1 * L1 - a * a, 0));
    let nx = -uy, ny = ux;
    const side = Math.cos(l.ang) >= 0 ? 1 : -1;
    if (Math.abs(dx) < Math.abs(dy) * 0.9) { if (nx * side < 0) { nx = -nx; ny = -ny; } }   // mostly vertical: knee bows outward
    else if (ny > 0) { nx = -nx; ny = -ny; }                                                 // mostly sideways: knee bows up
    return { x: h.x + ux * a + nx * hh, y: h.y + uy * a + ny * hh };
  }
  const rgba = a => 'rgba(' + LEG_RGB + ',' + a + ')';
  // Legs as in the footage: thin straight strokes in the spider colour, a purple square at the hip end and at the knee,
  // and a small hollow square box where the foot rests on a word.
  const JOINT = '#8b6cf0';
  function drawLeg(l, sy, t0, paper) {
    const h = hip(l), st = stub(l), k = knee(l), F = footPos(l);
    const P = [[h.x, h.y - sy], [st.x, st.y - sy], [k.x, k.y - sy], [F.x, F.y - sy]];
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.miterLimit = 6;
    const path = () => { ctx.beginPath(); ctx.moveTo(P[0][0], P[0][1]); for (let i = 1; i < 4; i++) ctx.lineTo(P[i][0], P[i][1]); };
    ctx.shadowBlur = 0; ctx.strokeStyle = '#000'; ctx.lineWidth = 3.8; path(); ctx.stroke();                 // thin dark outline so it reads over text
    ctx.shadowColor = rgba(0.5); ctx.shadowBlur = 4; ctx.strokeStyle = LEG; ctx.lineWidth = 2; path(); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = JOINT; ctx.fillRect(P[1][0] - 2.6, P[1][1] - 2.6, 5.2, 5.2); ctx.fillRect(P[2][0] - 2.8, P[2][1] - 2.8, 5.6, 5.6);   // purple square joints
    ctx.strokeStyle = LEG; ctx.lineWidth = 1.2; ctx.strokeRect(P[3][0] - 3.5, P[3][1] - 3.5, 7, 7);                                          // hollow foot box
    ctx.fillStyle = '#fff'; ctx.fillRect(P[3][0] - 1, P[3][1] - 1, 2, 2);
  }
  // Body as in the footage: a narrow dark rectangle with a spider-colour outline, a few dashes, a purple square in the middle
  // and a small hollow square just behind the tail.
  function drawBody(bx, by, t0, paper) {
    ctx.save(); ctx.translate(bx, by); ctx.rotate(spider.tilt);
    ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
    ctx.shadowColor = rgba(0.6); ctx.shadowBlur = 6;
    ctx.fillStyle = '#0a0a0a'; ctx.strokeStyle = LEG; ctx.lineWidth = 1.8; ctx.fillRect(-5.5, -19, 11, 40); ctx.strokeRect(-5.5, -19, 11, 40);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(0.75); ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(-3, -13); ctx.lineTo(3, -13); ctx.moveTo(-3, -9); ctx.lineTo(3, -9); ctx.moveTo(-3, -5); ctx.lineTo(3, -5); ctx.stroke();       // small dashes
    ctx.fillStyle = JOINT; ctx.fillRect(-2.6, 3, 5.2, 5.2);                                                                                       // purple square
    ctx.strokeStyle = LEG; ctx.lineWidth = 1.2; ctx.strokeRect(-3.5, 24, 7, 7);                                                                  // hollow square behind the tail
    ctx.restore();
  }
  function drawFx(dt, sy, paper, cur) {
    // scan beam across the line being read
    if (!finished && docR > docL) {
      const y = cur.y - sy, g = ctx.createLinearGradient(docL, 0, docR, 0);
      g.addColorStop(0, rgba(0)); g.addColorStop(0.5, rgba(paper ? 0.7 : 0.55)); g.addColorStop(1, rgba(0));
      ctx.fillStyle = g; ctx.fillRect(docL, y - 0.8, docR - docL, 1.6);
      const g2 = ctx.createLinearGradient(0, y - 11, 0, y + 11); g2.addColorStop(0, rgba(0)); g2.addColorStop(0.5, rgba(paper ? 0.1 : 0.08)); g2.addColorStop(1, rgba(0));
      ctx.fillStyle = g2; ctx.fillRect(docL, y - 11, docR - docL, 22);
    }
    // read-flash: words glow as they are read
    flashes.forEach(f => { f.age += dt; const a = 1 - f.age / 0.5; if (a <= 0) return; const w = words[f.i];
      ctx.fillStyle = rgba(0.28 * a); ctx.fillRect(w.x - w.w / 2, w.y - sy - 10, w.w, 20); });
    while (flashes.length && flashes[0].age > 0.5) flashes.shift();
    // body trail
    if (trail.length > 1) { ctx.strokeStyle = rgba(paper ? 0.35 : 0.22); ctx.lineWidth = 1.4; ctx.beginPath(); trail.forEach((p, i) => i ? ctx.lineTo(p.x, p.y - sy) : ctx.moveTo(p.x, p.y - sy)); ctx.stroke(); }
    // shockwaves
    for (let i = shocks.length - 1; i >= 0; i--) { const s = shocks[i]; s.age += dt; const k = s.age / 0.6; if (k >= 1) { shocks.splice(i, 1); continue; }
      ctx.strokeStyle = s.hot ? 'rgba(255,95,168,' + (0.6 * (1 - k)) + ')' : rgba(0.6 * (1 - k)); ctx.lineWidth = 2.2 * (1 - k) + 0.5;
      ctx.beginPath(); ctx.arc(s.x, s.y - sy, 8 + k * 70, 0, Math.PI * 2); ctx.stroke(); }
    // transmission beams (spider -> side note)
    for (let i = beams.length - 1; i >= 0; i--) { const b = beams[i]; b.age += dt; const k = b.age / b.dur; if (k >= 1.25) { beams.splice(i, 1); continue; }
      const e = Math.min(1, k), hx = b.x0 + (b.x1 - b.x0) * e, hy = b.y0 + (b.y1 - b.y0) * e, a = k > 1 ? Math.max(0, 1 - (k - 1) * 4) : 1;
      ctx.setLineDash([5, 5]); ctx.strokeStyle = rgba(0.55 * a); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(b.x0, b.y0 - sy); ctx.lineTo(hx, hy - sy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = rgba(a); ctx.shadowColor = rgba(0.9); ctx.shadowBlur = 10; ctx.beginPath(); ctx.arc(hx, hy - sy, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
      if (parts.length < 220 && Math.random() < 0.6) parts.push({ x: hx, y: hy, vx: (Math.random() - .5) * 30, vy: (Math.random() - .5) * 30, age: 0, max: 0.4, r: 1.2, hot: false }); }
    // sparks
    ctx.globalCompositeOperation = paper ? 'source-over' : 'lighter';
    for (let i = parts.length - 1; i >= 0; i--) { const q = parts[i]; q.age += dt; if (q.age >= q.max) { parts.splice(i, 1); continue; }
      q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.94; q.vy = q.vy * 0.94 + 40 * dt;
      const a = 1 - q.age / q.max; ctx.fillStyle = q.hot ? 'rgba(255,120,180,' + a + ')' : rgba(a); ctx.beginPath(); ctx.arc(q.x, q.y - sy, q.r * (0.5 + a), 0, Math.PI * 2); ctx.fill(); }
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame(t0) {
    const rdt = Math.min((t0 - (frame.last || t0)) / 1000, 0.05); frame.last = t0;
    const dt = Math.min(rdt * speedMul, 0.08);   // the speed setting scales the whole simulation (reading, body and legs together)
    rateTimer -= dt;
    if (rateTimer <= 0) {
      rateTarget = Math.random() < 0.04 ? 0 : Math.round((60 + Math.random() * 70) / 4) * 4;
      rateTimer = 1.8 + Math.random() * 2.2;
    }
    rate += ((paused ? 0 : rateTarget) - rate) * Math.min(1, dt * 2);
    if (!finished) {
      acc += rate * dt * mult;
      while (acc >= 1 && idx < TOTAL && pending.length < 3) { readWord(); acc -= 1; }   // wait for the legs to catch up
      if (pending.length >= 3) acc = 0;
      const rs = words[Math.min(idx, TOTAL - 1)].sec;
      if (rs !== secEnter) { secEnter = rs; emit('section', { si: rs }); }
      while (secDoneN < secs.length && secs[secDoneN].last < idx && !pending.some(p => words[p].sec === secDoneN)) {
        const si = secDoneN++; emit('sectiondone', { si, top: words[secs[si].first].y });
      }
      if (idx >= TOTAL && !pending.length && legs.every(l => l.t >= 1)) {
        finished = true; finishT = 0; held = !!(model.onDone && model.onDone());
        sparks(spider.x, spider.y, 90, false, 170); shock(spider.x, spider.y, false); shock(spider.x, spider.y, true);
        emit('done', {});
      }
      if (frameN++ % 6 === 0) emit('progress', { idx, total: TOTAL, kw: secs.reduce((a, s) => a + s.kwCount, 0), rate: Math.round(rate * mult * speedMul), sec: rs, paused });
    } else if (!held) {
      finishT += dt;
      if (finishT > 1.2) doneEl.classList.add('on');
      if (finishT > 4.5) restart();
    }
    const cur = words[Math.min(idx, TOTAL - 1)];
    // the body stays on the page's centre line and crawls UP and DOWN only: it follows the reading position down the page
    // and wanders a little up and back again, like the footage. It never moves sideways.
    lookY += (cur.y - lookY) * Math.min(1, dt * 1.0);
    const cx = docR > docL ? (docL + docR) / 2 : W / 2;
    const sway = (Math.sin(t0 / 1900) * 16 + Math.sin(t0 / 830 + 1.3) * 5) * Math.min(1, Math.abs(spider.by || 0) / 12 + 0.35);   // a small, slow side-to-side wobble that grows a little while it walks down
    let tx = cx + sway, ty = Math.min(lookY + 14 + Math.sin(t0 / 2300) * 38, words[TOTAL - 1].y - 60);
    const px = spider.x, py = spider.y;
    ty = Math.min(ty, words[TOTAL - 1].y - 50);                       // never below the last lines (the lower legs need words to stand on)
    // the body is heavy: velocity eases toward a capped desired speed, so it accelerates and brakes smoothly (no lurching)
    const MAXS = 52;
    const wantVx = Math.max(-MAXS, Math.min(MAXS, (tx - spider.x) * 1.1)), wantVy = Math.max(-MAXS, Math.min(MAXS, (ty - spider.y) * 1.1));
    spider.bx = (spider.bx || 0) + (wantVx - (spider.bx || 0)) * Math.min(1, dt * 2.0);
    spider.by = (spider.by || 0) + (wantVy - (spider.by || 0)) * Math.min(1, dt * 2.0);
    spider.x += (tx - spider.x) * Math.min(1, dt * 1.6); spider.y += spider.by * dt;   // x is locked to the centre line
    spider.vx += ((spider.x - px) / Math.max(dt, 1e-3) * 0.15 - spider.vx) * Math.min(1, dt * 6);
    spider.vy += ((spider.y - py) / Math.max(dt, 1e-3) * 0.12 - spider.vy) * Math.min(1, dt * 6);
    spider.tilt += (Math.max(-0.12, Math.min(0.12, spider.vx * 0.012)) - spider.tilt) * Math.min(1, dt * 2.2);   // lean into the direction of travel
    spider.bob = Math.sin(t0 / 420) * 1.1;

    scrollCur += (Math.max(0, spider.y - H * 0.45) - scrollCur) * Math.min(1, dt * 1.8);
    window.scrollTo(0, scrollCur);
    const sy = scrollY;

    // ---- legs: walk in an alternating gait, plant feet on words, and reach out to touch keywords ----
    const busy = i => legs[(i + NL) % NL].t < 1;   // is leg i mid-step?
    legs.forEach(l => { l.sa = l.ang; });   // slots stay evenly spread: legs never swap places
    legs.forEach(l => {
      if (l.t < 1) {
        l.t = Math.min(1, l.t + dt * legMul / (l.word >= 0 ? 0.26 : 0.36)); const e = l.t * l.t * (3 - 2 * l.t);
        l.fx = l.ox + (l.tx - l.ox) * e; l.fy = l.oy + (l.ty - l.oy) * e - Math.sin(l.t * Math.PI) * 13;
        l.cool = 0.4;
        if (l.t >= 1) sparks(l.fx, l.fy, 2, false, 40);                              // little impact sparks on every footfall
        if (l.t >= 1 && l.word >= 0) { touch(l.word); l.word = -1; l.hold = 0.5; }   // stay planted a moment, then return to its slot
      }
    });
    // 1) send the nearest idle leg to each keyword that is within reach
    for (let k = 0; k < pending.length; k++) {
      const wi = pending[k], w = words[wi];
      if (Math.hypot(w.x - spider.x, w.y - spider.y) > MAXD * 0.95) {              // too far for a leg: the spider shoots a thread to it instead
        if ((w.thr = (w.thr === undefined ? 1.3 : w.thr) - dt) <= 0) { beam(w.x, w.y); touch(wi); pending.splice(k, 1); k--; }
        continue;
      }
      const want = Math.atan2(w.y - spider.y, w.x - spider.x);
      let best = null, bd = 1e9;
      legs.forEach(l => {
        if (l.t < 1) return;
        let da = Math.abs(l.ang - want) % (Math.PI * 2); if (da > Math.PI) da = Math.PI * 2 - da;
        if (da < bd) { bd = da; best = l; }
      });
      if (!best) break;
      if (bd > 0.62 && (w.wait = (w.wait || 0) + dt) < 0.9) continue;   // let the leg that faces it take it; after a short wait the nearest idle leg may reach
      best.ox = best.fx; best.oy = best.fy; best.tx = w.x; best.ty = w.y; best.t = 0; best.word = wi;
      pending.splice(k, 1); k--;
    }
    // 2) organized alternating gait: the even legs step together, then the odd legs, like a real walking spider.
    const stepLeg = (l, force) => {
      const g = legGoal(l, 0.3), g0 = legGoal(l, 0), d = Math.hypot(l.fx - g.x, l.fy - g.y);
      const w0 = nearestWord(g.x, g.y, 84, l) || nearestWord(spider.x, spider.y, MAXD, l) || nearestWord(spider.x, spider.y, MAXD, l, force ? 3.2 : 1.0);
      let w = w0; if (!w) { if (d < 16) { l.retry = 0.6; return false; } w = { x: g0.x, y: g0.y }; l.retry = 1.2; }   // a hanging leg settles once, then rests                                // no keyword in reach: the leg simply hangs at its slot
      if (Math.hypot(w.x - l.fx, w.y - l.fy) < 8) { l.retry = 0.8; return false; }   // already standing there
      if (!force && Math.hypot(w.x - g.x, w.y - g.y) > d - 8) return false;     // only step if the new spot is clearly better placed
      l.ox = l.fx; l.oy = l.fy; l.tx = w.x; l.ty = w.y; l.t = 0; l.word = -1; return true;
    };
    forcedCool -= dt * legMul;
    legs.forEach(l => {                                                          // emergency: a foot stretched past its limit steps at once
      if (l.retry > 0) l.retry -= dt;
      if (l.t >= 1 && !(l.retry > 0)) {                                         // a stretched foot has to move, but one at a time, never beside a leg that is already stepping
        const dd = Math.hypot(l.fx - spider.x, l.fy - spider.y), ad = Math.abs(angDiff(Math.atan2(l.fy - spider.y, l.fx - spider.x), l.ang));
        const over = dd > MAXD || dd < MINR || ad > 0.85, urgent = dd > MAXD + 16 || ad > 1.15 || dd < MINR * 0.7;
        if (over && (urgent || (forcedCool <= 0 && !busy(l.i - 1) && !busy(l.i + 1))) && stepLeg(l, true)) forcedCool = 0.14;
      }
      if (l.hold > 0) l.hold -= dt;
    });
    // a rippling wave: one leg at a time takes a step (the one that is most out of place), never next to a leg that is already moving
    gaitCool -= dt * legMul; lastStep += dt;
    legs.forEach(l => { if (l.cool > 0) l.cool -= dt * legMul; });
    if (gaitCool <= 0) {
      const need = l => { const g = legGoal(l); return Math.max(Math.hypot(l.fx - g.x, l.fy - g.y) / REACH, Math.abs(angDiff(Math.atan2(l.fy - spider.y, l.fx - spider.x), l.sa)) / 0.75); };
      const walking = legs.filter(l => l.t < 1 && l.word < 0).length;
      let best = null, bn = 0.34;
      legs.forEach(l => { if (l.t < 1 || l.hold > 0 || l.cool > 0 || busy(l.i - 1) || busy(l.i + 1)) return; const n = need(l); if (n > bn) { bn = n; best = l; } });
      if (best && walking < 3) {
        if (stepLeg(best)) { gaitCool = 0.22; best.cool = 1.1; lastGroup = best.i; lastStep = 0; }
        else best.cool = 0.5;
      }
    }

    const paper = document.body.classList.contains('paper');
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1;
    links.forEach(k => { k.age += dt; const a = Math.max(0, 1 - k.age / 4);
      if (Math.hypot(k.a.x - k.b.x, k.a.y - k.b.y) > MAXD * 0.9) return;               // never draw a long line across the page
      ctx.strokeStyle = 'rgba(139,108,240,' + (0.5 * a) + ')';
      ctx.beginPath(); ctx.moveTo(k.a.x, k.a.y - sy); ctx.lineTo(k.b.x, k.b.y - sy); ctx.stroke(); });
    webs.forEach(w => { w.age += dt; const a = Math.max(0, 1 - w.age / 2.5);
      if (Math.hypot(w.x - spider.x, w.y - spider.y) > MAXD) return;            // threads only reach a keyword within the legs' own reach
      if (paper) { ctx.strokeStyle = 'rgba(0,0,0,' + (0.35 * a) + ')'; ctx.lineWidth = 2.6; ctx.beginPath(); ctx.moveTo(spider.x, spider.y - sy); ctx.lineTo(w.x, w.y - sy); ctx.stroke(); }   // dark underlay so threads read on white
      ctx.strokeStyle = (w.hot ? 'rgba(255,95,168,' : 'rgba(' + LEG_RGB + ',') + (0.85 * a) + ')'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(spider.x, spider.y - sy); ctx.lineTo(w.x, w.y - sy); ctx.stroke();      // ends exactly on the keyword
      ctx.fillStyle = (w.hot ? 'rgba(255,95,168,' : 'rgba(' + LEG_RGB + ',') + a + ')'; ctx.fillRect(w.x - 2, w.y - sy - 2, 4, 4); });
    rings.forEach(r => { r.age += dt; const a = Math.max(0, 1 - r.age / 3);
      ctx.strokeStyle = (paper ? 'rgba(70,70,70,' : 'rgba(235,235,255,') + (0.8 * a) + ')';
      ctx.beginPath(); ctx.ellipse(r.x, r.y - sy, Math.min(r.rx, 60), r.ry, 0, 0, Math.PI * 2); ctx.stroke(); });
    ctx.strokeStyle = 'rgba(255,95,168,.55)'; ctx.lineWidth = 1;     // thin pink thread to the word being read
    if (Math.hypot(cur.x - spider.x, cur.y - spider.y) < MAXD) { ctx.beginPath(); ctx.moveTo(spider.x, spider.y - sy); ctx.lineTo(cur.x, cur.y - sy); ctx.stroke(); }
    if (frameN % 2 === 0) { trail.push({ x: spider.x, y: spider.y }); if (trail.length > 14) trail.shift(); }
    drawFx(dt, sy, paper, cur);
    legs.forEach(l => drawLeg(l, sy, t0, paper));

    const bx = spider.x, by = spider.y - sy + spider.bob;
    drawBody(bx, by, t0, paper);
    {                                                              // label box beside the body: "CRAWLER/01" and the live reading rate
      const lx = bx + 12, ly = by - 14, txt = paused ? 'PAUSED' : Math.round(rate * mult * speedMul) + ' w/s';
      ctx.fillStyle = 'rgba(22,22,26,.92)'; ctx.fillRect(lx, ly, 92, 33);
      ctx.fillStyle = '#f2f2f2'; ctx.font = '600 11px ui-monospace,Menlo,monospace'; ctx.fillText('CRAWLER/01', lx + 7, ly + 14); ctx.fillText(txt, lx + 7, ly + 27);
    }

    // value card that rides beside the spider and shows the keyword it just touched
    if (cardT > 0) {
      cardT -= dt; cardEl.style.opacity = Math.min(1, cardT * 2.5);
      cardEl.style.transform = 'translate(' + Math.round(bx + 26 + Math.sin(t0 / 140) * 2) + 'px,' + Math.round(by - 52 + Math.cos(t0 / 170) * 2) + 'px)';
    } else cardEl.style.opacity = 0;

    updateHud();
    requestAnimationFrame(frame);
  }

  return { load, restart, seek, info: () => lastLoad, beam, setColor, setSpeed: x => { speedMul = Math.max(0.1, Math.min(6, +x || 1)); emit('speed', { v: speedMul }); }, setLegSpeed: x => { legMul = Math.max(0.3, Math.min(3, +x || 1)); emit('legspeed', { v: legMul }); }, getLegSpeed: () => legMul, getSpeed: () => speedMul, setPaused: b => { paused = !!b; }, isPaused: () => paused, secTop: si => (secs[si] ? words[secs[si].first].y : 0), _debug: () => ({ legs, spider, knee, words, hip, stub, footPos }) };
})();
