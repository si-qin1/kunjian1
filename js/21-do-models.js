/* 模块 · 溶氧网络内核 */
/* ==== js/do-models.js ==== */
/**
 * 溶解氧预警模型引擎（纯脚本实现，宿主无关 / 双端一致）
 * --------------------------------------------------------------------------
 * 对应 Python 参考实现 python/01~07（ARIMA / LSTM / CNN-LSTM / ARIMA-LSTM /
 * ARIMA-CNN-LSTM / ARIMA-WOA-LSTM / ARIMA-WOA-CNN-LSTM），全域手写前向与反向传播，
 * 不依赖任何深度学习框架。设计上与 Keras 默认初始化保持一致：
 *   · LSTM kernel Glorot 均匀、recurrent 正交、偏置 0 且遗忘门偏置 +1（unit_forget_bias）
 *   · Conv1D 'same' 填充（偶数核左 pad = k//2，右 pad = k-1-k//2，与 Keras 相同）
 *   · Adam(β1=0.9, β2=0.999, ε=1e-7)，MSE 损失，EarlyStopping(restore best weights)
 * 另含 ARIMA（条件最小二乘迭代估计 + AIC 定阶）、WOA 鲸鱼算法、线性自回归（岭回归，MS-LR 候选与混合模型线性旁路共用）。
 * 对外：KM_DO.train() / evaluate() / forecast() / toB64() / fromB64()
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KM_DO = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ================= 基础工具 ================= */
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function normal(r) {
    let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function glorot(nin, nout, r) {
    const lim = Math.sqrt(6 / (nin + nout)), W = new Float64Array(nin * nout);
    for (let i = 0; i < W.length; i++) W[i] = (r() * 2 - 1) * lim;
    return W;
  }
  function orthRows(rows, cols, r) {              // 行正交（Gram-Schmidt），用于 recurrent 权重
    const M = new Float64Array(rows * cols);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) M[i * cols + j] = normal(r);
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < i; j++) {
        let dot = 0;
        for (let k = 0; k < cols; k++) dot += M[i * cols + k] * M[j * cols + k];
        for (let k = 0; k < cols; k++) M[i * cols + k] -= dot * M[j * cols + k];
      }
      let n = 0; for (let k = 0; k < cols; k++) n += M[i * cols + k] ** 2;
      n = Math.sqrt(n) || 1; for (let k = 0; k < cols; k++) M[i * cols + k] /= n;
    }
    return M;
  }
  const sig = x => 1 / (1 + Math.exp(-x));
  const f32 = a => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i]; return o; };

  /* base64 <-> Float32Array */
  function toB64(arr) {
    const u8 = new Uint8Array(f32(arr).buffer);
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return (typeof btoa === 'function') ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
  }
  function fromB64(s) {
    const bin = (typeof atob === 'function') ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Float64Array(new Float32Array(u8.buffer, 0, u8.length >> 2));
  }

  /* ================= 层 ================= */
  function Dense(nin, nout, r) {
    this.n = nin; this.m = nout;
    this.W = glorot(nin, nout, r); this.b = new Float64Array(nout);
    this.gW = new Float64Array(nin * nout); this.gb = new Float64Array(nout);
  }
  Dense.prototype.forward = function (x) {
    this.x = x; const y = new Float64Array(this.m);
    for (let i = 0; i < this.n; i++) { const xi = x[i]; if (!xi) continue; const base = i * this.m;
      for (let j = 0; j < this.m; j++) y[j] += xi * this.W[base + j]; }
    for (let j = 0; j < this.m; j++) y[j] += this.b[j];
    return y;
  };
  Dense.prototype.backward = function (dy) {
    const dx = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) { const xi = this.x[i], base = i * this.m; let s = 0;
      for (let j = 0; j < this.m; j++) { this.gW[base + j] += xi * dy[j]; s += this.W[base + j] * dy[j]; }
      dx[i] = s; }
    for (let j = 0; j < this.m; j++) this.gb[j] += dy[j];
    return dx;
  };
  Dense.prototype.params = function () { return [[this.W, this.gW], [this.b, this.gb]]; };
  Dense.prototype.outShape = function () { return this.m; };

  function Dropout(rate, r) { this.p = rate; this.r = r; }
  Dropout.prototype.forward = function (x, training) {
    this.mask = null;
    if (!training || !this.p) return x;
    const m = new Float64Array(x.length), keep = 1 / (1 - this.p);
    for (let i = 0; i < x.length; i++) m[i] = this.r() < this.p ? 0 : keep;
    this.mask = m; const y = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[i] * m[i];
    return y;
  };
  Dropout.prototype.backward = function (dy) {
    if (!this.mask) return dy;
    const d = new Float64Array(dy.length);
    for (let i = 0; i < dy.length; i++) d[i] = dy[i] * this.mask[i];
    return d;
  };
  Dropout.prototype.params = function () { return []; };

  function LSTM(nin, units, returnSeq, r) {
    this.n = nin; this.u = units; this.rs = returnSeq; this.g = 4 * units;
    this.W = glorot(nin, this.g, r);            // [n][4u] 行主序
    this.U = orthRows(units, this.g, r);       // [u][4u]
    this.b = new Float64Array(this.g);
    for (let j = 0; j < units; j++) this.b[units + j] = 1;   // 遗忘门控制量偏置 +1
    this.gW = new Float64Array(this.W.length); this.gU = new Float64Array(this.U.length); this.gb = new Float64Array(this.g);
  }
  LSTM.prototype.forward = function (xs) {
    const u = this.u, g = this.g, W = this.W, U = this.U, b = this.b, n = this.n, T = xs.length;
    const z = new Float64Array(g); let hp = new Float64Array(u), cp = new Float64Array(u);
    const steps = new Array(T), out = new Array(T);
    for (let t = 0; t < T; t++) {
      const x = xs[t];
      z.set(b);
      for (let i = 0; i < n; i++) { const xi = x[i]; if (!xi) continue; const base = i * g;
        for (let k = 0; k < g; k++) z[k] += xi * W[base + k]; }
      for (let k = 0; k < u; k++) { const hk = hp[k]; if (!hk) continue; const base = k * g;
        for (let q = 0; q < g; q++) z[q] += hk * U[base + q]; }
      const I = new Float64Array(u), F = new Float64Array(u), G = new Float64Array(u), O = new Float64Array(u),
        c = new Float64Array(u), h = new Float64Array(u), tc = new Float64Array(u);
      for (let j = 0; j < u; j++) {
        const iv = sig(z[j]), fv = sig(z[u + j]), gv = Math.tanh(z[2 * u + j]), ov = sig(z[3 * u + j]);
        const cv = fv * cp[j] + iv * gv, th = Math.tanh(cv);
        I[j] = iv; F[j] = fv; G[j] = gv; O[j] = ov; c[j] = cv; tc[j] = th; h[j] = ov * th;
      }
      steps[t] = { x, hp, cp, I, F, G, O, c, tc };
      hp = h; cp = c; out[t] = h;
    }
    this.cache = steps; this.T = T;
    return this.rs ? out : hp;
  };
  LSTM.prototype.backward = function (dh) {
    const u = this.u, g = this.g, W = this.W, U = this.U, steps = this.cache, T = this.T, n = this.n;
    let dhp = new Float64Array(u), dcp = new Float64Array(u); const dx = new Array(T);
    for (let t = T - 1; t >= 0; t--) {
      // 仅最后一步输出时，外部梯度只作用在 t=T-1；序列输出时每步都有外部梯度
      const dht = this.rs ? dh[t] : (t === T - 1 ? dh : null);
      const s = steps[t], dh_ = new Float64Array(u), dz = new Float64Array(g);
      for (let j = 0; j < u; j++) {
        const dhj = (dht ? dht[j] : 0) + dhp[j];
        const do_ = dhj * s.tc[j];
        const dc = dhj * s.O[j] * (1 - s.tc[j] ** 2) + dcp[j];
        const di = dc * s.G[j], dg = dc * s.I[j], df = dc * s.cp[j];
        dz[j] = di * s.I[j] * (1 - s.I[j]);
        dz[u + j] = df * s.F[j] * (1 - s.F[j]);
        dz[2 * u + j] = dg * (1 - s.G[j] ** 2);
        dz[3 * u + j] = do_ * s.O[j] * (1 - s.O[j]);
        dcp[j] = s.F[j] * dc;
      }
      const dxi = new Float64Array(n);
      for (let i = 0; i < n; i++) { const xi = s.x[i], base = i * g; let acc = 0;
        for (let k = 0; k < g; k++) { this.gW[base + k] += xi * dz[k]; acc += W[base + k] * dz[k]; }
        dxi[i] = acc; }
      for (let k = 0; k < u; k++) { const hk = s.hp[k], base = k * g; let acc = 0;
        for (let q = 0; q < g; q++) { this.gU[base + q] += hk * dz[q]; acc += U[base + q] * dz[q]; }
        dh_[k] = acc; }
      for (let k = 0; k < g; k++) this.gb[k] += dz[k];
      dx[t] = dxi; dhp = dh_;
    }
    return dx;
  };
  LSTM.prototype.params = function () { return [[this.W, this.gW], [this.U, this.gU], [this.b, this.gb]]; };

  function Conv1D(inCh, filters, k, r) {
    this.c = inCh; this.f = filters; this.k = k;
    this.W = glorot(k * inCh, filters, r); this.b = new Float64Array(filters);
    this.gW = new Float64Array(this.W.length); this.gb = new Float64Array(filters);
  }
  Conv1D.prototype.forward = function (xs) {
    this.xs = xs;
    const T = xs.length, c = this.c, f = this.f, k = this.k, pad = k >> 1;
    const ys = new Array(T), mask = new Array(T);
    for (let t = 0; t < T; t++) {
      const y = new Float64Array(f); y.set(this.b);
      for (let kk = 0; kk < k; kk++) {
        const idx = t + kk - pad; if (idx < 0 || idx >= T) continue;
        const x = xs[idx];
        for (let ci = 0; ci < c; ci++) { const xv = x[ci]; if (!xv) continue; const base = (kk * c + ci) * f;
          for (let j = 0; j < f; j++) y[j] += xv * this.W[base + j]; }
      }
      const m = new Uint8Array(f);
      for (let j = 0; j < f; j++) { if (y[j] < 0) { y[j] = 0; m[j] = 0; } else m[j] = 1; }
      ys[t] = y; mask[t] = m;
    }
    this.mask = mask; this.T = T;
    return ys;
  };
  Conv1D.prototype.backward = function (dy) {
    const T = this.T, c = this.c, f = this.f, k = this.k, pad = k >> 1, mask = this.mask, xs = this.xs;
    const dx = new Array(T);
    for (let t = 0; t < T; t++) dx[t] = new Float64Array(c);
    for (let t = 0; t < T; t++) {
      const d = new Float64Array(f), m = mask[t];
      for (let j = 0; j < f; j++) { d[j] = m[j] ? dy[t][j] : 0; this.gb[j] += d[j]; }
      for (let kk = 0; kk < k; kk++) {
        const idx = t + kk - pad; if (idx < 0 || idx >= T) continue;
        const x = xs[idx];
        for (let ci = 0; ci < c; ci++) { const base = (kk * c + ci) * f; let acc = 0;
          for (let j = 0; j < f; j++) { this.gW[base + j] += x[ci] * d[j]; acc += this.W[base + j] * d[j]; }
          dx[idx][ci] += acc; }
      }
    }
    return dx;
  };
  Conv1D.prototype.params = function () { return [[this.W, this.gW], [this.b, this.gb]]; };

  /** GRU（更新门 z / 重置门 r）：与 Keras 默认初始化一致——kernel Glorot、recurrent 正交、偏置 0 */
  function GRU(nin, units, returnSeq, r) {
    this.n = nin; this.u = units; this.rs = returnSeq; this.g = 3 * units;
    this.W = glorot(nin, this.g, r);
    this.U = orthRows(units, this.g, r);
    this.b = new Float64Array(this.g);
    this.gW = new Float64Array(this.W.length); this.gU = new Float64Array(this.U.length); this.gb = new Float64Array(this.g);
  }
  GRU.prototype.forward = function (xs) {
    const u = this.u, g = this.g, W = this.W, U = this.U, b = this.b, n = this.n, T = xs.length;
    const z = new Float64Array(g); let hp = new Float64Array(u);
    const steps = new Array(T), out = new Array(T);
    for (let t = 0; t < T; t++) {
      const x = xs[t];
      z.set(b);
      for (let i = 0; i < n; i++) { const xi = x[i]; if (!xi) continue; const base = i * g;
        for (let k = 0; k < g; k++) z[k] += xi * W[base + k]; }
      for (let k = 0; k < u; k++) { const hk = hp[k]; if (!hk) continue; const base = k * g;      // 更新门 / 重置门：h·U
        for (let q = 0; q < 2 * u; q++) z[q] += hk * U[base + q]; }
      const Z = new Float64Array(u), R = new Float64Array(u), H = new Float64Array(u), A = new Float64Array(u), h = new Float64Array(u), ah = new Float64Array(g);
      for (let k = 0; k < u; k++) { const hk = hp[k], base = k * g;          // ah = U·h（隐状态侧加权和，反传复用）
        for (let q = 2 * u; q < g; q++) ah[q] += hk * U[base + q]; }                  // ah = U_h·h（仅候选门须）
      for (let j = 0; j < u; j++) {
        const zj = sig(z[j]), rj = sig(z[u + j]);
        const a = z[2 * u + j] + rj * ah[2 * u + j], hh = Math.tanh(a);
        Z[j] = zj; R[j] = rj; A[j] = a; H[j] = hh; h[j] = (1 - zj) * hp[j] + zj * hh;
      }
      steps[t] = { x, hp, Z, R, A, H, ah };
      hp = h; out[t] = h;
    }
    this.cache = steps; this.T = T;
    return this.rs ? out : hp;
  };
  GRU.prototype.backward = function (dh) {
    const u = this.u, g = this.g, W = this.W, U = this.U, steps = this.cache, T = this.T, n = this.n;
    let dhp = new Float64Array(u); const dx = new Array(T);
    for (let t = T - 1; t >= 0; t--) {
      const dht = this.rs ? dh[t] : (t === T - 1 ? dh : null), s = steps[t];
      const gz = new Float64Array(u), gr = new Float64Array(u), ga = new Float64Array(u), dhPrev = new Float64Array(u);
      for (let j = 0; j < u; j++) {
        const dhj = (dht ? dht[j] : 0) + dhp[j];
        const dhh = dhj * s.Z[j];                              // h = (1−z)⊙h⁻ + z⊙h̃
        const da = dhh * (1 - s.H[j] ** 2);                   // h̃ = tanh(a)
        gz[j] = dhj * (s.H[j] - s.hp[j]) * s.Z[j] * (1 - s.Z[j]);
        gr[j] = da * s.ah[2 * u + j] * s.R[j] * (1 - s.R[j]); // a = z_h + r ⊙ (U_h h⁻)
        ga[j] = da;
        dhPrev[j] += dhj * (1 - s.Z[j]);                       // 恒等通路
      }
      // dz 为各门预激活的径直梯度；dr 为回传到上一时刻隐状态 / recurrent 权重时的梯度（候选门一段要乘以重置门 r）
      const dz = new Float64Array(g), dr = new Float64Array(g);
      for (let j = 0; j < u; j++) { dz[j] = gz[j]; dz[u + j] = gr[j]; dz[2 * u + j] = ga[j]; dr[j] = gz[j]; dr[u + j] = gr[j]; dr[2 * u + j] = ga[j] * s.R[j]; }
      for (let k = 0; k < u; k++) { const hk = s.hp[k], base = k * g; let acc = 0;
        for (let q = 0; q < g; q++) { this.gU[base + q] += hk * dr[q]; acc += U[base + q] * dr[q]; }
        dhPrev[k] += acc; }
      const dxi = new Float64Array(n);
      for (let i = 0; i < n; i++) { const xi = s.x[i], base = i * g; let acc = 0;
        for (let k = 0; k < g; k++) { this.gW[base + k] += xi * dz[k]; acc += W[base + k] * dz[k]; }
        dxi[i] = acc; }
      for (let k = 0; k < g; k++) this.gb[k] += dz[k];
      dx[t] = dxi; dhp = dhPrev;
    }
    return dx;
  };
  GRU.prototype.params = function () { return [[this.W, this.gW], [this.U, this.gU], [this.b, this.gb]]; };

  /** 并行分支：各分支独立处置同一输入序列，逐步拼接其输出通道（用于多尺度卷积） */
  function Para(branches) { this.branches = branches; }
  Para.prototype.forward = function (xs) {
    const outs = this.branches.map(b => b.forward(xs)), T = xs.length;
    this.outs = outs; this.ch = outs.map(o => o[0].length); this.T = T; this.off = [0];
    this.ch.forEach(c => this.off.push(this.off[this.off.length - 1] + c));
    const F = this.off[this.off.length - 1], ys = new Array(T);
    for (let t = 0; t < T; t++) { const y = new Float64Array(F); outs.forEach((o, i) => y.set(o[t], this.off[i])); ys[t] = y; }
    return ys;
  };
  Para.prototype.backward = function (dy) {
    return this.branches.map((b, i) => b.backward(dy.map(d => d.slice(this.off[i], this.off[i + 1]))));
  };
  Para.prototype.params = function () { const out = []; this.branches.forEach(b => b.params().forEach(p => out.push(p))); return out; };

  function MaxPool1D(pool) { this.p = pool || 2; }
  MaxPool1D.prototype.forward = function (xs) {
    const p = this.p, T = Math.floor(xs.length / p), f = xs[0].length, ys = new Array(T);
    this.idx = new Array(T); this.inLen = xs.length; this.f = f;
    for (let t = 0; t < T; t++) {
      const y = new Float64Array(f), ix = new Int32Array(f), a = xs[t * p], b = xs[t * p + 1];
      for (let j = 0; j < f; j++) { if (b[j] > a[j]) { y[j] = b[j]; ix[j] = 1; } else { y[j] = a[j]; ix[j] = 0; } }
      ys[t] = y; this.idx[t] = ix;
    }
    return ys;
  };
  MaxPool1D.prototype.backward = function (dy) {
    const p = this.p, dx = new Array(this.inLen);
    for (let t = 0; t < this.inLen; t++) dx[t] = new Float64Array(this.f);
    for (let t = 0; t < dy.length; t++) { const ix = this.idx[t];
      for (let j = 0; j < this.f; j++) dx[t * p + ix[j]][j] += dy[t][j]; }
    return dx;
  };
  MaxPool1D.prototype.params = function () { return []; };

  /* ================= 容器 / 优化器 ================= */
  function Seq(layers) { this.layers = layers; }
  Seq.prototype.forward = function (xs, training) {
    let a = xs;
    for (const l of this.layers) a = (l instanceof Dropout) ? l.forward(a, training) : l.forward(a);
    return a;
  };
  Seq.prototype.backward = function (dy) {
    let d = dy;
    for (let i = this.layers.length - 1; i >= 0; i--) d = this.layers[i].backward(d);
    return d;
  };
  Seq.prototype.params = function () {
    const out = [];
    for (const l of this.layers) for (const p of l.params()) out.push(p);
    return out;
  };
  Seq.prototype.zeroGrads = function () { for (const [w, g] of this.params()) g.fill(0); };
  Seq.prototype.count = function () { let s = 0; for (const [w] of this.params()) s += w.length; return s; };
  Seq.prototype.snapshot = function () { return this.params().map(([w]) => w.slice()); };
  Seq.prototype.restore = function (snap) { this.params().forEach(([w], i) => w.set(snap[i])); };

  function Adam(params, lr, b1, b2, eps) {
    this.p = params; this.lr = lr || 1e-3; this.b1 = b1 == null ? 0.9 : b1; this.b2 = b2 == null ? 0.999 : b2;
    this.eps = eps == null ? 1e-7 : eps; this.t = 0;
    this.m = params.map(([w]) => new Float64Array(w.length)); this.v = params.map(([w]) => new Float64Array(w.length));
  }
  Adam.prototype.step = function (scale) {
    this.t++;
    const bc1 = 1 - Math.pow(this.b1, this.t), bc2 = 1 - Math.pow(this.b2, this.t);
    for (let i = 0; i < this.p.length; i++) {
      const w = this.p[i][0], g = this.p[i][1], m = this.m[i], v = this.v[i];
      for (let k = 0; k < w.length; k++) {
        const gk = g[k] / scale;
        m[k] = this.b1 * m[k] + (1 - this.b1) * gk;
        v[k] = this.b2 * v[k] + (1 - this.b2) * gk * gk;
        w[k] -= this.lr * (m[k] / bc1) / (Math.sqrt(v[k] / bc2) + this.eps);
      }
    }
  };

  /**
   * 训练样本 / 验证样本划分：优先援用显式传入的独立验证集 opts.valX / valY（时序三集协议：
   * 训练集拟合、验证集早停），否则退回为训练窗口末尾 valSplit（默认 0.1）做内部切分。
   */
  function splitIdx(n, opts) {
    opts = opts || {};
    const trIdx = [], vaIdx = [];
    if (opts.valX && opts.valX.length) {
      for (let i = 0; i < n; i++) trIdx.push(i);
      for (let i = 0; i < opts.valX.length; i++) vaIdx.push(i);
      return { trIdx, vaIdx, X: opts.valX, Y: opts.valY };
    }
    const nVal = Math.max(1, Math.floor(n * (opts.valSplit == null ? 0.1 : opts.valSplit)));
    for (let i = 0; i < n - nVal; i++) trIdx.push(i);
    for (let i = n - nVal; i < n; i++) vaIdx.push(i);
    return { trIdx, vaIdx, X: null, Y: null };
  }
  /**
 * 训练：EarlyStopping(patience, restore_best_weights=true)，验证损失取独立验证集。
 * 每轮结束调用 onEpoch（用于让出执行队列）。
 */
  async function train(net, X, Y, opts) {
    opts = opts || {};
    const epochs = opts.epochs || 60, batch = opts.batch || 32, patience = opts.patience || 10, lr = opts.lr || 1e-3;
    const sp = splitIdx(X.length, opts);
    const n = sp.trIdx.length, nVal = sp.vaIdx.length, trIdx = sp.trIdx, vaIdx = sp.vaIdx;
    const pick = epochPicker(trIdx, opts);
    const opt = new Adam(net.params(), lr);
    const hist = { loss: [], valLoss: [] };
    let best = Infinity, bestSnap = net.snapshot(), bestEpoch = 0, wait = 0, stopEpoch = epochs;
    for (let ep = 1; ep <= epochs; ep++) {
      let tot = 0; const idxEp = pick(ep), m = idxEp.length;
      for (let b = 0; b < m; b += batch) {
        net.zeroGrads();
        const end = Math.min(m, b + batch);
        for (let i = b; i < end; i++) {
          const idx = idxEp[i], p = net.forward(X[idx], true), y = Y[idx];
          const e = p[0] - y; tot += e * e;
          net.backward(new Float64Array([2 * e]));
        }
        opt.step(Math.max(1, end - b));
      }
      let vtot = 0;
      if (sp.X) { for (let i = 0; i < sp.X.length; i++) { const p = net.forward(sp.X[i], false), e = p[0] - sp.Y[i]; vtot += e * e; } }
      else for (const idx of vaIdx) { const p = net.forward(X[idx], false), e = p[0] - Y[idx]; vtot += e * e; }
      const tr = tot / m, vl = vtot / vaIdx.length;
      hist.loss.push(tr); hist.valLoss.push(vl);
      if (vl < best - 1e-9) { best = vl; bestSnap = net.snapshot(); bestEpoch = ep; wait = 0; }
      else if (++wait >= patience) { stopEpoch = ep; break; }
      if (opts.onEpoch) { const go = await opts.onEpoch(ep, tr, vl); if (go === false) { stopEpoch = ep; break; } }
    }
    net.restore(bestSnap);
    return { history: hist, epochs: stopEpoch, bestEpoch, bestVal: best };
  }
  /** 每轮训练窗口抽样：窗口数超过 opts.maxPerEpoch 时，每轮用固定种子随机抽取等量窗口，
   *  使端侧训练耗时与输入数据量解耦（验证 / 测试仍全量评估）。 */
  function epochPicker(trIdx, opts) {
    const cap = opts.maxPerEpoch || 0;
    if (!cap || trIdx.length <= cap) return () => trIdx;
    const r = rng(opts.seed || 7);
    return () => { const a = trIdx.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a.slice(0, cap); };
  }
  // 同步实现（离线批量训练用）
  function trainSync(net, X, Y, opts) {
    opts = opts || {};
    const epochs = opts.epochs || 60, batch = opts.batch || 32, patience = opts.patience || 10, lr = opts.lr || 1e-3;
    const sp = splitIdx(X.length, opts);
    const nTr = sp.trIdx.length, nVal = sp.vaIdx.length, pick = epochPicker(sp.trIdx, opts), opt = new Adam(net.params(), lr);
    const hist = { loss: [], valLoss: [] };
    let best = Infinity, bestSnap = net.snapshot(), bestEpoch = 0, wait = 0, stopEpoch = epochs;
    for (let ep = 1; ep <= epochs; ep++) {
      let tot = 0; const idxEp = pick(ep), m = idxEp.length;
      for (let b = 0; b < m; b += batch) {
        net.zeroGrads();
        const end = Math.min(m, b + batch);
        for (let i = b; i < end; i++) {
          const k = idxEp[i];                                  // 用本轮抽样到的窗口（而非固定的前 m 个）
          const p = net.forward(X[k], true), e = p[0] - Y[k]; tot += e * e;
          net.backward(new Float64Array([2 * e]));
        }
        opt.step(Math.max(1, end - b));
      }
      let vtot = 0;
      if (sp.X) { for (let i = 0; i < sp.X.length; i++) { const p = net.forward(sp.X[i], false), e = p[0] - sp.Y[i]; vtot += e * e; } }
      else for (const i of sp.vaIdx) { const p = net.forward(X[i], false), e = p[0] - Y[i]; vtot += e * e; }
      const tr = tot / m, vl = vtot / nVal;
      hist.loss.push(tr); hist.valLoss.push(vl);
      if (opts.onEpoch && opts.onEpoch(ep, tr, vl) === false) { stopEpoch = ep; break; }
      if (vl < best - 1e-9) { best = vl; bestSnap = net.snapshot(); bestEpoch = ep; wait = 0; }
      else if (++wait >= patience) { stopEpoch = ep; break; }
    }
    net.restore(bestSnap);
    return { history: hist, epochs: stopEpoch, bestEpoch, bestVal: best };
  }

  /* ================= ARIMA ================= */
  function diff(a, d) { let s = a; for (let k = 0; k < d; k++) { const o = new Array(s.length - 1); for (let i = 0; i < o.length; i++) o[i] = s[i + 1] - s[i]; s = o; } return s; }
  function integrate(base, diffs, d) {   // 把差分序列还原到水平（base = 原序列末尾 d 个值）
    let s = diffs;
    for (let k = 0; k < d; k++) {
      const o = new Array(s.length + 1), b = base[base.length - 1 - k];
      o[0] = b; for (let i = 0; i < s.length; i++) o[i + 1] = o[i] + s[i];
      s = o;
    }
    return s;
  }
  // 最小二乘（法方程 + 高斯消元），带微小岭项确保可解
  function ols(X, y, lam) {
    const n = X.length, m = X[0].length, A = [], b = new Float64Array(m);
    for (let i = 0; i < m; i++) { A.push(new Float64Array(m)); }
    for (let r = 0; r < n; r++) {
      const xr = X[r];
      for (let i = 0; i < m; i++) { b[i] += xr[i] * y[r];
        for (let j = i; j < m; j++) A[i][j] += xr[i] * xr[j]; }
    }
    for (let i = 0; i < m; i++) { A[i][i] += lam || 1e-8; for (let j = 0; j < i; j++) A[i][j] = A[j][i]; }
    for (let c = 0; c < m; c++) {
      let p = c; for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-14) continue;
      const t = A[c]; A[c] = A[p]; A[p] = t; const tb = b[c]; b[c] = b[p]; b[p] = tb;
      for (let r = c + 1; r < m; r++) { const f = A[r][c] / A[c][c]; if (!f) continue; b[r] -= f * b[c];
        for (let k = c; k < m; k++) A[r][k] -= f * A[c][k]; }
    }
    const w = new Float64Array(m);
    for (let r = m - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < m; k++) s -= A[r][k] * w[k]; w[r] = Math.abs(A[r][r]) > 1e-14 ? s / A[r][r] : 0; }
    return w;
  }
  /** ARMA(p,q) + 常数：以「滞后残差线性回归」迭代（Hannan–Rissanen 思路）估计，条件最小二乘 */
  function fitARMA(w, p, q) {
    const start = p + q + 1, n = w.length - start;
    if (n < 8) return null;
    let theta = null, resid = new Float64Array(w.length);
    for (let it = 0; it < 8; it++) {
      const X = [], y = [];
      for (let t = start; t < w.length; t++) {
        const row = [1];
        for (let i = 1; i <= p; i++) row.push(w[t - i]);
        for (let j = 1; j <= q; j++) row.push(resid[t - j] || 0);
        X.push(row); y.push(w[t]);
      }
      theta = ols(X, y, 1e-8);
      resid = new Float64Array(w.length);
      for (let t = start; t < w.length; t++) {
        let s = theta[0];
        for (let i = 1; i <= p; i++) s += theta[i] * w[t - i];
        for (let j = 1; j <= q; j++) s += theta[p + j] * (resid[t - j] || 0);
        resid[t] = w[t] - s;
      }
    }
    let s2 = 0; for (let t = start; t < w.length; t++) s2 += resid[t] ** 2;
    const sig2 = s2 / n;
    return { p, q, c: theta[0], phi: Array.from(theta.slice(1, p + 1)), theta: Array.from(theta.slice(p + 1)), sigma2: sig2, aic: n * Math.log(sig2 + 1e-12) + 2 * (p + q + 1) };
  }
  function arimaFit(y, opt) {
    opt = opt || {};
    const maxP = opt.maxP == null ? 3 : opt.maxP, minD = opt.minD || 0, maxD = opt.maxD == null ? 1 : opt.maxD, maxQ = opt.maxQ == null ? 3 : opt.maxQ;
    let bestM = null;
    for (let d = minD; d <= maxD; d++) {
      const w = diff(y, d);
      for (let p = 0; p <= maxP; p++) for (let q = 0; q <= maxQ; q++) {
        if (p + q > 4) continue;
        const m = fitARMA(w, p, q); if (!m) continue;
        if (!bestM || m.aic < bestM.aic) bestM = Object.assign({ d }, m);
      }
    }
    return bestM;
  }
  /** 对整段序列做一步预测（援用真实滞后值，残差由真实值递推），返回长度与 y 对齐的预测值 */
  function arimaApply(m, y) {
    const n = y.length, d = m.d, w = diff(y, d);
    const resid = new Float64Array(w.length), out = new Float64Array(n);
    const start = m.p + m.q + 1;
    for (let t = 0; t < start + d && t < n; t++) out[t] = t ? y[t - 1] : y[0];   // 热身段：持续性兜底
    for (let t = start; t < w.length; t++) {
      let s = m.c;
      for (let i = 1; i <= m.p; i++) s += m.phi[i - 1] * w[t - i];
      for (let j = 1; j <= m.q; j++) s += m.theta[j - 1] * resid[t - j];
      resid[t] = w[t] - s;
      const T = t + d;
      out[T] = s;                                        // 差分还原：ŷ_T = Σ(−1)^{k+1}C(d,k)·y_{T−k} + ŷ^{Δ^d}
      for (let k = 1; k <= d; k++) out[T] += (k % 2 ? 1 : -1) * binom(d, k) * y[T - k];
    }
    return out;
  }
  function binom(n, k) { return n === 2 ? (k === 1 ? 2 : 1) : 1; }
  /** ARIMA 多步滚动预测（残差在已知区间递推，未来区间取 0），返回 H 个水平值 */
  function arimaRoll(m, y, H) {
    const w = diff(y, m.d), hist = Array.from(w), res = new Float64Array(w.length);
    const start = m.p + m.q + 1;
    for (let t = start; t < w.length; t++) {
      let s = m.c;
      for (let i = 1; i <= m.p; i++) s += m.phi[i - 1] * w[t - i];
      for (let j = 1; j <= m.q; j++) s += m.theta[j - 1] * res[t - j];
      res[t] = w[t] - s;
    }
    const preds = [];
    for (let h = 1; h <= H; h++) {
      const t = hist.length; let s = m.c;
      for (let i = 1; i <= m.p; i++) s += m.phi[i - 1] * hist[t - i];
      for (let j = 1; j <= m.q; j++) { const k = t - j; if (k >= 0 && k < res.length) s += m.theta[j - 1] * res[k]; }
      hist.push(s); preds.push(s);
    }
    return integrate(y.slice(Math.max(0, y.length - m.d)), preds, m.d).slice(m.d);
  }

  /* ================= WOA 鲸鱼算法 ================= */
  class WOA {
    constructor(lb, ub, dim, fitness, whale_num, max_iter) {
      this.lb = lb; this.ub = ub; this.dim = dim; this.fitness = fitness;
      this.n = whale_num || 3; this.iters = max_iter || 3; this.r = rng(42);
    }
    async opt(onIter) {
      const n = this.n, D = this.dim, r = this.r;
      const pop = []; let best = null, bestF = Infinity; const curve = [];
      for (let i = 0; i < n; i++) {                              // 初始化鲸群并评价
        const x = new Float64Array(D);
        for (let k = 0; k < D; k++) x[k] = this.lb[k] + r() * (this.ub[k] - this.lb[k]);
        const f = await this.fitness(x); pop.push({ x, f });
        if (f < bestF) { bestF = f; best = x.slice(); }
      }
      for (let it = 0; it < this.iters; it++) {
        const a = 2 - it * (2 / this.iters);                     // 收缩因子线性递减 2 → 0
        for (let i = 0; i < n; i++) {
          const w = pop[i], A = new Float64Array(D), C = new Float64Array(D);
          for (let k = 0; k < D; k++) { A[k] = 2 * a * r() - a; C[k] = 2 * r(); }
          const l = (r() * 2 - 1);                              // 螺旋系数 ∈ [-1, 1]
          let x = new Float64Array(D);
          if (r() < 0.5) {
            if (Math.abs(A[0]) < 1) {                           // 包围猎物（向当前最优靠近）
              for (let k = 0; k < D; k++) x[k] = best[k] - A[k] * Math.abs(C[k] * best[k] - w.x[k]);
            } else {                                             // 随机搜索（全局探索）
              const mate = pop[Math.floor(r() * n)].x;
              for (let k = 0; k < D; k++) x[k] = mate[k] - A[k] * Math.abs(C[k] * mate[k] - w.x[k]);
            }
          } else {                                               // 螺旋气泡网（螺旋常数 b = 1）
            for (let k = 0; k < D; k++) { const dd = Math.abs(best[k] - w.x[k]); x[k] = dd * Math.exp(l) * Math.cos(2 * Math.PI * l) + best[k]; }
          }
          for (let k = 0; k < D; k++) x[k] = Math.min(this.ub[k], Math.max(this.lb[k], x[k]));
          const f = await this.fitness(x);
          if (f < w.f) { w.x = x; w.f = f; }
          if (f < bestF) { bestF = f; best = x.slice(); }
        }
        curve.push(bestF);
        if (onIter) await onIter(it + 1, bestF, best);
      }
      return { curve, best, bestF };
    }
  }

  /* ================= 线性自回归（岭回归闭式解）：MS-LR 候选 / 混合模型线性旁路 ================= */
  function fitARLinear(X, Y, lam) {
    const m = X[0].length * X[0][0].length + 1, rows = [];
    for (let i = 0; i < X.length; i++) {
      const row = [1]; for (const step of X[i]) for (const v of step) row.push(v);
      rows.push(row);
    }
    const w = ols(rows, Array.from(Y), lam == null ? 1e-3 : lam);
    return { w, T: X[0].length, f: X[0][0].length };
  }
  function predictARLinear(m, X) {
    const out = new Float64Array(X.length);
    for (let i = 0; i < X.length; i++) {
      let s = m.w[0], k = 1;
      for (const step of X[i]) for (const v of step) s += m.w[k++] * v;
      out[i] = s;
    }
    return out;
  }

  /* ================= 数据准备 ================= */
  const LB = 24;   // 回看窗口：24 步 × 10 分钟 = 4 小时
  function makeWindows(series, L, from, to) {
    const X = [], Y = [];
    for (let t = Math.max(L, from); t < to; t++) {
      const win = new Array(L);
      for (let k = 0; k < L; k++) win[k] = new Float64Array([series[t - L + k]]);
      X.push(win); Y.push(series[t]);
    }
    return { X, Y: new Float64Array(Y) };
  }

  /* ================= 模型规格表（对应 python/01~07） =================
   * key → { name, cat, kind: 'arima' | 'nn' | 'hybrid', arch, defaultHp, struct }
   * kind：arima = 纯统计模型；nn = 纯神经网络（径直学溶氧增量，作深度基线）；
   *       hybrid = ARIMA 线性项 + 多传感器线性旁路（岭回归闭式解）+ 神经网络修正剩余的非线性残差
 *       linear  = 多传感器线性自回归（岭回归径直多步，无迭代训练） */
  const SPECS = {
    'ARIMA': { name: 'ARIMA', cat: '统计基线', kind: 'arima', struct: 'AIC 定阶 ARMA(p,d,q)，CSS 迭代估计' },
    'LSTM': { name: 'LSTM', cat: '深度基线', kind: 'nn', arch: 'lstm2', defaultHp: { n1: 48, n2: 24, dropout: 0.1, batch: 16 }, struct: 'LSTM(48)-LSTM(24)-Dropout(0.1)-Dense(1)' },
    'CNN-LSTM': { name: 'CNN-LSTM', cat: '深度基线', kind: 'nn', arch: 'cnn1', defaultHp: { f1: 32, f2: 16, n1: 48, dropout: 0.1, batch: 16 }, struct: 'Conv(32,k2)-Pool(2)-Conv(16,k2)-LSTM(48)-Dense(1)' },
    'ARIMA-LSTM': { name: 'ARIMA-LSTM', cat: 'ARIMA 混合', kind: 'hybrid', arch: 'lstm2', defaultHp: { n1: 48, n2: 24, dropout: 0.1, batch: 16 }, struct: 'ARIMA 线性项 + 多传感器线性旁路 + LSTM(48)-LSTM(24) 修正非线性残差' },
    'ARIMA-CNN-LSTM': { name: 'ARIMA-CNN-LSTM', cat: 'ARIMA 混合', kind: 'hybrid', arch: 'cnn1', defaultHp: { f1: 32, f2: 16, n1: 48, dropout: 0.1, batch: 16 }, struct: 'ARIMA 线性项 + 多传感器线性旁路 + Conv(32)-Conv(16)-LSTM(48) 修正非线性残差' },
    'ARIMA-WOA-LSTM': { name: 'ARIMA-WOA-LSTM', cat: 'WOA 优化混合', kind: 'hybrid', arch: 'lstm3', woa: 'lstm', defaultHp: { n1: 48, n2: 48, n3: 24, dropout: 0.1, batch: 16 }, struct: 'ARIMA 线性项 + 多传感器线性旁路 + WOA 寻优 LSTM×3-Dense(1) 修正非线性残差' },
    'ARIMA-WOA-CNN-LSTM': { name: 'ARIMA-WOA-CNN-LSTM', cat: 'WOA 优化混合', kind: 'hybrid', arch: 'cnn2', woa: 'cnn', defaultHp: { f1: 32, f2: 16, n1: 48, n2: 24, dropout: 0.1, batch: 16 }, struct: 'ARIMA 线性项 + 多传感器线性旁路 + WOA 寻优 Conv×2-LSTM×2-Dense(1) 修正非线性残差' },
    // 简约候选：五传感器整段窗口 → 下一时刻溶氧增量的岭回归（闭式解）。把它正式纳入候选池，
    // 是为了回答「复杂模型是否真的比线性模型更好」——若它胜出，就应如实推荐它（简约原则）。
    'MS-LR': { name: '多传感器线性自回归', cat: '简约线性', kind: 'linear', struct: '岭回归（λ=1e-2）：24 步 × 全部通道 → 溶氧一阶增量，滚动多步' },
    'MS-GRU': { name: '多尺度传感器融合 GRU', cat: '多传感器融合', kind: 'hybrid', arch: 'msgru', defaultHp: { f: 16, n1: 64, dropout: 0.05, batch: 16 }, struct: 'ARIMA 线性项 + 多传感器线性旁路 + 多尺度卷积(核 3/7/15)‖GRU(64) 修正非线性残差' }
  };
  /** arch → 网络；F 为每步输入通道数（传感器数 + 时刻节律特征数） */
  function buildArch(arch, hp, seed, F) { return BUILDERS[arch](hp, seed, F || 1); }
  const BUILDERS = {
    lstm2: function (hp, seed, F) {        // 双层 LSTM
      const r = rng(seed);
      return new Seq([new LSTM(F, hp.n1, true, r), new LSTM(hp.n1, hp.n2, false, r), new Dropout(hp.dropout, r), new Dense(hp.n2, 1, r)]);
    },
    lstm3: function (hp, seed, F) {        // 三层 LSTM
      const r = rng(seed);
      return new Seq([new LSTM(F, hp.n1, true, r), new LSTM(hp.n1, hp.n2, true, r), new LSTM(hp.n2, hp.n3, false, r),
        new Dropout(hp.dropout, r), new Dense(hp.n3, 1, r)]);
    },
    cnn1: function (hp, seed, F) {
      const r = rng(seed);
      return new Seq([new Conv1D(F, hp.f1, 2, r), new MaxPool1D(2), new Conv1D(hp.f1, hp.f2, 2, r), new LSTM(hp.f2, hp.n1, false, r),
        new Dropout(hp.dropout, r), new Dense(hp.n1, 1, r)]);
    },
    cnn2: function (hp, seed, F) {
      const r = rng(seed);
      return new Seq([new Conv1D(F, hp.f1, 2, r), new MaxPool1D(2), new Conv1D(hp.f1, hp.f2, 2, r),
        new LSTM(hp.f2, hp.n1, true, r), new LSTM(hp.n1, hp.n2, false, r), new Dropout(hp.dropout, r), new Dense(hp.n2, 1, r)]);
    },
    /** 多尺度传感器融合 GRU：并行「短 / 中 / 长」三种感受野的卷积（核 3 / 7 / 15 步 = 30 分钟 / 70 分钟 / 150 分钟），
     *  逐时刻拼接后交给 GRU 建模跨传感器、跨尺度的时序依赖 */
    msgru: function (hp, seed, F) {
      const r = rng(seed), f = hp.f || 16;
      return new Seq([new Para([new Conv1D(F, f, 3, r), new Conv1D(F, f, 7, r), new Conv1D(F, f, 15, r)]),
        new GRU(3 * f, hp.n1, false, r), new Dropout(hp.dropout, r), new Dense(hp.n1, 1, r)]);
    }
  };
  const roundInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));
  /** WOA 搜索空间与 python 脚本一致：LSTM [n1,n2,n3,dropout,batch]；CNN [f1,f2,n1,n2,dropout,batch] */
  const SPACE = {
    lstm: { lb: [16, 16, 16, 0.05, 16], ub: [48, 48, 48, 0.5, 32],
      decode: v => ({ n1: roundInt(v[0], 16, 128), n2: roundInt(v[1], 16, 128), n3: roundInt(v[2], 16, 128), dropout: +v[3].toFixed(3), batch: roundInt(v[4], 16, 32) }) },
    cnn: { lb: [16, 16, 16, 16, 0.05, 16], ub: [32, 32, 64, 48, 0.5, 32],
      decode: v => ({ f1: roundInt(v[0], 16, 32), f2: roundInt(v[1], 16, 32), n1: roundInt(v[2], 16, 64), n2: roundInt(v[3], 16, 48), dropout: +v[4].toFixed(3), batch: roundInt(v[5], 16, 32) }) }
  };

  /* ================= 序列化 ================= */
  function netToJSON(net) {
    return { params: net.params().map(([w]) => toB64(w)) };
  }
  function netFromJSON(net, j) {
    net.params().forEach(([w], i) => { w.set(fromB64(j.params[i])); });
    return net;
  }

  return {
    rng, normal, glorot, orthRows, f32, toB64, fromB64,
    Dense, Dropout, LSTM, GRU, Conv1D, MaxPool1D, Para, Seq, Adam,
    arimaFit, arimaApply, arimaRoll, diff, integrate, fitARLinear, predictARLinear, WOA, ols,
    SPECS, SPACE, BUILDERS, buildArch, LB, makeWindows, netToJSON, netFromJSON, train, trainSync
  };
});

