// ES module hook: instruments the project's own modules as Node loads them. Runs in Node's loader thread.
import { fileURLToPath } from 'node:url';
import { shouldTrace, transform } from './transform.js';

let counter, root, self;
export async function initialize(data) {
  counter = new Int32Array(data.counter);
  root = data.root;
  self = data.self;
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (result.format !== 'module' || !url.startsWith('file:') || result.source == null) return result;
  const file = fileURLToPath(url);
  if (!shouldTrace(file, root, self)) return result;
  const src = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  return { ...result, source: transform(src, file, root, { sourceType: 'module' }, counter, (m) => process.stderr.write(m + '\n')), shortCircuit: true };
}
