// Reads the tsconfig.json that applies to a file: JSX settings, and path aliases like "@/*": ["src/*"].
// Handles comments and trailing commas (tsconfig files allow both) and relative "extends".
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const cache = new Map(); // directory → config (or null)

/** Strip // and /* *\/ comments and trailing commas, leaving strings alone. */
export function parseJsonc(text) {
  let out = '', i = 0, inStr = false;
  while (i < text.length) {
    const ch = text[i], next = text[i + 1];
    if (inStr) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i += 2; continue; }
      if (ch === '"') inStr = false;
      i++;
    } else if (ch === '"') { inStr = true; out += ch; i++; }
    else if (ch === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; }
    else if (ch === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; }
    else { out += ch; i++; }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function load(file, seen = new Set()) {
  if (seen.has(file) || !existsSync(file)) return {};
  seen.add(file);
  let json;
  try { json = parseJsonc(readFileSync(file, 'utf8')); } catch { return {}; }
  const own = json.compilerOptions ?? {};
  const dir = dirname(file);
  // anchor paths to the file they were written in, before merging with what it extends
  if (own.baseUrl) own.baseUrl = resolve(dir, own.baseUrl);
  if (own.paths && !own.baseUrl) own.pathsBase = dir;
  let base = {};
  const ext = Array.isArray(json.extends) ? json.extends[0] : json.extends;
  if (typeof ext === 'string' && ext.startsWith('.')) base = load(resolve(dir, ext.endsWith('.json') ? ext : ext + '.json'), seen);
  return { ...base, ...own };
}

/** The compiler options for a file, from the nearest tsconfig.json at or above it (cached per folder). */
export function configFor(file) {
  let dir = dirname(file);
  const walked = [];
  for (;;) {
    if (cache.has(dir)) { const c = cache.get(dir); for (const d of walked) cache.set(d, c); return c; }
    walked.push(dir);
    const f = join(dir, 'tsconfig.json');
    if (existsSync(f)) {
      const c = load(f);
      c.dir = dir;
      for (const d of walked) cache.set(d, c);
      return c;
    }
    const up = dirname(dir);
    if (up === dir) { for (const d of walked) cache.set(d, null); return null; }
    dir = up;
  }
}

/** esbuild's JSX options from a tsconfig: React 17+'s automatic runtime unless it says "react" (classic). */
export function jsxOptions(file) {
  const c = configFor(file) ?? {};
  if (c.jsx === 'react') return { jsx: 'transform', jsxFactory: c.jsxFactory ?? 'React.createElement', jsxFragment: c.jsxFragmentFactory ?? 'React.Fragment' };
  return { jsx: 'automatic', ...(c.jsxImportSource ? { jsxImportSource: c.jsxImportSource } : {}), ...(c.jsx === 'react-jsxdev' ? { jsxDev: true } : {}) };
}

const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/** A file path with TypeScript's extension rules: as written, with an extension added, or as a folder's index. */
export function findFile(path) {
  if (isFile(path)) return path;
  const noJs = path.replace(/\.(m|c)?jsx?$/, '');
  if (noJs !== path) for (const e of EXTS) if (isFile(noJs + e)) return noJs + e;
  for (const e of EXTS) if (isFile(path + e)) return path + e;
  for (const e of EXTS) if (isFile(join(path, 'index' + e))) return join(path, 'index' + e);
  return null;
}

/**
 * Resolve a non-relative import through the tsconfig's "paths", or null if it doesn't apply.
 * With useBaseUrl, also try it as a path under "baseUrl" (only once normal resolution has failed,
 * so a folder there can't hide a real package).
 */
export function resolveAlias(specifier, parentFile, { useBaseUrl = false } = {}) {
  const c = configFor(parentFile);
  if (!c) return null;
  const base = c.baseUrl ?? c.pathsBase ?? c.dir;
  for (const [pattern, targets] of Object.entries(c.paths ?? {})) {
    const star = pattern.indexOf('*');
    let middle;
    if (star < 0) { if (specifier !== pattern) continue; middle = ''; }
    else {
      const pre = pattern.slice(0, star), post = pattern.slice(star + 1);
      if (!specifier.startsWith(pre) || !specifier.endsWith(post) || specifier.length < pre.length + post.length) continue;
      middle = specifier.slice(pre.length, specifier.length - post.length);
    }
    for (const t of targets) {
      const hit = findFile(resolve(base, t.replace('*', middle)));
      if (hit) return hit;
    }
  }
  if (useBaseUrl && c.baseUrl) return findFile(resolve(c.baseUrl, specifier));
  return null;
}
