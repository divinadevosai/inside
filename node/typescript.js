// TypeScript → JavaScript, keeping line numbers pointing at the original .ts file.
//
// Node 22.13+ ships a type stripper (module.stripTypeScriptTypes). In 'strip' mode it blanks out the
// types with spaces, so every line and column stays exactly where it was. A few TypeScript features
// (enum, namespace, parameter properties) need real code generated, so for those files 'transform' mode
// is used instead, and its source map gives a table from each new line back to the original line.
import Module from 'node:module';
import { jsxOptions } from './tsconfig.js';

// looked up, not imported by name, so older Node versions can still load this file (for JavaScript projects)
const stripTypeScriptTypes = Module.stripTypeScriptTypes;

export const TS = /\.(m|c)?ts$/;
export const JSX = /\.(j|t)sx$/;
/** Files that need turning into plain JavaScript before they can be instrumented. */
export const NEEDS_JS = /\.((m|c)?ts|jsx|tsx)$/;

/**
 * @returns {{ code: string, lineMap: number[] | null }} lineMap is null when lines didn't move
 * @throws Error with a readable message when TypeScript can't be handled
 */
/**
 * .ts files go through Node's own type stripper; .tsx and .jsx (JSX isn't something Node can strip)
 * go through esbuild, with the project's tsconfig JSX settings and a source-map line table.
 * @param {'module' | 'commonjs'} format what the file is, so esbuild's JSX imports come out in the right form
 */
export function toJavaScript(src, file, format, opts) {
  return JSX.test(file) ? compileJsx(src, file, format) : stripTypes(src, file, opts);
}

let esbuild;
function compileJsx(src, file, format) {
  // esbuild is CommonJS, so it can be required synchronously from both the main thread and the loader thread
  esbuild ??= Module.createRequire(import.meta.url)('esbuild');
  const out = esbuild.transformSync(src, {
    loader: file.endsWith('.tsx') ? 'tsx' : 'jsx',
    format: format === 'module' ? 'esm' : 'cjs',
    sourcemap: 'external',
    sourcefile: file,
    target: 'node20',
    ...jsxOptions(file),
  });
  return { code: out.code, lineMap: lineTable(JSON.parse(out.map).mappings) };
}

export function stripTypes(src, file, { transform = false } = {}) {
  if (typeof stripTypeScriptTypes !== 'function') {
    throw new Error('TypeScript needs Node 22.13 or newer (it has a built-in type stripper). Run the compiled JavaScript instead, or update Node.');
  }
  const quiet = silence();
  try {
    if (!transform) {
      try {
        return { code: stripTypeScriptTypes(src, { mode: 'strip' }), lineMap: null };
      } catch (e) {
        if (e?.code !== 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') throw e;
      }
    }
    const out = stripTypeScriptTypes(src, { mode: 'transform', sourceMap: true, sourceUrl: file });
    const m = /\n\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/.exec(out);
    const code = m ? out.slice(0, m.index) : out;
    return { code, lineMap: m ? lineTable(JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')).mappings) : null };
  } finally {
    quiet();
  }
}

// Node prints an "experimental" warning the first time the stripper is used; it isn't the user's problem.
function silence() {
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => {
    if (/strip|typescript/i.test(String(w?.message ?? w))) return;
    return emit.call(process, w, ...rest);
  };
  return () => { process.emitWarning = emit; };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Source map "mappings" → table[generatedLine] = originalLine (both 1-based), from each line's first mapped segment. */
export function lineTable(mappings) {
  const table = [0];
  let srcLine = 0;
  const lines = mappings.split(';');
  for (let g = 0; g < lines.length; g++) {
    let first = null;
    for (const seg of lines[g].split(',')) {
      if (!seg) continue;
      const v = vlq(seg);
      if (v.length >= 4) {
        srcLine += v[2];
        if (first === null) first = srcLine + 1;
      }
    }
    table[g + 1] = first ?? table[g] ?? 0;
  }
  return table;
}

function vlq(seg) {
  const out = [];
  let value = 0, shift = 0;
  for (const ch of seg) {
    const d = B64.indexOf(ch);
    value += (d & 31) << shift;
    if (d & 32) shift += 5;
    else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = shift = 0;
    }
  }
  return out;
}
