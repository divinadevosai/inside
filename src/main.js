// Inside: the page. Wires the editor, the run, the 3D world, the timeline, the inspector and the hand.
import { instrument } from './instrument.js';
import { run, MAX_EVENTS } from './run.js';
import { buildModel, ModelBuilder, buildView, layout, reveal, keyOf, stackAt, varsAt, show } from './model.js';
import { Scene } from './scene.js';
import { SAMPLES } from './samples.js';

const $ = (id) => document.getElementById(id);
const el = {
  sample: $('sample'), run: $('run'), share: $('share'), hand: $('hand'), help: $('help'), about: $('about'),
  blurb: $('blurb'), src: $('src'), gutter: $('gutter'), hl: $('hl'), outcome: $('outcome'),
  view: $('view'), crumbs: $('crumbs'), inspector: $('inspector'), cursor: $('cursor'), cam: $('cam'), video: $('video'), handState: $('handState'), empty: $('empty'),
  start: $('start'), back: $('back'), play: $('play'), fwd: $('fwd'), t: $('t'), marks: $('marks'), step: $('step'), speed: $('speed'), toError: $('toError'), follow: $('follow'),
  live: $('live'), clear: $('clear'), file: $('file'),
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

const scene = new Scene(el.view);
let model = null;
let fns = [];
let t = 0;
let playing = false;
let baseSpeed = 12; // steps per second at "Normal", tuned per run
let tagKey = '';
let stopHand = null;

// ---------- editor ----------
function setCode(code) {
  el.src.value = code;
  syncGutter();
}
function syncGutter() {
  const n = el.src.value.split('\n').length;
  if (el.gutter.children.length !== n) el.gutter.innerHTML = Array.from({ length: n }, (_, i) => `<li>${i + 1}</li>`).join('');
  el.gutter.scrollTop = el.src.scrollTop;
  placeHighlight();
}
let hlLine = 0, hlBad = false;
function highlight(line, bad = false) {
  if (hlLine === line && hlBad === bad) return;
  el.gutter.children[hlLine - 1]?.classList.remove('on', 'bad');
  hlLine = line;
  hlBad = bad;
  if (line) el.gutter.children[line - 1]?.classList.add(bad ? 'bad' : 'on');
  placeHighlight(true);
}
function placeHighlight(scrollIntoView = false) {
  if (!hlLine) { el.hl.style.display = 'none'; return; }
  const lh = 20;
  const top = 10 + (hlLine - 1) * lh;
  if (scrollIntoView && (top < el.src.scrollTop + 20 || top > el.src.scrollTop + el.src.clientHeight - 40)) {
    el.src.scrollTop = Math.max(0, top - el.src.clientHeight / 2);
    el.gutter.scrollTop = el.src.scrollTop;
  }
  el.hl.style.display = 'block';
  el.hl.style.top = `${top - el.src.scrollTop}px`;
  el.hl.classList.toggle('bad', hlBad);
}
el.src.addEventListener('input', syncGutter);
el.src.addEventListener('scroll', () => { el.gutter.scrollTop = el.src.scrollTop; placeHighlight(); });
el.src.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: a, selectionEnd: b, value } = el.src;
    el.src.value = value.slice(0, a) + '  ' + value.slice(b);
    el.src.selectionStart = el.src.selectionEnd = a + 2;
    syncGutter();
  }
});

// ---------- examples and sharing ----------
el.sample.innerHTML = SAMPLES.map((s) => `<option value="${s.id}">${esc(s.title)}</option>`).join('') + '<option value="own">Your own code</option>';
function loadSample(id) {
  const s = SAMPLES.find((x) => x.id === id);
  if (!s) return;
  el.sample.value = id;
  el.blurb.textContent = s.blurb;
  setCode(s.code);
}
el.sample.addEventListener('change', () => {
  if (el.sample.value === 'own') {
    el.blurb.textContent = 'Paste or write any JavaScript that runs on its own (no imports, no DOM), then press Run.';
    setCode('// Your code here\n');
    el.src.focus();
    return;
  }
  loadSample(el.sample.value);
  go();
});
const toB64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
el.share.addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#code=${toB64(el.src.value)}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    flash(el.share, 'Link copied');
  } catch {
    flash(el.share, 'Copy the address bar');
  }
});
function flash(btn, text) {
  const old = btn.textContent;
  btn.textContent = text;
  setTimeout(() => (btn.textContent = old), 1600);
}

// ---------- running ----------
async function go() {
  setPlaying(false);
  el.outcome.className = 'outcome';
  el.outcome.textContent = 'Running…';
  let inst;
  try {
    inst = instrument(el.src.value);
  } catch (e) {
    el.outcome.className = 'outcome bad';
    el.outcome.textContent = `Couldn't read the program: ${e.message}${e.line ? ` (line ${e.line})` : ''}`;
    if (e.line) highlight(e.line, true);
    return;
  }
  fns = inst.fns;
  const res = await run(inst.code);
  if (!res.events.length) {
    el.outcome.className = 'outcome bad';
    el.outcome.textContent = res.error || 'Nothing happened: the program made no calls and changed no variables.';
    return;
  }
  full = buildModel(res.events, fns);
  expanded.clear();
  viewCache.clear();
  model = view();
  scene.setModel(model);
  scene.follow = true;
  el.follow.setAttribute('aria-pressed', 'true');
  el.empty.hidden = true;
  const steps = model.events.length;
  el.t.max = String(steps - 1);
  // a whole run takes about 15 seconds at Normal, however long it is
  baseSpeed = Math.min(600, Math.max(5, steps / 15));
  el.toError.hidden = model.firstError < 0;

  const nCalls = model.total - 1;
  const errs = full.calls.filter((c) => c.error && !c.threw).length;
  const parts = [`<b>${nCalls.toLocaleString()}</b> call${nCalls === 1 ? '' : 's'}`, `${steps} steps`, `${res.ms.toFixed(res.ms < 10 ? 1 : 0)} ms`];
  if (errs) parts.push(`<span style="color:#ff8aa0">${errs} error${errs > 1 ? 's' : ''}</span>`);
  if (res.outcome === 'limit') parts.push(`stopped early: the playground's limit is ${MAX_EVENTS.toLocaleString()} steps and about ${(MAX_EVENTS * 25 / 1e6).toFixed(0)} million operations (the inside command has no such limit)`);
  parts.push(...foldNote());
  const last = [...model.events].reverse().find((e) => e.k === 'log');
  el.outcome.className = res.outcome === 'error' ? 'outcome bad' : 'outcome ok';
  el.outcome.innerHTML = parts.join(' · ') + (res.outcome === 'error' ? `<br>${esc(res.error)}` : last ? `<br>console: ${esc(last.text)}` : '');
  drawMarks();
  select(null);
  setT(0, true);
  if (!reduce) setPlaying(true);
}
el.run.addEventListener('click', go);

// ---------- time ----------
function setT(next, quiet = false) {
  if (!model) return;
  const max = model.events.length - 1;
  next = Math.max(0, Math.min(max, Math.round(next)));
  const moved = next !== t;
  t = next;
  scene.setTime(t, { quiet: quiet || !moved });
  el.t.value = String(t);
  describe();
  crumbs();
  inspect();
  if (t >= max && playing) {
    setPlaying(false);
    if (live && liveStatus.state === 'running') setLiveFollow(true);
  }
}

function setPlaying(on) {
  if (on && live && liveFollow) setLiveFollow(false);
  if (on && model && t >= model.events.length - 1) setT(0, true);
  playing = on && !!model;
  el.play.textContent = playing ? '❚❚' : '▶';
  el.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if (playing) {
    scene.follow = el.follow.getAttribute('aria-pressed') === 'true';
    last = performance.now();
    acc = t;
    requestAnimationFrame(tick);
  }
}
let last = 0, acc = 0;
function tick(now) {
  if (!playing) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt * baseSpeed * Number(el.speed.value);
  if (Math.floor(acc) !== t) setT(Math.floor(acc));
  requestAnimationFrame(tick);
}
el.play.addEventListener('click', () => setPlaying(!playing));
el.start.addEventListener('click', () => { setPlaying(false); setT(0, true); });
el.back.addEventListener('click', () => { setPlaying(false); setLiveFollow(false); setT(t - 1); });
el.fwd.addEventListener('click', () => { setPlaying(false); setLiveFollow(false); setT(t + 1); });
el.t.addEventListener('input', () => { setPlaying(false); setLiveFollow(false); setT(Number(el.t.value)); });
el.toError.addEventListener('click', jumpToError);
el.follow.addEventListener('click', () => {
  const on = el.follow.getAttribute('aria-pressed') !== 'true';
  el.follow.setAttribute('aria-pressed', String(on));
  scene.follow = on;
});
scene.onUserMove = () => el.follow.setAttribute('aria-pressed', 'false');

function jumpToError() {
  if (!model || model.firstError < 0) return;
  setPlaying(false);
  setT(model.firstError);
  const c = full.calls.find((x) => x.errAt === model.firstError) ?? model.root;
  showCall(c);
  el.follow.setAttribute('aria-pressed', 'false');
}

// what just happened, in words
function describe() {
  const e = model.events[t];
  if (!e) { el.step.textContent = ''; return; }
  const call = model.byC.get(e.c) ?? model.root;
  const where = call === model.root ? 'top level' : call.name;
  let html = `<b>${t + 1}</b>/${model.events.length} · `;
  let line = 0, bad = false;
  if (e.k === 'call') {
    const f = fns[e.fn];
    html += `<span class="in">→ ${esc(f.name)}(${esc(e.args.map((a) => show(a, 24)).join(', '))})</span> called`;
    line = f.line;
  } else if (e.k === 'ret') {
    html += `<span class="ok">← ${esc(where)} returned ${esc(show(e.value, 50))}</span>`;
    line = fns[call.fn]?.endLine ?? 0;
    const lastSet = call.sets.filter((s) => s.at <= t).pop();
    if (lastSet) line = lastSet.line;
  } else if (e.k === 'leave') {
    html += `${esc(where)} finished in ${e.ms < 1 ? e.ms.toFixed(2) : e.ms.toFixed(1)} ms`;
  } else if (e.k === 'set') {
    html += `in ${esc(where)}: <b>${esc(e.name)}</b> = ${esc(show(e.value, 60))}`;
    line = e.line;
  } else if (e.k === 'log') {
    html += `console: ${esc(e.text)}`;
  } else if (e.k === 'err') {
    html += `<span class="bad">✗ ${esc(show(e.error, 80))} in ${esc(where)}${e.line ? ` (line ${e.line})` : ''}</span>`;
    // the stack says exactly where it was thrown, when it's in this call's own file
    const own = fns[call.fn]?.file;
    const sameFile = !e.file || !own || e.file.endsWith(own);
    line = (e.line && sameFile ? e.line : 0) || call.sets.filter((s) => s.at <= t).pop()?.line || fns[call.fn]?.line || 0;
    bad = true;
  }
  el.step.innerHTML = html;
  if (!line) return;
  if (live) {
    const file = (e.k === 'call' ? fns[e.fn] : fns[call.fn])?.file;
    if (file) showFile(file).then((ok) => ok && highlight(line, bad));
  } else highlight(line, bad);
}

function crumbs() {
  const stack = stackAt(model, t);
  const shown = stack.length > 7 ? [stack[0], null, ...stack.slice(-5)] : stack;
  el.crumbs.innerHTML = shown.map((c, i) => (c ? `<button type="button" data-c="${c.c}">${esc(c === model.root ? 'program' : c.name)}</button>` : '<span>…</span>') + (i < shown.length - 1 ? '<span>›</span>' : '')).join('');
}
el.crumbs.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-c]');
  if (!b) return;
  const c = model.byC.get(Number(b.dataset.c));
  if (c) showCall(c);
});

// ---------- the timeline's marks: where calls bunch up, and where errors happened ----------
function drawMarks() {
  const cv = el.marks, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = w * devicePixelRatio;
  cv.height = h * devicePixelRatio;
  const g = cv.getContext('2d');
  g.scale(devicePixelRatio, devicePixelRatio);
  g.fillStyle = '#0d141c';
  g.beginPath();
  g.roundRect(0, 0, w, h, 6);
  g.fill();
  if (!model) return;
  const n = model.events.length, bins = Math.max(1, Math.floor(w / 3)), depth = new Array(bins).fill(0);
  // the height of each bar is how deep the call stack is at that moment
  let d = 0;
  model.events.forEach((e, i) => {
    if (e.k === 'call') d++;
    else if (e.k === 'leave') d--;
    const b = Math.min(bins - 1, Math.floor((i / n) * bins));
    depth[b] = Math.max(depth[b], d);
  });
  const maxD = Math.max(1, ...depth);
  g.fillStyle = 'rgba(60,255,180,0.35)';
  depth.forEach((v, b) => {
    const bh = (v / maxD) * (h - 6);
    g.fillRect(b * (w / bins), h - 3 - bh, Math.max(1, w / bins - 1), bh);
  });
  g.fillStyle = '#ff2e5b';
  model.events.forEach((e, i) => { if (e.k === 'err') g.fillRect((i / n) * w - 1, 0, 3, h); });
}
new ResizeObserver(drawMarks).observe(el.marks);

// ---------- grabbing rooms and the inspector ----------
let selected = null;

// ---------- zoom: what's drawn, and opening rooms up ----------
let full = null; // every call in the run
const expanded = new Set(); // rooms you've opened (call numbers and group keys)
const viewCache = new Map(); // group rooms, kept between rebuilds so they keep their place and state

function view() {
  return layout(buildView(full, { expanded, cache: viewCache }));
}
function rebuild() {
  model = view();
  scene.setModel(model, { keep: true });
  // keep the "N rooms drawn" note in the summary up to date
  const note = el.outcome.querySelector('.fold');
  const text = foldNote()[0];
  if (note) note.outerHTML = text ? text : '';
}
const canOpen = (c) => !!c && (c.group ? !expanded.has(c.key) : c.hidden > 0);
function foldNote() {
  const drawn = model.calls.length - 1, total = model.total - 1;
  return drawn < total ? [`<span class="fold">${drawn.toLocaleString()} rooms drawn · double-click a room marked <b>+</b> or <b>▸</b> to open it</span>`] : [];
}
/** Open a closed room or a group, and look at it. */
function openRoom(c) {
  expanded.add(keyOf(c));
  rebuild();
  select(c);
  scene.flyTo(c);
}
function foldRoom(c) {
  expanded.delete(keyOf(c));
  rebuild();
  select(c);
}
/** Grab any call, opening whatever it's folded inside so it's drawn. */
function showCall(c) {
  if (c !== model.root && !scene.drawn?.has(c)) {
    reveal(c, expanded);
    rebuild();
  }
  select(c);
  if (c !== model.root) scene.flyTo(c);
  el.follow.setAttribute('aria-pressed', 'false');
}

function inspectGroup(g) {
  const fmt = (ms) => (ms < 1 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms`);
  const open = expanded.has(g.key);
  el.inspector.innerHTML = `
    <button class="btn ghost icon close" type="button" data-act="close" aria-label="Close">×</button>
    <h2>${esc(g.base)} <span class="times">×${g.count.toLocaleString()}</span></h2>
    <p class="sub">${g.count.toLocaleString()} calls to ${esc(g.base)}() from ${esc(g.parent === model.root ? 'the top level' : g.parent.name)}${g.line ? ` · line ${g.line}` : ''}</p>
    <h3>Time</h3>
    <dl><dt>total</dt><dd>${fmt(g.ms)}</dd><dt>average</dt><dd>${fmt(g.ms / g.count)}</dd><dt>slowest</dt><dd>${fmt(g.slowest.ms)} <small>${esc(g.base)}(${esc(g.slowest.args.map((a) => show(a, 16)).join(', '))})</small></dd></dl>
    ${g.errors ? `<h3>Errors</h3><div class="val bad">${g.errors} of them threw: ${esc(show(g.error, 160))}</div>` : ''}
    ${g.more ? `<p class="inside-note">Showing the first 400; ${g.more.toLocaleString()} more aren't drawn.</p>` : ''}
    <div class="links">
      ${open ? `<button class="btn ghost" type="button" data-act="fold">Fold them back up</button>` : `<button class="btn run" type="button" data-act="open">Open: show all ${g.count.toLocaleString()}</button>`}
      <button class="btn ghost" type="button" data-act="slowest">Grab the slowest</button>
      ${g.errors ? `<button class="btn ghost" type="button" data-act="first-error">Grab the one that threw</button>` : ''}
      <button class="btn ghost" type="button" data-act="parent">↑ ${esc(g.parent === model.root ? 'program' : g.parent.name)}</button>
    </div>`;
  if (tagKey !== `g${g.key}`) { tagKey = `g${g.key}`; scene.updateTag(); }
}
function select(c) {
  selected = c;
  scene.select(c);
  tagKey = '';
  inspect();
}

function inspect() {
  const c = selected ?? (model ? scene.current() : null);
  if (!c || !model) { el.inspector.hidden = true; return; }
  el.inspector.hidden = false;
  if (c.group) return inspectGroup(c);
  const st = scene.state(c);
  const isRoot = c === model.root;
  const vars = varsAt(c, t);
  const logs = c.logs.filter((l) => l.at <= t);
  const ms = c.ms ? (c.ms < 1 ? `${c.ms.toFixed(2)} ms` : `${c.ms.toFixed(1)} ms`) : '';
  let result;
  if (st === 'hidden') result = `<div class="val wait">Not called yet at this moment.</div>`;
  else if (c.error && ((c.errAt ?? Infinity) <= t || (c.threw && c.to <= t))) result = `<div class="val bad">${c.threw ? 'Passed on the error: ' : 'Threw '}${esc(show(c.error, 200))}</div>`;
  else if (c.hasRet && c.retAt <= t) result = `<div class="val ret">${esc(show(c.ret, 300))}</div>`;
  else if (st === 'active') result = `<div class="val wait">Still running…</div>`;
  else result = `<div class="val">undefined</div>`;

  el.inspector.innerHTML = `
    <button class="btn ghost icon close" type="button" data-act="close" aria-label="Close">×</button>
    <h2>${esc(isRoot ? 'program' : c.name)}${isRoot ? '' : `(${esc(c.params.join(', '))})`}</h2>
    <p class="sub">${selected ? 'Grabbed' : 'Running now'}${c.line ? ` · line ${c.line}` : ''}${ms && st !== 'active' ? ` · took ${ms}` : ''}${c.children.length ? ` · made ${c.children.length} call${c.children.length > 1 ? 's' : ''}` : ''}</p>
    ${!isRoot && c.args.length ? `<h3>Called with</h3><dl>${c.args.map((a, i) => `<dt>${esc(c.params[i] ?? `arg${i}`)}</dt><dd>${esc(show(a, 120))}</dd>`).join('')}</dl>` : ''}
    ${isRoot ? '' : `<h3>${c.error && c.threw ? 'Result' : 'Returned'}</h3>${result}`}
    ${vars.size ? `<h3>Variables at this moment</h3><dl>${[...vars.values()].map((v) => `<dt>${esc(v.name)}</dt><dd>${esc(show(v.value, 120))} <small>line ${v.line}</small></dd>`).join('')}</dl>` : ''}
    ${logs.length ? `<h3>Console</h3><ul class="logs">${logs.slice(-8).map((l) => `<li>${esc(l.text)}</li>`).join('')}</ul>` : ''}
    ${c.hidden ? `<p class="inside-note">${c.hidden.toLocaleString()} call${c.hidden > 1 ? 's' : ''} inside, not drawn yet.</p>` : ''}
    <div class="links">
      ${c.hidden ? `<button class="btn run" type="button" data-act="open">Open: show what's inside</button>` : ''}
      ${!isRoot && expanded.has(keyOf(c)) && c.vchildren?.length ? `<button class="btn ghost" type="button" data-act="fold">Fold it back up</button>` : ''}
      ${c.parent ? `<button class="btn ghost" type="button" data-act="parent">↑ ${esc(c.parent === model.root ? 'program' : c.parent.name)}</button>` : ''}
      ${!isRoot ? `<button class="btn ghost" type="button" data-act="go-start">⏮ When it was called</button><button class="btn ghost" type="button" data-act="go-end">⏭ When it finished</button>` : ''}
    </div>`;

  // keep the floating value tag above a grabbed room in step with time
  const key = selected ? `${selected.c}:${scene.state(selected)}:${selected.hasRet && selected.retAt <= t}` : '';
  if (key !== tagKey) { tagKey = key; if (selected) scene.updateTag(); }
}
el.inspector.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const c = selected ?? scene.current();
  if (!act || !c) return;
  if (act === 'close') { select(null); el.inspector.hidden = true; }
  if (act === 'parent' && c.parent) showCall(c.parent);
  if (act === 'open') openRoom(c);
  if (act === 'fold') foldRoom(c);
  if (act === 'slowest' && c.slowest) showCall(c.slowest);
  if (act === 'first-error' && c.group) { const bad = c.members.find((m) => m.errAt === c.errAt); if (bad) { setPlaying(false); setT(bad.errAt); showCall(bad); } }
  if (act === 'go-start') { setPlaying(false); setT(c.from); }
  if (act === 'go-end') { setPlaying(false); setT(Math.min(c.to, model.events.length - 1)); }
});

// mouse: hover to light a room, click to grab it, double-click to fly there
const norm = (e) => { const r = el.view.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
let downAt = null;
el.view.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
el.view.addEventListener('pointermove', (e) => {
  if (!model || e.buttons) return;
  const c = scene.pick(...norm(e));
  scene.hover(c);
  el.view.style.cursor = c ? 'pointer' : '';
});
el.view.addEventListener('click', (e) => {
  if (!model || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const c = scene.pick(...norm(e));
  select(c);
});
el.view.addEventListener('dblclick', (e) => {
  const c = model && scene.pick(...norm(e));
  if (!c) return;
  if (canOpen(c)) openRoom(c);
  else scene.flyTo(c);
});

// ---------- keys ----------
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); go(); return; }
  if (e.target === el.src || e.target.tagName === 'SELECT') return;
  if (e.key === ' ') { e.preventDefault(); setPlaying(!playing); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); setT(t + (e.shiftKey ? Math.ceil(model.events.length / 20) : 1)); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); setT(t - (e.shiftKey ? Math.ceil(model.events.length / 20) : 1)); }
  else if (e.key === 'e' || e.key === 'E') jumpToError();
  else if (e.key === 'f' || e.key === 'F') el.follow.click();
  else if (e.key === 'Escape') select(null);
});

// ---------- the hand ----------
const HAND_TEXT = { none: 'Show your hand', hand: 'Hand found · pinch, sweep or make a fist', pinch: 'Pinch · grabbing', open: 'Open hand · move left/right to scrub time', fist: 'Fist · play/pause' };
el.hand.addEventListener('click', async () => {
  if (stopHand) {
    stopHand();
    stopHand = null;
    el.hand.setAttribute('aria-pressed', 'false');
    el.cam.hidden = el.cursor.hidden = true;
    return;
  }
  el.hand.setAttribute('aria-pressed', 'true');
  el.hand.textContent = '✋ Starting…';
  const { track } = await import('./hand.js');
  stopHand = await track(el.video, {
    status(s, detail) {
      if (s === 'ready') { el.hand.textContent = '✋ Hand on'; el.cam.hidden = false; }
      else if (s === 'loading') el.hand.textContent = '✋ Starting…';
      else {
        el.hand.textContent = '✋ Use your hand';
        el.hand.setAttribute('aria-pressed', 'false');
        stopHand = null;
        el.outcome.className = 'outcome bad';
        el.outcome.textContent = s === 'denied' ? 'Camera access was blocked. Allow it in the address bar to use your hand.' : s === 'no-camera' ? 'No camera found.' : `Hand tracking could not start: ${detail ?? s}`;
      }
    },
    frame(lm, events) {
      for (const ev of events) handEvent(ev);
    },
  });
});

let cursor = [0.5, 0.5];
function handEvent(ev) {
  if (ev.type === 'hand') {
    el.handState.textContent = HAND_TEXT[ev.state];
    el.cursor.hidden = ev.state === 'none';
    el.cursor.className = `cursor ${ev.state}`;
  } else if (ev.type === 'cursor') {
    // use the middle of the camera picture, so you don't have to reach to the edges
    const x = Math.min(1, Math.max(0, (ev.x - 0.15) / 0.7)), y = Math.min(1, Math.max(0, (ev.y - 0.15) / 0.7));
    cursor = [x, y];
    const r = el.view.getBoundingClientRect(), s = el.view.parentElement.getBoundingClientRect();
    el.cursor.style.left = `${r.left - s.left + x * r.width}px`;
    el.cursor.style.top = `${r.top - s.top + y * r.height}px`;
    if (model) scene.hover(scene.pick(x, y));
  } else if (ev.type === 'grab' && model) {
    const c = scene.pick(...cursor);
    // grabbing a room you're already holding opens it
    if (c && c === selected && canOpen(c)) openRoom(c);
    else if (c) { select(c); setPlaying(false); }
  } else if (ev.type === 'scrub' && model) {
    setPlaying(false);
    setLiveFollow(false);
    const span = Math.max(80, model.events.length * 0.9);
    setT(t + ev.dx * span);
  } else if (ev.type === 'toggle') {
    setPlaying(!playing);
  }
}

// ---------- live: a program running under the `inside` command ----------
let live = false;
let liveFollow = true;
let liveStatus = {};
let builder = null;
let updateTimer = 0;
const sources = new Map(); // file → Promise<text | null>
let shownFile = '';

function setLiveFollow(on) {
  if (!live) return;
  liveFollow = on;
  el.live.setAttribute('aria-pressed', String(on));
  if (on) { setPlaying(false); setT(model ? model.events.length - 1 : 0); }
}

function showFile(file) {
  if (file === shownFile) return Promise.resolve(true);
  if (!sources.has(file)) sources.set(file, fetch(`/__inside/source?file=${encodeURIComponent(file)}`).then((r) => (r.ok ? r.text() : null)).catch(() => null));
  return sources.get(file).then((text) => {
    if (text == null) return false;
    if (shownFile !== file) {
      shownFile = file;
      hlLine = 0;
      setCode(text);
      el.file.textContent = file;
    }
    return true;
  });
}

function liveSummary() {
  const s = liveStatus;
  const state = s.state === 'running' ? '<span class="dot"></span>running' : s.state === 'exited' ? (s.signal ? `stopped (${esc(s.signal)})` : `exited with code ${s.code}`) : s.state === 'saved' ? 'a saved run' : esc(s.state ?? '');
  el.blurb.innerHTML = `Watching <code>${esc(s.command ?? '')}</code> · ${state}`;
}

function liveUpdate() {
  updateTimer = 0;
  const first = !model;
  full = builder.model();
  model = view();
  fns = model.fns;
  scene.setModel(model, { keep: !first });
  el.empty.hidden = model.calls.length > 1;
  const steps = model.events.length;
  el.t.max = String(Math.max(0, steps - 1));
  baseSpeed = Math.min(600, Math.max(5, steps / 15));
  el.toError.hidden = model.firstError < 0;
  const nCalls = model.total - 1;
  const errs = full.calls.filter((c) => c.error && !c.threw).length;
  const parts = [`<b>${nCalls.toLocaleString()}</b> call${nCalls === 1 ? '' : 's'}`, `${steps} steps`];
  if (errs) parts.push(`<span style="color:#ff8aa0">${errs} error${errs > 1 ? 's' : ''}</span>`);
  parts.push(...foldNote());
  for (const n of model.notes.slice(0, 2)) parts.push(`${esc(n.name ?? 'a function')} ${esc(n.text)}`);
  const lastLog = model.events.findLast((e) => e.k === 'log');
  el.outcome.className = errs ? 'outcome bad' : 'outcome ok';
  el.outcome.innerHTML = parts.join(' · ') + (lastLog ? `<br>console: ${esc(lastLog.text)}` : '');
  drawMarks();
  if (liveFollow) setT(steps - 1);
  else setT(t, true);
}
function scheduleUpdate() {
  if (!updateTimer) updateTimer = setTimeout(liveUpdate, model ? 250 : 30);
}

function startLive(info) {
  live = true;
  liveStatus = info;
  document.body.classList.add('live');
  el.src.readOnly = true;
  el.live.hidden = el.clear.hidden = false;
  setCode('// The code of whichever call you look at shows up here.\n');
  el.empty.innerHTML = '<p>Waiting for the program to call something…<br><small>Use your app, and its calls will appear here as they happen.</small></p>';
  liveSummary();
  builder = new ModelBuilder();
  const stream = new EventSource('/__inside/stream');
  stream.addEventListener('batch', (e) => { builder.add(JSON.parse(e.data)); scheduleUpdate(); });
  stream.addEventListener('status', (e) => { liveStatus = JSON.parse(e.data); liveSummary(); });
}
el.live.addEventListener('click', () => setLiveFollow(el.live.getAttribute('aria-pressed') !== 'true'));
el.clear.addEventListener('click', () => {
  // keep the function table, forget the calls: what you do next starts a clean slate
  builder = new ModelBuilder(builder.fns);
  model = full = null;
  expanded.clear();
  viewCache.clear();
  select(null);
  liveFollow = true;
  el.live.setAttribute('aria-pressed', 'true');
  el.empty.hidden = false;
  scene.clear();
  scene.model = null;
  liveUpdate();
});

// ---------- start ----------
el.help.addEventListener('click', () => el.about.showModal());
// the `inside` command marks the page it serves; anywhere else this is the playground
const info = document.documentElement.dataset.live ? await fetch('/__inside/info', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
const shared = location.hash.startsWith('#code=') ? (() => { try { return fromB64(location.hash.slice(6)); } catch { return null; } })() : null;
if (info?.mode === 'live') {
  startLive(info);
} else if (shared) {
  el.sample.value = 'own';
  el.blurb.textContent = 'A program someone shared with you. Press Run to walk through it.';
  setCode(shared);
} else {
  loadSample('checkout');
  go();
}
