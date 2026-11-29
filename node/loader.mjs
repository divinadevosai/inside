// ES module hooks: instrument the project's own modules as Node loads them (JavaScript and TypeScript),
// and find .ts files the way TypeScript projects refer to them. Runs in Node's loader thread.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jsOnly, shouldTrace, transform } from './transform.js';
import { TS } from './typescript.js';

let counter, root, self;
export async function initialize(data) {
  counter = new Int32Array(data.counter);
  root = data.root;
  self = data.self;
}

const warn = (m) => process.stderr.write(m + '\n');

// TypeScript projects import './db.js' meaning db.ts, or leave the extension off. Node wants the real
// file name, so when a relative import isn't found, try the TypeScript file it most likely means.
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    const relative = specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:');
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !relative || !context.parentURL?.startsWith('file:')) throw err;
    const base = new URL(specifier, context.parentURL);
    const path = fileURLToPath(base);
    const tries = /\.(m|c)?js$/.test(path)
      ? [path.replace(/\.js$/, '.ts').replace(/\.mjs$/, '.mts').replace(/\.cjs$/, '.cts')]
      : [path + '.ts', path + '.mts', path + '.js', join(path, 'index.ts'), join(path, 'index.js')];
    for (const p of tries) if (existsSync(p)) return { url: pathToFileURL(p).href, shortCircuit: true };
    throw err;
  }
}

/** Is this .ts file an ES module or CommonJS? .mts / .cts say so; .ts follows the nearest package.json "type". */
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
  if (url.startsWith('file:') && TS.test(url)) {
    const file = fileURLToPath(url);
    const format = tsFormat(file);
    const src = readFileSync(file, 'utf8');
    const source = shouldTrace(file, root, self)
      ? transform(src, file, root, { sourceType: format === 'module' ? 'module' : 'script', cjs: format === 'commonjs' }, counter, warn)
      : jsOnly(src, file, warn);
    return { format, source, shortCircuit: true };
  }
  const result = await nextLoad(url, context);
  if (result.format !== 'module' || !url.startsWith('file:') || result.source == null) return result;
  const file = fileURLToPath(url);
  if (!shouldTrace(file, root, self)) return result;
  const src = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  return { ...result, source: transform(src, file, root, { sourceType: 'module' }, counter, warn), shortCircuit: true };
}
