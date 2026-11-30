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
    return { root, calls, byC: this.byC, fns: this.fns, events: this.events, firstError: this.firstError, maxDepth: this.maxDepth, notes: this.notes ?? [], maxSelf };
  }
}

export function buildModel(events, fns) {
  return new ModelBuilder(fns).add(events).model();
}

// ---------- the view: what's actually drawn ----------
//
// A real run can make hundreds of thousands of calls; drawing them all helps nobody. The view decides
// which rooms to draw:
//   • Grouping: when a call makes many calls to the same function (a loop, usually), they become one
//     room, "dailySales ×400", heated by their total time so a costly loop still stands out.
//   • Level of detail: rooms are opened breadth-first, shallowest first, until a budget is spent. A room
//     whose insides didn't fit is drawn closed, with a count of the calls inside.
//   • Opening: anything in `expanded` (a call number, or a group's key) is always opened, whatever the
//     budget, so you can zoom into any part of the run.
// Real calls are drawn as themselves (so a live run keeps their state between updates); groups are
// small objects kept in `cache`, for the same reason.

export const GROUP_MIN = 7; // this many calls to one function from one call become a group
const MAX_MEMBERS = 400; // an opened group shows at most this many of its calls

/** The key `expanded` uses for a room: a call's number, or a group's key. */
export const keyOf = (n) => (n.group ? n.key : n.c);
const groupKey = (parent, fn) => `g${parent.c}:${fn}`;

/**
 * @returns a view: the model's fields, with `calls` = the rooms to draw (real calls and groups),
 *   `rep` = call number → the room that stands for it, `total` = calls in the whole run
 */
export function buildView(model, { budget = 1200, expanded = new Set(), cache = new Map(), groupMin = GROUP_MIN } = {}) {
  const { root, calls, fns } = model;
  // how many calls sit inside each call (calls come after their parent in the list)
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    let n = 0;
    for (const ch of c.children) n += 1 + ch.size;
    c.size = n;
  }
  const maxSelf = model.maxSelf ?? 2;
  const memberOf = new Map(); // call → the group it was folded into, this time round

  const group = (parent, fn, members) => {
    const key = groupKey(parent, fn);
    let g = cache.get(key);
    if (!g) {
      g = { group: true, key, fn, c: -(cache.size + 2), args: [], params: [], sets: [], logs: [], children: [] };
      cache.set(key, g);
    }
    const f = fns[fn];
    let from = Infinity, to = -Infinity, ms = 0, self = 0, size = 0, errAt, error, threw = false, errors = 0, slowest = members[0];
    for (const m of members) {
      memberOf.set(m, g);
      if (m.from < from) from = m.from;
      if (m.to > to) to = m.to;
      ms += m.ms;
      self += m.self ?? 0;
      size += 1 + m.size;
      if (m.ms > slowest.ms) slowest = m;
      if (m.error) {
        errors++;
        if (m.errAt !== undefined && (errAt === undefined || m.errAt < errAt)) { errAt = m.errAt; error = m.error; }
        if (m.threw) threw = true;
      }
    }
    Object.assign(g, {
      members, count: members.length, base: f?.name ?? members[0].name, name: `${f?.name ?? members[0].name} ×${members.length}`,
      parent, depth: parent.depth + 1, file: f?.file, line: f?.line, from, to, ms, self, size, errAt, error, threw: threw && errAt === undefined, errors, slowest,
      heat: Math.min(1, Math.log1p(self * 5) / Math.log1p(maxSelf * 5)),
    });
    return g;
  };

  const kidsOf = (node) => {
    if (node.group) return expanded.has(node.key) ? node.members.slice(0, MAX_MEMBERS) : [];
    const kids = node.children;
    if (kids.length < groupMin) return kids;
    const byFn = new Map();
    for (const k of kids) {
      const same = byFn.get(k.fn);
      if (same) same.push(k);
      else byFn.set(k.fn, [k]);
    }
    const out = [], done = new Set();
    for (const k of kids) {
      const same = byFn.get(k.fn);
      if (same.length < groupMin) out.push(k);
      else if (!done.has(k.fn)) { done.add(k.fn); out.push(group(node, k.fn, same)); }
    }
    return out;
  };

  // open rooms breadth-first until the budget runs out
  root.vparent = null;
  root.vdepth = 0;
  const shown = [root];
  for (let qi = 0; qi < shown.length; qi++) {
    const node = shown[qi];
    const kids = kidsOf(node);
    node.hidden = node.group && !expanded.has(node.key) ? node.size : 0;
    node.more = node.group && expanded.has(node.key) ? Math.max(0, node.count - MAX_MEMBERS) : 0;
    node.vchildren = [];
    if (!kids.length) continue;
    const forced = node === root || expanded.has(keyOf(node));
    if (!forced && shown.length + kids.length > budget) {
      node.hidden = node.size;
      continue;
    }
    node.vchildren = kids;
    for (const k of kids) {
      k.vparent = node;
      k.vdepth = node.vdepth + 1;
      shown.push(k);
    }
  }

  // every call → the room that stands for it: itself, its group, or its nearest drawn ancestor
  const drawn = new Set(shown);
  const rep = new Map([[0, root]]);
  for (const c of calls) {
    if (c === root) continue;
    if (drawn.has(c)) rep.set(c.c, c);
    else {
      const g = memberOf.get(c);
      rep.set(c.c, g && drawn.has(g) ? g : rep.get(c.parent.c) ?? root);
    }
  }
  return { ...model, calls: shown, rep, total: calls.length };
}

/** Open everything needed to see this call: its ancestors, and any group it or they were folded into. */
export function reveal(call, expanded) {
  for (let n = call; n && n.parent; n = n.parent) {
    expanded.add(groupKey(n.parent, n.fn));
    expanded.add(n.parent.c);
  }
  return expanded;
}

/** Where each room goes. Depth runs away from you (−z); siblings spread sideways, each child centred over its own subtree. */
export function layout(view, { gapX = 7, gapZ = 11, rise = 1.2 } = {}) {
  // a model that hasn't been through buildView: draw every call
  if (!view.rep) {
    for (const c of view.calls) { c.vchildren = c.children; c.vdepth = c.depth; c.vparent = c.parent; }
  }
  let next = 0;
  const place = (node) => {
    const kids = node.vchildren ?? [];
    if (!kids.length) {
      node.x = next * gapX;
      next++;
    } else if (kids.length > 12 && kids.every((k) => !(k.vchildren ?? []).length)) {
      // lots of rooms that open no further (a loop, usually): a grid, not one endless row
      const cols = Math.ceil(Math.sqrt(kids.length));
      node.x = (next + (cols - 1) / 2) * gapX;
      kids.forEach((k, j) => {
        k.x = (next + (j % cols)) * gapX;
        k.z = -k.vdepth * gapZ - Math.floor(j / cols) * gapX;
        k.y = k.vdepth * rise;
        k.grid = true;
      });
      next += cols;
    } else {
      kids.forEach(place);
      node.x = (kids[0].x + kids[kids.length - 1].x) / 2;
    }
    if (!node.grid) {
      node.z = -node.vdepth * gapZ;
      node.y = node.vdepth * rise;
    }
  };
  for (const c of view.calls) c.grid = false;
  place(view.root);
  let lo = Infinity, hi = -Infinity;
  for (const c of view.calls) { if (c.x < lo) lo = c.x; if (c.x > hi) hi = c.x; }
  const mid = (lo + hi) / 2;
  for (const c of view.calls) c.x -= mid;
  return view;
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
