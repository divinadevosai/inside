// The 3D world: one glass room per function call, corridors from caller to callee,
// particles carrying arguments in and return values out, and a camera that follows the run.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { show } from './model.js';

export const MAX_ROOMS = 3000; // a safety net: the view (model.js buildView) keeps to its own budget
const MAX_LABELS = 260;
const MAX_PARTICLES = 240;
const COOL = new THREE.Color('#3cffb4');
const WARM = new THREE.Color('#ffb547');
const HOT = new THREE.Color('#ff5a3c');
const ERR = new THREE.Color('#ff2e5b');
const ARG = new THREE.Color('#7fd8ff');
const RET = new THREE.Color('#3cffb4');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

export function heatColor(h, out = new THREE.Color()) {
  return h < 0.5 ? out.lerpColors(COOL, WARM, h * 2) : out.lerpColors(WARM, HOT, (h - 0.5) * 2);
}

// the 12 edges of a unit box, as 24 corner indices
const CORNERS = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(([x, y, z]) => [x / 2, y / 2 + 0.5, z / 2]);
const EDGES = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
const SEG = 14; // points per corridor curve

function textSprite(text, { color = '#e6edf6', size = 34, bg = 'rgba(5,8,12,0.72)', border = null } = {}) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = `600 ${size}px "JetBrains Mono", ui-monospace, Menlo, monospace`;
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + size;
  const h = Math.ceil(size * 1.7);
  c.width = w;
  c.height = h;
  g.font = font;
  g.fillStyle = bg;
  g.beginPath();
  g.roundRect(0, 0, w, h, h / 3);
  g.fill();
  if (border) {
    g.strokeStyle = border;
    g.lineWidth = 3;
    g.stroke();
  }
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.fillText(text, size / 2, h / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
  sprite.scale.set(w / 100, h / 100, 1);
  sprite.userData.dispose = () => { tex.dispose(); sprite.material.dispose(); };
  return sprite;
}

export class Scene {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color('#04060a');
    scene.fog = new THREE.FogExp2('#04060a', 0.0065);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    this.camera.position.set(14, 14, 26);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 600;
    this.controls.addEventListener('start', () => { this.follow = false; this.onUserMove?.(); });

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.85, 0.5, 0.12);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    // a faint floor and a field of distant stars, so you can tell which way is up
    const grid = new THREE.GridHelper(2000, 200, '#163029', '#0c141b');
    grid.position.y = -2;
    scene.add(grid);
    const stars = new THREE.BufferGeometry();
    const sp = new Float32Array(1800 * 3);
    for (let i = 0; i < sp.length; i += 3) {
      const r = 500 + Math.random() * 600, a = Math.random() * Math.PI * 2, b = Math.acos(Math.random() * 1.6 - 0.6);
      sp.set([r * Math.sin(b) * Math.cos(a), r * Math.cos(b), r * Math.sin(b) * Math.sin(a)], i);
    }
    stars.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    scene.add(new THREE.Points(stars, new THREE.PointsMaterial({ color: '#5a6b80', size: 1.6, sizeAttenuation: false, fog: false })));

    this.world = new THREE.Group();
    scene.add(this.world);
    this.particles = this.makeParticles();
    scene.add(this.particles.points);

    this.raycaster = new THREE.Raycaster();
    this.follow = true;
    this.t = 0;
    this.selected = null;
    this.hovered = null;
    this.model = null;
    this.clock = new THREE.Clock();

    const resize = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      this.composer.setSize(w, h);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    };
    new ResizeObserver(resize).observe(canvas);
    resize();
    renderer.setAnimationLoop(() => this.frame());
  }

  makeParticles() {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX_PARTICLES * 3);
    const col = new Float32Array(MAX_PARTICLES * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    const dot = document.createElement('canvas');
    dot.width = dot.height = 64;
    const g = dot.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    const mat = new THREE.PointsMaterial({ size: 1.4, map: new THREE.CanvasTexture(dot), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    return { points, live: [], pos, col, geo };
  }

  /** Build the world for a new run. With keep (a live run growing), the camera, selection and room states stay. */
  setModel(model, { keep = false } = {}) {
    const sel = keep ? this.selected : null, hov = keep ? this.hovered : null;
    this.clear();
    this.model = model;
    this.byC = null;
    const calls = (this.calls = model.calls.slice(0, MAX_ROOMS));
    this.drawn = new Set(calls);
    this.truncated = model.calls.length > calls.length;
    const n = calls.length;
    calls.forEach((c, i) => {
      c.i = i;
      // a group (many calls folded into one) is a wider room, so it reads as "lots of these"
      c.w = c === model.root ? 7 : c.group ? 4.6 : 3.2;
      c.h = c === model.root ? 0.5 : (c.group ? 1.6 : 1.1) + c.heat * 3.4;
      c.base = heatColor(c.heat);
      if (!keep || c.scale === undefined) c.scale = c === model.root ? 1 : 0;
      c.rkey = null;
    });

    // glass boxes, one instance per call
    const glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false });
    this.rooms = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), glass, n);
    this.rooms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rooms.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.world.add(this.rooms);

    // neon edges for every room, in one geometry
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 24 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    eg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 24 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.edges.frustumCulled = false;
    this.world.add(this.edges);

    // corridors: a gentle curve from each caller down to each call it made
    const cg = new THREE.BufferGeometry();
    const cpos = new Float32Array(n * (SEG - 1) * 2 * 3);
    const v = new THREE.Vector3();
    let k = 0;
    for (const c of calls) {
      const p = c.vparent ?? c.parent;
      if (!p || !this.drawn.has(p)) continue;
      const a = new THREE.Vector3(p.x, p.y + p.h * 0.5, p.z - p.w / 2);
      const b = new THREE.Vector3(c.x, c.y + 0.4, c.z + c.w / 2);
      const curve = new THREE.CubicBezierCurve3(a, new THREE.Vector3(a.x, a.y, (a.z + b.z) / 2), new THREE.Vector3(b.x, b.y, (a.z + b.z) / 2), b);
      c.curve = curve;
      c.seg = k;
      for (let s = 0; s < SEG - 1; s++) {
        curve.getPoint(s / (SEG - 1), v); cpos.set([v.x, v.y, v.z], k * 3); k++;
        curve.getPoint((s + 1) / (SEG - 1), v); cpos.set([v.x, v.y, v.z], k * 3); k++;
      }
    }
    cg.setAttribute('position', new THREE.BufferAttribute(cpos, 3));
    cg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cpos.length), 3).setUsage(THREE.DynamicDrawUsage));
    cg.setDrawRange(0, k);
    this.corridors = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.corridors.frustumCulled = false;
    this.world.add(this.corridors);

    // name tags: the shallowest calls first, since those are the ones you navigate by
    const labelled = [...calls].sort((a, b) => (a.vdepth ?? a.depth) - (b.vdepth ?? b.depth) || a.i - b.i).slice(0, MAX_LABELS);
    this.labels = [];
    for (const c of labelled) {
      const args = c === model.root || c.group ? '' : `(${c.args.map((a) => show(a, 14)).join(', ')})`;
      // closed rooms say how much is inside; double-click (or grab twice) opens them
      const inside = c.hidden && !c.group ? `  +${c.hidden.toLocaleString()}` : c.group && c.hidden ? '  ▸' : '';
      const text = c === model.root ? '▶ program' : `${c.name}${args}`.slice(0, 40) + inside;
      const s = textSprite(text, { size: c === model.root ? 40 : 30, border: inside ? 'rgba(127,216,255,0.55)' : null });
      s.position.set(c.x, c.y + c.h + 1.1, c.z);
      s.userData.call = c;
      s.visible = c === model.root;
      c.label = s;
      this.world.add(s);
      this.labels.push(s);
    }
    this.tag = null;
    this.dirty = true;
    if (keep) {
      this.selected = sel && this.drawn.has(sel) ? sel : null;
      this.hovered = hov && this.drawn.has(hov) ? hov : null;
      if (this.selected) this.updateTag();
      this.setTime(this.t, { quiet: true });
      this.overviewFor();
    } else {
      this.setTime(0, { quiet: true });
      this.frameAll();
    }
  }

  /** Work out the whole-run view without moving the camera there. */
  overviewFor() {
    const pos = this.camera.position.clone(), tgt = this.controls.target.clone();
    this.frameAll();
    this.camera.position.copy(pos);
    this.controls.target.copy(tgt);
  }

  clear() {
    for (const o of [...this.world.children]) {
      this.world.remove(o);
      o.geometry?.dispose();
      o.material?.dispose?.();
      o.userData.dispose?.();
    }
    if (this.tag) { this.scene.remove(this.tag); this.tag.userData.dispose(); this.tag = null; }
    this.particles.live.length = 0;
    this.selected = this.hovered = null;
  }

  /** Move to step t. Particles fly for every call and return passed on the way, when moving forward. */
  setTime(t, { quiet = false } = {}) {
    if (!this.model) return;
    const prev = this.t;
    this.t = t;
    if (!quiet && t > prev && t - prev < 400) {
      const evs = this.model.events;
      let spawned = 0;
      for (let i = prev + 1; i <= t && spawned < 40; i++) {
        const e = evs[i];
        if (!e) continue;
        const c = this.callByC(e.c);
        if (!c || c.i === undefined || !c.curve) continue;
        if (e.k === 'call') { this.spawn(c.curve, false, ARG); spawned++; }
        else if (e.k === 'ret') { this.spawn(c.curve, true, RET); spawned++; }
        else if (e.k === 'err') { for (let j = 0; j < 6; j++) this.spawn(c.curve, true, ERR, j * 0.06); spawned++; }
      }
    }
    this.dirty = true;
  }

  callByC(c) {
    // with a view, a call that isn't drawn is stood for by its group or nearest drawn ancestor
    if (this.model.rep) {
      const r = this.model.rep.get(c);
      return r && this.drawn.has(r) ? r : undefined;
    }
    if (!this.byC) this.byC = new Map();
    if (this.byC.model !== this.model) { this.byC = new Map(this.calls.map((x) => [x.c, x])); this.byC.model = this.model; }
    return this.byC.get(c);
  }

  spawn(curve, back, color, delay = 0) {
    const live = this.particles.live;
    if (live.length >= MAX_PARTICLES) live.shift();
    live.push({ curve, back, color, age: -delay, life: reduce ? 0.01 : 0.7 });
  }

  /** The current state of a call at the current step. */
  state(c) {
    const t = this.t;
    if (c === this.model.root) return t >= this.model.events.length - 1 ? 'done' : 'active';
    if (t < c.from) return 'hidden';
    const failed = (c.errAt !== undefined && c.errAt <= t) || (c.threw && c.to <= t);
    if (failed) return 'error';
    return t < c.to ? 'active' : 'done';
  }

  /** The deepest call running at the current step: the one the camera follows. */
  current() {
    let best = this.model.root;
    for (const c of this.calls) if (c.from <= this.t && this.t < c.to && c.depth >= best.depth) best = c;
    return best;
  }

  refresh(dt) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const col = new THREE.Color(), edge = new THREE.Color();
    const ep = this.edges.geometry.attributes.position, ec = this.edges.geometry.attributes.color;
    const cc = this.corridors.geometry.attributes.color;
    const pulse = 0.65 + 0.35 * Math.sin(performance.now() / 160);
    let moving = false, pulsing = false, resized = false;
    for (const c of this.calls) {
      const st = this.state(c);
      const target = st === 'hidden' ? 0 : 1;
      if (c.scale !== target) {
        c.scale += (target - c.scale) * Math.min(1, dt * (reduce ? 60 : 9));
        if (Math.abs(target - c.scale) < 0.01) c.scale = target;
        else moving = true;
        resized = true;
      }
      const sel = c === this.selected, hov = c === this.hovered;
      // only rooms that changed (or glow in a pulse) need their geometry and colours rewritten
      const key = `${st}|${c.scale}|${sel}|${hov}`;
      const pulses = st === 'error' || sel;
      if (pulses) pulsing = true;
      if (key === c.rkey && !pulses) continue;
      c.rkey = key;
      const lift = sel ? 1.2 : 0;
      const sc = c.scale * (sel ? 1.12 : 1);
      p.set(c.x, c.y + lift, c.z);
      s.set(Math.max(1e-4, c.w * sc), Math.max(1e-4, c.h * sc), Math.max(1e-4, c.w * sc));
      m.compose(p, q, s);
      this.rooms.setMatrixAt(c.i, m);

      if (st === 'error') { col.copy(ERR).multiplyScalar(0.55 + 0.45 * pulse); edge.copy(ERR).multiplyScalar(1.6 * pulse + 0.4); }
      else if (st === 'active') { col.copy(c.base).multiplyScalar(0.9); edge.copy(c.base).lerp(new THREE.Color('#ffffff'), 0.35).multiplyScalar(1.7); }
      else if (st === 'done') { col.copy(c.base).multiplyScalar(0.28); edge.copy(c.base).multiplyScalar(0.55); }
      else { col.setRGB(0, 0, 0); edge.setRGB(0, 0, 0); }
      if (sel) edge.setRGB(1.6, 1.6, 1.6).multiplyScalar(0.7 + 0.3 * pulse);
      else if (hov && st !== 'hidden') edge.multiplyScalar(1.5);
      this.rooms.setColorAt(c.i, col);

      const base = c.i * 24;
      for (let j = 0; j < 24; j++) {
        const [x, y, z] = CORNERS[EDGES[j]];
        ep.setXYZ(base + j, c.x + x * s.x, c.y + lift + y * s.y, c.z + z * s.z);
        ec.setXYZ(base + j, edge.r, edge.g, edge.b);
      }

      if (c.seg !== undefined) {
        const lit = st === 'hidden' ? 0 : st === 'active' ? 1 : st === 'error' ? 0.9 : 0.32;
        const cb = st === 'error' ? ERR : c.base;
        // the corridor draws itself in as the room appears
        const reach = c.scale * (SEG - 1) * 2;
        for (let j = 0; j < (SEG - 1) * 2; j++) {
          const on = j < reach ? lit : 0;
          cc.setXYZ(c.seg + j, cb.r * on * 0.8, cb.g * on * 0.8, cb.b * on * 0.8);
        }
      }
      if (c.label) {
        c.label.visible = st !== 'hidden' && c.scale > 0.5;
        c.label.position.y = c.y + lift + c.h * sc + 1.1;
        c.label.material.opacity = st === 'done' ? 0.55 : 1;
      }
    }
    this.rooms.instanceMatrix.needsUpdate = true;
    this.rooms.instanceColor.needsUpdate = true;
    if (resized || this.selected !== this.lastSel) this.rooms.computeBoundingSphere();
    this.lastSel = this.selected;
    ep.needsUpdate = ec.needsUpdate = cc.needsUpdate = true;
    this.dirty = moving || pulsing;
  }

  frame() {
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.model && this.dirty) this.refresh(dt);

    // particles travel along their corridor and fade at the end
    const { live, pos, col, geo } = this.particles;
    const v = new THREE.Vector3();
    for (let i = live.length - 1; i >= 0; i--) {
      live[i].age += dt;
      if (live[i].age > live[i].life) live.splice(i, 1);
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const pt = live[i];
      if (!pt || pt.age < 0) { pos.set([0, -9999, 0], i * 3); continue; }
      const u = Math.min(1, pt.age / pt.life);
      const e = u * u * (3 - 2 * u);
      pt.curve.getPoint(pt.back ? 1 - e : e, v);
      pos.set([v.x, v.y, v.z], i * 3);
      const f = u < 0.85 ? 1.6 : 1.6 * (1 - (u - 0.85) / 0.15);
      col.set([pt.color.r * f, pt.color.g * f, pt.color.b * f], i * 3);
    }
    geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;

    // the camera glides after the call that's running now
    if (this.model && this.follow) {
      const c = this.current();
      // between calls (at the start and the end) pull back to see the whole run
      const overview = c === this.model.root;
      const goal = overview ? this.overview.target : new THREE.Vector3(c.x, c.y + (c.h ?? 1) * 0.5, c.z);
      this.controls.target.lerp(goal, Math.min(1, dt * 3));
      const off = this.camera.position.clone().sub(this.controls.target);
      const want = overview ? this.overview.dist : THREE.MathUtils.clamp(off.length(), 16, 34);
      off.setLength(off.length() + (want - off.length()) * Math.min(1, dt * 2));
      this.camera.position.copy(this.controls.target).add(off);
    }
    if (this.tag && this.selected) this.tag.position.set(this.selected.x, this.selected.y + 1.2 + this.selected.h * 1.12 + 2.6, this.selected.z);
    this.controls.update();
    this.composer.render();
  }

  /** Normalised screen point (0..1) → the call whose room is there, if any. */
  pick(nx, ny) {
    if (!this.rooms) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1)), this.camera);
    const hits = this.raycaster.intersectObject(this.rooms);
    for (const h of hits) {
      const c = this.calls[h.instanceId];
      if (c && this.state(c) !== 'hidden') return c;
    }
    return null;
  }

  hover(c) {
    if (c !== this.hovered) { this.hovered = c; this.dirty = true; }
  }

  /** Grab a room: it lifts out of the world and shows its value above it. */
  select(c) {
    this.selected = c;
    if (this.tag) { this.scene.remove(this.tag); this.tag.userData.dispose(); this.tag = null; }
    this.dirty = true;
    if (!c || c === this.model.root) return;
    this.updateTag();
  }

  updateTag() {
    const c = this.selected;
    if (!c || c === this.model.root) return;
    if (this.tag) { this.scene.remove(this.tag); this.tag.userData.dispose(); this.tag = null; }
    const st = this.state(c);
    const text = c.group ? `×${c.count.toLocaleString()} · ${c.ms < 1 ? c.ms.toFixed(2) : c.ms.toFixed(1)} ms${c.errors ? ` · ${c.errors} threw` : ''}` : st === 'error' ? `✗ ${show(c.error, 34)}` : c.hasRet && c.retAt <= this.t ? `→ ${show(c.ret, 34)}` : st === 'active' ? '… running' : '→ undefined';
    const bad = st === 'error' || c.errors;
    this.tag = textSprite(text, { color: bad ? '#ff8aa0' : c.group ? '#7fd8ff' : '#3cffb4', size: 38, border: bad ? '#ff2e5b' : c.group ? '#7fd8ff' : '#3cffb4' });
    this.scene.add(this.tag);
  }

  /** Point the camera at a call (or the whole run), and stop following. */
  flyTo(c) {
    this.follow = false;
    const goal = new THREE.Vector3(c.x, c.y + c.h * 0.5, c.z);
    const off = this.camera.position.clone().sub(this.controls.target).setLength(18);
    const from = this.controls.target.clone(), camFrom = this.camera.position.clone();
    const camTo = goal.clone().add(off);
    const t0 = performance.now(), dur = reduce ? 1 : 650;
    const step = () => {
      const u = Math.min(1, (performance.now() - t0) / dur);
      const e = 1 - Math.pow(1 - u, 3);
      this.controls.target.lerpVectors(from, goal, e);
      this.camera.position.lerpVectors(camFrom, camTo, e);
      if (u < 1) requestAnimationFrame(step);
    };
    step();
  }

  /** Pull back to see every room. */
  frameAll() {
    const xs = this.calls.map((c) => c.x), zs = this.calls.map((c) => c.z);
    const w = Math.max(10, Math.max(...xs) - Math.min(...xs)), d = Math.max(10, -Math.min(...zs));
    const centre = new THREE.Vector3(0, 2, Math.min(...zs) / 2);
    this.controls.target.copy(centre);
    const dist = Math.min(500, Math.max(w, d) * 0.9 + 18);
    this.overview = { target: centre.clone(), dist: dist * 1.12 };
    this.camera.position.copy(centre).add(new THREE.Vector3(dist * 0.45, dist * 0.55, dist * 0.8));
  }
}
