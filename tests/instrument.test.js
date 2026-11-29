import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instrument } from '../src/instrument.js';
import { trace } from './helpers.js';

test('records calls, arguments and return values', () => {
  const { model } = trace('function add(a, b) { return a + b }\nconst r = add(2, 3);');
  const add = model.calls.find((c) => c.name === 'add');
  assert.deepEqual(add.args, [2, 3]);
  assert.equal(add.ret, 5);
  assert.deepEqual(model.root.sets.map((s) => [s.name, s.value, s.line]), [['r', 5, 2]]);
});

test('the program behaves exactly as before', () => {
  const src = `
    let i = 0, log = [];
    const sq = x => x * x;
    const o = { n: 1, inc() { this.n++; return this.n } };
    class Box { constructor(v) { this.v = v } get double() { return this.v * 2 } static of(v) { return new Box(v) } }
    for (let j = 0; j < 3; j++) log.push(i++ + ++i);
    log.push(sq(4), o.inc(), Box.of(21).double, [1,2,3].map(n => n + 1).join(''));
    let s = 'a'; s += 'b'; log.push(s);
    result = log;`;
  const plain = {}; new Function('r', src.replace('result =', 'r.v ='))(plain);
  const { events, error } = trace(src.replace('result =', 'globalThis.__res ='));
  assert.equal(error, null);
  assert.deepEqual(globalThis.__res, plain.v);
  assert.ok(events.length > 10);
});

test('nests calls correctly, including recursion', () => {
  const { model } = trace('function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }\nfib(5);');
  const fibs = model.calls.filter((c) => c.name === 'fib');
  assert.equal(fibs.length, 15);
  const top = fibs[0];
  assert.equal(top.parent, model.root);
  assert.equal(top.ret, 5);
  assert.deepEqual(top.children.map((c) => c.args[0]), [4, 3]);
  assert.ok(fibs.every((c) => c.from < c.to));
  assert.equal(model.maxDepth, 5);
});

test('names functions the way a person would', () => {
  const { fns } = instrument(`
    function a() {}
    const b = () => 1;
    const o = { c() {}, d: function () {} };
    class Cart { add() {} }
    const Shop = class { open() {} };
    x.handler = () => {};
    [1].forEach(n => n);
  `);
  assert.deepEqual(fns.map((f) => f.name), ['a', 'b', 'c', 'd', 'Cart.add', 'Shop.open', 'x.handler', 'forEach callback']);
});

test('an error is reported where it started, and the calls it escaped are marked', () => {
  const { model, error } = trace('function inner() { throw new Error("boom") }\nfunction outer() { return inner() }\nouter();');
  assert.match(String(error), /boom/);
  const inner = model.calls.find((c) => c.name === 'inner');
  const outer = model.calls.find((c) => c.name === 'outer');
  assert.equal(inner.error.$, 'Error: boom');
  assert.ok(!inner.threw);
  assert.ok(outer.threw);
  assert.equal(model.firstError, inner.errAt);
});

test('a caught error stops travelling', () => {
  const { model, error } = trace('function bad() { throw new Error("x") }\nfunction safe() { try { bad() } catch (e) {} return 1 }\nsafe();');
  assert.equal(error, null);
  const safe = model.calls.find((c) => c.name === 'safe');
  assert.ok(!safe.threw);
  assert.equal(safe.ret, 1);
});

test('object literals returned from concise arrows keep working', () => {
  const { model, error } = trace('const mk = (a) => ({ a, b: a * 2 });\nconst v = mk(3);');
  assert.equal(error, null);
  assert.deepEqual(model.calls[1].ret, { a: 3, b: 6 });
});

test('stops cleanly at the event limit', () => {
  const { error, events } = trace('let n = 0; while (true) n++;', 500);
  assert.equal(error?.stop, true);
  assert.ok(events.length <= 500);
});

test('syntax errors come back with a line number', () => {
  assert.throws(() => instrument('let x = ;\n'), (e) => e instanceof SyntaxError && e.line === 1);
});

test('console output is captured with the call it came from', () => {
  const { model } = trace('function hi(n) { console.log("hi", n) }\nhi(7);');
  assert.deepEqual(model.calls[1].logs.map((l) => l.text), ['hi 7']);
});

test('an error knows the line it was thrown on', () => {
  const { events } = trace('function a() {\n  const x = 1;\n  return null.boom;\n}\na();');
  const err = events.find((e) => e.k === 'err');
  assert.equal(err.line, 3);
});
