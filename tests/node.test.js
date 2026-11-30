// Runs real projects under the Node adapter (the same way the `inside` command does) and checks the trace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildModel } from '../src/model.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const register = pathToFileURL(join(here, '..', 'node', 'register.mjs')).href;
const canStrip = typeof (await import('node:module')).default.stripTypeScriptTypes === 'function';

function traceProject(dir, entry) {
  const out = join(mkdtempSync(join(tmpdir(), 'inside-')), 'run.jsonl');
  const stdout = execFileSync(process.execPath, ['--import', register, entry], { cwd: dir, env: { ...process.env, INSIDE_TRACE_FILE: out, INSIDE_ROOT: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const events = readFileSync(out, 'utf8').trim().split('\n').flatMap((l) => JSON.parse(l));
  return { stdout, model: buildModel(events) };
}

test('TypeScript ES modules: types stripped, .js imports find .ts files, lines stay exact', { skip: !canStrip && 'needs Node 22.13+' }, () => {
  const { stdout, model } = traceProject(join(here, 'fixtures', 'ts-esm'), 'main.ts');
  assert.match(stdout, /total 26/);
  assert.match(stdout, /caught too big: 26/);
  const area = model.calls.find((c) => c.name === 'area');
  assert.equal(model.fns[area.fn].file, 'shapes.ts');
  assert.equal(model.fns[area.fn].line, 6);
  assert.deepEqual(area.sets.map((s) => [s.name, s.line]), [['scale', 7]]);
  const run = model.calls.find((c) => c.name === 'run');
  assert.deepEqual(run.children.map((c) => c.name), ['area', 'area']);
  assert.equal(run.ret, 26);
});

test('a TypeScript enum (transform mode) still reports the original lines, errors included', { skip: !canStrip && 'needs Node 22.13+' }, () => {
  const { model } = traceProject(join(here, 'fixtures', 'ts-esm'), 'main.ts');
  const check = model.calls.find((c) => c.name === 'check');
  assert.equal(model.fns[check.fn].file, 'status.ts');
  assert.equal(model.fns[check.fn].line, 7);
  assert.match(check.error.$, /too big: 26/);
  assert.equal(check.errLine, 9);
});

test('TypeScript CommonJS: require() finds .ts files and they are traced', { skip: !canStrip && 'needs Node 22.13+' }, () => {
  const { stdout, model } = traceProject(join(here, 'fixtures', 'ts-cjs'), 'main.ts');
  assert.match(stdout, /cjs 41/);
  const go = model.calls.find((c) => c.name === 'go');
  assert.deepEqual(go.children.map((c) => [c.name, c.args[0], c.ret]), [['double', 20, 40]]);
  assert.equal(model.fns[go.children[0].fn].file, 'math.ts');
});

test('plain JavaScript projects still work the same', () => {
  const { stdout, model } = traceProject(join(here, '..', 'examples'), 'shop-api/pricing.mjs');
  assert.equal(stdout, '');
  assert.equal(model.calls.length, 1); // importing defines functions but calls none
});

test('React-style .tsx with tsconfig JSX settings and @/ path aliases, lines exact', { skip: !canStrip && 'needs Node 22.13+' }, () => {
  const { stdout, model } = traceProject(join(here, 'fixtures', 'tsx-app'), 'main.tsx');
  assert.match(stdout, /<div><b>Tea<\/b>£2\.50<\/div><div><b>Water<\/b>free<\/div>/);
  assert.match(stdout, /broke: .*name/);
  const cards = model.calls.filter((c) => c.name === 'Card');
  assert.equal(cards.length, 2);
  assert.equal(model.fns[cards[0].fn].file, 'src/components/Card.tsx');
  assert.equal(model.fns[cards[0].fn].line, 8);
  assert.deepEqual(cards[0].sets.map((s) => [s.name, s.line]), [['label', 9]]);
  assert.ok(cards[0].children.some((c) => c.name === 'h'), 'JSX turned into calls to h()');
  const broken = model.calls.find((c) => c.name === 'Broken');
  assert.equal(model.fns[broken.fn].line, 18);
  assert.equal(broken.errLine, 19);
});

test('CommonJS require() follows tsconfig path aliases', { skip: !canStrip && 'needs Node 22.13+' }, () => {
  const { stdout, model } = traceProject(join(here, 'fixtures', 'ts-cjs'), 'alias.ts');
  assert.match(stdout, /alias 10/);
  assert.equal(model.fns[model.calls.find((c) => c.name === 'double').fn].file, 'math.ts');
});
