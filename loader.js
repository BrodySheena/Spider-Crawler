// Loads a document (txt/md/html/docx/pdf/...), turns it into a crawler model, and writes a summary.
// Everything runs locally in the browser: the file never leaves your machine.
(() => {
  const $ = id => document.getElementById(id);
  const MAX_WORDS = 12000;
  const STOP = new Set(('a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its just may me more most my no nor not of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your yours shall upon thereof herein hereby however also use used using one two per via within without').split(' '));

  // ---------- model for the built-in sample ----------
  function sampleModel() {
    return {
      name: 'Sample terms of service', sample: true, showHeads: true, font: 'serif',
      sections: TERMS.map((s, i) => ({
        title: s.t, tags: TAGS[i] || [], heading: { level: 3, words: s.t.split(/\s+/).map(w => ({ text: w, kw: false, hot: false })) },
        paras: [s.x.split(/\s+/).map(raw => {
          const hot = raw.includes('^'), kw = hot || raw.includes('*');
          return { text: raw.replace(/[\^*]/g, ''), kw, hot };
        })]
      }))
    };
  }

  // ---------- text extraction ----------
  async function readFile(file) {
    const name = file.name.toLowerCase(), ext = name.split('.').pop();
    if (ext === 'pdf') return readPdf(file);
    if (ext === 'docx') return readDocx(file);
    const raw = await file.text();
    if (/^(html?|xhtml)$/.test(ext) || /^\s*<(!doctype|html)/i.test(raw)) return htmlToText(raw);
    if (ext === 'rtf') return raw.replace(/\\par[d]?/g, '\n').replace(/\{\\[^{}]*\}/g, '').replace(/\\[a-z]+-?\d* ?/g, '').replace(/[{}]/g, '');
    if (ext === 'json') { try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (e) { return raw; } }
    const bad = (raw.slice(0, 2000).match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g) || []).length;
    if (bad > 20) throw new Error('This looks like a binary file I can\'t read. Try txt, md, html, docx or pdf.');
    return raw;
  }

  function htmlToText(html) {
    const d = new DOMParser().parseFromString(html, 'text/html');
    d.querySelectorAll('script,style,noscript,svg,nav,footer').forEach(n => n.remove());
    d.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => h.textContent = '\n\n' + '#'.repeat(Math.min(4, +h.tagName[1])) + ' ' + h.textContent.trim() + '\n\n');
    d.querySelectorAll('li').forEach(li => li.prepend('\n- '));
    d.querySelectorAll('p,div,br,tr').forEach(n => n.append('\n'));
    return (d.body ? d.body.textContent : d.textContent) || '';
  }

  function loadScript(src) {
    return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load the PDF reader (needs internet once).')); document.head.append(s); });
  }
  async function readPdf(file) {
    if (!window.pdfjsLib) {
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    let out = '';
    for (let p = 1; p <= pdf.numPages; p++) {
      const tc = await (await pdf.getPage(p)).getTextContent();
      let lastY = null, line = '';
      tc.items.forEach(it => {
        const y = it.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 3) { out += line.trim() + '\n'; line = ''; }
        line += it.str + (it.hasEOL ? '\n' : ' '); lastY = y;
      });
      out += line.trim() + '\n\n';
      if (out.split(/\s+/).length > MAX_WORDS * 1.5) break;
    }
    if (out.replace(/\s/g, '').length < 20) throw new Error('No readable text in this PDF (it may be scanned images).');
    return out;
  }

  // docx = zip; read word/document.xml with a tiny zip reader
  async function readDocx(file) {
    const buf = await file.arrayBuffer(), dv = new DataView(buf), u8 = new Uint8Array(buf);
    let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Not a valid .docx file.');
    let n = dv.getUint16(e + 10, true), p = dv.getUint32(e + 16, true), xml = null;
    for (let i = 0; i < n; i++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const fname = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      if (fname === 'word/document.xml') {
        const ls = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
        const data = u8.subarray(ls, ls + csize);
        xml = method === 0 ? new TextDecoder().decode(data) : await inflate(data);
        break;
      }
      p += 46 + nl + el + cl;
    }
    if (!xml) throw new Error('Could not find the text inside this .docx.');
    const d = new DOMParser().parseFromString(xml, 'application/xml');
    return [...d.getElementsByTagName('w:p')].map(par => {
      const t = [...par.getElementsByTagName('w:t')].map(x => x.textContent).join('');
      const st = par.getElementsByTagName('w:pStyle')[0];
      const v = st ? st.getAttribute('w:val') || '' : '';
      if (/^title/i.test(v)) return '# ' + t;
      if (/^heading/i.test(v)) return '#'.repeat(Math.min(4, +(/\d/.exec(v) || [1])[0])) + ' ' + t;
      if (par.getElementsByTagName('w:numPr').length && t.trim()) return '- ' + t;      // bulleted / numbered paragraph
      return t;
    }).join('\n\n');
  }
  async function inflate(data) {
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter(); w.write(data); w.close();
    return new TextDecoder().decode(await new Response(ds.readable).arrayBuffer());
  }

  // ---------- analysis ----------
  const tokens = s => (s.toLowerCase().match(/[\p{L}][\p{L}'-]{2,}/gu) || []);
  const clean = w => w.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '').replace(/^['-]+|['-]+$/g, '');
  const isHeading = (l, next) => {
    if (/^#{1,6}\s+/.test(l)) return true;
    if (l.length > 70 || l.length < 3 || /[.!?,;:]$/.test(l)) return false;
    if (/^(section|chapter|article|part)\s+[\divxlc]+\b/i.test(l) || /^(\d{1,2}[.)]|\d{1,2}(\.\d{1,2})+\.?)\s+\p{Lu}/u.test(l)) return true;     // "1." / "2.1" / "3)" but not an address like "123 Main Street"
    const letters = l.replace(/[^\p{L}]/gu, '');
    return letters.length > 3 && letters === letters.toUpperCase() && !!next;
  };
  const titleCase = s => s.replace(/\b\p{L}/gu, c => c.toUpperCase());

  const BUL = /^(?:[-*•·▪◦]|\d{1,3}[.)]|[a-z][.)])\s+/;
  const headLevel = l => /^#{1,6}\s/.test(l) ? Math.min(4, l.match(/^#+/)[0].length)
    : /^\d+\.\d+\.\d+/.test(l) ? 4 : /^\d+\.\d+/.test(l) ? 3 : 2;
  const FONTS = { pdf: 'serif', docx: 'serif', rtf: 'serif', txt: 'mono', log: 'mono', csv: 'mono', json: 'mono', xml: 'mono' };

  // Keeps the document's own structure: headings, paragraphs, bullet lists, and short lines that should stay on their own line.
  function buildModel(text, name) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    text = text.replace(/\r/g, '').replace(/\u00a0/g, ' ');
    const lines = text.split('\n');
    let secs = [], cur = { title: null, level: 2, blocks: [] }, buf = [], docTitle = null;
    const flush = () => {
      if (!buf.length) return; const L = buf; buf = [];
      const avg = L.join('').length / L.length;
      if (L.length >= 2 && avg < 48 && !L.some(x => /[.!?]$/.test(x) && x.length > 40)) cur.blocks.push({ t: 'lines', lines: L, text: L.join(' ') });
      else cur.blocks.push({ t: 'p', text: L.join(' ').replace(/\s+/g, ' ').trim() });
    };
    const next = i => { for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return lines[j].trim(); return ''; };
    lines.forEach((raw, i) => {
      const l = raw.trim();
      if (!l) { flush(); return; }
      const prevBlank = i === 0 || !lines[i - 1].trim(), nextBlank = i + 1 >= lines.length || !lines[i + 1].trim();
      const alone = prevBlank && nextBlank && l.length <= 60 && l.length >= 3 && !/[.!?,;:]$/.test(l) && l.split(/\s+/).length <= 8 && !BUL.test(l);
      if (alone || isHeading(l, next(i))) {
        flush();
        if (cur.blocks.length) secs.push(cur);
        else if (cur.title && cur.level === 1 && !docTitle) docTitle = cur.title;      // a title straight above a heading is the document title
        cur = { title: l.replace(/^#+\s*/, '').trim(), level: headLevel(l), blocks: [] }; return;
      }
      if (BUL.test(l)) { flush(); cur.blocks.push({ t: 'li', text: l.replace(BUL, '') }); return; }
      const last = cur.blocks[cur.blocks.length - 1];
      if (!buf.length && last && last.t === 'li' && /^\s{2,}/.test(raw)) { last.text += ' ' + l; return; }     // wrapped bullet
      buf.push(l);
    });
    flush(); if (cur.blocks.length) secs.push(cur);
    secs = secs.filter(s => s.blocks.some(b => b.text.length > 0));
    // no headings at all: cut into chunks of ~110 words (long paragraphs are split on sentences)
    if (secs.length < 2) {
      const all = secs.length ? secs[0].blocks : text.split(/\n\s*\n/).map(p => ({ t: 'p', text: p.replace(/\s+/g, ' ').trim() })).filter(b => b.text);
      const pieces = [];
      all.forEach(b => {
        if (b.t !== 'p' || b.text.split(/\s+/).length <= 140) { pieces.push(b); return; }
        let g = [], gn = 0;
        (b.text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [b.text]).forEach(st => { g.push(st); gn += st.split(/\s+/).length; if (gn >= 60) { pieces.push({ t: 'p', text: g.join('').trim() }); g = []; gn = 0; } });
        if (g.length) pieces.push({ t: 'p', text: g.join('').trim() });
      });
      secs = []; let c = { title: null, level: 2, blocks: [] }, n = 0;
      pieces.forEach(b => { c.blocks.push(b); n += b.text.split(/\s+/).length; if (n >= 110) { secs.push(c); c = { title: null, level: 2, blocks: [] }; n = 0; } });
      if (c.blocks.length) secs.push(c);
    }
    if (!secs.length) throw new Error('That file has no readable text.');
    // cap length
    let budget = MAX_WORDS, truncated = false;
    secs = secs.filter(s => {
      if (budget <= 0) { truncated = true; return false; }
      s.blocks = s.blocks.filter(b => {
        if (budget <= 0) { truncated = true; return false; }
        const w = b.text.split(/\s+/);
        if (w.length > budget) { truncated = true; b.text = w.slice(0, budget).join(' '); if (b.lines) b.lines = [b.text]; budget = 0; } else budget -= w.length;
        return b.text.length > 0;
      });
      return s.blocks.length > 0;
    });
    // global keywords
    const freq = {};
    secs.forEach(s => s.blocks.forEach(b => tokens(b.text).forEach(t => { if (!STOP.has(t) && t.length > 3) freq[t] = (freq[t] || 0) + 1; })));
    const ranked = Object.entries(freq).filter(e => e[1] > 1).sort((a, b) => b[1] - a[1]);
    const keyset = new Set(ranked.slice(0, Math.min(60, Math.max(12, Math.round(ranked.length * .12)))).map(e => e[0]));
    // per-section words, tags, headings
    const sections = secs.map((s, i) => {
      const local = {};
      s.blocks.forEach(b => tokens(b.text).forEach(t => { if (keyset.has(t)) local[t] = (local[t] || 0) + 1; }));
      const top = Object.entries(local).sort((a, b) => b[1] - a[1]).map(e => e[0]);
      const tag = top[0], tags = []; let tagged = false;
      const toWords = str => str.split(/\s+/).filter(Boolean).map(w => {
        const c = clean(w), kw = keyset.has(c); let hot = false;
        if (kw && !tagged && c === tag) { hot = true; tagged = true; tags.push(titleCase(tag)); }
        return { text: w, kw, hot };
      });
      const blocks = s.blocks.map(b => b.t === 'lines'
        ? { type: 'lines', lines: b.lines.map(toWords) }
        : { type: b.t === 'li' ? 'li' : 'p', words: toWords(b.text) });
      const title = s.title || (top.length ? titleCase(top.slice(0, 2).join(' & ')) : 'Part ' + (i + 1));
      const heading = s.title ? { level: s.level, words: s.title.split(/\s+/).map(w => ({ text: w, kw: false, hot: false })) } : null;
      return { title, heading, tags, blocks, raw: s.blocks.map(b => b.text) };
    });
    if (docTitle && sections.length) sections[0].pre = { level: 1, words: docTitle.split(/\s+/).map(w => ({ text: w, kw: false, hot: false })) };
    return { name, sections, keyset, ranked, truncated, showHeads: true, font: FONTS[ext] || 'sans' };
  }

  // ---------- summary ----------
  function summarize(model) {
    const freq = {}; model.ranked.forEach(([w, c]) => freq[w] = c);
    const max = model.ranked.length ? model.ranked[0][1] : 1;
    const sents = [];
    model.sections.forEach((s, si) => s.raw.forEach((p, pi) => {
      (p.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || []).forEach((raw, k) => {
        const t = raw.trim(); if (t.length < 40 || t.length > 420) return;
        const tk = tokens(t); if (tk.length < 6) return;
        let sc = 0; tk.forEach(w => { if (freq[w]) sc += freq[w] / max; });
        sc = sc / Math.sqrt(tk.length);
        if (pi === 0 && k === 0) sc *= 1.25;          // lead sentence of a section
        if (/\b(must|may not|will not|cannot|liable|agree|required|total|%|\$)\b/i.test(t)) sc *= 1.1;
        sents.push({ t, sc, order: sents.length, si });
      });
    }));
    const want = Math.min(7, Math.max(3, Math.round(sents.length / 12)));
    const picked = []; const perSec = {};
    [...sents].sort((a, b) => b.sc - a.sc).forEach(s => {
      if (picked.length >= want || (perSec[s.si] || 0) >= 2) return;
      if (picked.some(p => jacc(tokens(p.t), tokens(s.t)) > .6)) return;
      picked.push(s); perSec[s.si] = (perSec[s.si] || 0) + 1;
    });
    picked.sort((a, b) => a.order - b.order);
    const total = model.sections.reduce((a, s) => a + s.blocks.reduce((b, k) => b + (k.words ? k.words.length : k.lines.reduce((x, l) => x + l.length, 0)), 0), 0);
    return {
      points: picked.map(s => s.t),
      terms: model.ranked.slice(0, 10).map(e => e[0]),
      words: total, sections: model.sections.length, sentences: sents.length,
      minutes: Math.max(1, Math.round(total / 230))
    };
  }
  function jacc(a, b) { const A = new Set(a), B = new Set(b); let i = 0; A.forEach(x => B.has(x) && i++); return i / (A.size + B.size - i || 1); }


  // ---------- one-line summary per section (shown in the left rail as the spider finishes each section) ----------
  function annotate(model) {
    const text = s => (s.blocks ? s.blocks.map(b => b.words ? b.words.map(w => w.text).join(' ') : b.lines.map(l => l.map(w => w.text).join(' ')).join(' ')) : s.paras.map(p => p.map(w => w.text).join(' '))).join(' ');
    const texts = model.sections.map(text), freq = {}, df = {};
    texts.forEach(t => { const seen = new Set(); tokens(t).forEach(w => { if (STOP.has(w) || w.length < 4) return; freq[w] = (freq[w] || 0) + 1; seen.add(w); }); seen.forEach(w => df[w] = (df[w] || 0) + 1); });
    const mx = Math.max(1, ...Object.values(freq)), N = texts.length;
    model.sections.forEach((s, i) => {
      const loc = {}; tokens(texts[i]).forEach(w => { if (!STOP.has(w) && w.length > 3) loc[w] = (loc[w] || 0) + 1; });
      const terms = Object.entries(loc).map(([w, c]) => [w, c * Math.log(1 + N / (df[w] || 1))]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]);
      const sents = (texts[i].match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || []).map(x => x.trim()).filter(x => x.length > 25);
      let best = null, bs = -1;
      sents.forEach((t, k) => { const tk = tokens(t); if (tk.length < 4) return; let sc = 0; tk.forEach(w => { if (loc[w]) sc += loc[w] * (freq[w] / mx + 0.3); }); sc = sc / Math.sqrt(tk.length) * (k === 0 ? 1.25 : 1); if (sc > bs) { bs = sc; best = t; } });
      let note = best || texts[i].slice(0, 160); if (note.length > 170) note = note.slice(0, 167).replace(/\s+\S*$/, '') + '…';
      s.note = { text: note, terms };
    });
  }
  const _load = Crawler.load; Crawler.load = m => { try { annotate(m); } catch (e) { console.error(e); } return _load(m); };

  // ---------- UI ----------
  const panel = $('summary'), toast = $('toast'), fname = $('fname');
  let lastSummaryText = '', lastName = '';
  function say(msg, ms = 3500) { toast.textContent = msg; toast.classList.add('on'); clearTimeout(say.t); say.t = setTimeout(() => toast.classList.remove('on'), ms); }
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function showSummary(sum, name, truncated) {
    lastName = name;
    lastSummaryText = 'SUMMARY OF ' + name + '\n' + sum.words.toLocaleString() + ' words · ' + sum.sections + ' sections · ~' + sum.minutes + ' min read\n\nKEY POINTS\n' +
      sum.points.map(p => '- ' + p).join('\n') + '\n\nKEY TERMS\n' + sum.terms.join(', ') + '\n';
    panel.innerHTML =
      '<h2>' + esc(name) + '</h2>' +
      '<div class="meta">' + sum.words.toLocaleString() + ' words · ' + sum.sections + ' sections · ~' + sum.minutes + ' min read' + (truncated ? ' · first ' + MAX_WORDS.toLocaleString() + ' words crawled' : '') + '</div>' +
      '<h3>Key points</h3><ul>' + sum.points.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>' +
      '<h3>Key terms</h3><div class="chips">' + sum.terms.map(t => '<span>' + esc(t) + '</span>').join('') + '</div>' +
      '<div class="note">Extractive summary: the most important sentences, picked by the crawler. Nothing was uploaded.</div>' +
      '<div class="row"><button id="s-copy">Copy</button><button id="s-save">Save .txt</button><button id="s-again">Crawl again</button><button id="s-close">Close</button></div>';
    panel.classList.add('on');
    $('s-copy').onclick = () => navigator.clipboard.writeText(lastSummaryText).then(() => say('Summary copied'), () => say('Copy blocked by browser'));
    $('s-save').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lastSummaryText], { type: 'text/plain' })); a.download = lastName.replace(/\.[^.]+$/, '') + '-summary.txt'; a.click(); URL.revokeObjectURL(a.href); };
    $('s-again').onclick = () => { panel.classList.remove('on'); Crawler.restart(); };
    $('s-close').onclick = () => panel.classList.remove('on');
  }

  async function openFile(file) {
    if (!file) return;
    panel.classList.remove('on');
    say('Reading ' + file.name + '…', 60000);
    try {
      const text = await readFile(file);
      const model = buildModel(text, file.name);
      const sum = summarize(model);
      model.onDone = () => { setTimeout(() => showSummary(sum, file.name, model.truncated), 900); return true; };
      fname.textContent = file.name;
      Crawler.load(model);
      say('Crawling ' + file.name + (model.truncated ? ' (first ' + MAX_WORDS.toLocaleString() + ' words)' : ''));
    } catch (err) { console.error(err); say(err.message || 'Could not read that file.', 6000); }
  }

  const input = $('file');
  $('open').onclick = () => input.click();
  input.onchange = () => { openFile(input.files[0]); input.value = ''; };
  $('sample').onclick = () => { panel.classList.remove('on'); fname.textContent = 'sample'; Crawler.load(sampleModel()); };

  // drag & drop anywhere
  const drop = $('drop'); let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; drop.classList.add('on'); });
  addEventListener('dragleave', e => { e.preventDefault(); if (--depth <= 0) { depth = 0; drop.classList.remove('on'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => {
    e.preventDefault(); depth = 0; drop.classList.remove('on');
    if (e.dataTransfer.files.length) openFile(e.dataTransfer.files[0]);
    else { const t = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text'); if (t) openUrl(t.split('\n')[0]); }
  });

  // ---------- spider colour + page theme (remembered between visits) ----------
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  function applyColor(hex) { Crawler.setColor(hex); $('color').value = hex; store.set('crawler.color', hex); }
  function applyTheme(t) { document.body.classList.toggle('paper', t === 'paper'); $('theme').textContent = t === 'paper' ? 'Paper' : 'Dark'; store.set('crawler.theme', t); setTimeout(() => window.dispatchEvent(new Event('resize')), 30); }
  $('color').oninput = e => applyColor(e.target.value);
  $('theme').onclick = () => applyTheme(document.body.classList.contains('paper') ? 'dark' : 'paper');
  applyColor(store.get('crawler.color') || '#eef545');
  document.body.classList.toggle('paper', (store.get('crawler.theme') || 'paper') === 'paper');
  $('theme').textContent = document.body.classList.contains('paper') ? 'Paper' : 'Dark';

  // ---------- open a document from a link ----------
  const MIME = { 'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'text/html': 'html', 'application/xhtml+xml': 'html', 'text/markdown': 'md', 'text/plain': 'txt', 'text/csv': 'csv', 'application/json': 'json', 'application/xml': 'xml', 'text/xml': 'xml', 'application/rtf': 'rtf', 'text/rtf': 'rtf' };
  // Turns a pasted link into one the browser can usually read directly (Google Docs export, GitHub raw, arXiv pdf).
  function normalizeUrl(raw) {
    let t = (raw || '').trim().replace(/^<|>$/g, '');
    if (!t || /[\r\n\t]/.test(t)) return null;
    t = t.replace(/ /g, '%20');                                  // a pasted link may contain raw spaces
    if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = 'https://' + t;
    let u; try { u = new URL(t); } catch (e) { return null; }
    if (!/^https?:$/.test(u.protocol) || !(u.hostname.includes('.') || u.hostname === 'localhost')) return null;
    let m;
    if (u.hostname === 'docs.google.com' && (m = /\/document\/d\/([\w-]+)/.exec(u.pathname))) return new URL('https://docs.google.com/document/d/' + m[1] + '/export?format=txt');
    if (u.hostname === 'github.com' && (m = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(u.pathname))) return new URL('https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + m[3]);
    if (/(^|\.)arxiv\.org$/.test(u.hostname) && (m = /^\/abs\/(.+)$/.exec(u.pathname))) return new URL('https://arxiv.org/pdf/' + m[1]);
    return u;
  }
  function nameFromUrl(u, type) {
    let n = ''; try { n = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || ''); } catch (e) {}
    const ext = MIME[(type || '').split(';')[0].trim().toLowerCase()];
    if (!/\.(pdf|docx|txt|md|markdown|html?|csv|json|xml|rtf|log)$/i.test(n)) n = (n || u.hostname.replace(/^www\./, '')) + '.' + (ext || 'html');      // only trust an extension we can read
    return n;
  }
  async function openUrl(raw) {
    const u = normalizeUrl(raw);
    if (!u) { say('That does not look like a link to a document (try https://…).', 5000); return false; }
    panel.classList.remove('on');
    const viaProxy = $('proxy').checked;
    say('Fetching ' + u.hostname + '…', 60000);
    try {
      let file;
      if (viaProxy) {
        const r = await fetch('https://r.jina.ai/' + u.href, { credentials: 'omit' });
        if (!r.ok) throw new Error('The reader service returned ' + r.status + '.');
        file = new File([await r.blob()], nameFromUrl(u, 'text/markdown').replace(/\.[a-z0-9]{2,5}$/i, '') + '.md', { type: 'text/markdown' });
      } else {
        const r = await fetch(u.href, { credentials: 'omit' });
        if (!r.ok) throw new Error('The site answered ' + r.status + '. Is the link public?');
        const type = r.headers.get('content-type') || '';
        file = new File([await r.blob()], nameFromUrl(u, type), { type });
      }
      $('link').value = '';
      await openFile(file);
      return true;
    } catch (err) {
      console.error(err);
      say(err instanceof TypeError
        ? 'That site does not let browsers read it directly. Download the file and use Open document, or tick "proxy" (sends the link to r.jina.ai).'
        : err.message, 9000);
      return false;
    }
  }
  $('go').onclick = () => openUrl($('link').value);
  $('link').addEventListener('keydown', e => { if (e.key === 'Enter') openUrl($('link').value); });
  // pasting a link (or a file) anywhere on the page opens it
  addEventListener('paste', e => {
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    const f = e.clipboardData && e.clipboardData.files && e.clipboardData.files[0];
    if (f) { e.preventDefault(); openFile(f); return; }
    const t = e.clipboardData && e.clipboardData.getData('text');
    if (t && normalizeUrl(t)) { e.preventDefault(); $('link').value = t.trim(); openUrl(t); }
  });
  window.__crawlerLoader = { normalizeUrl, nameFromUrl };

  Crawler.load(sampleModel());
  fname.textContent = 'sample';
})();
