import { OozeSim, SIM_TIERS, TUBE } from './physics.js';
import { Renderer } from './renderer.js';
import { AutoQuality, RENDER_LEVELS } from './quality.js';

const DT = 1 / 120;          // 物理の刻みは固定（変えると液の性質が変わる）
const MAX_STEPS = 4;          // 1フレームで進める上限。追いつけない分はゆっくり再生になる
const OUTER = { w: TUBE.w + 1.4, h: TUBE.h + 4.4 };

const LOOKS = {
  clear: { name: '透明', colA: [0.80, 0.90, 0.96], colB: [0.80, 0.90, 0.96], clear: true },
  blue: { name: '青', colA: [0.16, 0.46, 0.86], colB: [0.16, 0.46, 0.86], clear: false },
  amber: { name: '琥珀', colA: [0.95, 0.60, 0.16], colB: [0.95, 0.60, 0.16], clear: false },
  duo: { name: '2色', colA: [0.94, 0.34, 0.46], colB: [0.18, 0.52, 0.90], clear: false },
};
const LOOK_KEYS = Object.keys(LOOKS);

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const store = load();

let renderer;
try { renderer = new Renderer(canvas); }
catch (e) { $('error').hidden = false; $('error').textContent = '描画を開始できませんでした: ' + e.message; throw e; }

const params = new URLSearchParams(location.search);
const startSim = clampInt(+(params.get('sim') ?? 1), 0, SIM_TIERS.length - 1);
const startRender = clampInt(+(params.get('render') ?? 2), 0, RENDER_LEVELS.length - 1);
const sim = new OozeSim(SIM_TIERS[startSim]);
sim.viscosity = store.visc ?? 1;
for (let i = 0; i < 240; i++) sim.step(DT, 0, 1);     // 最初は下に溜まった状態から

const quality = new AutoQuality(startRender, startSim, SIM_TIERS.length - 1);
quality.enabled = store.auto ?? true;
if (!quality.enabled) { quality.render = store.render ?? startRender; quality.sim = store.sim ?? startSim; applySim(); }
quality.onChange = (kind) => { if (kind === 'sim') applySim(); else resize(); syncUI(); };

const state = {
  look: LOOKS[store.look] ? store.look : 'clear',
  speed: store.speed ?? 1,
  theta: 0, thetaPrev: 0, omega: 0, target: 0, omegaDot: 0,
  g: { x: 0, y: 1 },            // 画面座標の重力（y 下向き）
  sensor: false, paused: false, hud: params.has('hud') || (store.hud ?? false),
};

let pts = new Float32Array(sim.n * 3);
const view = { cx: 0, cy: 0, scale: 1, angle: 0, css: 1, dpr: 1 };

function applySim() {
  const H = SIM_TIERS[quality.sim];
  if (Math.abs(sim.H - H) > 1e-6) sim.setResolution(H);
  if (pts.length < sim.n * 3) pts = new Float32Array(sim.n * 3);
}

// ---------- 画面サイズ ----------
function layout() {
  const w = window.innerWidth, h = window.innerHeight;
  const bar = $('bar').getBoundingClientRect();
  const top = 12, bottom = Math.max(bar.height + 16, 24);
  return { w, h, availW: w - 24, availH: h - top - bottom, cx: w / 2, cy: top + (h - top - bottom) / 2 };
}
function resize() {
  const lv = RENDER_LEVELS[quality.render];
  const dpr = Math.min(window.devicePixelRatio || 1, lv.dpr);
  const L = layout();
  canvas.width = Math.round(L.w * dpr); canvas.height = Math.round(L.h * dpr);
  view.dpr = canvas.width / L.w;
  view.css = Math.min(L.availW / OUTER.w, L.availH / OUTER.h);     // 立てた状態の倍率
  // 場の解像度は「立てたときの画面上の大きさ × 倍率」。物理の粒子数とは独立
  const pxu = view.css * lv.field * Math.min(window.devicePixelRatio || 1, 2) / 1.4;
  renderer.setFieldSize(TUBE.w * pxu, TUBE.h * pxu);
}
window.addEventListener('resize', resize);

function fitScale(angle) {
  const L = layout(), c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const bw = OUTER.w * c + OUTER.h * s, bh = OUTER.w * s + OUTER.h * c;
  return { scale: Math.min(L.availW / bw, L.availH / bh), cx: L.cx, cy: L.cy };
}

// ---------- 物理の1刻み ----------
function physicsStep() {
  // 回転はばねで目標角に追従させる（角速度・角加速度を慣性力に使う）
  const k = 26, c = 2 * Math.sqrt(k) * 0.9;
  const acc = k * (state.target - state.theta) - c * state.omega;
  state.omega += acc * DT;
  state.thetaPrev = state.theta;
  state.theta += state.omega * DT;
  state.omegaDot = acc;
  const cs = Math.cos(state.theta), sn = Math.sin(state.theta);
  const gx = cs * state.g.x + sn * state.g.y, gy = -sn * state.g.x + cs * state.g.y;
  sim.step(DT, gx, gy, state.omega, state.omegaDot);
}

// ---------- ループ ----------
let last = performance.now(), acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (document.hidden) { last = now; return; }
  let dt = Math.min(now - last, 100) / 1000; last = now;
  let phys = 0;
  if (!state.paused) {
    acc += dt * state.speed;
    let steps = 0;
    while (acc >= DT && steps < MAX_STEPS) { physicsStep(); phys += sim.lastStepMs; acc -= DT; steps++; }
    if (acc > DT) acc = DT * 0.999;               // 追いつけない分は捨てる
  }
  drawScene(state.paused ? 1 : acc / DT);
  quality.frame(now, phys);
  if (state.hud && now - (hudAt || 0) > 500) { hudAt = now; drawHud(); }
}
function drawScene(a) {
  const n = sim.n, X = sim.x, Y = sim.y, PX = sim.px, PY = sim.py, C = sim.col;
  const duo = state.look === 'duo';
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    pts[j] = PX[i] + (X[i] - PX[i]) * a;
    pts[j + 1] = PY[i] + (Y[i] - PY[i]) * a;
    pts[j + 2] = duo ? C[i] : 0;
  }
  const ang = state.thetaPrev + (state.theta - state.thetaPrev) * a;
  const f = fitScale(ang);
  view.angle = ang; view.scale = f.scale * view.dpr; view.cx = f.cx * view.dpr; view.cy = f.cy * view.dpr;
  renderer.draw(pts, n, view, { ...LOOKS[state.look], ...LOOK_TUNE }, sim.obstacles, sim.H);
}
const LOOK_TUNE = { kernel: 0.8, thresh: 0.42, full: 3.4 };
let hudAt = 0;

function drawHud() {
  const lv = RENDER_LEVELS[quality.render];
  $('hud').textContent =
    `${quality.fps.toFixed(0)} fps (目標 ${quality.target})\n` +
    `物理 ${quality.physMs.toFixed(2)} ms/フレーム\n` +
    `粒子 ${sim.n}（H=${sim.H}） ペア ${sim.pairCount}\n` +
    `場 ${renderer.fw}×${renderer.fh}  画面 ${canvas.width}×${canvas.height}\n` +
    `描画 ${lv.label} / 物理 ${quality.sim + 1}段 ${quality.enabled ? '自動' : '固定'}\n` +
    `${renderer.webgl2 ? 'WebGL2' : 'WebGL1'} 場=${renderer.gain === 1 ? '半精度' : '8bit'}`;
}

// ---------- 操作 ----------
function flip() { state.target += Math.PI; }
$('flip').addEventListener('click', flip);
$('pause').addEventListener('click', () => { state.paused = !state.paused; syncUI(); });

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  const L = layout();
  drag = { id: e.pointerId, a: Math.atan2(e.clientY - L.cy, e.clientX - L.cx), t: performance.now(), moved: 0 };
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const L = layout();
  const a = Math.atan2(e.clientY - L.cy, e.clientX - L.cx);
  let d = a - drag.a; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
  state.target += d; drag.a = a; drag.moved += Math.abs(d);
});
let lastTap = 0;
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (drag.moved < 0.05 && performance.now() - drag.t < 300) {
    if (performance.now() - lastTap < 350) { flip(); lastTap = 0; } else lastTap = performance.now();
  }
  drag = null;
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Space') { e.preventDefault(); flip(); }
  if (e.code === 'ArrowLeft') state.target -= 0.15;
  if (e.code === 'ArrowRight') state.target += 0.15;
  if (e.key === 'h') { state.hud = !state.hud; syncUI(); }
});
document.addEventListener('gesturestart', (e) => e.preventDefault());

// 傾きセンサー（iOS は利用者の操作の中で許可を求める必要がある）
$('sensor').addEventListener('click', async () => {
  if (state.sensor) { stopSensor(); return; }
  try {
    const D = window.DeviceOrientationEvent;
    if (!D) throw new Error('この端末では使えません');
    if (typeof D.requestPermission === 'function') {
      const r = await D.requestPermission();
      if (r !== 'granted') throw new Error('許可されませんでした');
    }
    window.addEventListener('deviceorientation', onOrient);
    state.sensor = true; state.sensorSeen = false;
    setTimeout(() => { if (state.sensor && !state.sensorSeen) { stopSensor(); toast('傾きの値が届きません（HTTPS で開いているか確認してください）'); } }, 1500);
  } catch (err) { toast('傾きセンサー: ' + err.message); }
  syncUI();
});
function stopSensor() { window.removeEventListener('deviceorientation', onOrient); state.sensor = false; state.g = { x: 0, y: 1 }; syncUI(); }
function onOrient(e) {
  if (e.beta == null || e.gamma == null) return;
  state.sensorSeen = true;
  const b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
  // 端末座標での重力（画面の右が x、下が y）
  let x = Math.cos(b) * Math.sin(g), y = Math.sin(b);
  const ang = ((screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0) * Math.PI / 180;
  const c = Math.cos(ang), s = Math.sin(ang);
  [x, y] = [c * x + s * y, -s * x + c * y];
  // 少しなめらかにする
  state.g.x += (x - state.g.x) * 0.3; state.g.y += (y - state.g.y) * 0.3;
}

// ---------- 設定 ----------
$('settings').addEventListener('click', () => { $('panel').hidden = !$('panel').hidden; });
$('close').addEventListener('click', () => { $('panel').hidden = true; });
const lookBox = $('looks');
for (const k of LOOK_KEYS) {
  const b = document.createElement('button');
  b.textContent = LOOKS[k].name; b.dataset.look = k;
  b.addEventListener('click', () => { state.look = k; save(); syncUI(); });
  lookBox.appendChild(b);
}
$('visc').addEventListener('input', (e) => { sim.viscosity = +e.target.value; save(); syncUI(); });
$('speed').addEventListener('input', (e) => { state.speed = +e.target.value; save(); syncUI(); });
$('auto').addEventListener('change', (e) => { quality.enabled = e.target.checked; save(); syncUI(); });
$('renderSel').addEventListener('change', (e) => { quality.enabled = false; quality.render = +e.target.value; resize(); save(); syncUI(); });
$('simSel').addEventListener('change', (e) => { quality.enabled = false; quality.sim = +e.target.value; applySim(); save(); syncUI(); });
$('hudChk').addEventListener('change', (e) => { state.hud = e.target.checked; save(); syncUI(); });
$('reset').addEventListener('click', () => { sim.reset(); state.target = state.theta = state.thetaPrev = Math.round(state.theta / Math.PI) * Math.PI; state.omega = 0; for (let i = 0; i < 120; i++) physicsStep(); });
RENDER_LEVELS.forEach((l, i) => $('renderSel').add(new Option(l.label, i)));
SIM_TIERS.forEach((H, i) => $('simSel').add(new Option(`${i + 1}段（H=${H}）`, i)));

function syncUI() {
  $('pause').textContent = state.paused ? '再開' : '一時停止';
  $('sensor').classList.toggle('on', state.sensor);
  $('sensor').textContent = state.sensor ? '傾き: オン' : '傾き';
  for (const b of lookBox.children) b.classList.toggle('on', b.dataset.look === state.look);
  $('visc').value = sim.viscosity; $('viscV').textContent = sim.viscosity.toFixed(1);
  $('speed').value = state.speed; $('speedV').textContent = state.speed.toFixed(2);
  $('auto').checked = quality.enabled;
  $('renderSel').value = quality.render; $('simSel').value = quality.sim;
  $('hudChk').checked = state.hud; $('hud').hidden = !state.hud;
}

function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3500); }
function load() { try { return JSON.parse(localStorage.getItem('ooze-lite') || '{}'); } catch { return {}; } }
function save() {
  try { localStorage.setItem('ooze-lite', JSON.stringify({ look: state.look, visc: sim.viscosity, speed: state.speed, auto: quality.enabled, render: quality.render, sim: quality.sim, hud: state.hud })); } catch { }
}
function clampInt(v, a, b) { return Math.max(a, Math.min(b, Number.isFinite(v) ? Math.round(v) : a)); }

canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); });
canvas.addEventListener('webglcontextrestored', () => { renderer.init(); renderer.fw = 0; resize(); });
document.addEventListener('visibilitychange', () => { last = performance.now(); quality.reset(last); });

syncUI();
resize();
requestAnimationFrame(frame);
// 確認用: 画面が隠れていても物理を秒数ぶん進めて描く
window.__ooze = { sim, quality, state, renderer, LOOK_TUNE,
  tick(sec = 1) { for (let i = 0; i < sec / DT; i++) physicsStep(); drawScene(1); drawHud(); } };
