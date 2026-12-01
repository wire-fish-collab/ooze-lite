// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { OozeSim, SIM_TIERS, TUBE } from '../physics.js';
import { AutoQuality } from '../quality.js';

const DT = 1 / 120;

test('ひっくり返すと液が穴を通って移り、容器の外に出ず、数値が壊れない', () => {
  const sim = new OozeSim(SIM_TIERS[1]);
  for (let i = 0; i < 240; i++) sim.step(DT, 0, 1);
  for (let i = 0; i < 120 * 30; i++) sim.step(DT, 0, -1);
  let moved = 0;
  for (let i = 0; i < sim.n; i++) {
    assert.ok(Number.isFinite(sim.x[i]) && Number.isFinite(sim.y[i]));
    assert.ok(Math.abs(sim.x[i]) <= TUBE.w / 2 && Math.abs(sim.y[i]) <= TUBE.h / 2);
    if (sim.y[i] < 0) moved++;
  }
  assert.ok(moved / sim.n > 0.6, `移った割合 ${moved / sim.n}`);
});

test('回転しながらでも安定（慣性力込み）', () => {
  const sim = new OozeSim(SIM_TIERS[0]);
  let th = 0, w = 0;
  for (let i = 0; i < 120 * 10; i++) {
    const a = 26 * (Math.PI * Math.floor(i / 300) - th) - 9 * w; w += a * DT; th += w * DT;
    sim.step(DT, Math.sin(th), Math.cos(th), w, a);
  }
  for (let i = 0; i < sim.n; i++) assert.ok(Number.isFinite(sim.vx[i]));
});

test('解像度を変えても液の量（面積）はほぼ同じで、粒子は容器内', () => {
  const sim = new OozeSim(SIM_TIERS[1]);
  for (let i = 0; i < 120; i++) sim.step(DT, 0, 1);
  for (const H of SIM_TIERS) {
    sim.setResolution(H);
    const area = sim.n * sim.spacing ** 2 * Math.sqrt(3) / 2;
    assert.ok(Math.abs(area - 215) < 3, `面積 ${area}`);
    for (let i = 0; i < 60; i++) sim.step(DT, 0, 1);
    for (let i = 0; i < sim.n; i++) assert.ok(Math.abs(sim.y[i]) <= TUBE.h / 2);
  }
});

test('遅いと下げ、速い状態が続くと上げる。画面が隠れた区間は無視する', () => {
  const q = new AutoQuality(2, 2, SIM_TIERS.length - 1);
  let t = 0;
  const run = (fps, secs, phys = 1, gap = 0) => {
    for (let i = 0; i < fps * secs; i++) { t += 1000 / fps + (i === 5 ? gap : 0); q.frame(t, phys); }
  };
  run(60, 3); // 準備
  run(2, 5, 1, 0);           // 隠れて間引かれた → 変えない
  assert.equal(q.render, 2); assert.equal(q.sim, 2);
  run(40, 3, 1);             // 描画が重い → 描画を下げる
  assert.equal(q.render, 1); assert.equal(q.sim, 2);
  run(40, 3, 12);            // 物理が重い → 物理を下げる
  assert.ok(q.sim < 2); assert.equal(q.render, 1);
  run(60, 20, 0.5);          // 余裕 → 上げる
  assert.ok(q.render >= 2);
});
