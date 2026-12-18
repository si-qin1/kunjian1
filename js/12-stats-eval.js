/* 模块 · 统计与评估工具箱 */
/**
 * 统计与评估工具箱
 * --------------------------------------------------------------------------
 * v2.0 相对 v1 的实质升级：
 *   1) 指标从 3 个扩到 7 个：MAE / RMSE / WAPE / sMAPE / MASE / R² / 偏差率，
 *      兼顾绝对误差与相对误差，MASE 以「上一步真实值」为基准（<1 即优于朴素）；
 *   2) DM 检验保留 L1 + Newey–West，并输出两两显著性矩阵，供评估域绘制显著性谱；
 *   3) 新增正态分位与区间统计（PICP 覆盖率、平均区间宽度），支撑不确定性评估；
 *   4) finishForecast 负责把 8 个候选模型装配成对比矩阵，并给出「显著/同梯队」结论。
 */

// ---------- 分布 ----------
function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const cdf = 1 - 0.3989422804 * Math.exp(-z * z / 2) * poly;
  return z >= 0 ? cdf : 1 - cdf;
}
function normPdf(z) { return Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI); }
/** 标准正态分位（Acklam 有理逼近，误差 < 1.15e-9），用于置信区间 */
function normQuantile(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const pl = 0.02425, ph = 1 - pl;
  let q, r;
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > ph) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5; r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ---------- Diebold–Mariano ----------
function dmTest(y, pA, pB) {
  const n = Math.min(y.length, pA.length, pB.length);
  if (n < 8) return { stat: 0, p: 1 };
  const d = [];
  let dbar = 0;
  for (let i = 0; i < n; i++) {
    const dd = Math.abs(y[i] - pA[i]) - Math.abs(y[i] - pB[i]);
    d.push(dd); dbar += dd;
  }
  dbar /= n;
  let g0 = 0;
  for (let i = 0; i < n; i++) g0 += (d[i] - dbar) * (d[i] - dbar);
  g0 /= n;
  let g1 = 0;
  for (let i = 1; i < n; i++) g1 += (d[i] - dbar) * (d[i - 1] - dbar);
  g1 /= n;
  const varNW = (g0 + 2 * g1) / n;
  if (varNW <= 1e-12) return { stat: 0, p: 1 };
  const stat = dbar / Math.sqrt(varNW);
  const p = Math.min(1, Math.max(0, 2 * (1 - normCdf(Math.abs(stat)))));
  return { stat: stat, p: p };
}

// ---------- 误差指标 ----------
/**
 * @param {number[]} y 真实值
 * @param {number[]} p 预测值
 * @param {number} naiveMae 训练段"朴素预测"的平均绝对误差（用于 MASE）
 */
function evalMetrics(y, p, naiveMae) {
  const n = Math.min(y.length, p.length);
  if (!n) return { mae: 0, rmse: 0, mape: 0, wape: 0, smape: 0, mase: 0, r2: 0, bias: 0, n: 0 };
  let sae = 0, sse = 0, smape = 0, sumY = 0, sumP = 0, valid = 0;
  for (let i = 0; i < n; i++) {
    const yi = +y[i] || 0, pi = +p[i] || 0;
    const e = yi - pi;
    sae += Math.abs(e); sse += e * e;
    sumY += yi; sumP += pi;
    if (Math.abs(yi) + Math.abs(pi) > 1e-9) { smape += 2 * Math.abs(e) / (Math.abs(yi) + Math.abs(pi)); valid++; }
  }
  const mae = sae / n, rmse = Math.sqrt(sse / n);
  const meanY = sumY / n;
  let sst = 0;
  for (let i = 0; i < n; i++) sst += (y[i] - meanY) * (y[i] - meanY);
  return {
    mae: mae,
    rmse: rmse,
    mape: sumY > 1e-9 ? sae / sumY * 100 : 0,
    wape: sumY > 1e-9 ? sae / sumY * 100 : 0,
    smape: valid ? smape / valid * 100 : 0,
    mase: naiveMae > 1e-9 ? mae / naiveMae : 0,
    r2: sst > 1e-9 ? 1 - sse / sst : 0,
    bias: sumY > 1e-9 ? (sumP - sumY) / sumY * 100 : 0,
    n: n
  };
}

/** 训练段朴素预测的 MAE：sum|y_t - y_{t-1}| / (n-1) */
function naiveMaeOf(arr) {
  if (!arr || arr.length < 2) return 0;
  let s = 0;
  for (let i = 1; i < arr.length; i++) s += Math.abs(arr[i] - arr[i - 1]);
  return s / (arr.length - 1);
}

/** 区间覆盖：返回 PICP（覆盖率）与平均区间宽度占比 */
function intervalStats(y, lo, hi) {
  const n = Math.min(y.length, lo.length, hi.length);
  if (!n) return { picp: 0, width: 0 };
  let hit = 0, wsum = 0, ysum = 0;
  for (let i = 0; i < n; i++) {
    if (y[i] >= lo[i] && y[i] <= hi[i]) hit++;
    wsum += (hi[i] - lo[i]); ysum += Math.abs(y[i]);
  }
  return { picp: hit / n * 100, width: ysum > 1e-9 ? wsum / ysum * 100 : 0 };
}

/** 综合得分（0-100）：精度 55% + 稳定性 20% + 速度 15% + 简洁 10% */
/** 选型口径：有验证集指标就看验证，否则回退测试（仅限融合/基线这类没有独立验证预测的模型） */
function vwOf(m) {
  if (!m) return Infinity;
  if (m.valWape != null && isFinite(m.valWape)) return m.valWape;
  return (m.wape != null && isFinite(m.wape)) ? m.wape : Infinity;
}

function modelScore(m, all) {
  const vw = vwOf;
  const worst = Math.max.apply(null, all.map(vw).filter(isFinite).concat([1e-9]));
  const acc = clamp(1 - vw(m) / (worst * 1.35), 0, 1);
  const foldSpread = (m.foldWapes && m.foldWapes.length > 1)
    ? (Math.max.apply(null, m.foldWapes) - Math.min.apply(null, m.foldWapes)) / Math.max(m.wape, 1e-6) : 0.4;
  const stab = clamp(1 - foldSpread / 2.2, 0, 1);
  const maxMs = Math.max.apply(null, all.map(function (x) { return x.ms || 1; }).concat([1]));
  const speed = clamp(1 - Math.sqrt((m.ms || 0) / maxMs), 0, 1);
  const maxP = Math.max.apply(null, all.map(function (x) { return x.params || 1; }).concat([1]));
  const simple = clamp(1 - Math.sqrt((m.params || 1) / maxP), 0, 1);
  return Math.round((acc * 0.55 + stab * 0.2 + speed * 0.15 + simple * 0.10) * 100);
}

// ---------- 收尾：对比矩阵 / 结论 ----------
function finishForecast(models, series, horizon, metric, xai) {
  // 参照基线不参与"推荐"，规避朴素模型偶尔胜出造成误判
  const cand = models.filter(function (m) { return !m.baseline; });
  let best = cand[0] || models[0];
  for (let i = 0; i < cand.length; i++) {
    if (vwOf(cand[i]) < vwOf(best)) best = cand[i];
  }
  if (xai) xai.pred1 = best.p1 || null;

  const vals = series.map(function (r) { return (r && typeof r === 'object') ? r.v : r; });
  const hLen = models[0] && models[0].preds ? models[0].preds.length : 0;
  const testY = hLen ? vals.slice(vals.length - hLen) : [];
  let dmMatrix = null;
  if (hLen) {
    dmMatrix = models.map(function (a) {
      return models.map(function (b) { return a === b ? null : dmTest(testY, a.preds, b.preds).p; });
    });
    models.forEach(function (m) {
      if (m === best) { m.dmP = null; return; }
      try { m.dmP = dmTest(testY, best.preds, m.preds).p; } catch (e) { m.dmP = null; }
    });
  }

  const scored = models.map(function (m) { m.score = modelScore(m, models); return m; })
    .sort(function (a, b) { return b.score - a.score; });
  scored.forEach(function (m, i) { m.rank = i + 1; });

  fcResult = {
    models: models, best: best, series: series, horizon: horizon, metric: metric,
    xai: xai || null, dmMatrix: dmMatrix, testY: testY,
    foldWapes: models[0] && models[0].foldWapes || null,
    input: (window.FC_INPUT || null)
  };
  window.FC_RESULT = fcResult;
  window.fcResult = fcResult;   // 供评估域 / 工具层 / 智能体跨域回读

  const tbody = document.getElementById('fc-model-table');
  if (tbody) {
    // 有验证指标的排前面（按验证 WAPE 升序）；融合/基线这类无独立验证预测的排后面，按测试 WAPE
    const sortKey = function (m) { return (m.valWape != null && isFinite(m.valWape)) ? m.valWape : 1e6 + (isFinite(m.wape) ? m.wape : 1e6); };
    const sorted = models.slice().sort(function (a, b) { return sortKey(a) - sortKey(b); });
    tbody.innerHTML = sorted.map(function (m) {
      const isBest = m === best;
      const verdict = isBest
        ? '<span class="badge b-ok">★ 推荐</span>'
        : m.baseline ? '<span class="badge b-mute">参照下限</span>'
        : (m.dmP != null && m.dmP < 0.05 ? '<span class="badge b-warn">显著落后</span>' : '<span class="badge b-mute">同梯队</span>');
      return '<tr class="' + (isBest ? 'best-row' : '') + '">' +
        '<td class="font-semibold text-slate-800">' + m.name + (m.baseline ? ' <span class="text-[10px] text-slate-400">参照</span>' : '') + '</td>' +
        '<td class="text-xs text-slate-500">' + m.cat + '</td>' +
        '<td class="num">' + m.mae.toFixed(2) + '</td>' +
        '<td class="num">' + m.rmse.toFixed(2) + '</td>' +
        '<td class="num">' + (m.valWape != null ? m.valWape.toFixed(2) : '—') + '</td>' +
        '<td class="num font-semibold ' + (isBest ? 'text-teal-600' : '') + '">' + m.wape.toFixed(2) + '</td>' +
        '<td class="num">' + m.smape.toFixed(2) + '</td>' +
        '<td class="num">' + (m.mase ? m.mase.toFixed(3) : '—') + '</td>' +
        '<td class="num">' + (m.r2 ? m.r2.toFixed(3) : '—') + '</td>' +
        '<td class="num">' + (isBest ? '—' : (m.dmP != null ? m.dmP.toFixed(3) + (m.dmP < 0.05 ? ' <b class="text-teal-600">*</b>' : '') : '—')) + '</td>' +
        '<td class="text-center">' + verdict + '</td></tr>';
    }).join('');

    // 参照基线说明：基线与推荐模型谁更准、差异是否显著，必须写清楚，规避"看着基线更低却选别的"的质疑
    const base = models.find(function (m) { return m.baseline && isFinite(m.wape); });
    const bn = document.getElementById('fc-baseline-note');
    if (bn && base) {
      const diff = (base.wape - best.wape);
      const dp = (base.dmP != null && isFinite(base.dmP)) ? base.dmP : null;
      bn.innerHTML = '参照基线「' + base.name + '」测试 WAPE ' + base.wape.toFixed(2) + '%，推荐模型 ' + best.wape.toFixed(2) + '%，' +
        (diff < 0
          ? '基线数值上更低 ' + Math.abs(diff).toFixed(2) + ' 个百分点' + (dp != null ? '，但 DM 检验 p=' + dp.toFixed(3) + (dp > 0.05 ? '（差异不显著）' : '（差异显著）') : '') +
            '。基线不参与选型：它没有可学习的参数，无法给出验证集上的选型依据，也不能外推多步与置信区间；这里把它作为"必须打败的下限"来标定模型是否真的有增量。'
          : '推荐模型优于基线 ' + Math.abs(diff).toFixed(2) + ' 个百分点' + (dp != null ? '（DM p=' + dp.toFixed(3) + '）' : '') + '，说明模型学到了基线之外的周内结构与趋势。');
    }
  }

  document.getElementById('fc-result').classList.remove('hidden');
  try { renderFcKpis(); } catch (e) { console.warn(e); }
  try { renderFcDoLink(); } catch (e) { console.warn('doLink', e); }
  drawFcChart();
  renderFcFuture();
  if (xai) { drawModelCharts(); renderXAI(); }
  drawMechPanels();
  const ex = document.getElementById('fc-export-btn');
  if (ex) ex.classList.remove('hidden');
  const note = document.getElementById('fc-best-note');
  if (note) note.textContent = '验证集选型：' + best.name + (best.ensOf ? '（融合 ' + best.ensOf.length + ' 个模型）' : '') +
    ' · 验证 WAPE ' + (best.valWape != null ? best.valWape.toFixed(2) : '—') + '% → 测试 WAPE ' + best.wape.toFixed(2) + '%' +
    ' · 训练档位 ' + (window.FC_INPUT ? FC_INPUT.qualityLabel : '标准');
  toast('预测完成，推荐模型：' + best.name);
}

/**
 * 溶氧 → 销售联动卡：把「溶氧预警中心」的存活/可供货约束折到本次销售预测上。
 * 只做"可兑现口径"折算，不篡改原预测值，决策权仍在人。
 */
function renderFcDoLink() {
  const box = document.getElementById('fc-do-link');
  if (!box || !fcResult) return;
  const D = window.DOCEAN;
  /* 溶氧端可能尚未训练完成：绝不可静默 return，否则该度量单元仅余标题，视同故障 */
  if (!D || !D.ready || !D.best || !D.best.sets || !D.best.sets.test) {
    box.innerHTML = '<p class="card-desc">本卡要与「溶氧预警中心」用同一份数据、同一次运算才能对齐口径。溶氧端尚未运行——面板不再自动开跑，进页面选定数据来源后才会训练。</p>' +
      '<div class="do-link-btns"><button class="btn btn-ghost" onclick="switchTab(\'docean\')">去选定数据并开始训练 →</button></div>';
    return;
  }
  if (!D){ box.innerHTML = '<p class="card-desc">溶氧模块未加载，跨模块联动不可用。</p>'; return; }
  const dec = (typeof D.decision === 'function' ? D.decision() : D.decision) || {};
  const cur = D.current, worst = dec.worst || { do: cur.do, date: '预测末段', level: cur.level };
  const lv = cur.level || { label: '—', color: '#0f172a' };
  const FR = window.fcResult;
  const futTotal = (FR && FR.best && FR.best.fut) ? Math.round(FR.best.fut.reduce(function (a, b) { return a + b; }, 0)) : null;
  const cell = function (k, v, sub) {
    return '<div class="do-link-cell"><div class="lk">' + k + '</div><div class="lv">' + v + '</div>' +
      (sub ? '<div class="ls">' + sub + '</div>' : '') + '</div>';
  };
  const actions = (dec.actions || []).slice(0, 3).map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('');
  box.innerHTML =
    '<div class="do-link-grid">' +
      cell('当前溶氧 / 档位', (cur != null ? cur.do.toFixed(2) : '—') + ' mg/L',
        '<span style="color:' + lv.color + ';font-weight:700">' + esc(lv.label) + '</span> · 近 ' + D.lowCount + ' 天预警/危险') +
      cell('未来最低预测', worst.do.toFixed(2) + ' mg/L', worst.date + ' · ' + esc(worst.level.label)) +
      cell('溶氧模型 / 测试集', esc(D.best.name), '测试 RMSE ' + D.best.sets.test.rmse.toFixed(3) + ' mg/L · R² ' + D.best.sets.test.r2.toFixed(3) + ' · 验证 RMSE ' + D.best.sets.val.rmse.toFixed(3)) +
      cell('销售预测（同口径）', futTotal != null ? '¥' + fmt(futTotal) : '未运行', futTotal != null ? '来自本引擎未来 ' + FR.horizon + ' 天预测' : '跑一次预测后自动对齐') +
      cell('存活 / 供货约束', '按存活余量备货', '低氧压缩鲜活可供货量，不超卖鲜活品类') +
      cell('联动口径', '预测不被篡改', '可兑现判断由人工终审，模型只给风险与建议') +
    '</div>' +
    /* kc:fc */ (window.chainHtml ? window.chainHtml('fc') : '') +
    (actions ? '<div class="do-link-actions"><b>塘口处置建议</b><ul>' + actions + '</ul></div>' : '');
}

/* kc:ready */ window.onDoceanReady = function () {
  try { if (window.fcResult) renderFcDoLink(); } catch (e) { console.warn('doLink ready', e); }
};

/** 预测页顶部 KPI 卡 */
function renderFcKpis() {
  const box = document.getElementById('fc-kpis');
  if (!box || !fcResult) return;
  const b = fcResult.best, isQty = fcResult.metric === 'qty';
  const fut = b.fut || [];
  const total = fut.reduce(function (s, v) { return s + v; }, 0);
  const open = fcResult.openInterval;
  const card = function (lab, val, sub, cls) {
    return '<div class="home-kpi"><div class="hk-top"><span class="hk-lab">' + lab + '</span></div>' +
      '<p class="hk-val ' + (cls || '') + '">' + val + '</p><p class="hk-sub">' + sub + '</p></div>';
  };
  const unit = isQty ? '' : ' 元';
  box.innerHTML =
    card('未来 ' + fcResult.horizon + ' 天预测总量', (isQty ? fmtInt(total) : '¥' + fmt(total)), '日均 ' + (isQty ? fmtInt(total / fcResult.horizon) : '¥' + fmt(total / fcResult.horizon)), 'text-teal-600') +
    card('测试集 WAPE', b.wape.toFixed(2) + '%', '验证 WAPE ' + (b.valWape != null ? b.valWape.toFixed(2) : '—') + '% · MASE ' + (b.mase || 0).toFixed(2) + ' · R² ' + (b.r2 || 0).toFixed(2), '') +
    card('80% 区间覆盖', (open ? open.picp80.toFixed(0) + '%' : '—'), open ? '目标 80% · 平均宽度 ' + open.width80.toFixed(0) + '%' : '按残差分位构造', '') +
    card('候选模型 / 训练耗时', fcResult.models.length + ' / ' + ((b.ms || 0) / 1000).toFixed(1) + 's', '融合候选 ' + (fcResult.ensCount || 0) + ' 个 · 全部本地训练', '');
}

