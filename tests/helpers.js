// Runs a program through instrument() and the tracer in Node, the same way the worker does.
import { instrument } from '../src/instrument.js';
import { makeTracer } from '../src/runtime.js';
import { buildModel } from '../src/model.js';

export function trace(src, max = 40000) {
  const { code, fns } = instrument(src);
  const t = makeTracer(max, null, { lineOffset: 3 }); // the same Function wrapper the browser worker uses
  const con = { log: (...a) => t.log('log', a), warn: (...a) => t.log('warn', a), error: (...a) => t.log('error', a) };
  let error = null;
  try {
    new Function('__t', 'console', '"use strict";\n' + code)(t, con);
  } catch (e) {
    error = e;
  }
  return { code, fns, events: t.events, error, model: buildModel(t.events, fns) };
}
