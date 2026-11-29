import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gestures, shape } from '../src/gestures.js';

// a right hand facing the camera: wrist at the bottom, fingers pointing up
function hand({ cx = 0.5, cy = 0.6, pinch = false, fist = false } = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const at = (i, dx, dy) => (lm[i] = { x: cx + dx, y: cy + dy, z: 0 });
  at(0, 0, 0.15); // wrist
  const fingers = [[5, -0.06], [9, -0.02], [13, 0.02], [17, 0.06]];
  for (const [base, dx] of fingers) {
    at(base, dx, 0.02); // knuckle
    if (fist) { at(base + 1, dx, 0.0); at(base + 2, dx * 0.6, 0.03); at(base + 3, dx * 0.4, 0.05); }
    else { at(base + 1, dx, -0.05); at(base + 2, dx, -0.1); at(base + 3, dx, -0.15); }
  }
  at(1, -0.08, 0.1); at(2, -0.11, 0.06); at(3, -0.12, 0.02);
  at(4, pinch ? lm[8].x - cx + 0.005 : -0.14, pinch ? lm[8].y - cy + 0.005 : -0.01); // thumb tip
  if (fist) lm[4] = { x: cx - 0.04, y: cy + 0.03, z: 0 };
  return lm;
}

test('reads an open hand, a pinch and a fist', () => {
  assert.ok(shape(hand(), 4 / 3).open);
  const p = shape(hand({ pinch: true }), 4 / 3);
  assert.ok(p.pinch && !p.open);
  const f = shape(hand({ fist: true }), 4 / 3);
  assert.ok(f.fist && !f.pinch && !f.open);
});

test('pinching grabs, letting go drops', () => {
  const g = new Gestures();
  g.update(hand(), 4 / 3, 0);
  const grab = g.update(hand({ pinch: true }), 4 / 3, 33);
  assert.ok(grab.some((e) => e.type === 'grab'));
  const drop = g.update(hand(), 4 / 3, 66);
  assert.ok(drop.some((e) => e.type === 'drop'));
});

test('an open hand moving right scrubs forward, left scrubs back', () => {
  const g = new Gestures();
  let fwd = 0, back = 0;
  // the camera is mirrored: a hand moving right in the room moves left in the picture
  for (let i = 0; i < 10; i++) for (const e of g.update(hand({ cx: 0.6 - i * 0.02 }), 4 / 3, i * 33)) if (e.type === 'scrub') fwd += e.dx;
  for (let i = 0; i < 10; i++) for (const e of g.update(hand({ cx: 0.4 + i * 0.02 }), 4 / 3, 400 + i * 33)) if (e.type === 'scrub') back += e.dx;
  assert.ok(fwd > 0.05, `forward ${fwd}`);
  assert.ok(back < -0.05, `back ${back}`);
});

test('a fist toggles play once, only after it is held', () => {
  const g = new Gestures();
  let toggles = 0;
  for (let i = 0; i < 4; i++) toggles += g.update(hand({ fist: true }), 4 / 3, i * 50).filter((e) => e.type === 'toggle').length;
  assert.equal(toggles, 0, 'a quick fist does nothing');
  for (let i = 4; i < 20; i++) toggles += g.update(hand({ fist: true }), 4 / 3, i * 50).filter((e) => e.type === 'toggle').length;
  assert.equal(toggles, 1, 'held, it toggles exactly once');
});

test('losing the hand drops anything held', () => {
  const g = new Gestures();
  g.update(hand({ pinch: true }), 4 / 3, 0);
  const out = g.update(null, 4 / 3, 33);
  assert.ok(out.some((e) => e.type === 'drop'));
  assert.ok(out.some((e) => e.type === 'hand' && e.state === 'none'));
});
