// FPS を測って負荷を自動で上げ下げする
//  - 描画の段階: 画面の解像度倍率（DPR の上限）と、濃さの場の解像度
//  - 物理の段階: 粒子の影響半径 H（= 粒子数）
// 遅いとき: 物理の時間が1フレームの予算の4割を超えていれば物理を、そうでなければ描画を下げる
// 速いとき: しばらく安定していたら1段ずつ上げ、上げた直後に落ちたらその段を一時的に上限にする

export const RENDER_LEVELS = [
  { dpr: 1, field: 0.32, label: '最低' },
  { dpr: 1.25, field: 0.4, label: '低' },
  { dpr: 1.5, field: 0.48, label: '中' },
  { dpr: 2, field: 0.55, label: '高' },
  { dpr: 3, field: 0.7, label: '最高' },
];

export class AutoQuality {
  constructor(render, sim, maxSim) {
    this.render = render; this.sim = sim; this.maxSim = maxSim;
    this.enabled = true;
    this.renderCeil = RENDER_LEVELS.length - 1; this.simCeil = maxSim;
    this.ceilUntil = 0;
    this.reset(performance.now());
    this.fps = 0; this.physMs = 0; this.target = 60;
    this.lastChange = { kind: null, at: -1e9, dir: 0 };
    this.onChange = () => {};
  }

  reset(now) { this.t0 = now; this.frames = 0; this.phys = 0; this.good = 0; this.bad = 0; }

  // 毎フレーム呼ぶ。physMs はこのフレームの物理計算時間
  frame(now, physMs) {
    if (this.prev !== undefined) this.maxGap = Math.max(this.maxGap || 0, now - this.prev);
    this.prev = now;
    this.frames++; this.phys += physMs;
    const el = now - this.t0;
    if (el < 1000) return;
    this.fps = this.frames * 1000 / el;
    this.physMs = this.phys / this.frames;
    const stalled = this.maxGap > 250;   // 画面が隠れて間引かれた・一時的に止まった区間は判断に使わない
    this.t0 = now; this.frames = 0; this.phys = 0; this.maxGap = 0;
    if (stalled) return;
    // ProMotion などで 60 を大きく超えて出ていれば目標を上げる
    if (this.fps > 80) this.target = Math.max(this.target, 120);
    if (!this.enabled) return;
    if (now > this.ceilUntil) { this.renderCeil = RENDER_LEVELS.length - 1; this.simCeil = this.maxSim; }
    const budget = 1000 / this.target;
    if (this.fps < this.target * 0.85) { this.bad++; this.good = 0; }
    else if (this.fps >= this.target * 0.95) { this.good++; this.bad = 0; }
    else { this.good = 0; this.bad = 0; }

    if (this.bad >= 2) {
      this.bad = 0;
      // 上げた直後に落ちたなら、その段を60秒間の上限にする
      if (this.lastChange.dir > 0 && now - this.lastChange.at < 4000) {
        if (this.lastChange.kind === 'render') this.renderCeil = this.render - 1;
        else this.simCeil = this.sim - 1;
        this.ceilUntil = now + 60000;
      }
      if (this.physMs > budget * 0.4 && this.sim > 0) this.set('sim', this.sim - 1, now, -1);
      else if (this.render > 0) this.set('render', this.render - 1, now, -1);
      else if (this.sim > 0) this.set('sim', this.sim - 1, now, -1);
    } else if (this.good >= 4 && now - this.lastChange.at > 5000) {
      this.good = 0;
      // 描画を「高」まで → 物理 → 描画「最高」の順に上げる
      if (this.render < Math.min(3, this.renderCeil)) this.set('render', this.render + 1, now, 1);
      else if (this.sim < this.simCeil && this.physMs < budget * 0.25) this.set('sim', this.sim + 1, now, 1);
      else if (this.render < this.renderCeil) this.set('render', this.render + 1, now, 1);
    }
  }

  set(kind, v, now, dir) {
    this[kind] = v;
    this.lastChange = { kind, at: now, dir };
    this.onChange(kind, v);
  }
}
