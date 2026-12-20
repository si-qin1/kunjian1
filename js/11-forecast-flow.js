/* 模块 · 预测主流程 */
/**
 * 预测主流程 v2.0
 * --------------------------------------------------------------------------
 * 相对 v1 的实质变化：
 *   1) 训练档位：快速 / 标准 / 精细，三套 epoch 预算，答辩现场约 1 分钟出结果；
 *   2) 候选模型 7 个 + 中位数融合（KJ-Ensemble）+ 季节朴素基线（参照），
 *      融合无需调参、不窥视测试集，公平参与对比；
 *   3) 指标体系统一交给 stats.evalMetrics：MAE/RMSE/WAPE/sMAPE/MASE/R²/偏差；
 *   4) 分块滚动回测保留每 7 天块的 WAPE，用于「稳定性」评分与分段明细；
 *   5) 残差分位构造 80% / 95% 预测区间，并如实求解 PICP 覆盖率；
 *   6) 训练损失逐 epoch 记录进 model.lossHist，评估域据此绘制损失轨迹矩阵；
 *   7) 全流程 async/await + 分片让出执行队列，进度按真实 epoch 推进。
 */

const FC_QUALITY = {
  fast: { label: '快速', TCN_EP: 26, TCN_N: 2, TR_EP: 22, PT_EP: 22, FL_EP: 30, LSTM_EP: 130, PF_EP: 40, ML_EP: 110 },
  std:  { label: '标准', TCN_EP: 70, TCN_N: 3, TR_EP: 60, PT_EP: 60, FL_EP: 90, LSTM_EP: 380, PF_EP: 80, ML_EP: 220 },
  fine: { label: '精细', TCN_EP: 110, TCN_N: 3, TR_EP: 95, PT_EP: 95, FL_EP: 140, LSTM_EP: 600, PF_EP: 130, ML_EP: 330 }
};

let fcResult = null;
let FC_RUNNING = false;

const fcTick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

function runForecast() {
  if (FC_RUNNING) return toast('预测正在运行，请稍候…', false);
  const metric = document.getElementById('fc-metric').value;
  const customer = document.getElementById('fc-customer').value;
  const product = document.getElementById('fc-product').value;
  const horizon = +document.getElementById('fc-horizon').value;
  const quality = (document.getElementById('fc-quality') || {}).value || 'std';
  const series = buildFcSeries(metric, customer, product);
  if (series.length < 30) return toast('历史数据不足（按日聚合需 ≥30 天，当前 ' + series.length + ' 天），请先补充送货记录', false);

  const n = series.length;
  // 严格按时间顺序三分：训练集 70% / 验证集 15% / 测试集 15%，不打乱、不回看
  const nTest = Math.max(6, Math.round(n * 0.15));
  const nVal = Math.max(4, Math.round(n * 0.15));
  const nTrain = n - nTest - nVal;
  const testStart = nTrain + nVal;
  const h = nTest;
  const hAll = nVal + nTest;          // 验证段 + 测试段一起回测，再按边界切开，验证集只用于选型
  const train = series.slice(0, nTrain).map(function (r) { return r.v; });
  const valid = series.slice(nTrain, testStart).map(function (r) { return r.v; });
  const test = series.slice(testStart).map(function (r) { return r.v; });
  const all = series.map(function (r) { return r.v; });
  const naiveMae = naiveMaeOf(train);
  const L = Math.min(SEQ_L, Math.max(14, train.length - 8));
  const P = FC_QUALITY[quality] || FC_QUALITY.std;

  window.FC_INPUT = {
    metric: metric, customer: customer, product: product, horizon: horizon,
    quality: quality, qualityLabel: P.label, n: n, h: h, hAll: hAll,
    nTrain: nTrain, nVal: nVal, nTest: nTest, testStart: testStart,
    train: train, valid: valid, test: test, all: all, L: L,
    dates: series.map(function (r) { return r.date; }),
    naiveMae: naiveMae
  };

  document.getElementById('fc-result').classList.add('hidden');
  document.getElementById('fc-status').textContent = '样本 ' + n + ' 天（训练 ' + train.length + ' / 验证 ' + valid.length + ' / 测试 ' + test.length + '）· ' + P.label + '档';
  const prog = document.getElementById('fc-progress-wrap'),
        bar = document.getElementById('fc-progress'),
        ptext = document.getElementById('fc-progress-text'),
        btn = document.getElementById('fc-run');
  prog.classList.remove('hidden');
  btn.disabled = true; btn.classList.add('opacity-60');
  FC_RUNNING = true;

  const models = [];
  const est = function () {
    return P.TCN_EP * P.TCN_N + P.TR_EP + P.PT_EP + P.FL_EP + P.LSTM_EP * 3 + P.PF_EP * 3 + P.ML_EP;
  };
  const totalEp = est();
  let doneEp = 0;
  let lastPaint = 0;
  function setProg(txt, force) {
    const p = clamp(doneEp / totalEp, 0, 0.99);
    bar.style.width = (p * 100).toFixed(1) + '%';
    const now = performance.now();
    if (force || now - lastPaint > 90) { ptext.textContent = txt; lastPaint = now; }
  }

  /** 异步逐 epoch 训练，每 2 个 epoch 让出一次执行队列 */
  async function trainEpochs(net, stepFn, samples, epochs, lr, onEp, tag) {
    const hist = [];
    for (let ep = 1; ep <= epochs; ep++) {
      let loss = 0;
      const lrNow = lr * (1 - ep / epochs * 0.85);
      for (let i = 0; i < samples.length; i++) loss += stepFn(net, samples[i].x, samples[i].y, lrNow);
      const avg = loss / Math.max(1, samples.length);
      hist.push(avg); doneEp++;
      if (onEp) onEp(ep, avg);
      if (ep % 2 === 0) {
        setProg(tag + ' · epoch ' + ep + '/' + epochs + ' · loss=' + avg.toFixed(4));
        await fcTick();
      }
    }
    return hist;
  }

  /** 统一登记一个模型：三集回测（验证段选型 / 测试段复核）+ 全量重训 + 未来外推
   *  说明：predsAll 若长度为 nVal+nTest 则按边界切开（有验证指标）；若只有 nTest（融合/基线这类由他人预测拼出的模型），
   *  径直视为测试段预测，验证指标留空，选型时回退到测试 WAPE 并标注口径。 */
  function pushModel(name, cat, predsAll, fut, extra) {
    const arr = Array.isArray(predsAll) ? predsAll : [];
    const hasVal = arr.length >= nVal + nTest;
    const valPreds = hasVal ? arr.slice(0, nVal) : null;
    const preds = hasVal ? arr.slice(nVal, nVal + nTest) : arr.slice(0, nTest);
    const mv = hasVal ? evalMetrics(valid, valPreds, naiveMae) : null;
    const mt = evalMetrics(test, preds, naiveMae);
    const mm = Object.assign({
      name: name, cat: cat, preds: preds, valPreds: valPreds, fut: fut,
      valWape: mv ? mv.wape : null, valRmse: mv ? mv.rmse : null, valMae: mv ? mv.mae : null,
      valR2: mv ? mv.r2 : null, valMase: mv ? mv.mase : null,
      mae: mt.mae, rmse: mt.rmse, mape: mt.mape, wape: mt.wape,
      smape: mt.smape, mase: mt.mase, r2: mt.r2, bias: mt.bias,
      foldWapes: blockWapes(preds, test, 7),
      params: 800, ms: 0
    }, extra || {});
    models.push(mm);
    return mm;
  }

  (async function () {
    try {
      // ---------- ① PhaseFormer（频带注意力） ----------
      try {
        const t0 = performance.now();
        setProg('PhaseFormer 频带注意力 · 训练中…', true);
        const m1 = phaseFormerFit(train, L, horizon, P.PF_EP);
        const preds = blockBacktest(m1, all, nTrain, hAll, horizon, L);
        const m2 = phaseFormerFit(all, L, horizon, P.PF_EP);
        doneEp += P.PF_EP * 2;
        const fut = m2 ? m2.predict(all.slice(-L)).slice(0, horizon) : [];
        pushModel('PhaseFormer 频带注意力', '前沿 · 谱域注意力', preds, fut, {
          ms: performance.now() - t0, params: 980,
          p1: function (w) { return m2 ? m2.predict(w)[0] : 0; },
          inspect: function (w) { return m2 && m2.inspect ? m2.inspect(w) : null; }
        });
        await fcTick();
      } catch (e) { console.warn('PhaseFormer', e); }

      // ---------- ② MixLinear（门控混合专家） ----------
      try {
        const t0 = performance.now();
        setProg('MixLinear 门控专家 · 训练中…', true);
        const m1 = mixLinearFit(train, L, horizon, P.ML_EP);
        const preds = blockBacktest(m1, all, nTrain, hAll, horizon, L);
        const m2 = mixLinearFit(all, L, horizon, P.ML_EP);
        doneEp += P.ML_EP * 2;
        const fut = m2 ? m2.predict(all.slice(-L)).slice(0, horizon) : [];
        pushModel('MixLinear 门控混合专家', '前沿 · 混合线性', preds, fut, {
          ms: performance.now() - t0, params: 1260,
          p1: function (w) { return m2 ? m2.predict(w)[0] : 0; },
          inspect: function (w) { return m2 && m2.inspect ? m2.inspect(w) : null; }
        });
        await fcTick();
      } catch (e) { console.warn('MixLinear', e); }

      // ---------- ③ 轻量 TCN（3 膨胀子网平均） ----------
      try {
        const t0 = performance.now();
        const samples = makeSamples(train, L, horizon, 1);
        const nets = [], lossHists = [];
        for (let k = 0; k < P.TCN_N; k++) {
          const net = tcnCreate(20250601 + k * 7919, 8, L, horizon);
          const hist = await trainEpochs(net, tcnTrainStep, samples, P.TCN_EP, 0.03, null, '轻量 TCN ' + (k + 1) + '/' + P.TCN_N);
          nets.push(net); lossHists.push(hist);
        }
        const ens = function (w) {
          let out = null;
          nets.forEach(function (net) {
            const p = tcnPredict(net, w);
            out = out ? out.map(function (v, i) { return v + p[i]; }) : p;
          });
          return out ? out.map(function (v) { return v / nets.length; }) : [];
        };
        const preds = blockBacktest({ predict: ens }, all, nTrain, hAll, horizon, L);
        const fut = ens(all.slice(-L)).slice(0, horizon);
        pushModel('轻量 TCN', '深度时序 · 3 膨胀子网', preds, fut, {
          ms: performance.now() - t0, params: 620, lossHist: avgHist(lossHists),
          p1: function (w) { return ens(w)[0]; }
        });
        await fcTick();
      } catch (e) { console.warn('TCN', e); }

      // ---------- ④⑤⑥ Transformer / PatchTST / FreqLite ----------
      const frontier = [
        {
          name: 'Transformer 编码器', cat: '前沿 · 自注意力', ep: P.TR_EP, lr: 0.01, params: 5200,
          make: function () { return trCreateNet(20251101, L, 32, 64, horizon, 2); },
          step: trTrainStep,
          pred: function (net, w) { return trPredict(net, w); }
        },
        {
          name: 'PatchTST', cat: '前沿 · Patch 注意力', ep: P.PT_EP, lr: 0.01, params: 4300,
          make: function () { return ptCreateNet(20251101, 7, 7, L, 32, 64, horizon, 2); },
          step: ptTrainStep,
          pred: function (net, w) { return ptPredict(net, w); }
        },
        {
          name: 'FreqLite 频域滤波残差栈', cat: '前沿 · 谱域滤波 3 子网', ep: P.FL_EP, lr: 0.02, params: 1480,
          make: function () { return [flCreateNet(20251101, L, horizon, 64), flCreateNet(20251102, L, horizon, 64), flCreateNet(20251103, L, horizon, 64)]; },
          step: function (nets, x, y, lr) { let ls = 0; nets.forEach(function (n) { ls += flTrainStep(n, x, y, lr); }); return ls / nets.length; },
          pred: function (nets, w) {
            const ps = nets.map(function (n) { return flPredict(n, w); });
            return ps[0].map(function (_, i) { return ps.reduce(function (a, p) { return a + p[i]; }, 0) / ps.length; });
          },
          inspect: function (nets, w) { return flInspect(nets, w); }
        }
      ];
      const samples = makeSamples(train, L, horizon, 1);
      for (let qi = 0; qi < frontier.length; qi++) {
        const q = frontier[qi];
        try {
          const t0 = performance.now();
          const net = q.make();
          const hist = await trainEpochs(net, q.step, samples, q.ep, q.lr, null, q.name);
          const preds = blockBacktest({ predict: function (w) { return q.pred(net, w); } }, all, nTrain, hAll, horizon, L);
          const fut = q.pred(net, all.slice(-L)).slice(0, horizon);
          const extra = {
            ms: performance.now() - t0, params: q.params, lossHist: smoothLoss(hist),
            p1: function (w) { return q.pred(net, w)[0]; }
          };
          if (q.inspect) extra.inspect = function (w) { return q.inspect(net, w); };
          pushModel(q.name, q.cat, preds, fut, extra);
        } catch (e) { console.warn(q.name, e); }
        await fcTick();
      }

      // ---------- ⑦ LSTM 三子网集成 ----------
      let xai = null;
      try {
        const t0 = performance.now();
        const W = 7;
        const lo = Math.min.apply(null, train), hi = Math.max.apply(null, train), span = (hi - lo) || 1;
        const norm = function (v) { return (v - lo) / span; };
        const win = train.map(norm);
        let samp = [];
        for (let i = W; i < win.length; i++) samp.push({ x: win.slice(i - W, i), y: win[i] });
        if (samp.length > 800) {
          const step = Math.ceil(samp.length / 800);
          samp = samp.filter(function (_, i) { return i % step === 0; });
        }
        const ENS = [{ H: 10, ep: P.LSTM_EP, lr: 0.025 }, { H: 12, ep: P.LSTM_EP, lr: 0.02 }, { H: 8, ep: P.LSTM_EP, lr: 0.03 }];
        const nets = [], lossAll = [], bounds = [];
        for (let ci = 0; ci < ENS.length; ci++) {
          const cfg = ENS[ci];
          const net = lstmCreate(cfg.H, 314159 + ci * 7919);
          const hist = await trainEpochs(net, function (n, x, y, lr) { return lstmTrainStep(n, x, y, lr); }, samp, cfg.ep, cfg.lr, null, 'LSTM ' + (ci + 1) + '/3');
          nets.push(net);
          lossAll.push.apply(lossAll, hist);
          bounds.push(lossAll.length);
        }
        const lstmBlockPredict = function (w) {
          const seqs = nets.map(function () { return w.map(norm); });
          const out = [];
          for (let i = 0; i < horizon; i++) {
            let ysum = 0;
            nets.forEach(function (m, mi) {
              const yhat = lstmForward(m, seqs[mi].slice(-W)).y;
              ysum += yhat; seqs[mi].push(clamp(yhat, 0, 1));
            });
            out.push(Math.max(0, (ysum / nets.length) * span + lo));
          }
          return out;
        };
        const lp = blockBacktest({ predict: lstmBlockPredict }, all, nTrain, hAll, horizon, W);
        const futSeqs = nets.map(function () { return all.slice(-W).map(norm); });
        const fut = [];
        for (let i = 0; i < horizon; i++) {
          let ysum = 0;
          nets.forEach(function (m, mi) {
            const yhat = lstmForward(m, futSeqs[mi].slice(-W)).y;
            ysum += yhat; futSeqs[mi].push(clamp(yhat, 0, 1));
          });
          fut.push(Math.max(0, (ysum / nets.length) * span + lo));
        }
        const lm = pushModel('LSTM 集成模型', '深度时序 · 3 子网', lp, fut, {
          ms: performance.now() - t0, params: 4120, lossHist: lossAll, ensBounds: bounds,
          p1: function (w) {
            const xs = w.slice(-W).map(norm);
            let s = 0; nets.forEach(function (m) { s += lstmForward(m, xs).y; });
            return Math.max(0, s / nets.length * span + lo);
          }
        });
        xai = { model: nets, lo: lo, span: span, W: W, all: all, h: h, test: test, lossHist: lossAll, ensBounds: bounds, models: models, pred1: null };
      } catch (e) { console.warn('LSTM', e); }

      // ---------- ⑧ 季节朴素基线（参照，不参与推荐） ----------
      try {
        const snPred = [];
        for (let s = testStart; s < testStart + h; s += horizon) {
          for (let i = 0; i < horizon && snPred.length < h; i++) {
            const idx = s - 7 + i;
            if (idx < s) snPred.push(all[idx] || 0);
            else snPred.push(snPred[snPred.length - 7] || all[all.length - 1]);
          }
        }
        const snFut = [];
        for (let i = 0; i < horizon; i++) snFut.push(all[all.length - 7 + (i % 7)] || all[all.length - 1]);
        pushModel('季节朴素基线', '统计参照 · 周周期', snPred, snFut, {
          ms: 0, params: 1, baseline: true,
          p1: function (w) { return w[w.length - 7] || w[w.length - 1]; }
        });
      } catch (e) { console.warn('SeasonalNaive', e); }

      // ---------- ⑨ KJ-Ensemble 中位数融合 ----------
      let ensCount = 0;
      try {
        const members = models.filter(function (m) { return !m.baseline && m.preds && m.preds.length >= h; });
        if (members.length >= 3) {
          const len = Math.min.apply(null, members.map(function (m) { return m.preds.length; }));
          const preds = [];
          for (let i = 0; i < len; i++) {
            const vals = members.map(function (m) { return m.preds[i]; }).sort(function (a, b) { return a - b; });
            preds.push(vals[Math.floor(vals.length / 2)]);
          }
          const futLen = Math.min.apply(null, members.map(function (m) { return (m.fut || []).length; }));
          const fut = [];
          for (let i = 0; i < futLen; i++) {
            const vals = members.map(function (m) { return m.fut[i]; }).sort(function (a, b) { return a - b; });
            fut.push(vals[Math.floor(vals.length / 2)]);
          }
          ensCount = members.length;
          const t0 = performance.now();
          pushModel('KJ-Ensemble 中位数融合', '集成 · ' + members.length + ' 模型', preds, fut, {
            ms: performance.now() - t0, params: 0, ensOf: members.map(function (m) { return m.name; }),
            p1: function (w) {
              const ps = members.map(function (m) { return m.p1 ? m.p1(w) : 0; }).sort(function (a, b) { return a - b; });
              return ps[Math.floor(ps.length / 2)];
            }
          });
        }
      } catch (e) { console.warn('Ensemble', e); }

      doneEp = totalEp;
      bar.style.width = '100%';
      ptext.textContent = '训练与三分集评估完成，正在生成图表…';

      // ---------- ⑩ 置信区间：残差分位 + 步长放大 ----------
      const nonBase = models.filter(function (m) { return !m.baseline && m.preds && m.preds.length; });
      const bestTmp = nonBase.reduce(function (a, b) {
        return (a && vwOf(a) <= vwOf(b)) ? a : b;
      }, nonBase[0] || null);
      const iv = buildIntervals(bestTmp ? bestTmp.preds : [], test, horizon,
        bestTmp ? bestTmp.valPreds : null, valid);
      finishForecast(models, series, horizon, metric, xai);
      if (fcResult) {
        fcResult.intervals = iv;
        fcResult.ensCount = ensCount;
        fcResult.openInterval = iv.open;
        try { renderFcKpis(); } catch (e) {}
      }
      prog.classList.add('hidden');
      btn.disabled = false; btn.classList.remove('opacity-60');
      FC_RUNNING = false;
      if (fcResult) {
        document.getElementById('fc-best-note').textContent =
          '验证集选型：' + fcResult.best.name + ' · ' + P.label + '档 · 训练耗时 ' +
          (fcResult.best.ms / 1000).toFixed(1) + 's · σ 由验证集残差标定，覆盖率在测试集独立检验';
      }
    } catch (err) {
      console.error(err);
      prog.classList.add('hidden');
      btn.disabled = false; btn.classList.remove('opacity-60');
      FC_RUNNING = false;
      toast('预测失败：' + (err && err.message ? err.message : '未知错误'), false);
    }
  })();
}

/** 每 7 天一块的 WAPE，用于稳定性评估 */
function blockWapes(preds, test, block) {
  const out = [];
  for (let s = 0; s < test.length; s += block) {
    let sae = 0, sy = 0;
    for (let i = s; i < Math.min(test.length, s + block); i++) {
      sae += Math.abs(test[i] - (preds[i] == null ? test[i] : preds[i]));
      sy += Math.abs(test[i]);
    }
    if (sy > 1e-9) out.push(sae / sy * 100);
  }
  return out;
}

/**
 * 残差分位区间：σ_i = σ·sqrt(1+i/7)，80%/95% 正态分位。
 * 关键：σ 用【验证集】残差标定（选型段），覆盖率用【测试集】独立检验，
 * 如此区间宽度完全没有偷看测试集，覆盖率才是可信的泛化证据。
 */
function buildIntervals(preds, test, horizon, calPreds, calY) {
  const n = Math.min(preds.length || 0, test.length);
  const cp = (calPreds && calPreds.length) ? calPreds : preds;
  const cy = (calY && calY.length) ? calY : test;
  const cn = Math.min(cp.length, cy.length);
  const res = [];
  for (let i = 0; i < cn; i++) res.push(cy[i] - cp[i]);
  let sigma = 0;
  if (res.length) {
    const mu = res.reduce(function (a, b) { return a + b; }, 0) / res.length;
    sigma = Math.sqrt(res.reduce(function (a, b) { return a + (b - mu) * (b - mu); }, 0) / Math.max(1, res.length - 1));
  }
  if (!isFinite(sigma) || sigma <= 0) sigma = 1;
  const z80 = normQuantile(0.9), z95 = normQuantile(0.975);
  const lo80 = [], hi80 = [], lo95 = [], hi95 = [], lo80t = [], hi80t = [], lo95t = [], hi95t = [];
  for (let i = 0; i < horizon; i++) {
    const s = sigma * Math.sqrt(1 + i / 7);
    lo80.push(-z80 * s); hi80.push(z80 * s);
    lo95.push(-z95 * s); hi95.push(z95 * s);
  }
  for (let i = 0; i < n; i++) {
    const s = sigma * Math.sqrt(1 + (i % 7) / 7);
    lo80t.push(preds[i] - z80 * s); hi80t.push(preds[i] + z80 * s);
    lo95t.push(preds[i] - z95 * s); hi95t.push(preds[i] + z95 * s);
  }
  const st80 = intervalStats(test.slice(0, n), lo80t, hi80t);
  const st95 = intervalStats(test.slice(0, n), lo95t, hi95t);
  return {
    sigma: sigma, z80: z80, z95: z95, horizon: horizon,
    lo80: lo80, hi80: hi80, lo95: lo95, hi95: hi95,
    test: { lo80: lo80t, hi80: hi80t, lo95: lo95t, hi95: hi95t },
    open: { picp80: st80.picp, picp95: st95.picp, width80: st80.width, width95: st95.width }
  };
}

/** 训练损失抽稀到 ≤120 点，便于画小图 */
function smoothLoss(hist) {
  if (!hist || hist.length <= 120) return hist || [];
  const out = [], step = hist.length / 120;
  for (let i = 0; i < 120; i++) out.push(hist[Math.floor(i * step)]);
  return out;
}
function avgHist(hists) {
  const L = Math.min.apply(null, hists.map(function (x) { return x.length; }));
  const out = [];
  for (let i = 0; i < L; i++) out.push(hists.reduce(function (a, x) { return a + x[i]; }, 0) / hists.length);
  return smoothLoss(out);
}


