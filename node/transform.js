// Instruments one file of a Node project. Shared by the CommonJS hook (main thread) and the ES module
// loader (its own thread), which share one counter so every function in the project gets a unique id.
import { relative, sep } from 'node:path';
import { instrument } from '../src/instrument.js';
import { NEEDS_JS, stripTypes, toJavaScript } from './typescript.js';

const MARK = '/*__inside__*/';
const MAX_BYTES = 1_500_000; // bundled or generated files: skip them

/** Should this file be traced? Only the project's own code: not node_modules, not Inside itself. */
export function shouldTrace(file, root, self) {
  if (!file.startsWith(root + sep) && file !== root) return false;
  if (file.includes(`${sep}node_modules${sep}`)) return false;
  if (self && ['src', 'node', 'bin', 'node_modules'].some((d) => file.startsWith(self + sep + d + sep))) return false;
  return /\.((c|m)?(js|ts)|jsx|tsx)$/.test(file) && !/\.d\.(c|m)?ts$/.test(file);
}

/**
 * @param {Int32Array} counter shared function-id counter (SharedArrayBuffer)
 * @returns the instrumented source, or the original if it can't or shouldn't be instrumented
 */
export function transform(src, file, root, { sourceType, cjs }, counter, warn = () => {}) {
  if (src.includes(MARK)) return src;
  const name = relative(root, file) || file;
  const ts = NEEDS_JS.test(file);
  const format = cjs ? 'commonjs' : 'module';
  if (src.length > MAX_BYTES) return ts ? jsOnly(src, file, format, warn) : src;
  try {
    // TypeScript: strip the types first (keeping lines where they were), then instrument the JavaScript
    let js = src, lineMap = null;
    if (ts) ({ code: js, lineMap } = toJavaScript(src, file, format));
    const run = (fnBase) => instrument(js, { mode: 'wrap', sourceType, cjs, file: name, fnBase, lineMap });
    let out;
    try {
      out = run(0);
    } catch (e) {
      // some TypeScript only strips to valid JavaScript in transform mode (e.g. <Type>value assertions)
      if (!ts || lineMap) throw e;
      ({ code: js, lineMap } = stripTypes(src, file, { transform: true }));
      out = run(0);
    }
    const base = Atomics.add(counter, 0, out.fns.length);
    if (base !== 0) out = run(base);
    // the function list goes on the first line (after any #!), so line numbers don't move
    const head = `${MARK}${lineMap ? `__t.lines(${JSON.stringify(file)},${JSON.stringify(lineMap)});` : ''}__t.fns(${JSON.stringify(out.fns)});`;
    if (out.code.startsWith('#!')) {
      const nl = out.code.indexOf('\n');
      return out.code.slice(0, nl + 1) + head + out.code.slice(nl + 1);
    }
    return head + out.code;
  } catch (e) {
    warn(`inside: couldn't instrument ${name}: ${e.message}${e.line ? ` (line ${e.line})` : ''}`);
    return ts ? jsOnly(src, file, format, warn) : src;
  }
}

/** TypeScript that isn't traced (too big, or it wouldn't instrument): just strip the types so it still runs. */
export function jsOnly(src, file, format = 'module', warn = () => {}) {
  try {
    return toJavaScript(src, file, format).code;
  } catch (e) {
    warn(`inside: couldn't read TypeScript in ${file}: ${e.message}`);
    return src;
  }
}
