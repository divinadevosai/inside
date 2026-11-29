// Turns a trace (a flat list of events) into a tree of calls, and lays that tree out in 3D.
// Pure: no three.js, no DOM.
//
// Time is measured in steps: step i is "just after events[i] happened". Every call knows the step
// it started (`from`) and the step it finished (`to`), so the scene can ask "what was going on at step t?".

/**
 * Builds the call tree from events, a batch at a time, so a live run can grow while you watch.
 * `fn` events (function names, files and lines, sent by the Node adapter) fill in the function table
 * and don't count as steps. A call that hasn't finished yet has to = Infinity.
 */
export class ModelBuilder {
  constructor(fns = []) {
    this.fns = Array.isArray(fns) ? [...fns] : [];
    const root = (this.root = { c: 0, fn: -1, name: 'program', parent: null, children: [], depth: 0, from: 0, to: Infinity, args: [], sets: [], logs: [], ms: 0 });
    this.calls = [root];
    this.byC = new Map([[0, root]]);
    this.events = [];
    this.inFlight = null; // an error travelling up the stack, until something catches it
    this.firstError = -1;
    this.maxDepth = 0;
  }

  add(batch) {
    const { root, byC, fns, events } = this;
    for (const e of batch) {
      if (e.k === 'fn') { fns[e.id] = e; continue; }
      if (e.k === 'note') { (this.notes ??= []).push({ ...e, name: fns[e.fn]?.name }); continue; }
      const i = events.length;
      events.push(e);
      const call = byC.get(e.c);
      if (e.k !== 'leave' && e.k !== 'err') this.inFlight = null;
      switch (e.k) {
        case 'call': {
          const parent = byC.get(e.parent) ?? root;
          const f = fns[e.fn];
          const node = { c: e.c, fn: e.fn, name: f?.name ?? '?', file: f?.file, line: f?.line, params: f?.params ?? [], parent, children: [], depth: parent.depth + 1, from: i, to: Infinity, args: e.args, at: e.at, sets: [], logs: [], ms: 0 };
          parent.children.push(node);
          this.calls.push(node);
          byC.set(e.c, node);
          if (node.depth > this.maxDepth) this.maxDepth = node.depth;
          break;
        }
        case 'ret':
          if (call) { call.ret = e.value; call.hasRet = true; call.retAt = i; }
          break;
        case 'err':
          if (call) { call.error = e.error; call.errAt = i; if (e.line) { call.errLine = e.line; call.errFile = e.file; } }
          if (this.firstError < 0) this.firstError = i;
          this.inFlight = e.error;
          break;
        case 'leave':
          if (call) {
            call.to = i;
            call.ms = e.ms;
            if (this.inFlight && !call.hasRet && !call.error) { call.threw = true; call.error = this.inFlight; }
          }
          break;
        case 'set':
          (call ?? root).sets.push({ at: i, name: e.name, line: e.line, value: e.value });
          break;
        case 'log':
          (call ?? root).logs.push({ at: i, text: e.text, level: e.level });
          break;
      }
    }
    return this;
  }

  /** The model as it stands: heat worked out from each call's own time. */
  model() {
    const { root, calls } = this;
    // heat is a call's own time, not counting the calls it made, so callers don't all glow just for waiting
    let maxSelf = 2; // anything under ~2 ms is too quick to call slow, so a fast run stays cool
    for (const c of calls) {
      let kids = 0;
      for (const ch of c.children) kids += ch.ms;
      c.self = Math.max(0, c.ms - kids);
      if (c !== root && c.self > maxSelf) maxSelf = c.self;
    }
    for (const c of calls) c.heat = c === root ? 0 : Math.min(1, Math.log1p(c.self * 5) / Math.log1p(maxSelf * 5));
    return { root, calls, byC: this.byC, fns: this.fns, events: this.events, firstError: this.firstError, maxDepth: this.maxDepth, notes: this.notes ?? [] };
  }
}

export function buildModel(events, fns) {
  return new ModelBuilder(fns).add(events).model();
}

/** Where each room goes. Depth runs away from you (−z); siblings spread sideways, each child centred over its own subtree. */
export function layout(model, { gapX = 7, gapZ = 11, rise = 1.2 } = {}) {
  let next = 0;
  const place = (node) => {
    const kids = node.children;
    if (!kids.length) {
      node.x = next * gapX;
      next++;
    } else if (kids.length > 12 && kids.every((k) => !k.children.length)) {
      // lots of calls that made no calls themselves (a loop, usually): a grid, not one endless row
      const cols = Math.ceil(Math.sqrt(kids.length));
      node.x = (next + (cols - 1) / 2) * gapX;
      kids.forEach((k, j) => {
        k.x = (next + (j % cols)) * gapX;
        k.z = -k.depth * gapZ - Math.floor(j / cols) * gapX;
        k.y = k.depth * rise;
        k.grid = true;
      });
      next += cols;
    } else {
      node.children.forEach(place);
      node.x = (node.children[0].x + node.children[node.children.length - 1].x) / 2;
    }
    if (!node.grid) {
      node.z = -node.depth * gapZ;
      node.y = node.depth * rise;
    }
  };
  place(model.root);
  let lo = Infinity, hi = -Infinity;
  for (const c of model.calls) { if (c.x < lo) lo = c.x; if (c.x > hi) hi = c.x; }
  const mid = (lo + hi) / 2;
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
