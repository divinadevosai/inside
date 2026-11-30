// Runs real Python programs under Inside's Python tracer and checks the trace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildModel, buildView } from '../src/model.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const app = join(here, 'fixtures', 'py-app');
const tracer = join(here, '..', 'python', 'inside_trace.py');
const python = process.env.INSIDE_PYTHON || 'python3';
const hasPython = spawnSync(python, ['--version']).status === 0;

function tracePy(entry) {
  const out = join(mkdtempSync(join(tmpdir(), 'inside-py-')), 'run.jsonl');
  const r = spawnSync(python, [tracer, entry], { cwd: app, env: { ...process.env, INSIDE_TRACE_FILE: out, INSIDE_ROOT: app }, encoding: 'utf8' });
  const events = readFileSync(out, 'utf8').trim().split('\n').flatMap((l) => JSON.parse(l));
  return { ...r, model: buildModel(events) };
}
const skip = !hasPython && 'needs python3';

test('Python: calls, arguments, return values and variables, across files', { skip }, () => {
  const { stdout, status, model } = tracePy('app.py');
  assert.equal(status, 0);
  assert.match(stdout, /subtotal 10\.0/);
  const sub = model.calls.find((c) => c.name === 'subtotal');
  assert.equal(model.fns[sub.fn].file, 'app.py');
  assert.equal(model.fns[sub.fn].line, 5);
  assert.equal(sub.ret, 10);
  assert.deepEqual(sub.children.map((c) => [c.name, model.fns[c.fn].file]), [['line_total', 'shop.py'], ['line_total', 'shop.py']]);
  assert.deepEqual(sub.sets.filter((s) => s.name === 'total').map((s) => [s.value, s.line]), [[0, 6], [5, 8], [10, 8]]);
  const fib = model.calls.find((c) => c.name === 'fib' && c.args[0] === 6);
  assert.equal(fib.ret, 8);
  assert.equal(model.calls.filter((c) => c.name === 'fib').length, 25);
});

test('Python: a generator and async functions are one call each, however often they pause', { skip }, () => {
  const { model } = tracePy('app.py');
  const cd = model.calls.filter((c) => c.name === 'countdown');
  assert.equal(cd.length, 1);
  const fetches = model.calls.filter((c) => c.name === 'fetch');
  assert.deepEqual(fetches.map((c) => c.args[0]).sort(), ['milk', 'tea']);
  for (const f of fetches) {
    assert.equal(f.ret, f.args[0].toUpperCase());
    assert.deepEqual(f.children.map((c) => c.name), ['parse']);
  }
  assert.ok(fetches.find((f) => f.args[0] === 'tea').ms >= 15, 'the slower fetch really took longer');
  assert.deepEqual(model.calls.find((c) => c.name === 'gather').ret, ['TEA', 'MILK']);
});

test('Python: exceptions are recorded at the line that raised them, and print() lands in the right room', { skip }, () => {
  const { model } = tracePy('app.py');
  const w = model.calls.find((c) => c.name === 'Account.withdraw');
  assert.match(w.error.$, /ValueError: Ava only has £30/);
  assert.equal(w.errLine, 9);
  assert.ok(!w.hasRet);
  const main = model.calls.find((c) => c.name === 'main');
  assert.deepEqual(main.logs.map((l) => l.text).at(-1), 'refused: Ava only has £30');
  assert.ok(!model.calls.some((c) => c.name === 'Account'), 'class bodies are not calls');
});

test('Python: a crash is caught in the trace, at the exact line, and the program still exits with its error', { skip }, () => {
  const { status, stderr, model } = tracePy('crash.py');
  assert.equal(status, 1);
  assert.match(stderr, /TypeError/);
  const greets = model.calls.filter((c) => c.name === 'greeting');
  assert.equal(greets.length, 2);
  assert.equal(greets[1].errLine, 9);
  assert.match(greets[1].error.$, /TypeError/);
  assert.deepEqual(greets[1].sets.map((s) => [s.name, s.value]), [['team', null]]);
  assert.ok(model.firstError >= 0);
});

test('Python: hot loops are capped, and many calls fold into one room', { skip }, () => {
  const { status, model } = tracePy('loop.py');
  assert.equal(status, 0);
  const days = model.calls.filter((c) => c.name === 'day');
  assert.equal(days.length, 5000);
  assert.ok(days[0].sets.length <= 51);
  assert.match(days[0].sets.at(-1).value.$, /more changes not recorded/);
  assert.equal(model.notes[0].name, 'day');
  const view = buildView(model);
  assert.ok(view.calls.some((c) => c.group && c.base === 'day'));
});
