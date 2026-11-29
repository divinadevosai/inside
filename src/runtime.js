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
// Values are previews: plain JSON-safe copies, cut short so huge objects can't flood the trace.
export function makeTracer(maxEvents) {
  const events = [];
  const stack = [0]; // call numbers; 0 is the program itself
  const starts = [0];
  let calls = 0;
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

  function push(e) {
    if (events.length >= maxEvents) throw STOP;
    events.push(e);
  }

  const t = {
    events,
    STOP,
    enter(fn, args) {
      const c = ++calls;
      push({ k: 'call', c, fn, parent: stack[stack.length - 1], args: args.map((a) => preview(a)) });
      stack.push(c);
      starts.push(now());
      return c;
    },
    ret(c, value) {
      push({ k: 'ret', c, value: preview(value) });
      return value;
    },
    err(c, e) {
      if (e === STOP) return;
      // an error passing up through several calls is reported once, where it started
      if (e && typeof e === 'object') {
        if (e.__inside) return;
        try { Object.defineProperty(e, '__inside', { value: true }); } catch {}
      }
      push({ k: 'err', c, error: preview(e) });
    },
    leave(c) {
      const i = stack.lastIndexOf(c);
      const ms = i >= 0 ? now() - starts[i] : 0;
      if (i >= 0) { stack.length = i; starts.length = i; }
      if (events.length < maxEvents) events.push({ k: 'leave', c, ms });
    },
    v(name, line, value) {
      push({ k: 'set', c: stack[stack.length - 1], name, line, value: preview(value) });
      return value;
    },
    u(name, line, result, after) {
      push({ k: 'set', c: stack[stack.length - 1], name, line, value: preview(after) });
      return result;
    },
    log(level, args) {
      const text = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(preview(a)))).join(' ');
      push({ k: 'log', c: stack[stack.length - 1], text: text.length > 500 ? text.slice(0, 500) + '…' : text, level });
    },
  };
  return t;
}
