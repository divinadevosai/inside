// Loaded with `node --import` before the program starts (the `inside` command does this for you).
// Sets up the tracer, instruments the project's files as they load, and writes the trace to a file
// that the `inside` command streams to the viewer.
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, readFileSync } from 'node:fs';
import Module, { register } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTracer } from '../src/runtime.js';
import { jsOnly, shouldTrace, transform } from './transform.js';
import { findFile, resolveAlias } from './tsconfig.js';

const out = process.env.INSIDE_TRACE_FILE;
const root = resolve(process.env.INSIDE_ROOT || process.cwd());
const self = dirname(dirname(fileURLToPath(import.meta.url)));
const t = makeTracer(Infinity, new AsyncLocalStorage());
globalThis.__t = t;
if (process.env.INSIDE_VARS === '0') { t.v = (_n, _l, v) => v; t.u = (_n, _l, r) => r; }

// one counter for the whole project, shared with the ES module loader's thread
const shared = new SharedArrayBuffer(4);
const counter = new Int32Array(shared);
const warn = (m) => process.stderr.write(m + '\n');

// CommonJS: instrument each project file just before Node compiles it
const compile = Module.prototype._compile;
Module.prototype._compile = function (content, filename) {
  if (shouldTrace(filename, root, self)) content = transform(content, filename, root, { sourceType: 'script', cjs: true }, counter, warn);
  return compile.call(this, content, filename);
};
// TypeScript loaded with require(): strip the types, then compile it like JavaScript (the hook above
// instruments it). Also let require('./db') and require('./db.js') find db.ts, as TypeScript projects expect.
const readTs = (module, filename) => module._compile(shouldTrace(filename, root, self) ? readFileSync(filename, 'utf8') : jsOnly(readFileSync(filename, 'utf8'), filename, 'commonjs', warn), filename);
for (const ext of ['.ts', '.cts', '.mts', '.tsx', '.jsx']) Module._extensions[ext] = readTs;
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  const from = parent?.filename;
  const relative = /^\.{0,2}\//.test(request);
  // tsconfig path aliases come first, as in TypeScript
  if (from && !relative && !request.startsWith('node:')) {
    const hit = resolveAlias(request, from);
    if (hit) return hit;
  }
  try {
    return resolveFilename.call(this, request, parent, ...rest);
  } catch (err) {
    if (err?.code !== 'MODULE_NOT_FOUND' || !from) throw err;
    const hit = relative ? findFile(resolve(dirname(from), request)) : resolveAlias(request, from, { useBaseUrl: true });
    if (hit) return hit;
    throw err;
  }
};

// ES modules: the same, through a loader hook
register(pathToFileURL(resolve(self, 'node/loader.mjs')), { data: { counter: shared, root, self } });

// console output still shows in the terminal, and also lands in the room it came from
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => { try { t.log(level, args); } catch {} orig(...args); };
}

// write what's been recorded, a batch per line; appendFileSync so nothing is lost when the program exits
// in chunks, and never letting a failure here reach the program being watched
function flush() {
  const batch = t.drain();
  if (!batch.length || !out) return;
  for (let i = 0; i < batch.length; i += 2000) {
    try { appendFileSync(out, JSON.stringify(batch.slice(i, i + 2000)) + '\n'); } catch {}
  }
}
setInterval(flush, 60).unref();
process.on('uncaughtExceptionMonitor', (e) => t.crash(e));
process.on('exit', flush);
