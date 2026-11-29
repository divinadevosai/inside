// Runs an instrumented program in a Web Worker and collects its trace.
// The worker has no access to the page, and is killed if it runs too long (an endless loop, say).
import { makeTracer } from './runtime.js';

export const MAX_EVENTS = 40000;
const TIME_LIMIT = 4000;

function workerSource() {
  return `
const makeTracer = ${makeTracer.toString()};
self.onmessage = (msg) => {
  const __t = makeTracer(${MAX_EVENTS}, null, { lineOffset: 3 });
  const con = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) con[level] = (...a) => __t.log(level, a);
  let outcome = 'done', error = null;
  const t0 = performance.now();
  try {
    new Function('__t', 'console', '"use strict";\\n' + msg.data)(__t, con);
  } catch (e) {
    if (e === __t.STOP) outcome = 'limit';
    else {
      outcome = 'error';
      error = e && e.message ? (e.name + ': ' + e.message) : String(e);
      if (!(e && e.__inside)) __t.events.push({ k: 'err', c: 0, error: { $: error } });
    }
  }
  self.postMessage({ events: __t.events, outcome, error, ms: performance.now() - t0 });
};`;
}

/**
 * @param {string} code output of instrument()
 * @returns {Promise<{ events: object[], outcome: 'done' | 'error' | 'limit' | 'timeout', error?: string, ms: number }>}
 */
export function run(code) {
  const url = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ events: [], outcome: 'timeout', error: `Stopped after ${TIME_LIMIT / 1000} seconds: is there an endless loop?`, ms: TIME_LIMIT });
    }, TIME_LIMIT);
    worker.onmessage = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve({ events: [], outcome: 'error', error: e.message || 'The program could not start', ms: 0 });
      e.preventDefault();
    };
    worker.postMessage(code);
  });
}
