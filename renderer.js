// 描画（WebGL2、無ければ WebGL1）
//  1) 粒子を点スプライトで低解像度の「濃さの場」に加算（メタボール）
//  2) 全画面1パスで、場をしきい値で切って液面にし、場の勾配を擬似法線にして
//     屈折・反射・ハイライトを付ける。背景・チューブ・仕切りも同じパスで描く
// 場はチューブのローカル座標で持つので、チューブが回っても作り直さない。

import { TUBE } from './physics.js';

const MAX_BOX = 8;

const SPLAT_VS = `
attribute vec3 aP;            // x, y（ローカル）, 色
uniform vec2 uHalf;
uniform float uSize;
varying float vC;
void main(){
  vC = aP.z;
  gl_Position = vec4(aP.x / uHalf.x, -aP.y / uHalf.y, 0.0, 1.0);
  gl_PointSize = uSize;
}`;
const SPLAT_FS = `
precision mediump float;
varying float vC;
uniform float uGain;
void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  float w = max(0.0, 1.0 - r2);
  w = w * w * w * uGain;
  gl_FragColor = vec4(w, w * vC, 0.0, 1.0);
}`;

const QUAD_VS = `
attribute vec2 aQ;
void main(){ gl_Position = vec4(aQ, 0.0, 1.0); }`;

const COMP_FS = `
precision highp float;
uniform vec2 uRes;        // 描画バッファの大きさ（px）
uniform vec2 uCenter;     // チューブ中心（px, y下向き）
uniform float uScale;     // px / チューブ単位
uniform vec2 uRot;        // cos, sin
uniform vec2 uHalf;       // チューブ内寸の半分
uniform sampler2D uField;
uniform vec2 uTexel;
uniform float uThresh;    // 液面のしきい値
uniform float uFull;      // 液の内部の典型値
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uClear;     // 1 = 透明な液
uniform vec4 uBox[${MAX_BOX}];
uniform vec2 uBoxR[${MAX_BOX}];
uniform float uNBox;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// 背景（スクリーン座標）。屈折が分かるように柔らかい縞を入れる
vec3 backdrop(vec2 s){
  vec2 u = s / uRes;
  vec3 top = vec3(0.93, 0.91, 0.87), bot = vec3(0.80, 0.78, 0.74);
  vec3 c = mix(top, bot, u.y);
  float k = uScale * 2.2;
  vec2 g = s / k;
  float stripe = smoothstep(0.42, 0.5, abs(fract(g.x + 0.5 * floor(g.y)) - 0.5));
  c -= stripe * 0.05;
  float line = smoothstep(0.035, 0.0, abs(fract(g.y) - 0.5) - 0.465);
  c -= line * 0.06;
  return c;
}

float boxSdf(vec2 l, vec4 b, vec2 r){
  vec2 d = l - b.xy;
  vec2 q = vec2(r.x * d.x + r.y * d.y, -r.y * d.x + r.x * d.y);
  vec2 e = abs(q) - b.zw;
  return length(max(e, 0.0)) + min(max(e.x, e.y), 0.0);
}

float field(vec2 uv){ return texture2D(uField, uv).r; }

vec2 toUV(vec2 l){ return vec2(l.x / uHalf.x * 0.5 + 0.5, 0.5 - l.y / uHalf.y * 0.5); }

// 液の「高さ」。しきい値の少し上から緩やかに盛り上がる
float height(float f){ return 1.0 - exp(-max(f - uThresh * 0.6, 0.0) / (uFull * 0.55)); }

void main(){
  vec2 s = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 d = (s - uCenter) / uScale;
  vec2 l = vec2(uRot.x * d.x + uRot.y * d.y, -uRot.y * d.x + uRot.x * d.y);
  float px = 1.0 / uScale;              // 1px のチューブ単位
  vec3 col = backdrop(s);

  // チューブの外形（角は尖らせる）
  vec2 ew = abs(l) - uHalf;
  float inner = max(ew.x, ew.y);                     // <0 で内側
  float capH = 2.2, wallW = 0.7;
  vec2 eo = abs(l) - (uHalf + vec2(wallW, capH));
  float outer = max(eo.x, eo.y);

  // 影
  float sh = max(abs(l.x) - uHalf.x - wallW, 0.0);
  col *= 1.0 - 0.10 * smoothstep(1.6, 0.0, max(outer, 0.0) ) * step(0.0, outer);

  if (outer < 0.0) {
    // 内側の空気と液
    vec3 inside = col * vec3(0.97, 0.985, 1.0);
    if (inner < 0.0) {
      vec2 uv = toUV(l);
      vec4 F = texture2D(uField, uv);
      float f = F.r;
      float aa = 1.6 * px * uFull * 0.6;
      float a = smoothstep(uThresh - aa, uThresh + aa, f);
      if (a > 0.0) {
        vec2 tx = vec2(uTexel.x, 0.0), ty = vec2(0.0, uTexel.y);
        float hx = height(field(uv + tx)) - height(field(uv - tx));
        float hy = height(field(uv - ty)) - height(field(uv + ty));
        vec2 gLoc = vec2(hx, hy) / (2.0 * uTexel * uHalf * 2.0);   // ローカル単位あたり
        vec2 gs = vec2(uRot.x * gLoc.x - uRot.y * gLoc.y, uRot.y * gLoc.x + uRot.x * gLoc.y);
        vec3 n = normalize(vec3(-gs * 0.9, 1.0));
        float th = clamp(f / uFull, 0.0, 2.0);
        float mixC = F.g / max(f, 1e-4);
        vec3 tint = mix(uColA, uColB, smoothstep(0.35, 0.65, mixC));
        // 屈折（法線方向に背景をずらす）
        vec3 refr = backdrop(s - n.xy * uScale * 1.6) * vec3(0.97, 0.985, 1.0);
        vec3 absorb = mix(vec3(1.0), tint, uClear > 0.5 ? 0.38 + 0.1 * th : 0.55 + 0.35 * min(th, 1.0));
        // 液面のすぐ内側の帯（透明な液でも輪郭が見えるように）
        float band = 1.0 - smoothstep(uThresh, uThresh * 2.6, f);
        absorb *= 1.0 - band * (uClear > 0.5 ? 0.22 : 0.12);
        vec3 body = refr * absorb;
        if (uClear < 0.5) body = mix(body, tint * 0.85, 0.25);
        // 縁の暗い線（屈折で背景が見えなくなる部分）
        float rim = pow(1.0 - n.z, 1.4);
        body = mix(body, (uClear > 0.5 ? vec3(0.42, 0.46, 0.5) : tint * 0.45), clamp(rim * 1.25, 0.0, 0.85));
        // 反射とハイライト（光は左上）
        vec3 L = normalize(vec3(-0.45, -0.75, 0.9));
        vec3 Hh = normalize(L + vec3(0.0, 0.0, 1.0));
        float spec = pow(max(dot(n, Hh), 0.0), 70.0);
        float spec2 = pow(max(dot(n, normalize(vec3(0.5, 0.6, 0.7) + vec3(0,0,1))), 0.0), 18.0);
        float fres = 0.03 + 0.5 * pow(1.0 - n.z, 3.0);
        body += vec3(1.0) * (spec * 0.9 + spec2 * 0.08) + vec3(0.95, 0.97, 1.0) * fres * 0.35;
        inside = mix(inside, body, a);
      }
      // 仕切り・板（アクリル）
      for (int k = 0; k < ${MAX_BOX}; k++) {
        if (float(k) >= uNBox) break;
        float bd = boxSdf(l, uBox[k], uBoxR[k]);
        if (bd < px * 1.5) {
          float fill = smoothstep(px, -px, bd);
          float edge = smoothstep(px * 1.5, 0.0, abs(bd + 0.06)) ;
          inside = mix(inside, inside * vec3(0.9, 0.93, 0.95) + 0.05, fill * 0.8);
          inside = mix(inside, vec3(1.0), edge * 0.55);
          inside = mix(inside, inside * 0.7, smoothstep(px * 1.2, 0.0, abs(bd - 0.0)) * 0.4 * (1.0 - fill));
        }
      }
      // 内壁のつや
      float gx = (l.x / uHalf.x);
      inside += vec3(1.0) * 0.10 * smoothstep(0.12, 0.0, abs(gx + 0.72)) ;
      inside += vec3(1.0) * 0.05 * smoothstep(0.05, 0.0, abs(gx - 0.82));
      col = inside;
    } else {
      // 壁と端のキャップ
      bool cap = abs(l.y) > uHalf.y;
      if (cap) {
        float yy = (abs(l.y) - uHalf.y) / capH;
        vec3 c0 = vec3(0.16, 0.17, 0.19);
        col = c0 + 0.18 * smoothstep(0.85, 0.0, abs(l.x / (uHalf.x + wallW) + 0.55)) + 0.05 * (1.0 - yy);
        col = mix(col, vec3(0.30), smoothstep(px * 1.5, 0.0, abs(inner)) );
      } else {
        col = inside * vec3(0.9, 0.95, 0.97) + 0.04;
        col = mix(col, vec3(1.0), smoothstep(px * 1.5, 0.0, abs(inner)) * 0.6);
      }
    }
    col = mix(col, vec3(0.35, 0.37, 0.4), smoothstep(px * 1.5, 0.0, abs(outer)) * 0.8);
  }
  // ディザでバンディングを消す
  col += (hash(s) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const opts = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'default', preserveDrawingBuffer: false };
    let gl = canvas.getContext('webgl2', opts);
    this.webgl2 = !!gl;
    if (!gl) gl = canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL を使えません');
    this.gl = gl;
    this.init();
  }

  init() {
    const gl = this.gl;
    this.splat = this.program(SPLAT_VS, SPLAT_FS);
    this.comp = this.program(QUAD_VS, COMP_FS);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.pbuf = gl.createBuffer();
    this.pcap = 0;
    // 場のテクスチャ形式。半精度浮動小数が描けるならそれ、だめなら RGBA8（値を縮めて入れる）
    this.fieldType = null; this.gain = 1;
    if (this.webgl2) {
      if (gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'))
        this.fieldType = { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    } else {
      const hf = gl.getExtension('OES_texture_half_float');
      const cb = gl.getExtension('EXT_color_buffer_half_float');
      gl.getExtension('OES_texture_half_float_linear');
      if (hf && cb) this.fieldType = { internal: gl.RGBA, format: gl.RGBA, type: hf.HALF_FLOAT_OES };
    }
    if (!this.testFieldFormat()) { this.fieldType = null; }
    if (!this.fieldType) { this.fieldType = { internal: gl.RGBA, format: gl.RGBA, type: gl.UNSIGNED_BYTE }; this.gain = 0.18; }
    this.fw = this.fh = 0;
    this.loc = {};
    for (const [p, names] of [[this.splat, ['uHalf', 'uSize', 'uGain']], [this.comp, ['uRes', 'uCenter', 'uScale', 'uRot', 'uHalf', 'uField', 'uTexel', 'uThresh', 'uFull', 'uColA', 'uColB', 'uClear', 'uBox', 'uBoxR', 'uNBox']]])
      for (const n of names) this.loc[(p === this.splat ? 's.' : 'c.') + n] = gl.getUniformLocation(p, n);
  }

  testFieldFormat() {
    if (!this.fieldType) return false;
    const gl = this.gl, t = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.fieldType.internal, 4, 4, 0, this.fieldType.format, this.fieldType.type, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
    return ok;
  }

  program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, vs.includes('aP') ? 'aP' : 'aQ');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  // 場の解像度（物理とも画面とも独立）
  setFieldSize(w, h) {
    w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
    if (w === this.fw && h === this.fh) return;
    const gl = this.gl;
    if (this.ftex) { gl.deleteTexture(this.ftex); gl.deleteFramebuffer(this.ffb); }
    this.ftex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.ftex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.fieldType.internal, w, h, 0, this.fieldType.format, this.fieldType.type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.ffb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ffb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.ftex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.fw = w; this.fh = h;
  }

  // pts: Float32Array [x,y,c]*n（ローカル座標）
  draw(pts, n, view, look, obstacles, H) {
    const gl = this.gl, L = this.loc;
    const half = [TUBE.w / 2, TUBE.h / 2];
    // 1) 場
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ffb);
    gl.viewport(0, 0, this.fw, this.fh);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.splat);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pbuf);
    if (pts.length > this.pcap) { gl.bufferData(gl.ARRAY_BUFFER, pts.byteLength, gl.DYNAMIC_DRAW); this.pcap = pts.length; }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pts.subarray(0, n * 3));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    const kr = H * look.kernel;                     // 核の半径（チューブ単位）
    const pxPerUnit = this.fw / TUBE.w;
    gl.uniform2f(L['s.uHalf'], half[0], half[1]);
    gl.uniform1f(L['s.uSize'], 2 * kr * pxPerUnit);
    gl.uniform1f(L['s.uGain'], this.gain);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.disable(gl.BLEND);

    // 2) 合成
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.comp);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.ftex);
    gl.uniform1i(L['c.uField'], 0);
    gl.uniform2f(L['c.uRes'], this.canvas.width, this.canvas.height);
    gl.uniform2f(L['c.uCenter'], view.cx, view.cy);
    gl.uniform1f(L['c.uScale'], view.scale);
    gl.uniform2f(L['c.uRot'], Math.cos(view.angle), Math.sin(view.angle));
    gl.uniform2f(L['c.uHalf'], half[0], half[1]);
    gl.uniform2f(L['c.uTexel'], 1 / this.fw, 1 / this.fh);
    // 1粒子の中心での値を基準にしきい値を決める（孤立したしずくも残す）
    const peak = this.gain;
    gl.uniform1f(L['c.uThresh'], peak * look.thresh);
    gl.uniform1f(L['c.uFull'], peak * look.full);
    gl.uniform3fv(L['c.uColA'], look.colA);
    gl.uniform3fv(L['c.uColB'], look.colB);
    gl.uniform1f(L['c.uClear'], look.clear ? 1 : 0);
    const bx = new Float32Array(MAX_BOX * 4), br = new Float32Array(MAX_BOX * 2);
    obstacles.slice(0, MAX_BOX).forEach((o, i) => { bx.set([o.cx, o.cy, o.hx, o.hy], i * 4); br.set([o.c, o.s], i * 2); });
    gl.uniform4fv(L['c.uBox'], bx);
    gl.uniform2fv(L['c.uBoxR'], br);
    gl.uniform1f(L['c.uNBox'], Math.min(MAX_BOX, obstacles.length));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
