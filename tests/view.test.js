import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trace } from './helpers.js';
import { buildView, layout, reveal, keyOf } from '../src/model.js';

const loop = `
  function day(d) { return d * 2 }
  function report() { let t = 0; for (let d = 0; d < 400; d++) t += day(d); return t }
  function other() { return 1 }
  report(); other();`;

test('many calls to one function from one call become a single group room', () => {
  const { model } = trace(loop);
  const view = buildView(model);
  const report = view.calls.find((c) => c.name === 'report');
  assert.equal(report.vchildren.length, 1);
  const g = report.vchildren[0];
  assert.ok(g.group);
  assert.equal(g.name, 'day ×400');
  assert.equal(g.count, 400);
  assert.equal(g.hidden, 400);
  assert.ok(view.calls.length < 10, `${view.calls.length} rooms`);
  // every one of the 400 calls is stood for by the group
  const someDay = model.calls.find((c) => c.name === 'day' && c.args[0] === 123);
  assert.equal(view.rep.get(someDay.c), g);
});

test('a few calls to the same function stay as separate rooms', () => {
  const { model } = trace('function f(n) { return n }\nfunction g() { f(1); f(2); f(3) }\ng();');
  const view = buildView(model);
  assert.deepEqual(view.calls.filter((c) => c.name === 'f').map((c) => c.args[0]), [1, 2, 3]);
  assert.ok(!view.calls.some((c) => c.group));
});

test('opening a group shows its calls, as a grid', () => {
  const { model } = trace(loop);
  const cache = new Map();
  const g = buildView(model, { cache }).calls.find((c) => c.group);
  const view = layout(buildView(model, { cache, expanded: new Set([keyOf(g)]) }));
  const again = view.calls.find((c) => c.group);
  assert.equal(again, g, 'the same group object, so the scene keeps its state');
  assert.equal(again.vchildren.length, 400);
  assert.ok(again.vchildren.every((c) => c.name === 'day' && c.grid));
  assert.equal(again.hidden, 0);
});

test('a huge run is drawn top-down within the budget, deeper parts closed with a count', () => {
  const { model } = trace('function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }\nfib(16);');
  assert.ok(model.calls.length > 3000);
  const view = buildView(model, { budget: 300 });
  assert.ok(view.calls.length <= 300, `${view.calls.length} rooms`);
  const closed = view.calls.filter((c) => c.hidden > 0);
  assert.ok(closed.length > 0);
  // the closed rooms account for every call that isn't drawn
  const drawnReal = view.calls.filter((c) => !c.group && c !== model.root).length;
  assert.equal(drawnReal + closed.reduce((s, c) => s + c.hidden, 0), model.calls.length - 1);
  // shallow levels are opened first
  const deepestOpen = Math.max(...view.calls.filter((c) => c.vchildren.length).map((c) => c.vdepth));
  const shallowestClosed = Math.min(...closed.map((c) => c.vdepth));
  assert.ok(shallowestClosed >= deepestOpen - 1);
});

test('reveal opens the way to any call, however deep', () => {
  const { model } = trace('function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }\nfib(16);');
  const deep = model.calls.reduce((a, c) => (c.depth > a.depth ? c : a));
  assert.ok(!buildView(model, { budget: 300 }).calls.includes(deep));
  const view = buildView(model, { budget: 300, expanded: reveal(deep, new Set()) });
  assert.ok(view.calls.includes(deep));
  assert.equal(view.rep.get(deep.c), deep);
});

test('reveal also opens the group a call was folded into', () => {
  const { model } = trace(loop);
  const d = model.calls.find((c) => c.name === 'day' && c.args[0] === 250);
  const view = buildView(model, { expanded: reveal(d, new Set()) });
  assert.ok(view.calls.includes(d));
});

test('a group reports errors and its slowest call', () => {
  const { model } = trace(`
    function check(n) { if (n === 5) throw new Error('bad ' + n); return n }
    function all() { for (let i = 0; i < 10; i++) { try { check(i) } catch {} } }
    all();`);
  const g = buildView(model).calls.find((c) => c.group);
  assert.equal(g.name, 'check ×10');
  assert.equal(g.errors, 1);
  assert.match(g.error.$, /bad 5/);
  assert.ok(g.members.includes(g.slowest));
});
