// 物理だけを画面なしで回して、安定性・流量・密度のむら・処理時間を測る
// node tests/bench.mjs [H] [秒] [key=value ...]
import { OozeSim, TUBE } from '../physics.js';
const H = +(process.argv[2] || 1.35), secs = +(process.argv[3] || 40), dt = 1 / 120;
const sim = new OozeSim(H);
for (const kv of process.argv.slice(4)) { const [k, v] = kv.split('='); sim[k] = +v; }
for (let i = 0; i < 360; i++) sim.step(dt, 0, 1);
console.log(`H=${H} N=${sim.n} rho0=${sim.rho0.toFixed(2)}`);
function density() {
  // 近傍密度を数え直して基準との比を出す
  const r = new Float32Array(sim.n);
  for (let p = 0; p < sim.pairCount; p++) {
    const i = sim.pi[p], j = sim.pj[p], d = Math.hypot(sim.x[j] - sim.x[i], sim.y[j] - sim.y[i]) / sim.H;
    if (d < 1) { r[i] += (1 - d) ** 2; r[j] += (1 - d) ** 2; }
  }
  const s = [...r].map(v => v / sim.rho0).sort((a, b) => a - b);
  return `密度比 中央${s[s.length >> 1].toFixed(2)} 10%=${s[(s.length * 0.1) | 0].toFixed(2)} 90%=${s[(s.length * 0.9) | 0].toFixed(2)}`;
}
console.log('静止時', density());
let ms = 0, steps = 0, bad = 0;
for (let t = 0; t <= secs * 120; t++) {
  sim.step(dt, 0, -1); ms += sim.lastStepMs; steps++;
  if (t % 600 === 0) {
    let moved = 0, out = 0;
    for (let i = 0; i < sim.n; i++) {
      if (!Number.isFinite(sim.x[i])) bad++;
      if (sim.y[i] < 0) moved++;
      if (Math.abs(sim.x[i]) > TUBE.w / 2 || Math.abs(sim.y[i]) > TUBE.h / 2) out++;
    }
    console.log(`t=${String(t / 120).padStart(3)}s 移った割合=${(moved / sim.n * 100).toFixed(0).padStart(3)}%  ペア/粒子=${(sim.pairCount / sim.n).toFixed(1)} ms/step=${(ms / steps).toFixed(3)} 外=${out} NaN=${bad} ${density()}`);
    ms = 0; steps = 0;
  }
}
