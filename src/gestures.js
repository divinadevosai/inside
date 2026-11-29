// Hand landmarks in, debugger gestures out. Pure: no camera, no DOM; time is passed in.
// The smoothing filter and the hand-shape reading come from Glide (github.com/divinadevosai/glide).
//
// MediaPipe gives 21 landmarks per hand: 0 wrist, 1-4 thumb, 5-8 index, 9-12 middle,
// 13-16 ring, 17-20 pinky (each finger MCP, PIP, DIP, TIP).
//
//   point with your hand           → a cursor moves over the scene
//   pinch (thumb + index)          → grab the room under the cursor (hold to keep it; let go to drop)
//   open hand, moved left / right  → scrub time: right goes forward, left rewinds
//   fist                           → play / pause

const dist = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

/** One Euro filter: steady when the hand is still, quick when it moves. */
export class OneEuro {
  constructor(minCutoff = 1.6, beta = 0.12, dCutoff = 1) {
    Object.assign(this, { minCutoff, beta, dCutoff, x: null, dx: 0, t: 0 });
  }
  alpha(cutoff, dt) {
    return 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt);
  }
  filter(value, tMs) {
    if (this.x === null) {
      this.x = value;
      this.t = tMs;
      return value;
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    this.dx += this.alpha(this.dCutoff, dt) * ((value - this.x) / dt - this.dx);
    this.x += this.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (value - this.x);
    return this.x;
  }
  reset() {
    this.x = null;
    this.dx = 0;
  }
}

/** One hand's shape this frame. x and y are mirrored screen space, 0..1, so moving your hand right moves x right. */
export function shape(lm, aspect, wasPinch = false) {
  const wrist = lm[0];
  const size = dist(wrist, lm[9], aspect) || 1e-3;
  const straight = [[8, 6], [12, 10], [16, 14], [20, 18]].map(([tip, pip]) => dist(lm[tip], wrist, aspect) > dist(lm[pip], wrist, aspect) * 1.18);
  const extended = straight.filter(Boolean).length;
  const gap = dist(lm[4], lm[8], aspect) / size;
  const indexOut = dist(lm[8], wrist, aspect) > size;
  const pinch = wasPinch ? gap < 0.5 : gap < 0.36 && indexOut;
  // a fist: no fingers out, and every fingertip tucked in close to the palm
  const tucked = [8, 12, 16, 20].every((tip) => dist(lm[tip], lm[9], aspect) < size * 0.85);
  const fist = extended === 0 && tucked && !pinch;
  const palm = [0, 5, 9, 13, 17].reduce((p, i) => ({ x: p.x + lm[i].x / 5, y: p.y + lm[i].y / 5 }), { x: 0, y: 0 });
  // the cursor follows the point between thumb and index, so it stays put as you pinch
  const tip = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
  return { x: 1 - palm.x, y: palm.y, cx: 1 - tip.x, cy: tip.y, size, pinch, fist, open: extended >= 3 && !pinch };
}

const FIST_HOLD = 220; // ms a fist must be held before it counts, so a passing fist doesn't toggle
const FIST_COOLDOWN = 900;
const SCRUB_DEADZONE = 0.002;

export class Gestures {
  constructor() {
    this.fx = new OneEuro();
    this.fy = new OneEuro();
    this.cx = new OneEuro(1.2, 0.2);
    this.cy = new OneEuro(1.2, 0.2);
    this.pinch = false;
    this.state = 'none';
    this.lastX = null;
    this.fistSince = 0;
    this.fistDone = false;
    this.quietUntil = 0;
  }

  /**
   * @param lm landmarks of the most confident hand, or null when there's none
   * @returns events: { type: 'cursor', x, y } | { type: 'grab', x, y } | { type: 'drop' } |
   *                  { type: 'scrub', dx } | { type: 'toggle' } | { type: 'hand', state }
   */
  update(lm, aspect, t) {
    const out = [];
    const setState = (s) => {
      if (s !== this.state) out.push({ type: 'hand', state: s });
      this.state = s;
    };
    if (!lm) {
      if (this.pinch) out.push({ type: 'drop' });
      this.pinch = false;
      this.lastX = null;
      this.fistSince = 0;
      for (const f of [this.fx, this.fy, this.cx, this.cy]) f.reset();
      setState('none');
      return out;
    }
    const h = shape(lm, aspect, this.pinch);
    const x = this.fx.filter(h.x, t);
    this.fy.filter(h.y, t);
    const cx = this.cx.filter(h.cx, t);
    const cy = this.cy.filter(h.cy, t);
    out.push({ type: 'cursor', x: cx, y: cy });

    if (h.pinch && !this.pinch) out.push({ type: 'grab', x: cx, y: cy });
    else if (!h.pinch && this.pinch) out.push({ type: 'drop' });
    this.pinch = h.pinch;

    if (h.fist) {
      if (!this.fistSince) this.fistSince = t;
      if (!this.fistDone && t - this.fistSince >= FIST_HOLD && t >= this.quietUntil) {
        out.push({ type: 'toggle' });
        this.fistDone = true;
        this.quietUntil = t + FIST_COOLDOWN;
      }
    } else {
      this.fistSince = 0;
      this.fistDone = false;
    }

    if (h.open) {
      if (this.lastX !== null) {
        const dx = x - this.lastX;
        if (Math.abs(dx) > SCRUB_DEADZONE) out.push({ type: 'scrub', dx });
      }
      this.lastX = x;
    } else {
      this.lastX = null;
    }
    setState(h.pinch ? 'pinch' : h.fist ? 'fist' : h.open ? 'open' : 'hand');
    return out;
  }
}
