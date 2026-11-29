// npm run build  → dist/, a static site you can host anywhere
// npm run dev    → the same, served at http://localhost:8000 and rebuilt on every change
import * as esbuild from 'esbuild';
import { cpSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
const serve = process.argv.includes('--serve');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(join(root, 'public'), dist, { recursive: true });

// MediaPipe's engine and the hand model are served from this site: nothing loads from anywhere else.
const wasm = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
mkdirSync(join(dist, 'mediapipe'));
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']) copyFileSync(join(wasm, f), join(dist, 'mediapipe', f));
const model = join(root, '.cache', 'hand_landmarker.task');
if (!existsSync(model)) {
  mkdirSync(dirname(model), { recursive: true });
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`hand model: HTTP ${res.status}`);
  writeFileSync(model, Buffer.from(await res.arrayBuffer()));
}
mkdirSync(join(dist, 'models'));
copyFileSync(model, join(dist, 'models', 'hand_landmarker.task'));

const options = { entryPoints: { app: join(root, 'src/main.js') }, outdir: dist, bundle: true, splitting: true, format: 'esm', target: 'es2022', minify: !serve, sourcemap: serve, chunkNames: 'chunk-[hash]', legalComments: 'none' };
if (serve) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: dist, port: 8000 });
  console.log(`Inside is running at http://localhost:${port}`);
} else {
  await esbuild.build(options);
  console.log('Built dist/');
}
