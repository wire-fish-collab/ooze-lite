// 2D 粘性流体の物理計算（描画・ブラウザに依存しない）
//
// 方式: Clavet ら (2005) の「二重密度緩和」＋粘性インパルス。
//   - 圧力は反復ソルバを使わず、近傍ペアへの変位 1 パスで解く
//   - 粘性はペアごとの速度差を減らすインパルス。値を大きくしても発散しにくい
//   - 表面張力（凝集）は密度が基準より低い所の負圧から自然に出る
// 近傍探索は一様グリッドの計数ソート。粒子同士の総当たりはしない。
//
// 座標はチューブ固定のローカル系（中心が原点、y は下向き、単位はチューブ単位）。
// チューブの回転は、重力の向きと慣性力（オイラー力・コリオリ力・遠心力）で表す。

export const TUBE = { w: 20, h: 52 };          // 内寸
export const LIQUID_AREA = 215;                 // 液体の面積（チューブ単位²）。解像度を変えても一定
export const HOLE_X = 4.5, HOLE_HALF = 0.85;     // 仕切りの穴（左右対称に2つ）
const PART_HALF = 0.75;                          // 仕切りの厚みの半分

// 障害物（向き付きの箱）。点対称 (x,y)->(-x,-y) にしてあるので、ひっくり返しても同じ形になる
export function buildObstacles() {
  const W = TUBE.w / 2 + 0.6;
  const a = HOLE_X - HOLE_HALF, b = HOLE_X + HOLE_HALF;
  const box = (cx, cy, hx, hy, ang = 0) => ({ cx, cy, hx, hy, c: Math.cos(ang), s: Math.sin(ang) });
  return [
    box(0, 0, a, PART_HALF),
    box(-(b + W) / 2, 0, (W - b) / 2, PART_HALF),
    box((b + W) / 2, 0, (W - b) / 2, PART_HALF),
    box(3.6, 9.5, 3.4, 0.38, 0.32),
    box(-3.6, -9.5, 3.4, 0.38, 0.32),
    box(-4.2, 18, 3.2, 0.38, -0.3),
    box(4.2, -18, 3.2, 0.38, -0.3),
  ];
}

// 物理解像度の段階。H は粒子の影響半径（大きいほど粒子が少なく軽い）
export const SIM_TIERS = [1.6, 1.35, 1.15, 1.0, 0.88];

export class OozeSim {
  constructor(H = 1.08) {
    this.obstacles = buildObstacles();
    // 調整できる値
    this.gravity = 22;       // チューブ単位/秒²
    this.viscosity = 1.0;    // 粘りの倍率（UI のつまみ）
    this.sigma = 22;          // 線形粘性
    this.beta = 1.5;         // 二次粘性
    this.stiffness = 400;    // 圧力の硬さ（H=1 のときの値、H に比例させる）
    this.nearStiffness = 150;
    this.cohesion = 0.4;     // 負圧（引き合い）の強さ
    this.wallFriction = 0.25;
    this.wallStick = 0.0;
    this.throttle = 12;     // 穴の中の追加の抵抗（空気の入れ替わりが流量を絞る効果の代わり）
    this.iterations = 2;
    this.pairCount = 0;
    this.lastStepMs = 0;
    this.n = 0;
    this.setResolution(H, null);
  }

  get spacing() { return 0.4 * this.H; }

  // 解像度の変更。既存の粒子があれば間引き／複製して液の形を保つ
  setResolution(H, keep = this) {
    const old = keep && keep.n ? { n: keep.n, x: keep.x, y: keep.y, vx: keep.vx, vy: keep.vy, col: keep.col } : null;
    this.H = H;
    const s = this.spacing;
    const N = Math.round(LIQUID_AREA / (s * s * Math.sqrt(3) / 2));
    this.alloc(N);
    this.computeRestDensity();
    this.setupGrid();
    if (!old) { this.reset(); return; }
    const rnd = mulberry(1234 + N);
    const order = new Int32Array(old.n); for (let i = 0; i < old.n; i++) order[i] = i;
    for (let i = old.n - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; const t = order[i]; order[i] = order[j]; order[j] = t; }
    for (let i = 0; i < N; i++) {
      const k = order[i % old.n];
      const dup = i >= old.n;
      const jx = dup ? (rnd() - 0.5) * s * 0.6 : 0, jy = dup ? (rnd() - 0.5) * s * 0.6 : 0;
      this.x[i] = old.x[k] + jx; this.y[i] = old.y[k] + jy;
      this.vx[i] = old.vx[k]; this.vy[i] = old.vy[k]; this.col[i] = old.col[k];
      this.collide(i);
    }
    this.px.set(this.x); this.py.set(this.y);
    this.pairCount = 0;
  }

  alloc(N) {
    this.n = N;
    for (const k of ['x', 'y', 'px', 'py', 'vx', 'vy', 'rho', 'rhoN', 'nx', 'ny', 'col'])
      this[k] = new Float32Array(N);
    this.hit = new Uint8Array(N);
    this.cellOf = new Int32Array(N);
    this.sorted = new Int32Array(N);
    this.cap = Math.max(this.cap || 0, N * 20);
    this.pi = new Int32Array(this.cap); this.pj = new Int32Array(this.cap);
  }

  // 初期配置（六方格子）の内部粒子の密度を基準密度にする。ずれると圧力が立たない
  computeRestDensity() {
    const s = this.spacing, H = this.H, r = Math.ceil(H / s) + 1;
    let rho = 0;
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      if (!i && !j) continue;
      const x = (i + (j & 1) * 0.5) * s, y = j * s * Math.sqrt(3) / 2;
      const q = Math.hypot(x, y) / H;
      if (q < 1) rho += (1 - q) * (1 - q);
    }
    this.rho0 = rho;
  }

  setupGrid() {
    const H = this.H;
    this.gx0 = -TUBE.w / 2 - H; this.gy0 = -TUBE.h / 2 - H;
    this.cols = Math.ceil((TUBE.w + 2 * H) / H) + 1;
    this.rows = Math.ceil((TUBE.h + 2 * H) / H) + 1;
    this.cellStart = new Int32Array(this.cols * this.rows + 1);
  }

  // 下の部屋の底から液を積む。two=true なら左右で2色に分ける
  reset() {
    const s = this.spacing, m = s * 0.5, dy = s * Math.sqrt(3) / 2;
    let i = 0, row = 0;
    for (let y = TUBE.h / 2 - m; i < this.n && y > -TUBE.h / 2; y -= dy, row++) {
      for (let x = -TUBE.w / 2 + m + (row & 1) * s * 0.5; x < TUBE.w / 2 - m && i < this.n; x += s) {
        if (this.obstacleDist(x, y) < m) continue;
        this.x[i] = x; this.y[i] = y; i++;
      }
    }
    for (let k = 0; k < this.n; k++) {
      this.vx[k] = this.vy[k] = 0;
      this.col[k] = this.x[k] < 0 ? 0 : 1;
    }
    this.px.set(this.x); this.py.set(this.y);
    this.pairCount = 0;
  }

  obstacleDist(x, y) {
    let best = 1e9;
    for (const o of this.obstacles) {
      const dx = x - o.cx, dy = y - o.cy;
      const qx = Math.abs(o.c * dx + o.s * dy) - o.hx, qy = Math.abs(-o.s * dx + o.c * dy) - o.hy;
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
      if (d < best) best = d;
    }
    return best;
  }

  // gx,gy: ローカル系の重力方向（長さ1が標準）。omega/omegaDot: チューブの角速度と角加速度
  step(dt, gx, gy, omega = 0, omegaDot = 0) {
    const t0 = performance.now();
    const N = this.n, G = this.gravity, vmax = 0.45 * this.H / dt;
    const w2 = omega * omega;
    const thr = Math.exp(-this.throttle * this.viscosity * dt);
    for (let i = 0; i < N; i++) {
      const x = this.x[i], y = this.y[i];
      let vx = this.vx[i], vy = this.vy[i];
      // a = g - 2ω J v - ω̇ J r + ω² r   （J は +90° 回転）
      const ax = gx * G + 2 * omega * vy + omegaDot * y + w2 * x;
      const ay = gy * G - 2 * omega * vx - omegaDot * x + w2 * y;
      vx += ax * dt; vy += ay * dt;
      if (Math.abs(y) < 2.2 && Math.abs(Math.abs(x) - HOLE_X) < HOLE_HALF + 0.6) { vx *= thr; vy *= thr; }
      const sp = vx * vx + vy * vy;
      if (sp > vmax * vmax) { const k = vmax / Math.sqrt(sp); vx *= k; vy *= k; }
      this.vx[i] = vx; this.vy[i] = vy;
    }
    this.applyViscosity(dt);
    for (let i = 0; i < N; i++) {
      this.px[i] = this.x[i]; this.py[i] = this.y[i];
      this.x[i] += this.vx[i] * dt; this.y[i] += this.vy[i] * dt;
    }
    this.buildPairs();
    for (let it = 0; it < this.iterations; it++) this.relax(dt);
    const inv = 1 / dt;
    for (let i = 0; i < N; i++) {
      this.collide(i);
      let vx = (this.x[i] - this.px[i]) * inv, vy = (this.y[i] - this.py[i]) * inv;
      if (this.hit[i]) {
        const nx = this.nx[i], ny = this.ny[i];
        const vn = vx * nx + vy * ny;
        let tx = vx - vn * nx, ty = vy - vn * ny;
        const f = 1 - this.wallFriction;
        tx *= f; ty *= f;
        const n = vn > 0 ? vn : 0;
        vx = tx + n * nx; vy = ty + n * ny;
      }
      this.vx[i] = vx; this.vy[i] = vy;
    }
    this.lastStepMs = performance.now() - t0;
  }

  buildPairs() {
    const N = this.n, H = this.H, invH = 1 / H, cols = this.cols, rows = this.rows;
    const start = this.cellStart, cellOf = this.cellOf, sorted = this.sorted;
    start.fill(0);
    for (let i = 0; i < N; i++) {
      let cx = ((this.x[i] - this.gx0) * invH) | 0, cy = ((this.y[i] - this.gy0) * invH) | 0;
      cx = cx < 0 ? 0 : cx >= cols ? cols - 1 : cx;
      cy = cy < 0 ? 0 : cy >= rows ? rows - 1 : cy;
      const c = cx + cy * cols;
      cellOf[i] = c; start[c + 1]++;
    }
    for (let c = 0; c < cols * rows; c++) start[c + 1] += start[c];
    const fill = this._fill && this._fill.length === start.length ? this._fill : (this._fill = new Int32Array(start.length));
    fill.set(start);
    for (let i = 0; i < N; i++) sorted[fill[cellOf[i]]++] = i;

    const H2 = H * H, X = this.x, Y = this.y;
    let pc = 0;
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      const c = cx + cy * cols, a0 = start[c], a1 = start[c + 1];
      if (a0 === a1) continue;
      for (let a = a0; a < a1; a++) {
        const i = sorted[a], xi = X[i], yi = Y[i];
        // 自分のセル（後ろの粒子だけ）＋前方4セル。各ペアを1回だけ数える
        for (let k = 0; k < 5; k++) {
          let nc, b0;
          if (k === 0) { nc = c; b0 = a + 1; }
          else {
            const ox = k === 1 ? 1 : k === 2 ? -1 : k === 3 ? 0 : 1;
            const oy = k === 1 ? 0 : 1;
            const ncx = cx + ox, ncy = cy + oy;
            if (ncx < 0 || ncx >= cols || ncy >= rows) continue;
            nc = ncx + ncy * cols; b0 = start[nc];
          }
          const b1 = start[nc + 1];
          for (let b = b0; b < b1; b++) {
            const j = sorted[b], dx = X[j] - xi, dy = Y[j] - yi;
            if (dx * dx + dy * dy < H2) {
              if (pc >= this.cap) this.growPairs();
              this.pi[pc] = i; this.pj[pc] = j; pc++;
            }
          }
        }
      }
    }
    this.pairCount = pc;
  }

  growPairs() {
    this.cap *= 2;
    const pi = new Int32Array(this.cap), pj = new Int32Array(this.cap);
    pi.set(this.pi); pj.set(this.pj); this.pi = pi; this.pj = pj;
  }

  applyViscosity(dt) {
    const H = this.H, X = this.x, Y = this.y, VX = this.vx, VY = this.vy, P = this.pi, Q = this.pj;
    const sig = this.sigma * this.viscosity, bet = this.beta * this.viscosity;
    for (let p = 0; p < this.pairCount; p++) {
      const i = P[p], j = Q[p];
      const dx = X[j] - X[i], dy = Y[j] - Y[i], d = Math.sqrt(dx * dx + dy * dy);
      if (d >= H || d < 1e-6) continue;
      const q = d / H, rx = dx / d, ry = dy / d;
      const u = (VX[i] - VX[j]) * rx + (VY[i] - VY[j]) * ry;
      // 近づく向きだけでなく離れる向きにも効かせる（糸が伸びる粘り）
      const au = Math.abs(u);
      let I = dt * (1 - q) * (sig * au + bet * au * au);
      if (I > au * 0.5) I = au * 0.5;
      const s = u > 0 ? I : -I, ix = s * rx * 0.5, iy = s * ry * 0.5;
      VX[i] -= ix; VY[i] -= iy; VX[j] += ix; VY[j] += iy;
    }
  }

  relax(dt) {
    const N = this.n, H = this.H, X = this.x, Y = this.y, R = this.rho, RN = this.rhoN, P = this.pi, Q = this.pj;
    R.fill(0); RN.fill(0);
    for (let p = 0; p < this.pairCount; p++) {
      const i = P[p], j = Q[p];
      const dx = X[j] - X[i], dy = Y[j] - Y[i], d2 = dx * dx + dy * dy;
      if (d2 >= H * H) continue;
      const a = 1 - Math.sqrt(d2) / H, a2 = a * a, a3 = a2 * a;
      R[i] += a2; R[j] += a2; RN[i] += a3; RN[j] += a3;
    }
    const k = this.stiffness * H, kn = this.nearStiffness * H, r0 = this.rho0, coh = this.cohesion;
    for (let i = 0; i < N; i++) {
      const d = R[i] - r0;
      R[i] = k * (d > 0 ? d : d * coh);
      RN[i] = kn * RN[i];
    }
    const dt2 = dt * dt * 0.5;
    for (let p = 0; p < this.pairCount; p++) {
      const i = P[p], j = Q[p];
      const dx = X[j] - X[i], dy = Y[j] - Y[i], d2 = dx * dx + dy * dy;
      if (d2 >= H * H || d2 < 1e-12) continue;
      const d = Math.sqrt(d2), a = 1 - d / H;
      const D = dt2 * ((R[i] + R[j]) * 0.5 * a + (RN[i] + RN[j]) * 0.5 * a * a) / d;
      const mx = dx * D * 0.5, my = dy * D * 0.5;
      X[i] -= mx; Y[i] -= my; X[j] += mx; Y[j] += my;
    }
  }

  collide(i) {
    const m = this.spacing * 0.5;
    let x = this.x[i], y = this.y[i], hit = 0, nx = 0, ny = 0;
    const hw = TUBE.w / 2 - m, hh = TUBE.h / 2 - m;
    if (x < -hw) { x = -hw; hit = 1; nx = 1; ny = 0; } else if (x > hw) { x = hw; hit = 1; nx = -1; ny = 0; }
    if (y < -hh) { y = -hh; hit = 1; nx = 0; ny = 1; } else if (y > hh) { y = hh; hit = 1; nx = 0; ny = -1; }
    for (const o of this.obstacles) {
      const dx = x - o.cx, dy = y - o.cy;
      const lx = o.c * dx + o.s * dy, ly = -o.s * dx + o.c * dy;
      const px = o.hx + m - Math.abs(lx), py = o.hy + m - Math.abs(ly);
      if (px <= 0 || py <= 0) continue;
      let qx = lx, qy = ly, ex = 0, ey = 0;
      if (px < py) { qx = lx < 0 ? -(o.hx + m) : o.hx + m; ex = lx < 0 ? -1 : 1; }
      else { qy = ly < 0 ? -(o.hy + m) : o.hy + m; ey = ly < 0 ? -1 : 1; }
      x = o.cx + o.c * qx - o.s * qy; y = o.cy + o.s * qx + o.c * qy;
      nx = o.c * ex - o.s * ey; ny = o.s * ex + o.c * ey; hit = 1;
    }
    this.x[i] = x; this.y[i] = y; this.hit[i] = hit; this.nx[i] = nx; this.ny[i] = ny;
  }
}

function mulberry(a) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
