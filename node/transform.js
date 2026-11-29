// Instruments one file of a Node project. Shared by the CommonJS hook (main thread) and the ES module
// loader (its own thread), which share one counter so every function in the project gets a unique id.
import { relative, sep } from 'node:path';
import { instrument } from '../src/instrument.js';

const MARK = '/*__inside__*/';
const MAX_BYTES = 1_500_000; // bundled or generated files: skip them

/** Should this file be traced? Only the project's own code: not node_modules, not Inside itself. */
export function shouldTrace(file, root, self) {
  if (!file.startsWith(root + sep) && file !== root) return false;
  if (file.includes(`${sep}node_modules${sep}`)) return false;
  if (self && ['src', 'node', 'bin', 'node_modules'].some((d) => file.startsWith(self + sep + d + sep))) return false;
  return /\.(c|m)?js$/.test(file);
}

/**
 * @param {Int32Array} counter shared function-id counter (SharedArrayBuffer)
 * @returns the instrumented source, or the original if it can't or shouldn't be instrumented
 */
export function transform(src, file, root, { sourceType, cjs }, counter, warn = () => {}) {
  if (src.includes(MARK) || src.length > MAX_BYTES) return src;
  const name = relative(root, file) || file;
  try {
    let out = instrument(src, { mode: 'wrap', sourceType, cjs, file: name });
    const base = Atomics.add(counter, 0, out.fns.length);
    if (base !== 0) out = instrument(src, { mode: 'wrap', sourceType, cjs, file: name, fnBase: base });
    // the function list goes on the first line (after any #!), so line numbers don't move
    const head = `${MARK}__t.fns(${JSON.stringify(out.fns)});`;
    if (out.code.startsWith('#!')) {
      const nl = out.code.indexOf('\n');
      return out.code.slice(0, nl + 1) + head + out.code.slice(nl + 1);
    }
    return head + out.code;
  } catch (e) {
    warn(`inside: couldn't instrument ${name}: ${e.message}${e.line ? ` (line ${e.line})` : ''}`);
    return src;
  }
}
