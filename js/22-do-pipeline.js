/* 模块 · 溶氧推理管线 */
/* ==== js/do-pipeline.js ==== */
/**
 * 溶解氧预警管线（纯脚本实现，宿主无关 / 双端一致）
 * --------------------------------------------------------------------------
 * 输入：五传感器水质序列（溶解氧为必需，水温 / 电导率 / 浊度 / pH 可选，缺哪路就只用哪路），
 *       条数任意（工程上以 5000 条以内为宜）。每个模型每步读入「全域在岗传感器 + 时刻节律」
 *       构成的多通道窗口，而不是只看溶解氧一条曲线。
 * 流程：
 *   ⓪ 数据体检：逐路核验越界 / 尖峰 / 卡死 / 缺失，给出质量得分与修复后的序列（inspect）；
 *   ① 切分：按时间顺序切训练 / 验证 / 测试三集，比例随数据量自适应，不打乱、不跨段；
 *   ② 训练：只用训练集窗口拟合；验证集早停并回滚到最优核验点；WOA 以验证损失寻优；
 *      大数据量时每轮随机抽取固定数量的窗口（训练耗时与数据量解耦），验证 / 测试全量评估；
 *   ③ 评估：三集上给出一步预测指标与 6 步滚动误差，验证 / 测试集另给「预警命中」指标
 *      （以预警线为界统计命中 / 误报 / 漏报与平均提前量）；
 *   ④ 选型：验证集多准则加权（含预警命中 F1）选出推荐模型；测试集只做最终评估（DM 检验）；
 *   ⑤ 预警：多步滚动预测 + 残差自助区间 → 跌破预警线概率、预计跌破时刻；
 *   ⑥ 解释：传感器 Shapley（精确枚举 2^P 个联盟）+ 三时间切片 Shapley + 逐滞后遮挡 + 传感器耦合矩阵。
 * 对外：KM_PIPE.inspect / prepare / fit / fitted / forecastFrom / forecast / rollBacktest /
 *       alarmStats / explain / finalizeExp / evaluateAll / band / baselines / corrMatrix
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./do-models.js'));
  else root.KM_PIPE = factory(root.KM_DO);
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';
  const KEYS = ['ARIMA', 'LSTM', 'CNN-LSTM', 'ARIMA-LSTM', 'ARIMA-CNN-LSTM', 'ARIMA-WOA-LSTM', 'ARIMA-WOA-CNN-LSTM', 'MS-GRU', 'MS-LR'];
  const SEED0 = 2021;
  const L0 = 24;                                              // 回看窗口：24 步 × 10 分钟 = 4 小时
  const MS_H = 6;                                             // 预警 / 多步滚动步长：6 步 × 10 分钟 = 1 小时
  const SPLIT = { big: 0.15, mid: 0.125, small: 0.10, bigAt: 500, midAt: 200 };
  const SENSORS = [
    { key: 'do',   name: '溶解氧', unit: 'mg/L',  lo: 0.1, hi: 20 },
    { key: 'temp', name: '水温',   unit: '℃',     lo: 0,   hi: 45 },
    { key: 'ec',   name: '电导率', unit: 'µS/cm', lo: 1,   hi: 20000 },
    { key: 'turb', name: '浊度',   unit: 'NTU',   lo: 0,   hi: 4000 },
    { key: 'ph',   name: 'pH',     unit: '',      lo: 0,   hi: 14 }
  ];
  const SENSOR_COLORS = { do: '#0e7490', temp: '#f97316', ec: '#8b5cf6', turb: '#a16207', ph: '#16a34a', time: '#64748b' };
  const sensorOf = key => SENSORS.find(s => s.key === key) || null;
  const isNum = v => typeof v === 'number' && isFinite(v);

  function hashOf(arrs) {           // 数据指纹：全域在岗通道参与，用于校验预训练权重与数据是否匹配
    let h = 2166136261;
    (Array.isArray(arrs) && Array.isArray(arrs[0]) ? arrs : [arrs]).forEach(arr => { for (let i = 0; i < arr.length; i++) { const v = Math.round((arr[i] || 0) * 100); h ^= v; h = Math.imul(h, 16777619); } });
    return (h >>> 0).toString(16);
  }
  function mean(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
  function sd(a, m) { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2; return Math.sqrt(s / a.length) || 1; }
  const median = a => { if (!a.length) return NaN; const b = Array.from(a).sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const popcnt = m => { let c = 0; while (m) { c += m & 1; m >>= 1; } return c; };
  const fact = n => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };

  /* ================= ⓪ 数据体检 =================
   * raw: { do:[number|null], temp?:[...], ... }；返回每路统计、问题清单、质量得分与修复后的序列 */
  function inspect(raw, opt) {
    opt = opt || {};
    const n = raw.do.length, flatRun = Math.max(12, Math.round(120 / (opt.stepMin || 10))), sensors = [], issues = [], cleaned = {};
    SENSORS.forEach(S => {
      const src = raw[S.key];
      if (!src || src.length !== n) return;
      const v = Array.from(src, x => isNum(x) ? x : null);
      const st = { key: S.key, name: S.name, unit: S.unit, lo: S.lo, hi: S.hi, n, oob: 0, spike: 0, flat: 0, missing: 0, flatRuns: 0 };
      for (let i = 0; i < n; i++) {
        if (v[i] == null) { st.missing++; continue; }
        if (v[i] < S.lo || v[i] > S.hi) { v[i] = null; st.oob++; issues.push({ i, key: S.key, type: 'oob', text: '越界', v: src[i] }); }
      }
      // 缺失 / 越界 → 线性插值补齐（首尾用最近邻）
      let i = 0;
      while (i < n) {
        if (v[i] != null) { i++; continue; }
        let j = i; while (j < n && v[j] == null) j++;
        const a = i - 1, b = j;
        for (let k = i; k < j; k++) {
          const r = (a >= 0 && b < n) ? (k - a) / (b - a) : 0;
          v[k] = a >= 0 ? (b < n ? v[a] * (1 - r) + v[b] * r : v[a]) : v[b];
          if (src[k] == null) issues.push({ i: k, key: S.key, type: 'missing', text: '缺失', v: null });
        }
        i = j;
      }
      // 尖峰：相对 5 点滚动中位数的稳健 z 分数超阈，且「跳变后立刻回到原位」
      const res = new Float64Array(n);
      for (let t = 0; t < n; t++) res[t] = Math.abs(v[t] - median(v.slice(Math.max(0, t - 2), Math.min(n, t + 3))));
      const mad = median(Array.from(res)) * 1.4826 || 1e-6, thr = Math.max(8 * mad, (Math.max(...v) - Math.min(...v)) * 0.08, 1e-6);
      for (let t = 1; t < n - 1; t++) {
        if (res[t] <= thr) continue;
        const d1 = v[t] - v[t - 1], d2 = v[t] - v[t + 1];
        if (d1 * d2 > 0 && Math.abs(d1) > thr && Math.abs(d2) > thr) { issues.push({ i: t, key: S.key, type: 'spike', text: '尖峰', v: +v[t].toFixed(3) }); v[t] = +((v[t - 1] + v[t + 1]) / 2).toFixed(4); st.spike++; }
      }
      // 卡死：连续多个完全相同的读数（传感器冻结）。判据与该传感器自身的分辨率自适应：
      // 先统计全序列「相同读数连续长度」的 95 分位数，超过其 2.5 倍（且不少于 flatRun 个）才判定为卡死
      const runs = []; let run = 1;
      for (let t = 1; t < n; t++) { if (v[t] === v[t - 1]) run++; else { runs.push(run); run = 1; } }
      runs.push(run);
      const sorted = runs.slice().sort((x, y) => x - y), p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 1;
      const flatLen = Math.max(flatRun, Math.ceil(2.5 * p95)); st.flatLen = flatLen;
      run = 1;
      for (let t = 1; t <= n; t++) {
        if (t < n && v[t] === v[t - 1]) run++;
        else { if (run >= flatLen) { st.flatRuns++; st.flat += run; issues.push({ i: t - run, key: S.key, type: 'flat', text: '卡死', len: run }); } run = 1; }
      }
      const ok = v.filter(isNum);
      st.min = Math.min(...ok); st.max = Math.max(...ok); st.mean = mean(ok); st.valid = ok.length;
      st.cleanRate = (n - st.oob - st.spike) / n * 100;
      sensors.push(st); cleaned[S.key] = v;
    });
    const S = Math.max(1, sensors.length), bad = sensors.reduce((a, s) => a + s.oob + s.spike + s.missing, 0), flat = sensors.reduce((a, s) => a + s.flatRuns, 0);
    const score = Math.max(0, Math.round(100 - 100 * bad / (n * S) - 4 * flat));
    return { n, sensors, issues, cleaned, score, flatRun, bad, flat, grade: score >= 95 ? '优' : score >= 85 ? '良' : score >= 70 ? '中' : '差' };
  }

  /* ================= ① 三集边界（按输入数据量自适应） =================
   *  n ≥ 500 大样本 → 70 / 15 / 15；200 ≤ n < 500 中等样本 → 75 / 12.5 / 12.5；n < 200 小样本 → 80 / 10 / 10；
   *  并确保训练段 ≥ max(L + 20, 60% n)，验证 / 测试等长且不少于 4 条。 */
  /** 训练预算预设：full = 域内「端侧训练」与离线预训练；fast = 域内「快速训练」（仅供快速查看） */
  const BUDGET = {
    full: { epochs: 40, patience: 8, maxPerEpoch: 200, monitorCap: 240, woaWhales: 3, woaIters: 2, woaEpochs: 4 },
    fast: { epochs: 12, patience: 4, maxPerEpoch: 120, monitorCap: 160, woaWhales: 2, woaIters: 1, woaEpochs: 2 }
  };
  function splitBounds(n, L) {
    const rv = n >= 500 ? 0.15 : n >= 200 ? 0.125 : 0.10;
    let nVal = Math.max(4, Math.round(n * rv)), nTest = nVal, nTrain = n - nVal - nTest, adjusted = false;
    const minTrain = Math.max(L + 20, Math.ceil(n * 0.6));
    if (nTrain < minTrain) { nVal = nTest = Math.max(4, Math.floor((n - minTrain) / 2)); nTrain = n - nVal - nTest; adjusted = true; }
    return { nTrain, nVal, nTest, ratio: [nTrain / n, nVal / n, nTest / n], base: rv, adjusted };
  }

  /** 时间戳（'YYYY-MM-DD HH:mm' 或可被 Date 解析的字符串）→ 当日分钟数，供时刻节律特征援用 */
  function todMinutes(times) { return (times || []).map(t => { const m = /[ T](\d{1,2}):(\d{2})/.exec(String(t)); return m ? (+m[1]) * 60 + (+m[2]) : 0; }); }
  /** 由「原始数值 + 时间戳」一步完成数据体检与准备 */
  function build(raw, times, stepMin) { const q = inspect(raw, { stepMin }); return Object.assign(q, { ctx: prepare(q.cleaned, { todMin: todMinutes(times), stepMin }) }); }

  /* ================= 数据准备 =================
   * series: { do:[], temp:[], ... }（体检修复后的数值）；opt: { L, todMin:[当天的分钟数], stepMin }
   * 每个通道用训练段均值 / 标准差做标准化；溶解氧另保留原始序列用于评估 */
  function prepare(series, opt) {
    opt = opt || {};
    if (Array.isArray(series)) series = { do: series };
    const L = opt.L || L0, n = series.do.length, B = splitBounds(n, L);
    const ch = SENSORS.map(s => s.key).filter(k => series[k] && series[k].length === n);
    const Z = {}, mu = {}, sdc = {}, raw = {};
    ch.forEach(k => {
      const arr = series[k], tr = arr.slice(0, B.nTrain), m = mean(tr), s = sd(tr, m);
      const z = new Float64Array(n); for (let i = 0; i < n; i++) z[i] = (arr[i] - m) / s;
      Z[k] = z; mu[k] = m; sdc[k] = s; raw[k] = Float64Array.from(arr);
    });
    const useTime = !!(opt.todMin && opt.todMin.length === n), F = ch.length + (useTime ? 2 : 0);
    const trainStride = Math.max(1, Math.ceil((B.nTrain - L) / 800));     // 训练集拟合误差按等距抽样评估（≤ 800 点）
    return { ch, Z, raw, mu, sd: sdc, useTime, todMin: opt.todMin || null, stepMin: opt.stepMin || 10, F, L, n, nTrain: B.nTrain, nVal: B.nVal, nTest: B.nTest,
      nValEnd: B.nTrain + B.nVal, nTestAt: B.nTrain + B.nVal, ratio: B.ratio, adjusted: B.adjusted, trainStride,
      values: raw.do, z: Z.do, mu: mu.do, sd: sdc.do, hash: hashOf(ch.map(k => raw[k])) };
  }
  /** 第 i 个时刻的输入向量（传感器 z 分数 + 时刻节律 sin/cos）；i ≥ n 时其余传感器保持最新值、时刻按采样间隔外推 */
  function featAt(ctx, i, doArr) {
    const F = ctx.F, x = new Float64Array(F);
    for (let c = 0; c < ctx.ch.length; c++) { const k = ctx.ch[c], j = i < ctx.n ? i : ctx.n - 1; x[c] = (c === 0 && doArr) ? doArr[i] : ctx.Z[k][j]; }
    if (ctx.useTime) {
      const tod = i < ctx.n ? ctx.todMin[i] : ((ctx.todMin[ctx.n - 1] + ctx.stepMin * (i - ctx.n + 1)) % 1440 + 1440) % 1440, a = 2 * Math.PI * tod / 1440;
      x[F - 2] = Math.sin(a); x[F - 1] = Math.cos(a);
    }
    return x;
  }
  const win = (ctx, L, t, doArr) => { const w = new Array(L); for (let k = 0; k < L; k++) w[k] = featAt(ctx, t - L + k, doArr); return w; };

  /** ARIMA 只依赖溶解氧训练段拟合 */
  function fitArima(ctx) { return D.arimaFit(Array.from(ctx.z.slice(0, ctx.nTrain))); }
  /** 各模型的预测目标：纯神经网络学一阶增量，混合模型学「ARIMA 残差 − 多传感器线性旁路」之后剩余的非线性残差（其余传感器通道保持 z 分数） */
  function seriesFor(ctx, spec, arima, tEnd) {
    if (spec.kind !== 'hybrid') return { r: ctx.z, ap: null };
    const ap = D.arimaApply(arima, tEnd ? ctx.z.slice(0, tEnd) : ctx.z), r = new Float64Array(tEnd || ctx.n);
    for (let t = 0; t < r.length; t++) r[t] = ctx.z[t] - ap[t];
    return { r, ap };
  }
  /** 训练 / 验证窗口；纯神经网络学习一阶增量（Δz = z_t − z_{t−1}），预测时再加回上一时刻取值 */
  function windowsOf(ctx, r, from, to, diff) {
    const X = [], Y = [];
    for (let t = Math.max(ctx.L, from); t < to; t++) { X.push(win(ctx, ctx.L, t, r === ctx.z ? null : r)); Y.push(diff ? r[t] - r[t - 1] : r[t]); }
    return { X, Y: Float64Array.from(Y) };
  }
  function netOf(trained) {
    if (!trained.net || trained._net) return trained._net;
    trained._net = D.netFromJSON(D.buildArch(trained.arch, trained.hp, trained.seed, trained.F || 1), trained.net);
    return trained._net;
  }
  const predictNet = (trained, X) => { const net = netOf(trained), out = new Float64Array(X.length);
    for (let i = 0; i < X.length; i++) out[i] = net.forward(X[i], false)[0]; return out; };

  /**
 * 训练单个模型（训练集拟合 · 验证集早停）
 * opts: { async, epochs, patience, woaWhales, woaIters, woaEpochs, maxPerEpoch, monitorCap, onProgress(stage, info), yieldFn }
 * 预算见 BUDGET（域内端侧训练与离线预训练共用同一预设，结果可复现）
 */
  async function fit(ctx, key, opts) {
    opts = opts || {};
    const spec = D.SPECS[key], idx = KEYS.indexOf(key), seed = SEED0 + idx * 7, t0 = Date.now();
    const rep = (stage, info) => { if (opts.onProgress) try { opts.onProgress(stage, info || {}); } catch (e) {} };
    const yieldFn = opts.yieldFn || (async () => {});
    const arima = spec.kind === 'arima' || spec.kind === 'hybrid' ? fitArima(ctx) : null;
    const base = { key, arch: spec.arch || null, seed, F: ctx.F, ch: ctx.ch.slice(), useTime: ctx.useTime, arima: arima ? { p: arima.p, d: arima.d, q: arima.q, c: arima.c, phi: arima.phi, theta: arima.theta, sigma2: arima.sigma2, aic: arima.aic } : null };
    if (spec.kind === 'arima') return Object.assign(base, { hp: {}, params: Object.keys(arima.phi).length + arima.theta.length + 1, timeMs: Date.now() - t0, note: 'AIC 选定 order=(' + arima.p + ',' + arima.d + ',' + arima.q + ')' });
    // 简约线性候选：全域通道的整段窗口 → 溶氧一阶增量，岭回归闭式解（只用训练集），无迭代训练
    if (spec.kind === 'linear') {
      rep('linear', { lambda: 1e-2 });
      const W = windowsOf(ctx, ctx.z, 0, ctx.nTrain, true), lin = D.fitARLinear(W.X, W.Y, 1e-2);
      return Object.assign(base, { lin: { w: Array.from(lin.w), T: lin.T, f: lin.f }, hp: { lambda: 1e-2 }, params: lin.w.length, timeMs: Date.now() - t0, note: '岭回归 λ=1e-2，闭式解' });
    }

    const { r } = seriesFor(ctx, spec, arima), diff = spec.kind === 'nn';
    const W = windowsOf(ctx, r, 0, ctx.nTrain, diff);               // 训练集窗口
    const V = windowsOf(ctx, r, ctx.nTrain, ctx.nValEnd, diff);      // 独立验证集窗口
    // 混合模型的多传感器线性旁路：只用训练集窗口做岭回归（闭式解），把「可用线性关系解释的残差」先提走，
    // 神经网络只学习线性旁路之外的非线性残差——线性关系无需网络慢慢去学，训练更快更稳；
    // 若剩余残差是噪声，网络输出趋近 0，不会损害稳定性。
    let lin = null, lpV = null;
    if (spec.kind === 'hybrid') {
      lin = D.fitARLinear(W.X, W.Y, 1e-2);
      const lpW = D.predictARLinear(lin, W.X); lpV = D.predictARLinear(lin, V.X);
      W.Y = Float64Array.from(W.Y, (y, i) => y - lpW[i]); V.Y = Float64Array.from(V.Y, (y, i) => y - lpV[i]);
    }
    const cap = Math.max(64, opts.maxPerEpoch || 900);              // 每轮最多更新的窗口数（与数据量解耦）
    // 早停监控子集：验证集窗口超过 monitorCap 时按等距抽取，降低每轮的验证开销；
    // 早停回滚后，最终指标仍在完整验证集上求解（见 fitted / evaluateAll）
    const vmCap = Math.max(64, opts.monitorCap || 240), vSkip = Math.max(1, Math.ceil(V.X.length / vmCap)), VM = { X: [], Y: [] };
    const vmIdx = []; for (let i = 0; i < V.X.length; i += vSkip) { VM.X.push(V.X[i]); VM.Y.push(V.Y[i]); vmIdx.push(i); }
    const monitored = VM.X.length < V.X.length;
    const run = async (hp, epochs, patience, onEpoch) => {
      const net = D.buildArch(spec.arch, hp, seed, ctx.F), o = { epochs, patience, batch: opts.batch || hp.batch || 32, lr: opts.lr || 1e-3, onEpoch, valX: VM.X, valY: VM.Y, maxPerEpoch: cap, seed };
      const hist = opts.async ? await D.train(net, W.X, W.Y, o) : D.trainSync(net, W.X, W.Y, o);
      return { net, hist };
    };
    let hp = Object.assign({}, spec.defaultHp), woa = null, evals = 0;

    if (spec.woa) {                                        // WOA 超参数寻优（适应度 = 验证集损失 + 复杂度惩罚）
      const sp = D.SPACE[spec.woa], cache = {};
      const fitness = async x => {
        const h = sp.decode(x), sig = JSON.stringify(h);
        if (cache[sig] !== undefined) { rep('woa-cache', { hp: h, val: cache[sig] }); return cache[sig]; }
        const { net, hist } = await run(h, opts.woaEpochs || 8, 99, null);
        const val = hist.history.valLoss[hist.history.valLoss.length - 1] + 0.003 * net.count() / 1000;
        cache[sig] = val; evals++;
        rep('woa', { hp: h, val, params: net.count(), evals });
        await yieldFn();
        return val;
      };
      const w = new D.WOA(sp.lb, sp.ub, sp.lb.length, fitness, opts.woaWhales || 3, opts.woaIters || 3);
      const res = await w.opt((it, f) => rep('woa-iter', { iter: it, best: f }));
      hp = sp.decode(res.best); woa = { curve: res.curve, best: Array.from(res.best), evals, bestVal: res.bestF };
      rep('woa-done', { hp, evals });
    }
    const onEp = async (ep, l, v) => { rep('epoch', { epoch: ep, loss: l, val: v, hp }); await yieldFn(); };
    const { net, hist } = await run(hp, opts.epochs || 60, opts.patience == null ? 10 : opts.patience, onEp);
    // 神经网络修正项的调配系数 α：在验证集（早停监控子集）上做一元最小二乘 ŷ = 线性部分 + α·网络输出，截断到 [0, 1]。
    // 网络确有贡献 → α 趋近 1；剩余残差只是噪声 → α 趋近 0，混合模型平滑退化为线性模型，不会因网络「硬加噪声」而变差。
    let alpha = 1;
    if (lin) {
      const np = predictNet({ net: D.netToJSON(net), arch: spec.arch, hp, seed, F: ctx.F }, VM.X);
      let sxy = 0, sxx = 0;
      for (let i = 0; i < np.length; i++) { const t = V.Y[vmIdx[i]]; sxy += np[i] * t; sxx += np[i] * np[i]; }
      alpha = sxx > 1e-18 ? Math.max(0, Math.min(1, sxy / sxx)) : 0;
      base.alpha = alpha;
    }
    return Object.assign(base, { hp, alpha, lin: lin ? { w: Array.from(lin.w), T: lin.T, f: lin.f } : null, params: net.count() + (lin ? lin.w.length : 0), net: D.netToJSON(net), history: { loss: hist.history.loss, valLoss: hist.history.valLoss },
      epochs: hist.epochs, bestEpoch: hist.bestEpoch, bestVal: hist.bestVal, woa, nTrain: W.Y.length, nVal: V.Y.length, nMonitor: VM.Y.length, monitored, maxPerEpoch: Math.min(cap, W.Y.length), budget: Object.assign({}, BUDGET.full, { epochs: opts.epochs || 60, patience: opts.patience == null ? 10 : opts.patience, maxPerEpoch: Math.min(cap, W.Y.length), monitorCap: vmCap, woaWhales: opts.woaWhales || 3, woaIters: opts.woaIters || 3, woaEpochs: opts.woaEpochs || 8 }), timeMs: Date.now() - t0 });
  }

  /** 一步预测（标准化尺度）：训练段按等距抽样（未算处为 NaN），验证 / 测试段全量滚动一步预测 */
  function fitted(ctx, trained) {
    const spec = D.SPECS[trained.key], out = new Float64Array(ctx.n).fill(NaN);
    if (spec.kind === 'arima') return D.arimaApply(trained.arima, ctx.z);
    if (spec.kind === 'linear') {
      const idx2 = []; for (let t = ctx.L; t < ctx.nTrain; t += ctx.trainStride) idx2.push(t); for (let t = ctx.nTrain; t < ctx.n; t++) idx2.push(t);
      const X2 = idx2.map(t => win(ctx, ctx.L, t)), p2 = D.predictARLinear(trained.lin, X2);
      idx2.forEach((t, i) => { out[t] = ctx.z[t - 1] + p2[i]; }); return out;
    }
    const arima = trained.arima, { r, ap } = seriesFor(ctx, spec, arima), diff = spec.kind === 'nn';
    const stride = ctx.trainStride || 1, idx = [];
    for (let t = ctx.L; t < ctx.nTrain; t += stride) idx.push(t);
    for (let t = ctx.nTrain; t < ctx.n; t++) idx.push(t);
    const X = idx.map(t => win(ctx, ctx.L, t, r === ctx.z ? null : r)), p = predictNet(trained, X);
    const lp = trained.lin ? D.predictARLinear(trained.lin, X) : null;
    const al = trained.alpha == null ? 1 : trained.alpha;
    for (let i = 0; i < idx.length; i++) out[idx[i]] = al * p[i] + (ap ? ap[idx[i]] : diff ? ctx.z[idx[i] - 1] : 0) + (lp ? lp[i] : 0);
    return out;
  }
  /** 供多步滚动反复取窗：溶氧通道用传入的历史数组（z 或 ARIMA 残差），其余传感器保持最新值、时刻特征按采样间隔外推 */
  function winOf(hist, ctx) {
    const L = ctx.L, t = hist.length, off = t - ctx.n, w = new Array(L);
    for (let k = 0; k < L; k++) w[k] = featAt(ctx, t - L + k).map((v, c) => c === 0 ? hist[t - L + k] : v);
    return w;
  }
  /** 以序列前 tEnd 个点为历史，多步滚动预测 H 步（标准化尺度） */
  function forecastFrom(ctx, trained, tEnd, H) {
    const spec = D.SPECS[trained.key];
    if (spec.kind === 'arima') return Float64Array.from(D.arimaRoll(trained.arima, ctx.z.slice(0, tEnd), H));
    if (spec.kind === 'linear') {
      const hist = Array.from(ctx.z.slice(0, tEnd)), out = new Float64Array(H);
      for (let h = 0; h < H; h++) { const v = hist[hist.length - 1] + D.predictARLinear(trained.lin, [winOf(hist, ctx)])[0]; hist.push(v); out[h] = v; }
      return out;
    }
    if (spec.kind === 'nn') {
      const net = netOf(trained), hist = Array.from(ctx.z.slice(0, tEnd)), out = new Float64Array(H);
      for (let h = 0; h < H; h++) { const p = net.forward(winOf(hist, ctx), false)[0]; const v = hist[hist.length - 1] + p; hist.push(v); out[h] = v; }
      return out;
    }
    const net = netOf(trained), A = D.arimaRoll(trained.arima, ctx.z.slice(0, tEnd), H), { r } = seriesFor(ctx, spec, trained.arima, tEnd);
    const hist = Array.from(r), out = new Float64Array(H);
    for (let h = 0; h < H; h++) { const w = winOf(hist, ctx), l = trained.lin ? D.predictARLinear(trained.lin, [w])[0] : 0, p = l + (trained.alpha == null ? 1 : trained.alpha) * net.forward(w, false)[0]; hist.push(p); out[h] = p + A[h]; }
    return out;
  }
  /** 多步滚动预测（标准化尺度），H 步：以全域数据为历史 */
  function forecast(ctx, trained, H) { return forecastFrom(ctx, trained, ctx.n, H); }

  /** 多步滚动回测：在 [from, to) 内每 H 步设一个预测起点，各预测 H 步（原始单位 mg/L） */
  function rollBacktest(ctx, trained, from, to, H, predictFrom) {
    H = H || MS_H;
    let se = 0, ae = 0, n = 0;
    for (let s = from; s + H <= to; s += H) {
      const p = predictFrom ? predictFrom(s, H) : Float64Array.from(forecastFrom(ctx, trained, s, H), v => v * ctx.sd + ctx.mu);
      for (let h = 0; h < H; h++) { const e = p[h] - ctx.values[s + h]; se += e * e; ae += Math.abs(e); n++; }
    }
    return { rmse: n ? Math.sqrt(se / n) : null, mae: n ? ae / n : null, n, horizon: H, origins: Math.floor((to - from) / H) };
  }

  /** 以任意历史窗口做一步预测（标准化尺度），供归因分析反复调用；zDo 为窗口内的溶氧 z 序列（混合模型求解 ARIMA 线性项用） */
  function stepFromWindow(ctx, trained, W, zDo) {
    const spec = D.SPECS[trained.key];
    if (spec.kind === 'nn') return W[W.length - 1][0] + netOf(trained).forward(W, false)[0];
    if (spec.kind === 'linear') return W[W.length - 1][0] + D.predictARLinear(trained.lin, [W])[0];
    const ap = D.arimaApply(trained.arima, zDo || Float64Array.from(W, v => v[0]));
    return ap[W.length - 1] + (trained.lin ? D.predictARLinear(trained.lin, [W])[0] : 0) + (trained.alpha == null ? 1 : trained.alpha) * netOf(trained).forward(W, false)[0];
  }

  /** 评价指标（原始单位 mg/L）：MAE / RMSE / MAPE / R² / 工程可用率（误差 ≤ 0.3 mg/L 的占比）；step > 1 时按等距抽样评估 */
  function metrics(y, p, from, to, step) {
    to = to == null ? y.length : to; step = step || 1;
    let n = 0, ybar = 0;
    for (let t = from; t < to; t += step) { ybar += y[t]; n++; }
    ybar = n ? ybar / n : 0; n = 0;
    let ae = 0, se = 0, ape = 0, ok = 0, sst = 0;
    for (let t = from; t < to; t += step) { const e = p[t] - y[t]; ae += Math.abs(e); se += e * e; ape += Math.abs(e / y[t]); if (Math.abs(e) <= 0.3) ok++; sst += (y[t] - ybar) ** 2; n++; }
    return { mae: ae / n, rmse: Math.sqrt(se / n), mape: ape / n * 100, r2: sst > 0 ? 1 - se / sst : 0, usable: ok / n * 100, n, sse: se };
  }
  /** 信息准则（训练集）：k = 自由参数个数，n = 训练样本数 */
  function infoCrit(sets, params) {
    const n = sets.train.n, s = Math.max(sets.train.sse, 1e-12) / Math.max(1, n), k = params + 1;
    return { aic: n * Math.log(s) + 2 * k, bic: n * Math.log(s) + k * Math.log(n) };
  }

  /* ================= 解释：传感器 Shapley + 三时间切片 Shapley + 逐滞后遮挡 =================
   * 玩家 = 每一路在岗传感器的整段历史 + 时刻节律（共 P 路，精确枚举 2^P 个联盟；P ≤ 6 → ≤ 64 次前向） */
  function explain(ctx, trained, t) {
    const L = ctx.L, spec = D.SPECS[trained.key], diff = spec.kind === 'nn' || spec.kind === 'linear', { r } = seriesFor(ctx, spec, trained.arima);
    const W = win(ctx, L, t, diff ? null : r), zDo = Float64Array.from({ length: L }, (_, k) => ctx.z[t - L + k]);
    const k = L / 3, chN = ctx.ch.length;
    const F = keep => stepFromWindow(ctx, trained, W.map(vec => { const u = Float64Array.from(vec); for (let c = 0; c < ctx.F; c++) if (!keep[c]) u[c] = 0; return u; }), zDo);
    const all = []; for (let c = 0; c < ctx.F; c++) all[c] = true;
    const fAll = F(all), f0 = F([]);
    // ① 传感器 Shapley
    const players = ctx.ch.concat(ctx.useTime ? ['time'] : []), P = players.length, chOf = players.map(p => p === 'time' ? [chN, chN + 1] : [ctx.ch.indexOf(p)]);
    const fv = new Float64Array(1 << P);
    for (let m = 0; m < (1 << P); m++) { const keep = new Uint8Array(ctx.F); for (let i = 0; i < P; i++) if (m >> i & 1) chOf[i].forEach(c => { keep[c] = 1; }); fv[m] = F(keep); }   // keep[c] 按「通道是否在联盟内」置 1（不能径直用通道号当数组元素）
    const phiP = players.map((_, i) => { let s = 0; for (let m = 0; m < (1 << P); m++) { if (m >> i & 1) continue; const sz = popcnt(m); s += fact(sz) * fact(P - sz - 1) / fact(P) * (fv[m | 1 << i] - fv[m]); } return s; });
    // ② 三时间切片 Shapley（远 / 中 / 近，覆盖全域通道）
    const Fs = use => stepFromWindow(ctx, trained, W.map((vec, s) => Float64Array.from(vec, v => use[Math.min(2, Math.floor(s / k))] ? v : 0)), zDo);
    const fsAll = Fs([1, 1, 1]), fs0 = Fs([0, 0, 0]), phiS = [0, 0, 0];
    const one = i => [i === 0, i === 1, i === 2], two = (i, j) => [i === 0 || j === 0, i === 1 || j === 1, i === 2 || j === 2];
    for (let i = 0; i < 3; i++) { const o = [0, 1, 2].filter(x => x !== i); phiS[i] = (1 / 3) * (Fs(one(i)) - fs0) + (1 / 6) * (Fs(two(i, o[0])) - Fs(one(o[0]))) + (1 / 6) * (Fs(two(i, o[1])) - Fs(one(o[1]))) + (1 / 3) * (fsAll - Fs(two(o[0], o[1]))); }
    // ③ 逐滞后遮挡（只遮溶氧通道）
    const occ = [];
    for (let i = 0; i < L; i++) { const keep = all.slice(); occ.push(stepFromWindow(ctx, trained, W.map((vec, s) => { const u = Float64Array.from(vec); if (s === i) u[0] = 0; return u; }), zDo) - fAll); void keep; }
    const last = Array.from(W).slice(-6).map(v => v[0]);
    return { t, L, fAll, f0, base: f0 * ctx.sd + ctx.mu, pred: fAll * ctx.sd + ctx.mu, playerZ: phiP,
      phiZ: phiS, occZ: occ, occ: occ.map(v => v * ctx.sd), slope6: (last[5] - last[0]) * ctx.sd, level: W[L - 1][0] * ctx.sd + ctx.mu, trueNext: ctx.values[t] == null ? null : ctx.values[t] };
  }
  /** 把 Shapley 值缩放到可加（pred − base），整理为可径直展示的归因结果 */
  function finalizeExp(ex, ctx) {
    const target = ex.pred - ex.base, names = ['远端（3~4 小时前）', '中段（1.5~3 小时前）', '近端（0~1.5 小时前）'];
    const totZ = ex.phiZ.reduce((a, b) => a + b, 0), k = totZ ? target / totZ : 0, phi = ex.phiZ.map(v => v * k);
    const abs = phi.reduce((a, b) => a + Math.abs(b), 0) || 1;
    const players = (ctx ? ctx.ch.concat(ctx.useTime ? ['time'] : []) : ex.ch || []).map((key, i) => ({ key, phiZ: ex.playerZ[i] }));
    const totP = players.reduce((a, p) => a + p.phiZ, 0), kp = totP ? target / totP : 0;
    const absP = players.reduce((a, p) => a + Math.abs(p.phiZ * kp), 0) || 1;
    ex.phi = phi; ex.target = target; ex.ch = players.map(p => p.key);
    ex.slivers = names.map((name, i) => ({ name, phi: phi[i], share: Math.abs(phi[i]) / abs, occ: ex.occ.slice(i * ex.L / 3, (i + 1) * ex.L / 3) }));
    ex.players = players.map(p => { const S = sensorOf(p.key), v = p.phiZ * kp; return { key: p.key, name: S ? S.name : '时刻节律', phi: v, share: Math.abs(v) / absP, color: SENSOR_COLORS[p.key] }; });
    return ex;
  }
  /** 传感器耦合矩阵：训练段各通道原始值的 Pearson 相关（一阶差分后） */
  function corrMatrix(ctx) {
    const K = ctx.ch.length, m = [], d = ctx.ch.map(k => { const a = ctx.raw[k], o = new Float64Array(ctx.nTrain - 1); for (let i = 0; i < o.length; i++) o[i] = a[i + 1] - a[i]; return o; });
    const cor = (a, b) => { const n = a.length, ma = mean(Array.from(a)), mb = mean(Array.from(b)); let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; } return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0; };
    for (let i = 0; i < K; i++) { m.push([]); for (let j = 0; j < K; j++) m[i].push(i === j ? 1 : cor(d[i], d[j])); }
    return { names: ctx.ch.map(k => sensorOf(k).name), keys: ctx.ch.slice(), m };
  }

  /* ================= 基线（只用训练集拟合） ================= */
  function baselines(ctx) {
    const out = {};
    const p = new Float64Array(ctx.n); for (let t = 1; t < ctx.n; t++) p[t] = ctx.z[t - 1]; p[0] = ctx.z[0];
    out.Persistence = { key: 'Persistence', name: '持续性基线', fitted: p, forecastFrom: (tEnd, H) => Float64Array.from({ length: H }, () => ctx.z[tEnd - 1]), forecast: H => out.Persistence.forecastFrom(ctx.n, H) };
    // 多传感器线性自回归（岭回归径直多步）已升为正式候选 MS-LR，参与验证集选型；参照基线只保留持续性
    return out;
  }

  /* ================= 选型准则（验证集上评分；权重之和 = 1） =================
   * 「预警命中」单列一项：预警系统最关心「该报的报没报」，它与 RMSE 并不等价 */
  const CRIT = [
    { key: 'rmse', short: 'RMSE', label: '验证集 一步预测 RMSE（mg/L）', weight: 0.25, dir: -1, fmt: v => v.toFixed(3), get: r => r.sets.val.rmse },
    { key: 'ms', short: '多步RMSE', label: '验证集 6 步滚动回测 RMSE（mg/L）', weight: 0.15, dir: -1, fmt: v => v.toFixed(3), get: r => r.ms.val.rmse },
    { key: 'mae', short: 'MAE', label: '验证集 平均绝对误差（mg/L）', weight: 0.10, dir: -1, fmt: v => v.toFixed(3), get: r => r.sets.val.mae },
    { key: 'r2', short: 'R²', label: '验证集 决定系数', weight: 0.05, dir: 1, fmt: v => v.toFixed(2), get: r => r.sets.val.r2 },
    { key: 'usable', short: '可用率', label: '验证集 工程可用率（误差 ≤ 0.3 mg/L，%）', weight: 0.10, dir: 1, fmt: v => v.toFixed(0), get: r => r.sets.val.usable },
    { key: 'gap', short: '泛化差距', label: '泛化差距 = 验证 RMSE / 训练 RMSE（越接近 1 越稳定）', weight: 0.10, dir: -1, fmt: v => v.toFixed(2), get: r => r.sets.val.rmse / Math.max(1e-9, r.sets.train.rmse) },
    { key: 'bic', short: 'BIC', label: '贝叶斯信息准则（训练集，越小越简约；按极差归一化）', weight: 0.05, dir: -1, norm: 'range', fmt: v => v.toFixed(0), get: r => r.ic.bic },
    { key: 'alert', short: '预警命中', label: '验证集 预警命中 F1（以预警线为界，6 步预报）', weight: 0.20, dir: 1, fmt: v => v.toFixed(2), get: r => r.alarm.val.f1 }
  ];
  /** 多准则加权评分：误差类准则按比值归一化（最优者 = 1，其余 = 最优值 ÷ 本值）；信息准则类（可为负）按极差归一化 */
  function scoreRows(rows, swap) {
    const list = rows.filter(r => !r.baseline), out = list.map(row => { const v = swap ? Object.assign({}, row, { sets: { train: row.sets.train, val: row.sets.test }, ms: { val: row.ms.test }, alarm: { val: row.alarm.test } }) : row; return { row: v, src: row, crit: {} }; });
    CRIT.forEach(c => {
      const vs = out.map(o => c.get(o.row)), best = c.dir < 0 ? Math.min(...vs) : Math.max(...vs);
      out.forEach((o, i) => { const v = vs[i], worst = c.dir < 0 ? Math.max(...vs) : Math.min(...vs);
        const s = c.norm === 'range' ? (worst === best ? 1 : (c.dir < 0 ? (worst - v) / (worst - best) : (v - worst) / (best - worst))) : (c.dir < 0 ? (best > 0 ? best / Math.max(v, 1e-12) : 1) : (best > 0 ? v / best : 1));
        o.crit[c.key] = { v, s: Math.max(0, Math.min(1, s)) }; });
    });
    const wsum = CRIT.reduce((a, c) => a + c.weight, 0);
    out.forEach(o => { o.score = CRIT.reduce((a, c) => a + c.weight * o.crit[c.key].s, 0) / wsum; });
    out.sort((a, b) => b.score - a.score).forEach((o, i) => { o.rank = i + 1; o.src[swap ? '_scoreTest' : '_score'] = o; });
    return out;
  }

  /* ================= 一键全流程（三集评估 + 多步回测 + 预警命中 + 选型） =================
   * cache[k] = { fitZ, fc72, ms:{val,test}, alarm:{[warn]:{val,test}} }：预训练缓存，同一数据指纹下免重算 */
  function evaluateAll(ctx, models, H, cache, warn) {
    const rows = [];
    warn = warn == null ? 5 : warn;
    const add = (key, name, fitZ, fcZ, extra) => {
      const fv = Float64Array.from(fitZ, v => v * ctx.sd + ctx.mu);
      const sets = { train: metrics(ctx.values, fv, ctx.L, ctx.nTrain, ctx.trainStride), val: metrics(ctx.values, fv, ctx.nTrain, ctx.nValEnd), test: metrics(ctx.values, fv, ctx.nValEnd, ctx.n) };
      rows.push(Object.assign({ key, name, fitted: fv, fc: Float64Array.from(fcZ, v => v * ctx.sd + ctx.mu), sets, metrics: sets.test }, extra || {}));
    };
    const msOf = fn => ({ val: rollBacktest(ctx, null, ctx.nTrain, ctx.nValEnd, MS_H, fn), test: rollBacktest(ctx, null, ctx.nValEnd, ctx.n, MS_H, fn) });
    KEYS.forEach(k => {
      if (!models[k]) return;
      const c = cache && cache[k], tr = Object.assign({}, models[k]);
      const fitZ = c && c.fitZ ? c.fitZ : fitted(ctx, tr);
      const fcZ = (c && c.fc72) ? c.fc72 : forecast(ctx, tr, 72);
      add(k, D.SPECS[k].name, fitZ, fcZ, { cat: D.SPECS[k].cat, params: models[k].params, timeMs: models[k].timeMs, bestEpoch: models[k].bestEpoch, epochs: models[k].epochs });
      const row = rows[rows.length - 1];
      row.ic = infoCrit(row.sets, models[k].params || 1);
      row.ms = c && c.ms ? c.ms : msOf((s, h) => Float64Array.from(forecastFrom(ctx, tr, s, h), v => v * ctx.sd + ctx.mu));
      const ac = c && c.alarm && c.alarm[warn];
      row.alarm = ac ? ac : { val: alarmStats(ctx, tr, ctx.nTrain, ctx.nValEnd, warn), test: alarmStats(ctx, tr, ctx.nValEnd, ctx.n, warn) };
    });
    const bl = baselines(ctx);
    Object.keys(bl).forEach(k => {
      add(k, bl[k].name, bl[k].fitted, bl[k].forecastFrom(ctx.n, 72), { cat: '参照基线', baseline: true, params: bl[k].params || 0 });
      const row = rows[rows.length - 1];
      row.ic = infoCrit(row.sets, row.params || 1);
      row.ms = msOf((s, h) => Float64Array.from(bl[k].forecastFrom(s, h), v => v * ctx.sd + ctx.mu));
      row.alarm = { val: alarmStats(ctx, bl[k], ctx.nTrain, ctx.nValEnd, warn), test: alarmStats(ctx, bl[k], ctx.nValEnd, ctx.n, warn) };
    });
    const scored = scoreRows(rows), best = scored[0].src;
    const testBest = rows.filter(r => !r.baseline).reduce((a, b) => b.sets.test.rmse < a.sets.test.rmse ? b : a);
    rows.forEach(r => { if (r !== best) r.dm = dmTest(ctx, r.fitted, best.fitted); });   // DM 检验（测试集）
    const bestBase = rows.filter(r => r.baseline).reduce((a, b) => b.sets.test.rmse < a.sets.test.rmse ? b : a);
    return { rows, best, scored, crit: CRIT, testBest, bestBase, testScored: scoreRows(rows, true), warn };
  }
  /* ================= 预警命中：以预警线为界统计命中 / 误报 / 漏报 =================
   * 每 stride 步设一个预警起点，向前预测 H 步：预报「H 步内跌破预警线」且实际跌破 → 命中（TP）；
   * 预报跌破但实际未跌破 → 误报（FP）；实际跌破但未预报 → 漏报（FN）。提前量 = 命中时距实际跌破的时间。
   * 预警线：在验证集 / 测试集上统计，以塘口设定的「预警溶氧」为界；验证集内若无低氧事件，则各模型该项均为 0（中性）。 */

  function alarmStats(ctx, trained, from, to, warn, H, stride) {
    H = H || MS_H; stride = stride || Math.max(1, Math.round(H / 2));
    const fc = (s, h) => trained && trained.forecastFrom ? Float64Array.from(trained.forecastFrom(s, h), v => v * ctx.sd + ctx.mu) : Float64Array.from(forecastFrom(ctx, trained, s, h), v => v * ctx.sd + ctx.mu);
    let tp = 0, fp = 0, fn = 0, tn = 0, lead = 0; const marks = [];
    for (let s = from; s + H <= to; s += stride) {
      const p = fc(s, H);
      let a = -1, e = -1;
      for (let h = 0; h < H; h++) { if (a < 0 && p[h] < warn) a = h; if (e < 0 && ctx.values[s + h] < warn) e = h; }
      if (a >= 0 && e >= 0) { tp++; lead += (e + 1) * ctx.stepMin; marks.push({ s, type: 'tp' }); }
      else if (a >= 0) { fp++; marks.push({ s, type: 'fp' }); } else if (e >= 0) { fn++; marks.push({ s, type: 'fn' }); } else tn++;
    }
    const P = tp + fp ? tp / (tp + fp) : 0, R = tp + fn ? tp / (tp + fn) : 0;
    return { tp, fp, fn, tn, precision: P, recall: R, f1: P + R ? 2 * P * R / (P + R) : 0, leadMin: tp ? lead / tp : null, events: tp + fn, alarms: tp + fp, n: tp + fp + fn + tn, horizon: H, warn, marks };
  }
  function dmTest(ctx, pA, pB) {
    const n = ctx.n - ctx.nValEnd, d = new Float64Array(n); let db = 0;
    for (let i = 0; i < n; i++) { const t = ctx.nValEnd + i; d[i] = Math.abs(ctx.values[t] - pA[t]) - Math.abs(ctx.values[t] - pB[t]); db += d[i]; }
    db /= n; let g0 = 0, g1 = 0;
    for (let i = 0; i < n; i++) g0 += (d[i] - db) ** 2; g0 /= n;
    for (let i = 1; i < n; i++) g1 += (d[i] - db) * (d[i - 1] - db); g1 /= n;
    const v = (g0 + 2 * g1) / n; if (v <= 1e-14) return 1;
    return 2 * (1 - cdf(Math.abs(db / Math.sqrt(v))));
  }
  function cdf(z) { const t = 1 / (1 + 0.2316419 * z), p = t * (0.3193815 + t * (-0.3565638 + t * (1.7814779 + t * (-1.8212564 + t * 1.3302744)))); return 1 - 0.3989423 * Math.exp(-z * z / 2) * p; }

  /** 预测区间：残差自助法（用验证 + 测试段的一步残差做递归扰动，N 条路径取 5%~95% 分位）
 *  同时返回每条路径的最低值，供域内统计「跌破预警线概率」 */
  function band(ctx, bestRow, H, paths) {
    const res = []; for (let t = ctx.nTrain; t < ctx.n; t++) res.push(bestRow.fitted[t] - ctx.values[t]);
    const r = D.rng(7), path = paths || 200, out = new Float64Array(H), lo = new Float64Array(H), hi = new Float64Array(H), minPath = new Float64Array(path);
    const sims = [];
    for (let p = 0; p < path; p++) {
      const s = []; let e = 0, mn = Infinity;
      for (let h = 0; h < H; h++) { e = 0.92 * e + res[Math.floor(r() * res.length)]; const v = bestRow.fc[h] + e; s.push(v); mn = Math.min(mn, v); }
      sims.push(s); minPath[p] = mn;
    }
    for (let h = 0; h < H; h++) {
      const col = sims.map(s => s[h]).sort((a, b) => a - b);
      lo[h] = col[Math.floor(0.05 * path)]; hi[h] = col[Math.floor(0.95 * path)]; out[h] = col[Math.floor(0.5 * path)];
    }
    return { lo, hi, med: out, minPath };
  }

  return { KEYS, CRIT, MS_H, L0, SPLIT, SENSORS, BUDGET, SENSOR_COLORS, sensorOf, inspect, prepare, todMinutes, build, splitBounds, fit, fitted, forecast, forecastFrom, winOf, rollBacktest, stepFromWindow,
    explain, finalizeExp, metrics, evaluateAll, band, baselines, corrMatrix, hashOf, netOf, dmTest, alarmStats };
});

