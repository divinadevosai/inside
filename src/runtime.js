// The tracer the instrumented program talks to. It runs inside a Web Worker, so it has to be
// completely self-contained: makeTracer is turned into source text with .toString() and must not
// use anything from outside its own body.
//
// Events, in the order they happened:
//   { k: 'call',  c, fn, parent, args }        a call started (c = call number, fn = function id)
//   { k: 'ret',   c, value }                   it returned a value
//   { k: 'err',   c, error }                   an error was thrown out of it
//   { k: 'leave', c, ms }                      it finished, after ms milliseconds
//   { k: 'set',   c, name, line, value }       a variable changed inside call c (0 = top level)
//   { k: 'log',   c, text, level }             console.log / warn / error
//   { k: 'fn', id, name, file, line, endLine, params }  a function was seen (sent by the Node adapter)
// Values are previews: plain JSON-safe copies, cut short so huge objects can't flood the trace.
//
// This event format is the whole contract between a running program and the viewer. Anything that can
// produce it (another language's tracer, a log file) can be walked through in Inside.
//
// als: an AsyncLocalStorage (Node). With it, "which call am I in" follows async code across awaits and
// callbacks; without it (the browser), a plain stack is used, which is right for synchronous code.
//
// Limits keep a hot loop from burying everything: each call records its first `sets` variable changes
// (then just a count), and each function its first `callsPerFn` calls. Calls past that still run as
// normal; they're just not recorded, and anything they call is filed under the nearest recorded call.
export function makeTracer(maxEvents, als = null, limits = {}) {
  const SETS = limits.sets ?? 50;
  const PER_FN = limits.callsPerFn ?? 5000;
  const setCount = new Map(); // call → variable changes recorded
  const extra = new Map(); // call → variable changes skipped
  const fnCount = new Map(); // function id → calls recorded
  const quietFns = new Set();
  const events = [];
  const stack = [0]; // call numbers; 0 is the program itself (only used without als)
  const starts = new Map();
  let calls = 0;
  const cur = () => (als ? als.getStore() ?? 0 : stack[stack.length - 1]);
  const now = () => performance.now();
  const STOP = { stop: true };

  function preview(v, depth = 0, seen = new Set()) {
    const t = typeof v;
    if (v === null) return null;
    if (t === 'undefined') return { $: 'undefined' };
    if (t === 'number') return Number.isFinite(v) ? v : { $: String(v) };
    if (t === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v;
    if (t === 'boolean') return v;
    if (t === 'bigint') return { $: v + 'n' };
    if (t === 'symbol') return { $: v.toString() };
    if (t === 'function') return { $: `ƒ ${v.name || 'anonymous'}()` };
    if (seen.has(v)) return { $: '[circular]' };
    if (v instanceof Error) return { $: `${v.name}: ${v.message}` };
    if (depth >= 3) return { $: Array.isArray(v) ? `Array(${v.length})` : '{…}' };
    seen.add(v);
    if (Array.isArray(v)) {
      const out = v.slice(0, 30).map((x) => preview(x, depth + 1, seen));
      if (v.length > 30) out.push({ $: `… ${v.length - 30} more` });
      return out;
    }
    if (v instanceof Map) return { $map: [...v].slice(0, 20).map(([a, b]) => [preview(a, depth + 1, seen), preview(b, depth + 1, seen)]) };
    if (v instanceof Set) return { $set: [...v].slice(0, 30).map((x) => preview(x, depth + 1, seen)) };
    const out = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (n++ >= 20) { out['…'] = { $: 'more keys' }; break; }
      try { out[k] = preview(v[k], depth + 1, seen); } catch { out[k] = { $: '?' }; }
    }
    const ctor = v.constructor?.name;
    if (ctor && ctor !== 'Object') out.$class = ctor;
    return out;
  }

  // is there room for another variable change in call c?
  // Skipped changes still count towards a much larger budget, so an endless loop still gets stopped.
  let skipped = 0;
  const skipBudget = Number.isFinite(maxEvents) ? maxEvents * 25 : Infinity;
  function room(c) {
    const n = (setCount.get(c) ?? 0) + 1;
    if (n > SETS) {
      extra.set(c, (extra.get(c) ?? 0) + 1);
      if (++skipped > skipBudget) throw STOP;
      return false;
    }
    setCount.set(c, n);
    return true;
  }

  // the line an error was thrown on, from its stack: the first frame that's the program's own code
  const lineOffset = limits.lineOffset ?? 0;
  const lineMaps = new Map();
  function where(e) {
    const stack = e && typeof e === 'object' && typeof e.stack === 'string' ? e.stack : '';
    for (const l of stack.split('\n').slice(1, 12)) {
      if (/\(node:|at node:|\/node_modules\/|\/inside\/(src|node)\//.test(l)) continue;
      const anon = /<anonymous>:(\d+):\d+\)?\s*$/.exec(l);
      if (anon) return { line: Number(anon[1]) - lineOffset };
      const m = /\(?((?:file:\/\/)?[^\s()]+):(\d+):\d+\)?\s*$/.exec(l);
      if (m) {
        const file = decodeURI(m[1].replace(/^file:\/\//, ''));
        const map = lineMaps.get(file);
        return { line: (map && map[Number(m[2])]) || Number(m[2]), file };
      }
    }
    return {};
  }

  function push(e) {
    if (events.length >= maxEvents) throw STOP;
    events.push(e);
  }

  const t = {
    events,
    STOP,
    enter(fn, args) {
      const parent = cur();
      const n = (fnCount.get(fn) ?? 0) + 1;
      fnCount.set(fn, n);
      if (n > PER_FN) {
        if (++skipped > skipBudget) throw STOP;
        if (!quietFns.has(fn)) {
          quietFns.add(fn);
          events.push({ k: 'note', fn, text: `called over ${PER_FN.toLocaleString()} times: later calls run as normal but aren't drawn` });
        }
        return -parent - 1; // a negative number means "not recorded"; it carries the parent along
      }
      const c = ++calls;
      push({ k: 'call', c, fn, parent, args: args.map((a) => preview(a)), at: Date.now() });
      if (!als) stack.push(c);
      starts.set(c, now());
      return c;
    },
    run(c, body) {
      return als ? als.run(c < 0 ? -c - 1 : c, body) : body();
    },
    /** A reformatted file's line map (generated line → original line), so error lines point at the original. */
    lines(file, map) {
      lineMaps.set(file, map);
    },
    /** Functions a file defines (the Node adapter calls this at the top of each file it instruments). */
    fns(list) {
      for (const f of list) events.push({ k: 'fn', ...f });
    },
    /** An error nothing caught, which is about to end the program. */
    crash(e) {
      if (e && typeof e === 'object' && e.__inside) return;
      events.push({ k: 'err', c: 0, error: preview(e) });
    },
    /** Hand over everything recorded so far, and start a fresh batch. */
    drain() {
      return events.splice(0, events.length);
    },
    ret(c, value) {
      if (c < 0) return value;
      push({ k: 'ret', c, value: preview(value) });
      return value;
    },
    err(c, e) {
      if (e === STOP || c < 0) return;
      // an error passing up through several calls is reported once, where it started
      if (e && typeof e === 'object') {
        if (e.__inside) return;
        try { Object.defineProperty(e, '__inside', { value: true }); } catch {}
      }
      push({ k: 'err', c, error: preview(e), ...where(e) });
    },
    leave(c) {
      if (c < 0) return;
      const ms = starts.has(c) ? now() - starts.get(c) : 0;
      starts.delete(c);
      if (extra.has(c)) { events.push({ k: 'set', c, name: '…', line: 0, value: { $: `+${extra.get(c).toLocaleString()} more changes not recorded` } }); extra.delete(c); }
      setCount.delete(c);
      if (!als) {
        const i = stack.lastIndexOf(c);
        if (i >= 0) stack.length = i;
      }
      if (events.length < maxEvents) events.push({ k: 'leave', c, ms });
    },
    v(name, line, value) {
      const c = cur();
      if (room(c)) push({ k: 'set', c, name, line, value: preview(value) });
      return value;
    },
    u(name, line, result, after) {
      const c = cur();
      if (room(c)) push({ k: 'set', c, name, line, value: preview(after) });
      return result;
    },
    log(level, args) {
      const text = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(preview(a)))).join(' ');
      push({ k: 'log', c: cur(), text: text.length > 500 ? text.slice(0, 500) + '…' : text, level });
    },
  };
  return t;
}
