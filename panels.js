// Side panels: the left rail writes a short summary of each section as the spider finishes it,
// the right rail is a live dashboard (progress, speed, top keywords, feed, minimap, controls).
// It only listens to events from crawler.js, so it never touches the crawl itself.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const L = document.createElement('aside'); L.id = 'notes';
  L.innerHTML = '<div class="ph"><b>SECTION NOTES</b><span id="n-count">0 / 0</span></div><div id="n-list"></div>';
  const R = document.createElement('aside'); R.id = 'live';
  R.innerHTML =
    '<div class="ph"><b>LIVE READOUT</b><span id="l-state">IDLE</span></div>' +
    '<div class="stats">' +
      '<svg id="l-ring" viewBox="0 0 64 64"><circle class="bg" cx="32" cy="32" r="27"/><circle class="fg" cx="32" cy="32" r="27" pathLength="100" stroke-dasharray="0 100"/><text id="l-pct" x="32" y="37" text-anchor="middle">0%</text></svg>' +
      '<div class="nums"><div><i>WORDS</i><b id="l-w">0</b></div><div><i>KEYWORDS</i><b id="l-k">0</b></div><div><i>SECTION</i><b id="l-s">–</b></div><div><i>RATE</i><b id="l-r">0 w/s</b></div></div>' +
    '</div>' +
    '<canvas id="l-spark" width="260" height="38"></canvas>' +
    '<div class="sub">TOP KEYWORDS</div><div id="l-top"></div>' +
    '<div class="sub">KEYWORD FEED</div><div id="l-feed"></div>' +
    '<div class="sub">MAP <em>click to jump</em></div><div id="l-map"></div>' +
    '<div class="ctl"><button id="c-pause">Pause</button><span id="c-speeds"><button data-s="0.5">0.5x</button><button data-s="1" class="on">1x</button><button data-s="2">2x</button><button data-s="4">4x</button></span></div>';
  document.body.append(L, R);

  const list = $('n-list'), feed = $('l-feed'), top = $('l-top'), map = $('l-map'), spark = $('l-spark').getContext('2d');
  let secs = [], cards = [], total = 0, freq = {}, rates = [], dots = [], showTimer = 0;

  function typeInto(el, text, done) {                           // typewriter, so the note is "written" live
    let i = 0; el.textContent = ''; el.classList.add('typing');
    clearInterval(el._t);
    el._t = setInterval(() => { i += 2; el.textContent = text.slice(0, i); if (i >= text.length) { clearInterval(el._t); el.classList.remove('typing'); done && done(); } }, 16);
  }
  function addCard(si) {
    if (cards[si]) return cards[si];
    const s = secs[si], c = document.createElement('div'); c.className = 'card reading';
    c.innerHTML = '<div class="ct"><span class="no">¶ ' + String(si + 1).padStart(2, '0') + '</span><span class="tt">' + esc(s.title) + '</span><span class="st">READING</span></div><div class="cb"></div><div class="cc"></div><div class="bar"><i></i></div>';
    c.onclick = () => window.Crawler && Crawler.seek(si);
    list.append(c); cards[si] = c;
    while (list.children.length > 7) { const old = list.firstChild; cards[cards.indexOf(old)] = null; old.remove(); }
    list.scrollTop = list.scrollHeight;
    return c;
  }
  function finishCard(si, y) {
    const c = addCard(si), s = secs[si]; if (!c.isConnected) return;
    c.classList.remove('reading'); c.classList.add('done'); c.querySelector('.st').textContent = 'DONE';
    const note = s.note || { text: 'No summary for this section.', terms: [] };
    typeInto(c.querySelector('.cb'), note.text);
    c.querySelector('.cc').innerHTML = note.terms.map(t => '<span>' + esc(t) + '</span>').join('');
    $('n-count').textContent = Math.min(si + 1, secs.length) + ' / ' + secs.length;
    list.scrollTop = list.scrollHeight;
    // a transmission beam from the spider flies to the card that was just written
    const r = c.getBoundingClientRect(); if (window.Crawler && Crawler.beam) Crawler.beam(r.left + r.width * 0.6, r.top + 14 + scrollY);
    c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 900);
  }

  function renderTop() {
    const e = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 6), mx = e.length ? e[0][1] : 1;
    top.innerHTML = e.map(([w, n]) => '<div class="tk"><span>' + esc(w) + '</span><i style="width:' + Math.round(100 * n / mx) + '%"></i><b>' + n + '</b></div>').join('');
  }
  function addFeed(d) {
    const el = document.createElement('div'); el.className = 'fi' + (d.hot ? ' hot' : '');
    el.innerHTML = '<b>' + esc(d.text.replace(/[^\p{L}\p{N}-]/gu, '')) + '</b><em>¶' + (d.sec + 1) + '</em>';
    feed.prepend(el); while (feed.children.length > 7) feed.lastChild.remove();
    const key = d.text.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, ''); if (key) freq[key] = (freq[key] || 0) + 1;
    dots.push({ f: d.frac, hot: d.hot }); drawMap(); renderTop();
  }
  function drawMap(frac) {
    const mk = secs.map((s, i) => '<u style="top:' + (100 * s.first / Math.max(1, total)) + '%" title="' + esc(s.title) + '" data-i="' + i + '"></u>').join('');
    const dt = dots.slice(-160).map(d => '<s class="' + (d.hot ? 'h' : '') + '" style="top:' + (100 * d.f) + '%"></s>').join('');
    map.innerHTML = mk + dt + '<p style="top:' + (100 * (frac || 0)) + '%"></p>';
  }
  function drawSpark() {
    const w = 260, h = 38; spark.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement).getPropertyValue('--spider-rgb').trim() || '238,245,69';
    const mx = Math.max(20, ...rates); spark.strokeStyle = 'rgba(' + css + ',.9)'; spark.lineWidth = 1.5; spark.beginPath();
    rates.forEach((r, i) => { const x = i / 59 * w, y = h - 3 - (r / mx) * (h - 8); i ? spark.lineTo(x, y) : spark.moveTo(x, y); }); spark.stroke();
    spark.lineTo(w, h); spark.lineTo(0, h); spark.fillStyle = 'rgba(' + css + ',.12)'; spark.fill();
  }

  map.onclick = e => {
    const r = map.getBoundingClientRect(), f = (e.clientY - r.top) / r.height;
    let si = 0; secs.forEach((s, i) => { if (s.first / Math.max(1, total) <= f) si = i; });
    if (window.Crawler) Crawler.seek(si);
  };
  $('c-pause').onclick = () => { const p = !Crawler.isPaused(); Crawler.setPaused(p); $('c-pause').textContent = p ? 'Resume' : 'Pause'; $('l-state').textContent = p ? 'PAUSED' : 'CRAWLING'; };
  $('c-speeds').onclick = e => { const b = e.target.closest('button'); if (!b) return; Crawler.setSpeed(+b.dataset.s); };

  function reset() { list.textContent = ''; feed.textContent = ''; cards = []; freq = {}; dots = []; rates = []; renderTop(); drawMap(0); $('n-count').textContent = '0 / ' + secs.length; }

  addEventListener('crawler', e => {
    const d = e.detail;
    if (d.type === 'load') { secs = d.sections; total = d.total; reset(); $('l-state').textContent = 'CRAWLING'; document.body.classList.add('has-panels'); $('c-pause').textContent = 'Pause'; }
    else if (d.type === 'restart') { reset(); $('l-state').textContent = 'CRAWLING'; }
    else if (d.type === 'section') addCard(d.si);
    else if (d.type === 'sectiondone') finishCard(d.si, d.top);
    else if (d.type === 'touch') addFeed(d);
    else if (d.type === 'seek') {
      list.textContent = ''; cards = []; feed.textContent = ''; dots = d.kws.map(j => ({ f: j / Math.max(1, total - 1), hot: false }));
      for (let i = Math.max(0, d.si - 4); i < d.si; i++) { const c = addCard(i); c.classList.remove('reading'); c.classList.add('done'); c.querySelector('.st').textContent = 'DONE'; const n = secs[i].note; c.querySelector('.cb').textContent = n ? n.text : ''; c.querySelector('.cc').innerHTML = n ? n.terms.map(t => '<span>' + esc(t) + '</span>').join('') : ''; }
      drawMap(); $('n-count').textContent = d.si + ' / ' + secs.length;
    }
    else if (d.type === 'done') { $('l-state').textContent = 'COMPLETE'; $('l-pct').textContent = '100%'; R.querySelector('.fg').setAttribute('stroke-dasharray', '100 100'); }
    else if (d.type === 'progress') {
      const p = Math.round(100 * d.idx / Math.max(1, d.total));
      R.querySelector('.fg').setAttribute('stroke-dasharray', p + ' 100'); $('l-pct').textContent = p + '%';
      $('l-w').textContent = d.idx.toLocaleString(); $('l-k').textContent = d.kw; $('l-s').textContent = (d.sec + 1) + '/' + secs.length; $('l-r').textContent = d.rate + ' w/s';
      rates.push(d.rate); if (rates.length > 60) rates.shift(); drawSpark();
      const cur = cards[d.sec]; if (cur) cur.querySelector('.bar i').style.width = Math.min(100, 100 * (d.idx - secs[d.sec].first) / Math.max(1, secs[d.sec].last - secs[d.sec].first + 1)) + '%';
      const p2 = map.querySelector('p'); if (p2) p2.style.top = p + '%';
      if (!d.paused) $('l-state').textContent = 'CRAWLING';
    }
  });
  // speed: toolbar slider and the panel buttons control the same value (remembered between visits)
  const sl = $('speed'), slv = $('speedv');
  const showSpeed = v => { sl.value = v; slv.textContent = v.toFixed(2).replace(/0$/, '') + 'x'; [...$('c-speeds').children].forEach(x => x.classList.toggle('on', Math.abs(+x.dataset.s - v) < 0.01)); };
  sl.oninput = () => Crawler.setSpeed(+sl.value);
  addEventListener('crawler', e => { if (e.detail.type === 'speed') { showSpeed(e.detail.v); try { localStorage.setItem('crawler.speed', e.detail.v); } catch (x) {} } });
  let saved = 2; try { saved = parseFloat(localStorage.getItem('crawler.speed')) || 2; } catch (x) {}
  if (window.Crawler) Crawler.setSpeed(saved);
  if (window.Crawler && Crawler.info && Crawler.info()) window.dispatchEvent(new CustomEvent('crawler', { detail: Object.assign({ type: 'load' }, Crawler.info()) }));   // the first document may have loaded before this file

  // leg speed: its own slider, independent of how fast the body crawls (remembered between visits)
  const ls = $('legspeed'), lsv = $('legspeedv');
  if (ls) {
    const showLeg = v => { ls.value = v; lsv.textContent = v.toFixed(2).replace(/0$/, '') + 'x'; };
    ls.addEventListener('input', () => Crawler.setLegSpeed(+ls.value));
    addEventListener('crawler', e => { if (e.detail.type === 'legspeed') { showLeg(e.detail.v); try { localStorage.setItem('crawler.legspeed', e.detail.v); } catch (x) {} } });
    let sv = 1; try { sv = parseFloat(localStorage.getItem('crawler.legspeed')) || 1; } catch (x) {}
    Crawler.setLegSpeed(sv);
  }
})();
