// ES module hooks: instrument the project's own modules as Node loads them (JavaScript and TypeScript),
// and find .ts files the way TypeScript projects refer to them. Runs in Node's loader thread.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jsOnly, shouldTrace, transform } from './transform.js';
import { NEEDS_JS } from './typescript.js';
import { findFile, resolveAlias } from './tsconfig.js';

let counter, root, self;
export async function initialize(data) {
  counter = new Int32Array(data.counter);
  root = data.root;
  self = data.self;
}

const warn = (m) => process.stderr.write(m + '\n');

// TypeScript projects import './db.js' meaning db.ts, or leave the extension off. Node wants the real
// file name, so when a relative import isn't found, try the TypeScript file it most likely means.
// Also follows the tsconfig's path aliases ("@/utils" → src/utils.ts), which come first, as in TypeScript.
export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : null;
  const relative = specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:');
  if (parent && !relative && !specifier.startsWith('node:')) {
    const hit = resolveAlias(specifier, parent);
    if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
  }
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !parent) throw err;
    const hit = relative ? findFile(fileURLToPath(new URL(specifier, context.parentURL))) : resolveAlias(specifier, parent, { useBaseUrl: true });
    if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
    throw err;
  }
}

/** Is this file an ES module or CommonJS? .mts / .cts say so; .ts, .tsx and .jsx follow the nearest package.json "type". */
function tsFormat(file) {
  if (file.endsWith('.mts')) return 'module';
  if (file.endsWith('.cts')) return 'commonjs';
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try { return JSON.parse(readFileSync(pkg, 'utf8')).type === 'module' ? 'module' : 'commonjs'; } catch { return 'commonjs'; }
    }
    if (dirname(dir) === dir) return 'commonjs';
  }
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && NEEDS_JS.test(url)) {
    const file = fileURLToPath(url);
    const format = tsFormat(file);
    const src = readFileSync(file, 'utf8');
    const source = shouldTrace(file, root, self)
      ? transform(src, file, root, { sourceType: format === 'module' ? 'module' : 'script', cjs: format === 'commonjs' }, counter, warn)
      : jsOnly(src, file, format, warn);
    return { format, source, shortCircuit: true };
  }
  const result = await nextLoad(url, context);
  if (result.format !== 'module' || !url.startsWith('file:') || result.source == null) return result;
  const file = fileURLToPath(url);
  if (!shouldTrace(file, root, self)) return result;
  const src = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  return { ...result, source: transform(src, file, root, { sourceType: 'module' }, counter, warn), shortCircuit: true };
}
