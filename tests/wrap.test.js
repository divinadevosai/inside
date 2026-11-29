import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as acorn from 'acorn';
import { instrument } from '../src/instrument.js';
import { makeTracer } from '../src/runtime.js';
import { buildModel } from '../src/model.js';

async function traceAsync(src) {
  const { code, fns } = instrument(`async function main() {\n${src}\n}`, { mode: 'wrap' });
  const t = makeTracer(Infinity, new AsyncLocalStorage());
  const out = await new Function('__t', `"use strict";\n${code}\nreturn main();`)(t);
  return { out, fns, events: t.events, model: buildModel(t.events, fns) };
}

test('overlapping async calls keep their own children', async () => {
  const { out, model } = await traceAsync(`
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    async function lookup(id) { await wait(id === 1 ? 30 : 5); return 'user' + id; }
    function format(name) { return name.toUpperCase(); }
    async function handle(id) { const u = await lookup(id); return format(u); }
    return Promise.all([handle(1), handle(2)]);`);
  assert.deepEqual(out, ['USER1', 'USER2']);
  const handles = model.calls.filter((c) => c.name === 'handle');
  assert.equal(handles.length, 2);
  for (const h of handles) {
    // each request's lookup and format belong to that request, even though they ran interleaved
    assert.deepEqual(h.children.map((c) => c.name).sort(), ['format', 'lookup']);
    const id = h.args[0];
    assert.equal(h.children.find((c) => c.name === 'lookup').args[0], id);
    assert.equal(h.children.find((c) => c.name === 'format').args[0], 'user' + id);
    assert.equal(h.ret.$ ?? h.ret, h.ret); // returned something
  }
  // the slow request really did take longer: its leave comes after the fast one's
  const [h1, h2] = handles.sort((a, b) => a.args[0] - b.args[0]);
  assert.ok(h1.to > h2.to);
  assert.ok(h1.ms >= 25);
});

test('async errors are recorded where they happen, and travel to the caller', async () => {
  const { model } = await traceAsync(`
    async function load() { await null; throw new Error('db down'); }
    async function page() { return await load(); }
    try { await page(); } catch {}
    return 1;`);
  const load = model.calls.find((c) => c.name === 'load');
  const page = model.calls.find((c) => c.name === 'page');
  assert.equal(load.error.$, 'Error: db down');
  assert.ok(page.threw);
});

test('wrap mode keeps this, arguments, super and classes working', async () => {
  const { out } = await traceAsync(`
    class A { constructor(x) { this.x = x } get twice() { return this.x * 2 } }
    class B extends A { constructor(x) { super(x + 1); this.y = arguments.length } sum() { return this.x + this.y } }
    function count() { return arguments.length }
    const o = { n: 5, get() { return this.n }, later: async function () { await null; return this.n } };
    return [new B(1).sum(), new B(1).twice, count(1, 2, 3), o.get(), await o.later()];`);
  assert.deepEqual(out, [3, 4, 3, 5, 5]);
});

test('"use strict" stays a directive', () => {
  const { code } = instrument('function f() { "use strict"; return this }', { mode: 'wrap' });
  assert.match(code, /\{\s*"use strict";const __f/);
  const { code: inline } = instrument('function f() { "use strict"; return this }');
  assert.match(inline, /\{\s*"use strict";const __f/);
});

test('ES modules and CommonJS files instrument and still parse', () => {
  const esm = instrument('import fs from "node:fs";\nexport default function () { return fs }\nexport const add = (a, b) => a + b;', { mode: 'wrap', sourceType: 'module', fnBase: 100, file: 'a.mjs' });
  acorn.parse(esm.code, { ecmaVersion: 'latest', sourceType: 'module' });
  assert.deepEqual(esm.fns.map((f) => [f.id, f.name, f.file]), [[100, 'default export', 'a.mjs'], [101, 'add', 'a.mjs']]);
  const cjs = instrument('#!/usr/bin/env node\nif (!module) return;\nmodule.exports = function hi() { return 1 }', { mode: 'wrap', cjs: true });
  acorn.parse(cjs.code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true });
});

test('a hot loop is capped, not recorded in full, and the program is unaffected', async () => {
  const { out, model, events } = await traceAsync(`
    function spin() { let s = 0; for (let i = 0; i < 100000; i++) s += i; return s; }
    function tiny(n) { return n + 1 }
    let x = 0;
    for (let k = 0; k < 6000; k++) x = tiny(x);
    return [spin(), x];`);
  assert.deepEqual(out, [4999950000, 6000]);
  assert.ok(events.length < 40000, `only ${events.length} events`);
  const spin = model.calls.find((c) => c.name === 'spin');
  assert.ok(spin.sets.length <= 51);
  assert.match(spin.sets.at(-1).value.$, /more changes not recorded/);
  assert.equal(model.calls.filter((c) => c.name === 'tiny').length, 5000);
  assert.equal(model.notes[0].name, 'tiny');
});
