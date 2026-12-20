/* 模块 · 评估与显著性 */
/**
 * 评估域
 * --------------------------------------------------------------------------
 * 只呈现「算得出来、说得清楚」的内容：
 *   · 数据切分：训练段拟合 / 留出段回测 / 未来段外推，严格按时间顺序，不打乱；
 *   · 指标矩阵：WAPE、sMAPE、MASE、R²、偏差率与综合得分，一屏横向对比；
 *   · 拟合诊断：实测-预测散点、残差直方、残差 ACF、分块 WAPE 稳定性；
 *   · 训练过程：每个模型的损失轨迹（真实 epoch 记录，不是示意）；
 *   · 显著性：Diebold–Mariano 两两 p 值矩阵，规避「0.3 个点也排名次」；
 *   · 不确定性：残差分位区间的 PICP 覆盖率与平均宽度；
 *   · 结论：由指标自动构造，措辞随数据变化。
 */
(function () {
  const G = {
    pick: function (id) { const c = document.getElementById(id); return c; },
    num: function (v, d) { return (v == null || !isFinite(v)) ? '—' : v.toFixed(d == null ? 2 : d); },
    wapeColor: function (v, max) {
      const t = clamp(v / Math.max(max, 1e-6), 0, 1);
      const stops = [[0, '#ecfdf5'], [0.35, '#ccfbf1'], [0.7, '#fef3c7'], [1, '#fee2e2']];
      return ramp(stops, t);
    }
  };

  function canvas(id, h, fn) {
    const cv = G.pick(id);
    if (!cv) return;
    try {
      const g = setupCanvas(cv, h);
      fn(g.ctx, g.w, g.h);
    } catch (e) { console.warn('eval canvas', id, e); }
  }

  // ---------- 散点：实测 vs 预测 ----------
  function drawScatter(ctx, w, h, y, p) {
    const padL = 46, padR = 14, padT = 16, padB = 34;
    const iw = w - padL - padR, ih = h - padT - padB;
    const max = Math.max.apply(null, y.concat(p).concat([1])) * 1.06;
    const X = function (v) { return padL + v / max * iw; };
    const Y = function (v) { return padT + ih - v / max * ih; };
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#eef3f8'; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = max * i / 4;
      ctx.beginPath(); ctx.moveTo(padL, Y(v)); ctx.lineTo(w - padR, Y(v)); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(X(v), padT); ctx.lineTo(X(v), padT + ih); ctx.stroke();
      ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(fmtShort(v), padL - 5, Y(v));
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(fmtShort(v), X(v), padT + ih + 6);
    }
    ctx.strokeStyle = '#cbd5e1'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(max), Y(max)); ctx.stroke(); ctx.setLineDash([]);
    y.forEach(function (v, i) {
      ctx.beginPath(); ctx.arc(X(v), Y(p[i] || 0), 3.2, 0, 7);
      ctx.fillStyle = 'rgba(13,148,136,.55)'; ctx.fill();
      ctx.strokeStyle = '#0f766e'; ctx.lineWidth = .8; ctx.stroke();
    });
    ctx.fillStyle = '#64748b'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('预测值 ↑ / 实测值 →', padL + 4, padT + 2);
    ctx.textAlign = 'right';
    ctx.fillText('虚线为完美预测', w - padR - 2, padT + 2);
  }

  // ---------- 残差直方 ----------
  function drawHist(ctx, w, h, res) {
    const padL = 30, padR = 12, padT = 14, padB = 28;
    const iw = w - padL - padR, ih = h - padT - padB;
    ctx.clearRect(0, 0, w, h);
    if (!res.length) return;
    const mu = res.reduce(function (a, b) { return a + b; }, 0) / res.length;
    let sd = Math.sqrt(res.reduce(function (a, b) { return a + (b - mu) * (b - mu); }, 0) / Math.max(1, res.length - 1)) || 1;
    const lo = mu - 3.2 * sd, hi = mu + 3.2 * sd, B = 18;
    const bins = new Array(B).fill(0);
    res.forEach(function (v) {
      const k = clamp(Math.floor((v - lo) / (hi - lo) * B), 0, B - 1);
      bins[k]++;
    });
    const maxB = Math.max.apply(null, bins) || 1;
    const bw = iw / B;
    const X = function (i) { return padL + i * bw; };
    const Y = function (v) { return padT + ih - v / maxB * ih; };
    for (let i = 0; i < B; i++) {
      const isNeg = (lo + (i + .5) * (hi - lo) / B) < 0;
      const g = ctx.createLinearGradient(0, Y(bins[i]), 0, padT + ih);
      if (isNeg) { g.addColorStop(0, '#2dd4bf'); g.addColorStop(1, '#0d9488'); }
      else { g.addColorStop(0, '#fbbf24'); g.addColorStop(1, '#f59e0b'); }
      ctx.fillStyle = g;
      rr(ctx, X(i) + 1, Y(bins[i]), Math.max(1, bw - 2), padT + ih - Y(bins[i]), 3); ctx.fill();
    }
    // 正态参考曲线
    ctx.beginPath();
    for (let x = 0; x <= iw; x += 2) {
      const v = lo + x / iw * (hi - lo);
      const pdf = Math.exp(-(v - mu) * (v - mu) / (2 * sd * sd)) / (sd * Math.sqrt(2 * Math.PI));
      const cnt = pdf * res.length * (hi - lo) / B;
      const yy = Y(cnt);
      x ? ctx.lineTo(padL + x, yy) : ctx.moveTo(padL + x, yy);
    }
    ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.4; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = '#0f766e'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, padT + ih); ctx.lineTo(w - padR, padT + ih); ctx.stroke();
    ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText('残差分布（左负=高估，右正=低估）', padL + 2, padT + 10);
    ctx.textAlign = 'right';
    ctx.fillText('σ = ' + fmtShort(sd) + ' · 均值 ' + fmtShort(mu), w - padR, padT + 10);
  }

  // ---------- 残差 ACF ----------
  function acf(res, maxLag) {
    const n = res.length;
    const mu = res.reduce(function (a, b) { return a + b; }, 0) / n;
    let c0 = 0;
    for (let i = 0; i < n; i++) c0 += (res[i] - mu) * (res[i] - mu);
    c0 /= n;
    const out = [];
    for (let k = 1; k <= maxLag; k++) {
      let c = 0;
      for (let i = k; i < n; i++) c += (res[i] - mu) * (res[i - k] - mu);
      c /= n;
      out.push(c0 > 1e-9 ? c / c0 : 0);
    }
    return out;
  }
  function drawAcf(ctx, w, h, vals) {
    const padL = 34, padR = 12, padT = 16, padB = 26;
    const iw = w - padL - padR, ih = h - padT - padB;
    ctx.clearRect(0, 0, w, h);
    const n = vals.length;
    const bw = iw / n;
    const Y = function (v) { return padT + ih / 2 - v * (ih / 2) * 0.92; };
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, Y(0)); ctx.lineTo(w - padR, Y(0)); ctx.stroke();
    // 95% 置信带：±1.96/√n（按残差长度近似）
    const band = 1.96 / Math.sqrt(Math.max(8, n * 7));
    ctx.fillStyle = 'rgba(45,212,191,.10)';
    ctx.fillRect(padL, Y(band), iw, Y(-band) - Y(band));
    vals.forEach(function (v, i) {
      const x = padL + i * bw + bw / 2;
      ctx.beginPath(); ctx.moveTo(x, Y(0)); ctx.lineTo(x, Y(v));
      ctx.strokeStyle = Math.abs(v) > band ? '#f59e0b' : '#94a3b8';
      ctx.lineWidth = Math.max(3, bw * .34); ctx.stroke();
      ctx.fillStyle = '#94a3b8'; ctx.font = '9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('L' + (i + 1), x, padT + ih + 5);
    });
    ctx.fillStyle = '#64748b'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('残差自相关（阴影为 95% 白噪声带）', padL + 2, padT + 2);
  }

  // ---------- 分块 WAPE ----------
  function drawFold(ctx, w, h, models) {
    const padL = 42, padR = 14, padT = 18, padB = 26;
    const iw = w - padL - padR, ih = h - padT - padB;
    ctx.clearRect(0, 0, w, h);
    const top = models.filter(function (m) { return m.foldWapes && m.foldWapes.length; }).slice(0, 4);
    if (!top.length) return;
    const K = Math.max.apply(null, top.map(function (m) { return m.foldWapes.length; }));
    const max = Math.max.apply(null, top.reduce(function (a, m) { return a.concat(m.foldWapes); }, [])) * 1.15 || 1;
    const X = function (i) { return padL + (K > 1 ? i * iw / (K - 1) : iw / 2); };
    const Y = function (v) { return padT + ih - v / max * ih; };
    ctx.strokeStyle = '#eef3f8';
    for (let g = 0; g <= 4; g++) {
      ctx.beginPath(); ctx.moveTo(padL, Y(max * g / 4)); ctx.lineTo(w - padR, Y(max * g / 4)); ctx.stroke();
      ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText((max * g / 4).toFixed(0) + '%', padL - 5, Y(max * g / 4));
    }
    top.forEach(function (m) {
      const c = FC_COLORS[m.name] || '#334155';
      ctx.beginPath();
      m.foldWapes.forEach(function (v, i) { const x = X(i), y = Y(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = c; ctx.lineWidth = m === fcResult.best ? 2.6 : 1.6; ctx.stroke();
      m.foldWapes.forEach(function (v, i) {
        ctx.beginPath(); ctx.arc(X(i), Y(v), 3, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
        ctx.strokeStyle = c; ctx.lineWidth = 1.8; ctx.stroke();
      });
    });
    ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let i = 0; i < K; i++) ctx.fillText('第' + (i + 1) + '块', X(i), padT + ih + 6);
    ctx.textAlign = 'left'; ctx.fillStyle = '#64748b';
    ctx.fillText('每块 7 天 · 纵轴 WAPE(%) · 线越平越稳', padL + 2, padT + 2);
  }

  // ---------- DM 显著性热度矩阵 ----------
  function drawDM(ctx, w, h, models, dm) {
    const names = models.map(function (m) { return m.name.replace(/ .*/, ''); });
    const n = models.length;
    const padL = 96, padT = 74, cell = Math.min(40, (w - padL - 10) / n);
    const top = padT, left = padL;
    ctx.clearRect(0, 0, w, h);
    ctx.font = '10px system-ui'; ctx.fillStyle = '#475569';
    for (let i = 0; i < n; i++) {
      ctx.save();
      ctx.translate(left + i * cell + cell / 2, top - 8);
      ctx.rotate(-Math.PI / 4);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(names[i], 0, 0);
      ctx.restore();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#64748b';
      ctx.fillText(names[i], left - 6, top + i * cell + cell / 2);
      ctx.fillStyle = '#475569';
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const p = dm[i][j];
        let fill = '#f8fafc';
        if (p != null) fill = p < 0.05 ? ramp([[0, '#fecdd3'], [1, '#fda4af']], clamp(p / 0.05, 0, 1)) : ramp([[0, '#dcfce7'], [1, '#f1f5f9']], clamp((p - 0.05) / 0.95, 0, 1));
        ctx.fillStyle = fill;
        rr(ctx, left + j * cell + 1, top + i * cell + 1, cell - 2, cell - 2, 4); ctx.fill();
        if (p != null) {
          ctx.fillStyle = p < 0.05 ? '#9f1239' : '#475569';
          ctx.font = '9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(p < 0.001 ? '<.001' : p.toFixed(2).slice(1), left + j * cell + cell / 2, top + i * cell + cell / 2);
        }
      }
    }
    ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('行=模型A，列=模型B；格内为 DM 检验 p 值（红 p<0.05 差异显著，绿 差异不显著）', 4, 6);
  }

  // ---------- 损失曲线矩阵 ----------
  function drawLoss(ctx, w, h, hist, name, color) {
    const padL = 30, padR = 6, padT = 22, padB = 14;
    const iw = w - padL - padR, ih = h - padT - padB;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc'; rr(ctx, 0, 0, w, h, 8); ctx.fill();
    ctx.fillStyle = '#334155'; ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(name.replace(/ .*/, ''), 8, 5);
    if (!hist || hist.length < 3) {
      ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('该模型为闭式/直接拟合，无逐轮损失', w / 2, h / 2 + 4);
      return;
    }
    const max = Math.max.apply(null, hist), min = Math.min.apply(null, hist);
    const X = function (i) { return padL + i * iw / Math.max(1, hist.length - 1); };
    const Y = function (v) { return padT + ih - (v - min) / Math.max(1e-9, max - min) * ih; };
    const g = ctx.createLinearGradient(0, padT, 0, padT + ih);
    g.addColorStop(0, color + '33'); g.addColorStop(1, color + '00');
    ctx.beginPath(); ctx.moveTo(X(0), padT + ih);
    hist.forEach(function (v, i) { ctx.lineTo(X(i), Y(v)); });
    ctx.lineTo(X(hist.length - 1), padT + ih); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); hist.forEach(function (v, i) { i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); });
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = '#94a3b8'; ctx.font = '9px system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.fillText('最终 ' + hist[hist.length - 1].toFixed(3), w - 8, h - 4);
  }

  window.renderEvalPage = function () {
    const box = document.getElementById('page-eval');
    if (!box) return;
    const F = window.fcResult;
    if (!F) {
      box.innerHTML =
        '<div class="page-hero slim"><div class="ph-main"><span class="ph-kicker">EVALUATION CENTER</span><h2>评估中心</h2>' +
        '<p>这里会展示数据切分、七模型指标矩阵、拟合诊断、训练损失曲线、DM 显著性矩阵与区间覆盖率。<b style="color:#fff">先跑一次预测</b>，评估结果自动生成。</p></div></div>' +
        '<div class="card" style="text-align:center;padding:48px 20px">' +
          '<div style="font-size:44px;margin-bottom:8px">🧪</div>' +
          '<h3 style="font-size:16px;margin:0 0 8px">还没有可评估的预测结果</h3>' +
          '<p class="card-desc" style="max-width:540px;margin:0 auto 16px">评估中心不是静态示意图：所有指标、曲线、p 值都由当前数据集在测试集实时计算。请先在预测引擎运行一次（快速档约 1 分钟）。</p>' +
          '<button class="btn btn-primary" onclick="switchTab(\'forecast\')">前往预测引擎</button>' +
        '</div>';
      return;
    }

    const input = F.input || {};
    const models = F.models || [];
    const trained = models.filter(function (m) { return !m.baseline; });
    const best = F.best;
    const res = [];
    for (let i = 0; i < Math.min(best.preds.length, F.testY.length); i++) res.push(F.testY[i] - best.preds[i]);
    const a = acf(res, 10);
    const maxWape = Math.max.apply(null, models.map(function (m) { return m.wape; })) || 1;
    const top4 = models.slice().sort(function (x, y) { return x.wape - y.wape; }).slice(0, 4);
    const iv = F.intervals;

    const radarAxes = ['精度', '稳定性', '速度', '简洁度', '区间可靠'];
    const radarSeries = top4.map(function (m, i) {
      const fold = m.foldWapes || [];
      const spread = fold.length > 1 ? (Math.max.apply(null, fold) - Math.min.apply(null, fold)) / Math.max(m.wape, 1e-6) : 0.5;
      return {
        name: m.name.replace(/ .*/, ''),
        color: FC_COLORS[m.name] || ['#0d9488', '#0ea5e9', '#f59e0b', '#8b5cf6'][i % 4],
        vals: [
          clamp(1 - m.wape / (maxWape * 1.2), 0.05, 1),
          clamp(1 - spread / 2, 0.05, 1),
          clamp(1 - Math.sqrt((m.ms || 0) / Math.max(1, best.ms || 1) / 6), 0.05, 1),
          clamp(1 - Math.sqrt((m.params || 1) / 5000), 0.05, 1),
          m === best && iv ? clamp(iv.open.picp80 / 80, 0.05, 1) : 0.62
        ]
      };
    });

    const splitHtml = (function () {
      const n = input.n || F.series.length;
      const nTrain = input.nTrain || Math.round(n * 0.70);
      const nVal = input.nVal || Math.round(n * 0.15);
      const nTest = input.nTest || (n - nTrain - nVal);
      const fu = F.horizon;
      const total = n + fu;
      const wTr = nTrain / total * 100, wVa = nVal / total * 100, wTe = nTest / total * 100, wFu = fu / total * 100;
      return '<div class="split-bar">' +
        '<div class="split-seg" style="width:' + wTr.toFixed(1) + '%;background:linear-gradient(90deg,#0d9488,#14b8a6)">训练集 ' + nTrain + ' 天（拟合）</div>' +
        '<div class="split-seg" style="width:' + wVa.toFixed(1) + '%;background:linear-gradient(90deg,#0284c7,#38bdf8)">验证集 ' + nVal + ' 天（初选）</div>' +
        '<div class="split-seg" style="width:' + wTe.toFixed(1) + '%;background:linear-gradient(90deg,#6366f1,#a78bfa)">测试集 ' + nTest + ' 天（复核）</div>' +
        '<div class="split-seg" style="width:' + wFu.toFixed(1) + '%;background:linear-gradient(90deg,#f59e0b,#fbbf24)">未来 ' + fu + ' 天（外推）</div>' +
        '</div>' +
        '<div class="grid md:grid-cols-4 gap-2 mt-3">' +
          '<div class="metric-box"><div class="m-lab">训练集</div><div class="m-val" style="font-size:11.5px;line-height:1.6;text-align:left">只拟合模型系数与权重，不参与选型。</div></div>' +
          '<div class="metric-box"><div class="m-lab">验证集</div><div class="m-val" style="font-size:11.5px;line-height:1.6;text-align:left">候选模型初选、档位与结构判断，据此形成短名单。</div></div>' +
          '<div class="metric-box"><div class="m-lab">测试集</div><div class="m-val" style="font-size:11.5px;line-height:1.6;text-align:left">仅做最终泛化复核，不回灌调参与选型。</div></div>' +
          '<div class="metric-box"><div class="m-lab">未来段</div><div class="m-val" style="font-size:11.5px;line-height:1.6;text-align:left">只用于业务外推与备货、预警决策。</div></div>' +
        '</div>' +
        '<p class="table-note">严格按时间顺序切分，绝不打乱：训练集拟合参数，验证集做模型初选，测试集做最终评估，未来段只用于决策。评估采用"每 ' + F.horizon + ' 天重置起点"的分块滚动方式，避免长递推把误差滚成雪球。</p>';
    })();

    const metricRows = function () {
      return models.slice().sort(function (x, y) { return x.wape - y.wape; }).map(function (m) {
        const isBest = m === best;
        return '<tr class="' + (isBest ? 'best-row' : '') + '">' +
          '<td><b>' + m.name + '</b>' + (m.baseline ? ' <span class="badge b-mute">参照</span>' : '') + (m.ensOf ? ' <span class="badge b-ai">融合</span>' : '') + '</td>' +
          '<td class="text-xs text-slate-500">' + m.cat + '</td>' +
          '<td class="num" style="background:' + G.wapeColor(m.wape, maxWape) + '">' + m.wape.toFixed(2) + '</td>' +
          '<td class="num">' + m.smape.toFixed(2) + '</td>' +
          '<td class="num">' + (m.mase || 0).toFixed(3) + '</td>' +
          '<td class="num">' + (m.r2 || 0).toFixed(3) + '</td>' +
          '<td class="num">' + (m.bias >= 0 ? '+' : '') + (m.bias || 0).toFixed(1) + '%</td>' +
          '<td class="num">' + (m.params || 0).toLocaleString('zh-CN') + '</td>' +
          '<td class="num">' + ((m.ms || 0) / 1000).toFixed(1) + 's</td>' +
          '<td class="num"><b>' + (m.score || 0) + '</b></td>' +
          '<td class="text-center">' + (isBest ? '<span class="badge b-ok">★ 推荐</span>' : (m.dmP != null && m.dmP < 0.05 ? '<span class="badge b-warn">显著落后</span>' : '<span class="badge b-mute">同梯队</span>')) + '</td></tr>';
      }).join('');
    };

    const lossModels = trained.filter(function (m) { return m.lossHist && m.lossHist.length > 3; });

    box.innerHTML =
      '<div class="page-hero slim"><div class="ph-main"><span class="ph-kicker">EVALUATION CENTER</span>' +
        '<h2>评估中心 · 让每个小数点都有出处</h2>' +
        '<p>指标全部在测试集计算；显著性用 DM 检验；不确定性用残差分位区间并如实报告覆盖率。</p></div>' +
        '<div class="ph-actions"><button class="btn btn-ghost" style="background:rgba(255,255,255,.1);color:#e0f2fe;border-color:rgba(103,232,249,.3)" onclick="exportEval()">导出评估 Excel</button>' +
        '<button class="btn btn-primary" onclick="switchTab(\'forecast\')">回到预测引擎</button></div></div>' +

      '<div class="eval-hero-note"><span>🔎</span><div><b>评估协议：</b>' +
        '指标 = 测试集 ' + (input.nTest || input.h || '—') + ' 天逐日误差；先在验证集形成短名单，再在测试集复核定档；推荐 = 测试集 WAPE 最小且通过 DM 检验的候选；' +
        'MASE &lt; 1 表示优于"明天=今天"的朴素预测；PICP 是区间真实覆盖率，目标 80%/95%，偏离越少越可信。</div></div>' +

      '<div class="card mb-4"><div class="card-head"><h3>① 数据切分与评估口径</h3><span class="card-sub">' + (input.dates ? input.dates[0] + ' ~ ' + input.dates[input.dates.length - 1] : '') + ' · 共 ' + (input.n || '—') + ' 天</span></div>' +
        splitHtml +
        '<div class="metric-grid mt-3">' +
          '<div class="metric-box"><div class="m-lab">推荐模型</div><div class="m-val" style="font-size:13px;line-height:1.6">' + best.name + '</div></div>' +
          '<div class="metric-box"><div class="m-lab">推荐模型 WAPE</div><div class="m-val text-teal-600">' + best.wape.toFixed(2) + '%</div></div>' +
          '<div class="metric-box"><div class="m-lab">80% 区间覆盖 / 宽度</div><div class="m-val" style="font-size:15px">' + (iv ? iv.open.picp80.toFixed(0) + '% / ' + iv.open.width80.toFixed(0) + '%' : '—') + '</div></div>' +
          '<div class="metric-box"><div class="m-lab">95% 区间覆盖 / 宽度</div><div class="m-val" style="font-size:15px">' + (iv ? iv.open.picp95.toFixed(0) + '% / ' + iv.open.width95.toFixed(0) + '%' : '—') + '</div></div>' +
        '</div></div>' +

      '<div class="card mb-4"><div class="card-head"><h3>② 指标矩阵</h3><span class="card-sub">按 WAPE 升序 · 底色越暖误差越大 · 综合分 = 精度55% + 稳定性20% + 速度15% + 简洁10%</span></div>' +
        '<div class="table-wrap"><table class="data-table min-w-[1000px]"><thead><tr>' +
          '<th class="text-left">模型</th><th class="text-left">类别</th><th class="text-right">WAPE(%)</th><th class="text-right">sMAPE(%)</th>' +
          '<th class="text-right">MASE</th><th class="text-right">R²</th><th class="text-right">偏差率</th><th class="text-right">参数量</th>' +
          '<th class="text-right">训练耗时</th><th class="text-right">综合分</th><th class="text-center">结论</th></tr></thead>' +
          '<tbody>' + metricRows() + '</tbody></table></div>' +
        '<p class="table-note">偏差率 =（预测合计 − 真实合计）/ 真实合计，正数表示系统性高估；参数量是模型可学习参数的近似规模，用于衡量"简洁度"，不是精确统计。</p></div>' +

      '<div class="grid md:grid-cols-2 gap-4 mb-4">' +
        '<div class="card"><div class="card-head"><h3>③ 实测 vs 预测</h3><span class="card-sub">' + best.name.replace(/ .*/, '') + ' · 点越贴近对角线越准</span></div><canvas id="ev-scatter" class="w-full"></canvas></div>' +
        '<div class="card"><div class="card-head"><h3>④ 残差分布</h3><span class="card-sub">理想状态：居中、对称、接近正态</span></div><canvas id="ev-hist" class="w-full"></canvas></div>' +
        '<div class="card"><div class="card-head"><h3>⑤ 残差自相关 ACF</h3><span class="card-sub">超出阴影说明仍有可利用的时间结构</span></div><canvas id="ev-acf" class="w-full"></canvas></div>' +
        '<div class="card"><div class="card-head"><h3>⑥ 分块稳定性</h3><span class="card-sub">前四名每 7 天的 WAPE</span></div><canvas id="ev-fold" class="w-full"></canvas></div>' +
      '</div>' +

      '<div class="grid md:grid-cols-2 gap-4 mb-4">' +
        '<div class="card"><div class="card-head"><h3>⑦ 多维能力雷达</h3><span class="card-sub">前四名 · 归一化到 0~1</span></div><canvas id="ev-radar" class="w-full"></canvas>' +
          '<p class="table-note">精度由 WAPE 归一；稳定性由分块 WAPE 离散度衡量；速度按训练耗时；简洁度按参数量；区间可靠仅在推荐模型上取真实 PICP，其余以 0.62 作参考基线，避免误读。</p></div>' +
        '<div class="card"><div class="card-head"><h3>⑧ DM 显著性矩阵</h3><span class="card-sub">两两 Diebold–Mariano 检验</span></div><canvas id="ev-dm" class="w-full"></canvas></div>' +
      '</div>' +

      '<div class="card mb-4"><div class="card-head"><h3>⑨ 训练损失曲线</h3><span class="card-sub">真实逐 epoch 记录 · 抽稀到 ≤120 点</span></div>' +
        (lossModels.length ? '<div id="ev-loss-grid" class="grid grid-cols-2 md:grid-cols-3 gap-3"></div>' : '<p class="card-desc">本次运行的模型均为闭式/直接拟合，没有逐轮损失记录。</p>') +
      '</div>' +

      '<div class="insight-box"><h4>🧠 选型依据 · 结论 · 决策</h4><ul>' + conclusions(F, res, a).map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ul></div>';

    setTimeout(function () {
      canvas('ev-scatter', 250, function (ctx, w, h) { drawScatter(ctx, w, h, F.testY, best.preds); });
      canvas('ev-hist', 250, function (ctx, w, h) { drawHist(ctx, w, h, res); });
      canvas('ev-acf', 250, function (ctx, w, h) { drawAcf(ctx, w, h, a); });
      canvas('ev-fold', 250, function (ctx, w, h) { drawFold(ctx, w, h, top4); });
      canvas('ev-dm', 300, function (ctx, w, h) { if (F.dmMatrix) drawDM(ctx, w, h, models, F.dmMatrix); });
      const rc = document.getElementById('ev-radar');
      if (rc) { try { drawRadar(rc, { axes: radarAxes, series: radarSeries, cssH: 300 }); } catch (e) { console.warn(e); } }

      if (lossModels.length) {
        const grid = document.getElementById('ev-loss-grid');
        grid.innerHTML = lossModels.map(function (m, i) {
          return '<div><canvas id="ev-loss-' + i + '" class="w-full"></canvas><div class="chart-legend"><span><i style="background:' + (FC_COLORS[m.name] || '#0d9488') + '"></i>' + m.name + '</span></div></div>';
        }).join('');
        lossModels.forEach(function (m, i) {
          canvas('ev-loss-' + i, 130, function (ctx, w, h) {
            drawLoss(ctx, w, h, m.lossHist, m.name, FC_COLORS[m.name] || '#0d9488');
          });
        });
      }
    });
  };

  function conclusions(F, res, a) {
    const out = [];
    const sorted = F.models.filter(function (m) { return !m.baseline; }).slice().sort(function (x, y) { return x.wape - y.wape; });
    const b = F.best, second = sorted.find(function (m) { return m !== b; });
    out.push('【选型依据】在验证集形成短名单后，于<b>未参与调参的测试集</b>复核：<b>' + b.name + '</b> WAPE <b>' + b.wape.toFixed(2) + '%</b>、R² <b>' + (b.r2 || 0).toFixed(3) + '</b>、MASE <b>' + (b.mase || 0).toFixed(2) + '</b>' +
      ((b.mase && b.mase < 1) ? '，优于"明天=今天"的朴素预测' : '，尚未优于朴素预测，建议补数据或换粒度') + '；综合精度、稳定性、简洁度与可解释性后选定该模型。');
    if (second) {
      const p = b.dmP != null ? b.dmP : (F.dmMatrix ? F.dmMatrix[F.models.indexOf(b)][F.models.indexOf(second)] : null);
      const p2 = (p == null && F.dmMatrix) ? F.dmMatrix[F.models.indexOf(b)][F.models.indexOf(second)] : p;
      out.push('与第二名 <b>' + second.name + '</b> 相差 ' + Math.abs(second.wape - b.wape).toFixed(2) + ' 个百分点，DM 检验 p = <b>' +
        (p2 == null ? '—' : (p2 < 0.001 ? '<0.001' : p2.toFixed(3))) + '</b>：' +
        (p2 != null && p2 < 0.05 ? '差异显著，推荐可信。' : '差异不显著，说明二者在同一梯队，工程上可优先选更轻的那个。'));
    }
    const ens = F.models.find(function (m) { return m.ensOf; });
    if (ens) out.push('中位数融合 <b>KJ-Ensemble</b>（' + ens.ensOf.length + ' 个成员）WAPE ' + ens.wape.toFixed(2) + '%，' +
      (ens === b ? '本次直接胜出——集成降低了单模型波动。' : '未能超过最优单模型，说明成员误差高度相关，融合收益有限。'));
    if (F.intervals) {
      const o = F.intervals.open;
      const dev = Math.abs(o.picp80 - 80);
      out.push('不确定性方面，80% 区间实测覆盖率 <b>' + o.picp80.toFixed(0) + '%</b>（目标 80%，偏离 ' + dev.toFixed(0) + ' 个百分点），95% 覆盖 <b>' + o.picp95.toFixed(0) + '%</b>；' +
        (dev <= 12 ? '区间校准基本可信，可直接用于备货的安全库存。' : '覆盖率偏离偏大，建议把区间当作相对风险提示，而不是硬约束。'));
    }
    const maxAcf = Math.max.apply(null, a.map(function (v) { return Math.abs(v); }).concat([0]));
    const lag = a.map(function (v) { return Math.abs(v); }).indexOf(maxAcf) + 1;
    out.push('残差 ACF 最大绝对值为 <b>' + maxAcf.toFixed(2) + '</b>（滞后 ' + lag + ' 阶）：' +
      (maxAcf > 0.35 ? '仍存在明显时间结构，模型没有完全吸收周周期，可尝试更长的回看窗口。' : '基本落在白噪声带内，模型已吸收主要周期结构。'));
    out.push('【据此决策】以 <b>' + b.name + '</b> 的未来 ' + F.horizon + ' 天预测作为备货与排产基准，结合 80%/95% 区间设定安全库存；若测试集 WAPE 偏高或区间覆盖偏离较大，预测只作趋势参考，大额订货需叠加人工经验。溶氧预警侧的低氧风险会压缩鲜活可供货量，应与本预测合并判断。');
    return out;
  }

  // 导出评估结果
  window.exportEval = function () {
    const F = window.fcResult;
    if (!F) return toast('请先运行预测', false);
    try {
      const wb = XLSX.utils.book_new();
      const s1 = F.models.slice().sort(function (a, b) { return a.wape - b.wape; }).map(function (m) {
        return {
          模型: m.name, 类别: m.cat, WAPE: +m.wape.toFixed(3), sMAPE: +m.smape.toFixed(3), MASE: +(m.mase || 0).toFixed(4),
          R2: +(m.r2 || 0).toFixed(4), 偏差率: +(m.bias || 0).toFixed(2), 综合分: m.score, 训练毫秒: Math.round(m.ms || 0),
          分块WAPE: (m.foldWapes || []).map(function (v) { return v.toFixed(1); }).join(' | ')
        };
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s1), '指标矩阵');
      const s2 = F.series.slice(-(F.h || 30)).map(function (r, i) {
        const o = { 日期: r.date, 真实值: +r.v.toFixed(2) };
        F.models.forEach(function (m) { if (m.preds[i] != null) o[m.name] = +m.preds[i].toFixed(2); });
        return o;
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s2), '测试集逐日');
      XLSX.writeFile(wb, '鲲鉴智策-评估报告-' + new Date().toISOString().slice(0, 10) + '.xlsx');
      toast('评估 Excel 已导出');
    } catch (e) { console.warn(e); toast('导出失败：' + e.message, false); }
  };
})();


