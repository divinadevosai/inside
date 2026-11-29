// Turns a trace (a flat list of events) into a tree of calls, and lays that tree out in 3D.
// Pure: no three.js, no DOM.
//
// Time is measured in steps: step i is "just after events[i] happened". Every call knows the step
// it started (`from`) and the step it finished (`to`), so the scene can ask "what was going on at step t?".

export function buildModel(events, fns) {
  const root = { c: 0, fn: -1, name: 'program', parent: null, children: [], depth: 0, from: 0, to: events.length, args: [], sets: [], logs: [], ms: 0 };
  const calls = [root];
  const byC = new Map([[0, root]]);
  let inFlight = null; // an error travelling up the stack, until something catches it
  let firstError = -1;

  events.forEach((e, i) => {
    const call = byC.get(e.c);
    if (e.k !== 'leave' && e.k !== 'err') inFlight = null;
    switch (e.k) {
      case 'call': {
        const parent = byC.get(e.parent) ?? root;
        const f = fns[e.fn];
        const node = { c: e.c, fn: e.fn, name: f?.name ?? '?', line: f?.line, params: f?.params ?? [], parent, children: [], depth: parent.depth + 1, from: i, to: events.length, args: e.args, sets: [], logs: [], ms: 0 };
        parent.children.push(node);
        calls.push(node);
        byC.set(e.c, node);
        break;
      }
      case 'ret':
        if (call) { call.ret = e.value; call.hasRet = true; call.retAt = i; }
        break;
      case 'err':
        if (call) { call.error = e.error; call.errAt = i; }
        if (firstError < 0) firstError = i;
        inFlight = e.error;
        break;
      case 'leave':
        if (call) {
          call.to = i;
          call.ms = e.ms;
          if (inFlight && !call.hasRet && !call.error) { call.threw = true; call.error = inFlight; }
        }
        break;
      case 'set':
        (call ?? root).sets.push({ at: i, name: e.name, line: e.line, value: e.value });
        break;
      case 'log':
        (call ?? root).logs.push({ at: i, text: e.text, level: e.level });
        break;
    }
  });

  // heat is a call's own time, not counting the calls it made, so callers don't all glow just for waiting
  for (const c of calls) c.self = Math.max(0, c.ms - c.children.reduce((sum, ch) => sum + ch.ms, 0));
  // anything under ~2 ms is too quick to call slow, so a fast run stays cool instead of glowing at random
  const maxSelf = Math.max(2, ...calls.slice(1).map((c) => c.self));
  for (const c of calls) c.heat = c === root ? 0 : Math.min(1, Math.log1p(c.self * 5) / Math.log1p(maxSelf * 5));
  return { root, calls, byC, events, firstError, maxDepth: Math.max(0, ...calls.map((c) => c.depth)) };
}

/** Where each room goes. Depth runs away from you (−z); siblings spread sideways, each child centred over its own subtree. */
export function layout(model, { gapX = 7, gapZ = 11, rise = 1.2 } = {}) {
  let next = 0;
  const place = (node) => {
    if (!node.children.length) {
      node.x = next * gapX;
      next++;
    } else {
      node.children.forEach(place);
      node.x = (node.children[0].x + node.children[node.children.length - 1].x) / 2;
    }
    node.z = -node.depth * gapZ;
    node.y = node.depth * rise;
  };
  place(model.root);
  const mid = (Math.max(...model.calls.map((c) => c.x)) + Math.min(...model.calls.map((c) => c.x))) / 2;
  for (const c of model.calls) c.x -= mid;
  return model;
}

/** The calls on the stack at step t, outermost first. */
export function stackAt(model, t) {
  const out = [];
  let node = model.root;
  for (;;) {
    out.push(node);
    const child = node.children.find((ch) => ch.from <= t && t < ch.to);
    if (!child) return out;
    node = child;
  }
}

/** A variable's value as of step t inside a call, or undefined if it hasn't been set yet. */
export function varsAt(call, t) {
  const vars = new Map();
  for (const s of call.sets) {
    if (s.at > t) break;
    vars.set(s.name, s);
  }
  return vars;
}

/** Short, readable text for a preview value from the tracer. */
export function show(v, max = 60) {
  const out = fmt(v, 0);
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}
function fmt(v, d) {
  if (v === null) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v !== 'object') return String(v);
  if ('$' in v) return v.$;
  if (v.$map) return `Map(${v.$map.length})`;
  if (v.$set) return `Set(${v.$set.length})`;
  if (Array.isArray(v)) return d > 1 ? `[…${v.length}]` : `[${v.map((x) => fmt(x, d + 1)).join(', ')}]`;
  const keys = Object.keys(v).filter((k) => k !== '$class');
  const body = d > 1 ? '…' : keys.map((k) => `${k}: ${fmt(v[k], d + 1)}`).join(', ');
  return `${v.$class ? v.$class + ' ' : ''}{${body}}`;
}
