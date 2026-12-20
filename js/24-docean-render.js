
/* js/docean-render.js */
/* js/docean-render.js */
/**
 * 溶氧预警域 · 呈现层
 * --------------------------------------------------------------------------
 * 谱图统一走 setupCanvas（像素密度比缩放 + 宽度自适应 + 固定高度），
 * 轴注记按数据量自动取步长，注记不旋转、不堆叠；图注固定在预留区，
 * 曲线绘制裁剪至绘图区内，故不出现「注记压图」「图形拉伸变形」。
 */
(function () {
  const D = window.DOCEAN;
  if (!D) return;
  const S = D.state;
  const $ = function (id) { return document.getElementById(id); };
  const num = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); };
  const lvl = function (v) { return D.levelOf(v, S.warn, S.stress); };
  const STEP = function () { return (D.hf && D.hf.stepMin) || 10; };

  /* ---------------- 小工具 ---------------- */
  function kpi(lab, val, sub, color, ico) {
    return '<div class="home-kpi"><div class="hk-top"><span class="hk-lab">' + ico + ' ' + lab + '</span></div>' +
      '<p class="hk-val" style="color:' + (color || '#0f172a') + '">' + val + '</p><p class="hk-sub">' + sub + '</p></div>';
  }
  function chip(l) {
    return '<span class="pill" style="background:' + l.bg + ';color:' + l.color + ';border:1px solid ' + l.color + '55">' + l.label + '</span>';
  }
  function box(title, sub, body, extra) {
    return '<div class="card mb-4' + (extra || '') + '"><div class="card-head"><h3>' + title + '</h3><span class="card-sub">' + sub + '</span></div>' + body + '</div>';
  }
  function table(head, rows, cls) {
    return '<div class="do-table-wrap"><table class="do-table ' + (cls || '') + '"><thead><tr>' +
      head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.join('') + '</tbody></table></div>';
  }
  function timeLabel(t, stepMin) {
    // 时标降维：'YYYY-MM-DD HH:mm' → 'MM-DD HH:mm'
    return String(t || '').slice(5);
  }

  /* ---------------- ① 趋势与三分集拟合 ---------------- */
  function drawTrend(cv) {
    if (!cv) return;
    const ctx = D.ctx, row = S.res.best;
    const { ctx: c, w, h } = setupCanvas(cv, 300);
    const pad = { l: 46, r: 14, t: 18, b: 30 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const n = ctx.n, step = Math.max(1, Math.ceil(n / Math.max(200, pw)));
    const vals = ctx.values, fit = row.fitted;
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) { if (vals[i] < mn) mn = vals[i]; if (vals[i] > mx) mx = vals[i]; }
    mn = Math.min(mn, S.warn - 0.6); mx = Math.max(mx, S.warn + 1.2);
    const lo = Math.floor(mn * 2) / 2 - 0.5, hi = Math.ceil(mx * 2) / 2 + 0.5;
    const X = function (i) { return pad.l + i / (n - 1) * pw; };
    const Y = function (v) { return pad.t + (1 - (v - lo) / (hi - lo)) * ph; };

    c.clearRect(0, 0, w, h);
    // 三段区底衬
    const segs = [
      { from: 0, to: ctx.nTrain, color: 'rgba(13,148,136,.06)', label: '训练集 ' + ctx.nTrain },
      { from: ctx.nTrain, to: ctx.nValEnd, color: 'rgba(2,132,199,.10)', label: '验证集 ' + ctx.nVal },
      { from: ctx.nValEnd, to: n, color: 'rgba(99,102,241,.10)', label: '测试集 ' + ctx.nTest }
    ];
    segs.forEach(function (s) {
      c.fillStyle = s.color;
      c.fillRect(X(s.from), pad.t, X(s.to) - X(s.from), ph);
      c.fillStyle = '#64748b'; c.font = '600 11px ui-sans-serif,system-ui';
      c.textAlign = 'center';
      const cx = (X(s.from) + X(s.to)) / 2;
      if (X(s.to) - X(s.from) > 54) c.fillText(s.label, cx, pad.t - 5);
    });
    // 坐标网格骨架与阈值线
    c.strokeStyle = '#eef3f8'; c.lineWidth = 1;
    for (let v = lo; v <= hi; v += 0.5) { c.beginPath(); c.moveTo(pad.l, Y(v)); c.lineTo(w - pad.r, Y(v)); c.stroke(); }
    [[S.warn, '#f59e0b', '预警 ' + S.warn], [S.stress, '#ef4444', '死鱼临界 ' + S.stress]].forEach(function (t) {
      c.save(); c.setLineDash([5, 4]); c.strokeStyle = t[1]; c.lineWidth = 1.2;
      c.beginPath(); c.moveTo(pad.l, Y(t[0])); c.lineTo(w - pad.r, Y(t[0])); c.stroke(); c.restore();
      c.fillStyle = t[1]; c.font = '600 10px ui-sans-serif'; c.textAlign = 'left';
      c.fillText(t[2], pad.l + 4, Y(t[0]) - 3);
    });
    // 实测值序列
    c.strokeStyle = 'rgba(100,116,139,.55)'; c.lineWidth = 1;
    c.beginPath();
    for (let i = 0; i < n; i += step) { const x = X(i), y = Y(vals[i]); i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.stroke();
    // 拟合值序列
    c.strokeStyle = '#0d9488'; c.lineWidth = 1.6;
    c.beginPath();
    for (let i = 0; i < n; i += step) { const y = Y(fit[i]); if (isFinite(y)) { i ? c.lineTo(X(i), y) : c.moveTo(X(i), y); } }
    c.stroke();
    // 轴系骨架
    c.strokeStyle = '#cbd5e1'; c.beginPath(); c.moveTo(pad.l, pad.t + ph); c.lineTo(w - pad.r, pad.t + ph); c.stroke();
    c.fillStyle = '#64748b'; c.font = '10px ui-sans-serif'; c.textAlign = 'right';
    for (let v = lo; v <= hi; v += 1) c.fillText(v.toFixed(1), pad.l - 6, Y(v) + 3);
    c.textAlign = 'center';
    const ticks = 6;
    for (let k = 0; k < ticks; k++) {
      const i = Math.min(n - 1, Math.round(k / (ticks - 1) * (n - 1)));
      c.fillText(timeLabel(D.hf.times[Math.min(i, D.hf.times.length - 1)]), X(i), h - 10);
    }
    // 语义图注
    c.textAlign = 'left'; c.font = '11px ui-sans-serif';
    const lx = pad.l + 6, ly = pad.t + 12;
    c.fillStyle = 'rgba(255,255,255,.9)'; rr(c, lx - 4, ly - 10, 190, 34, 6); c.fill();
    c.strokeStyle = 'rgba(100,116,139,.55)'; c.beginPath(); c.moveTo(lx, ly); c.lineTo(lx + 16, ly); c.stroke();
    c.fillStyle = '#475569'; c.fillText('实测溶氧', lx + 22, ly + 3);
    c.strokeStyle = '#0d9488'; c.lineWidth = 1.8; c.beginPath(); c.moveTo(lx, ly + 16); c.lineTo(lx + 16, ly + 16); c.stroke();
    c.fillStyle = '#0f766e'; c.fillText(row.name + ' 一步拟合', lx + 22, ly + 19);
  }

  /* ---------------- ② 验证 / 测试散点 ---------------- */
  function drawScatter(cv) {
    if (!cv) return;
    const ctx = D.ctx, row = S.res.best, fit = row.fitted, vals = ctx.values;
    const { ctx: c, w, h } = setupCanvas(cv, 230);
    const pad = { l: 46, r: 16, t: 16, b: 34 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    let mn = Infinity, mx = -Infinity;
    for (let i = ctx.nTrain; i < ctx.n; i++) { mn = Math.min(mn, vals[i], fit[i]); mx = Math.max(mx, vals[i], fit[i]); }
    mn = Math.floor(mn * 2) / 2; mx = Math.ceil(mx * 2) / 2;
    const X = function (v) { return pad.l + (v - mn) / (mx - mn || 1) * pw; };
    const Y = function (v) { return pad.t + (1 - (v - mn) / (mx - mn || 1)) * ph; };
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#eef3f8';
    for (let v = mn; v <= mx; v += 0.5) { c.beginPath(); c.moveTo(pad.l, Y(v)); c.lineTo(w - pad.r, Y(v)); c.stroke(); c.beginPath(); c.moveTo(X(v), pad.t); c.lineTo(X(v), pad.t + ph); c.stroke(); }
    c.save(); c.setLineDash([4, 4]); c.strokeStyle = '#94a3b8'; c.beginPath(); c.moveTo(X(mn), Y(mn)); c.lineTo(X(mx), Y(mx)); c.stroke(); c.restore();
    for (let i = ctx.nTrain; i < ctx.n; i++) {
      c.fillStyle = i < ctx.nValEnd ? 'rgba(2,132,199,.42)' : 'rgba(99,102,241,.5)';
      c.beginPath(); c.arc(X(vals[i]), Y(fit[i]), 1.7, 0, 7); c.fill();
    }
    c.strokeStyle = '#cbd5e1'; c.beginPath(); c.moveTo(pad.l, pad.t + ph); c.lineTo(w - pad.r, pad.t + ph); c.stroke();
    c.fillStyle = '#64748b'; c.font = '10px ui-sans-serif'; c.textAlign = 'center';
    for (let v = mn; v <= mx; v += 1) { c.fillText(v.toFixed(1), X(v), pad.t + ph + 14); c.textAlign = 'right'; c.fillText(v.toFixed(1), pad.l - 6, Y(v) + 3); c.textAlign = 'center'; }
    c.fillStyle = '#475569'; c.font = '11px ui-sans-serif';
    c.fillText('实测 DO（mg/L）', pad.l + pw / 2, h - 4);
    c.save(); c.translate(12, pad.t + ph / 2); c.rotate(-Math.PI / 2); c.fillText('预测 DO（mg/L）', 0, 0); c.restore();
    c.textAlign = 'left'; c.font = '10px ui-sans-serif';
    c.fillStyle = 'rgba(2,132,199,.85)'; c.fillText('● 验证集', w - 128, pad.t + 12);
    c.fillStyle = 'rgba(99,102,241,.9)'; c.fillText('● 测试集', w - 68, pad.t + 12);
    c.fillStyle = '#0f766e'; c.font = '600 11px ui-sans-serif';
    c.fillText('R²(测试) = ' + num(row.sets.test.r2, 3), w - 128, pad.t + 30);
  }

  /* ---------------- ③ 残差自相关 ---------------- */
  function drawACF(cv) {
    if (!cv) return;
    const ctx = D.ctx, row = S.res.best, fit = row.fitted, vals = ctx.values;
    const { ctx: c, w, h } = setupCanvas(cv, 210);
    const pad = { l: 40, r: 14, t: 18, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const resid = [];
    for (let i = ctx.nTrain; i < ctx.n; i++) resid.push(vals[i] - fit[i]);
    const m = resid.reduce(function (a, b) { return a + b; }, 0) / resid.length;
    let den = 0; resid.forEach(function (v) { den += (v - m) * (v - m); });
    const K = Math.min(60, Math.floor(resid.length / 3));
    const acf = [];
    for (let k = 0; k < K; k++) {
      let s = 0; for (let i = 0; i + k < resid.length; i++) s += (resid[i] - m) * (resid[i + k] - m);
      acf.push(den ? s / den : 0);
    }
    const ci = 1.96 / Math.sqrt(resid.length);
    const X = function (k) { return pad.l + (k + 0.5) / K * pw; };
    const Y = function (v) { return pad.t + ph / 2 - v * ph / 2; };
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(245,158,11,.10)'; c.fillRect(pad.l, Y(ci), pw, Y(-ci) - Y(ci));
    c.strokeStyle = '#e2e8f0'; c.beginPath(); c.moveTo(pad.l, Y(0)); c.lineTo(w - pad.r, Y(0)); c.stroke();
    acf.forEach(function (v, k) {
      c.fillStyle = Math.abs(v) > ci ? '#0d9488' : 'rgba(13,148,136,.45)';
      const x = X(k), y = Y(v), y0 = Y(0);
      c.fillRect(x - Math.max(1.2, pw / K * 0.32), Math.min(y, y0), Math.max(2.4, pw / K * 0.64), Math.abs(y0 - y) || 1);
    });
    c.fillStyle = '#64748b'; c.font = '10px ui-sans-serif'; c.textAlign = 'right';
    [-1, -0.5, 0, 0.5, 1].forEach(function (v) { c.fillText(v.toFixed(1), pad.l - 6, Y(v) + 3); });
    c.textAlign = 'center'; c.fillText('滞后阶数（10 分钟/步）', pad.l + pw / 2, h - 8);
    for (let k = 0; k < K; k += 10) c.fillText(k, X(k), pad.t + ph + 14);
    c.textAlign = 'left'; c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif';
    c.fillText('阴影 = 95% 白噪声带 ±' + ci.toFixed(3) + '；越界说明仍有可被模型利用的结构', pad.l + 4, pad.t + 8);
  }

  /* ---------------- ④ 训练损失曲线（小多图） ---------------- */
  function drawLoss(cv) {
    if (!cv) return;
    const keys = Object.keys(S.models).filter(function (k) {
      const m = S.models[k]; return m && m.history && m.history.loss && m.history.loss.length;
    });
    const { ctx: c, w, h } = setupCanvas(cv, keys.length ? 210 : 90);
    c.clearRect(0, 0, w, h);
    if (!keys.length) {
      c.fillStyle = '#94a3b8'; c.font = '12px ui-sans-serif'; c.textAlign = 'center';
      c.fillText('本次未训练神经网络模型（仅统计/线性模型，无迭代损失曲线）', w / 2, h / 2);
      return;
    }
    const cols = Math.min(4, keys.length), rows = Math.ceil(keys.length / cols);
    const cw = w / cols, ch = h / rows;
    keys.forEach(function (k, idx) {
      const m = S.models[k], loss = m.history.loss, vl = m.history.valLoss || [];
      const cx = (idx % cols) * cw, cy = Math.floor(idx / cols) * ch;
      const pad = { l: 30, r: 10, t: 16, b: 16 };
      const pw = cw - pad.l - pad.r, ph = ch - pad.t - pad.b;
      const all = loss.concat(vl).filter(isFinite);
      const mx = Math.max.apply(null, all), mn = Math.min.apply(null, all);
      const X = function (i, N) { return cx + pad.l + i / Math.max(1, N - 1) * pw; };
      const Y = function (v) { return cy + pad.t + (1 - (v - mn) / (mx - mn || 1)) * ph; };
      c.strokeStyle = '#f1f5f9'; c.strokeRect(cx + pad.l, cy + pad.t, pw, ph);
      c.strokeStyle = '#0d9488'; c.lineWidth = 1.4; c.beginPath();
      loss.forEach(function (v, i) { i ? c.lineTo(X(i, loss.length), Y(v)) : c.moveTo(X(i, loss.length), Y(v)); }); c.stroke();
      if (vl.length) {
        c.strokeStyle = '#f59e0b'; c.setLineDash([3, 3]); c.beginPath();
        vl.forEach(function (v, i) { i ? c.lineTo(X(i, vl.length), Y(v)) : c.moveTo(X(i, vl.length), Y(v)); }); c.stroke(); c.setLineDash([]);
      }
      c.fillStyle = '#334155'; c.font = '600 10px ui-sans-serif'; c.textAlign = 'left';
      c.fillText(D.SPECS[k].name, cx + pad.l, cy + 11);
      c.fillStyle = '#94a3b8'; c.font = '9px ui-sans-serif';
      c.fillText('最优轮次 ' + (m.bestEpoch || '—') + ' / ' + (m.epochs || loss.length), cx + pad.l, cy + ch - 4);
      c.textAlign = 'right'; c.fillText(mn.toFixed(2), cx + pad.l - 3, cy + pad.t + ph);
      c.fillText(mx.toFixed(2), cx + pad.l - 3, cy + pad.t + 8);
    });
    c.textAlign = 'left'; c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif';
    c.fillText('实线 = 训练损失；虚线 = 验证损失；纵轴按各自量纲缩放（只看形状与早停点）', 8, h - 2);
  }

  /* ---------------- ⑤ 未来预警曲线 ---------------- */
  function drawForecast(cv) {
    if (!cv) return;
    const ctx = D.ctx, band = S.band, H = S.H;
    const { ctx: c, w, h } = setupCanvas(cv, 290);
    const pad = { l: 46, r: 16, t: 20, b: 32 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const tailN = Math.min(90, ctx.n);
    const hist = Array.from(ctx.values.slice(ctx.n - tailN));
    const med = Array.from(band.med), lo = Array.from(band.lo), hi = Array.from(band.hi);
    let mn = Math.min.apply(null, hist.concat(lo)), mx = Math.max.apply(null, hist.concat(hi));
    mn = Math.min(mn, S.stress - 0.4); mx = Math.max(mx, S.warn + 0.6);
    const loV = Math.floor(mn * 2) / 2 - 0.3, hiV = Math.ceil(mx * 2) / 2 + 0.3;
    const total = tailN + H;
    const X = function (i) { return pad.l + i / (total - 1) * pw; };
    const Y = function (v) { return pad.t + (1 - (v - loV) / (hiV - loV)) * ph; };
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#eef3f8';
    for (let v = loV; v <= hiV; v += 0.5) { c.beginPath(); c.moveTo(pad.l, Y(v)); c.lineTo(w - pad.r, Y(v)); c.stroke(); }
    // 预测段区间
    c.fillStyle = 'rgba(13,148,136,.10)';
    c.beginPath(); c.moveTo(X(tailN - 1), Y(hist[hist.length - 1]));
    for (let i = 0; i < H; i++) c.lineTo(X(tailN + i), Y(hi[i]));
    for (let i = H - 1; i >= 0; i--) c.lineTo(X(tailN + i), Y(lo[i]));
    c.closePath(); c.fill();
    // 阈值基准线
    [[S.warn, '#f59e0b'], [S.stress, '#ef4444']].forEach(function (t) {
      c.save(); c.setLineDash([5, 4]); c.strokeStyle = t[1]; c.beginPath(); c.moveTo(pad.l, Y(t[0])); c.lineTo(w - pad.r, Y(t[0])); c.stroke(); c.restore();
    });
    // 历史段
    c.strokeStyle = '#64748b'; c.lineWidth = 1.4; c.beginPath();
    hist.forEach(function (v, i) { i ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v)); }); c.stroke();
    // 预测段
    c.strokeStyle = '#0d9488'; c.lineWidth = 2; c.beginPath();
    c.moveTo(X(tailN - 1), Y(hist[hist.length - 1]));
    med.forEach(function (v, i) { c.lineTo(X(tailN + i), Y(v)); }); c.stroke();
    med.forEach(function (v, i) {
      c.fillStyle = v < S.warn ? '#f59e0b' : '#0d9488';
      c.beginPath(); c.arc(X(tailN + i), Y(v), 2.6, 0, 7); c.fill();
    });
    // 首次跌破
    const fb = med.findIndex(function (v) { return v < S.warn; });
    if (fb >= 0) {
      const x = X(tailN + fb), y = Y(med[fb]);
      c.fillStyle = 'rgba(245,158,11,.18)'; c.beginPath(); c.arc(x, y, 12, 0, 7); c.fill();
      c.fillStyle = '#b45309'; c.font = '600 10px ui-sans-serif'; c.textAlign = 'left';
      c.fillText('第 ' + (fb + 1) + ' 步跌破预警线', Math.min(x + 8, w - 120), y - 10);
    }
    c.strokeStyle = '#cbd5e1'; c.beginPath(); c.moveTo(pad.l, pad.t + ph); c.lineTo(w - pad.r, pad.t + ph); c.stroke();
    c.fillStyle = '#64748b'; c.font = '10px ui-sans-serif'; c.textAlign = 'right';
    for (let v = loV; v <= hiV; v += 1) c.fillText(v.toFixed(1), pad.l - 6, Y(v) + 3);
    c.textAlign = 'left';
    c.fillText('历史 ' + (tailN * STEP()) + ' 分钟', pad.l + 2, h - 10);
    c.textAlign = 'right';
    c.fillText('未来 ' + (H * STEP()) + ' 分钟', w - pad.r, h - 10);
    c.textAlign = 'left'; c.font = '11px ui-sans-serif';
    c.fillStyle = 'rgba(255,255,255,.92)'; rr(c, pad.l + 4, pad.t + 2, 214, 34, 6); c.fill();
    c.fillStyle = '#475569'; c.fillText('— 实测   — 中位预测   ▮ 90% 区间', pad.l + 10, pad.t + 14);
    c.fillStyle = '#0f766e'; c.font = '600 11px ui-sans-serif';
    c.fillText('预警线 ' + S.warn + ' / 临界 ' + S.stress + ' mg/L', pad.l + 10, pad.t + 30);
  }

  /* ---------------- ⑥ 传感器 Shapley ---------------- */
  function drawShap(cv) {
    if (!cv) return;
    const ex = S.exp;
    const { ctx: c, w, h } = setupCanvas(cv, 200);
    c.clearRect(0, 0, w, h);
    if (!ex || !ex.players || !ex.players.length) {
      c.fillStyle = '#94a3b8'; c.font = '12px ui-sans-serif'; c.textAlign = 'center';
      c.fillText('归因结果不可用', w / 2, h / 2); return;
    }
    const ps = ex.players.slice().sort(function (a, b) { return Math.abs(b.phi) - Math.abs(a.phi); });
    const pad = { l: 74, r: 58, t: 16, b: 18 };
    const pw = w - pad.l - pad.r, rowH = Math.min(30, (h - pad.t - pad.b) / ps.length);
    const mx = Math.max.apply(null, ps.map(function (p) { return Math.abs(p.phi); })) || 1;
    const zero = pad.l + pw / 2;
    c.strokeStyle = '#e2e8f0'; c.beginPath(); c.moveTo(zero, pad.t - 4); c.lineTo(zero, pad.t + rowH * ps.length + 2); c.stroke();
    ps.forEach(function (p, i) {
      const y = pad.t + i * rowH + rowH / 2;
      const wpx = Math.abs(p.phi) / mx * (pw / 2 - 6);
      c.fillStyle = p.phi >= 0 ? 'rgba(13,148,136,.85)' : 'rgba(239,68,68,.75)';
      c.fillRect(p.phi >= 0 ? zero : zero - wpx, y - rowH * 0.3, wpx, rowH * 0.6);
      c.fillStyle = '#475569'; c.font = '11px ui-sans-serif'; c.textAlign = 'right';
      c.fillText(p.name, pad.l - 8, y + 4);
      c.textAlign = 'left'; c.font = '600 11px ui-sans-serif';
      c.fillStyle = p.phi >= 0 ? '#0f766e' : '#b91c1c';
      c.fillText((p.phi >= 0 ? '+' : '') + p.phi.toFixed(3), zero + (p.phi >= 0 ? wpx : -wpx) + (p.phi >= 0 ? 6 : -6) - (p.phi >= 0 ? 0 : 0), y + 4);
    });
    c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif'; c.textAlign = 'left';
    c.fillText('单位 mg/L：正值推向高溶氧，负值拉低溶氧；Σ 归因 = 预测值 − 基准值', 6, h - 4);
  }

  /* ---------------- ⑦ 传感器耦合矩阵 ---------------- */
  function drawCorr(cv) {
    if (!cv) return;
    const M = D.corr;
    const { ctx: c, w, h } = setupCanvas(cv, 250);
    c.clearRect(0, 0, w, h);
    if (!M) return;
    const K = M.names.length;
    const pad = { l: 66, t: 26, r: 14, b: 30 };
    const cell = Math.min((w - pad.l - pad.r) / K, (h - pad.t - pad.b) / K);
    const ox = pad.l, oy = pad.t;
    M.names.forEach(function (nm, i) {
      c.fillStyle = '#475569'; c.font = '10px ui-sans-serif';
      c.textAlign = 'center'; c.fillText(nm, ox + i * cell + cell / 2, oy - 8);
      c.textAlign = 'right'; c.fillText(nm, ox - 8, oy + i * cell + cell / 2 + 3);
      M.names.forEach(function (_, j) {
        const v = M.m[i][j], a = Math.min(1, Math.abs(v));
        const col = v >= 0 ? 'rgba(13,148,136,' + (0.12 + a * 0.78) + ')' : 'rgba(239,68,68,' + (0.12 + a * 0.75) + ')';
        c.fillStyle = col; c.fillRect(ox + j * cell + 1, oy + i * cell + 1, cell - 2, cell - 2);
        c.fillStyle = a > 0.55 ? '#fff' : '#334155'; c.font = '600 10px ui-sans-serif';
        c.textAlign = 'center'; c.fillText(v.toFixed(2), ox + j * cell + cell / 2, oy + i * cell + cell / 2 + 3.5);
      });
    });
    c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif'; c.textAlign = 'left';
    c.fillText('训练段一阶差分后的 Pearson 相关：绝对值越大，联动越强（绿正 / 红负）', 8, h - 4);
  }

  /* ---------------- ⑧ 预警命中时间线 ---------------- */
  function drawAlarm(cv) {
    if (!cv) return;
    const ctx = D.ctx, row = S.res.best, a = row.alarm.test;
    const { ctx: c, w, h } = setupCanvas(cv, 230);
    const pad = { l: 46, r: 14, t: 20, b: 30 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const from = ctx.nValEnd, to = ctx.n, n = to - from;
    const vals = ctx.values, fit = row.fitted;
    let mn = Infinity, mx = -Infinity;
    for (let i = from; i < to; i++) { mn = Math.min(mn, vals[i]); mx = Math.max(mx, vals[i]); }
    mn = Math.min(mn, S.warn - 0.3); mx = Math.max(mx, S.warn + 0.5);
    const X = function (i) { return pad.l + (i - from) / Math.max(1, n - 1) * pw; };
    const Y = function (v) { return pad.t + (1 - (v - mn) / (mx - mn || 1)) * ph; };
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#eef3f8';
    for (let v = Math.floor(mn); v <= mx; v += 0.5) { c.beginPath(); c.moveTo(pad.l, Y(v)); c.lineTo(w - pad.r, Y(v)); c.stroke(); }
    c.save(); c.setLineDash([5, 4]); c.strokeStyle = '#f59e0b'; c.beginPath(); c.moveTo(pad.l, Y(S.warn)); c.lineTo(w - pad.r, Y(S.warn)); c.stroke(); c.restore();
    c.strokeStyle = '#334155'; c.lineWidth = 1.2; c.beginPath();
    for (let i = from; i < to; i++) { const x = X(i), y = Y(vals[i]); i === from ? c.moveTo(x, y) : c.lineTo(x, y); } c.stroke();
    (a.marks || []).forEach(function (m) {
      if (m.s < from || m.s >= to) return;
      const x = X(m.s), y = Y(vals[m.s]);
      const col = m.type === 'tp' ? '#0d9488' : m.type === 'fp' ? '#f59e0b' : '#ef4444';
      c.fillStyle = col; c.beginPath(); c.arc(x, y, 3.2, 0, 7); c.fill();
      c.fillStyle = col + '22'; c.beginPath(); c.arc(x, y, 8, 0, 7); c.fill();
    });
    c.fillStyle = '#64748b'; c.font = '10px ui-sans-serif'; c.textAlign = 'right';
    for (let v = Math.floor(mn); v <= mx; v += 1) c.fillText(v.toFixed(1), pad.l - 6, Y(v) + 3);
    c.textAlign = 'left'; c.font = '11px ui-sans-serif';
    const lg = [['命中', '#0d9488'], ['误报', '#f59e0b'], ['漏报', '#ef4444']];
    let lx = pad.l + 4;
    lg.forEach(function (g) {
      c.fillStyle = g[1]; c.beginPath(); c.arc(lx + 4, pad.t + 8, 4, 0, 7); c.fill();
      c.fillStyle = '#475569'; c.fillText(g[0], lx + 12, pad.t + 11);
      lx += 58;
    });
    c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif'; c.textAlign = 'right';
    c.fillText('测试集 ' + n + ' 个时间点', w - pad.r, h - 8);
  }

  /* ---------------- ⑨ 情景对比 ---------------- */
  function drawScenario(cv) {
    if (!cv) return;
    const sc = S.scenario;
    const { ctx: c, w, h } = setupCanvas(cv, 240);
    c.clearRect(0, 0, w, h);
    if (!sc) return;
    const pad = { l: 48, r: 16, t: 26, b: 46 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const mx = Math.max.apply(null, sc.map(function (p) { return p.total; }).concat([1]));
    const bw = pw / sc.length;
    const Y = function (v) { return pad.t + ph - v / mx * ph; };
    c.strokeStyle = '#eef3f8';
    for (let k = 0; k <= 4; k++) { const y = pad.t + ph - k / 4 * ph; c.beginPath(); c.moveTo(pad.l, y); c.lineTo(w - pad.r, y); c.stroke(); }
    sc.forEach(function (p, i) {
      const x = pad.l + i * bw + bw * 0.16, bwidth = bw * 0.68;
      const lossH = ph - (ph - p.lossAmt / mx * ph);
      const costH = p.cost / mx * ph;
      c.fillStyle = p.id === 'both' ? 'rgba(13,148,136,.9)' : 'rgba(13,148,136,.45)';
      c.fillRect(x, Y(p.lossAmt), bwidth, Math.max(1, ph - (Y(p.lossAmt) - pad.t)));
      c.fillStyle = 'rgba(148,163,184,.55)';
      c.fillRect(x, Y(p.lossAmt + p.cost), bwidth, Math.max(1, costH));
      c.fillStyle = '#0f172a'; c.font = '600 10px ui-sans-serif'; c.textAlign = 'center';
      c.fillText('¥' + Math.round(p.total).toLocaleString(), x + bwidth / 2, Y(p.lossAmt + p.cost) - 5);
      c.fillStyle = '#475569'; c.font = '10px ui-sans-serif';
      c.fillText(p.name, x + bwidth / 2, pad.t + ph + 16);
      c.fillStyle = p.pWarn > 0.4 ? '#b45309' : '#0f766e';
      c.fillText('跌破概率 ' + (p.pWarn * 100).toFixed(0) + '%', x + bwidth / 2, pad.t + ph + 30);
    });
    c.fillStyle = '#94a3b8'; c.font = '10px ui-sans-serif'; c.textAlign = 'left';
    c.fillText('青色 = 预期死损，灰色 = 处置成本；柱顶为合计（越低越好）', 8, 14);
    c.textAlign = 'right'; c.fillText('单位：元', w - 8, 14);
  }

  /* ---------------- 域骨架 ---------------- */
  function skeleton() {
    return [
      '<div id="do-hero"></div>',
      '<div id="do-start-slot"></div>',
      '<div id="do-kpis" class="home-kpis"></div>',
      '<div id="do-data"></div>',
      '<div id="do-split"></div>',
      '<div id="do-train"></div>',
      '<div id="do-models"></div>',
      '<div id="do-diagnose"></div>',
      '<div id="do-warn"></div>',
      '<div id="do-xai"></div>',
      '<div id="do-decision"></div>',
      '<div id="do-link"></div>',
      '<div id="do-audit"></div>'
    ].join('');
  }

  /* ---------------- 各区块 ---------------- */
  function paintHero() {
    const box = $('do-hero'); if (!box) return;
    const cur = D.ctx.values[D.ctx.n - 1];
    const l = lvl(cur);
    const best = S.best;
    box.innerHTML =
      '<div class="page-hero do-hero-inner">' +
      '<div class="ph-main">' +
      '<span class="ph-kicker">DISSOLVED OXYGEN EARLY-WARNING · 10-MIN SENSOR FUSION</span>' +
      '<h2>溶氧预警中心</h2>' +
      '<p>溶氧（DO）是存塘存活与鲜活供货的<b style="color:#a5f3fc">先行指标</b>：低氧 → 浮头与死损 → 出塘节奏受限 → 可供货量收缩 → 销售预测与备货被迫修正。' +
      '本中心把 5 路传感器的高频信号喂进 9 个候选模型，按 <b style="color:#a5f3fc">70 / 15 / 15</b> 严格时间切分训练、验证、测试，' +
      '以验证集选型、测试集复核，输出未来 1 小时的<b style="color:#a5f3fc">跌破概率、处置窗口与代价</b>，并把结论推给销售侧形成闭环。</p>' +
      '<div class="ph-chips"><span>五传感器融合</span><span>9 模型同台</span><span>严格三分集</span><span>预警命中 F1</span><span>残差自助区间</span><span>Shapley 归因</span><span>销售联动</span></div>' +
      '</div>' +
      '<div class="ph-side">' +
      '<div class="ph-side-row"><span>当前溶氧</span><b style="color:' + l.color + '">' + cur.toFixed(2) + ' mg/L</b></div>' +
      '<div class="ph-side-row"><span>状态</span><b>' + chip(l) + '</b></div>' +
      '<div class="ph-side-row"><span>采样</span><b>10 分钟 · ' + D.ctx.n + ' 点</b></div>' +
      '<div class="ph-side-row"><span>选用模型</span><b>' + (best ? best.name : (S.running ? '训练中…' : '待选定数据')) + '</b></div>' +
      '</div></div>';
  }

  function paintKpis() {
    const box = $('do-kpis'); if (!box) return;
    const cur = D.ctx.values[D.ctx.n - 1], l = lvl(cur);
    const best = S.best, dec = S.decision;
    const minMed = dec ? dec.minMed : null;
    const sc = S.scenario;
    const bestPlan = sc ? sc.slice().sort(function (a, b) { return a.total - b.total; })[0] : null;
    box.innerHTML = [
      kpi('当前溶氧', cur.toFixed(2) + ' mg/L', l.desc, l.color, '🫧'),
      kpi('未来低点（中位）', minMed == null ? '—' : minMed.toFixed(2) + ' mg/L', dec ? ('第 ' + dec.minStep + ' 步 · ' + dec.level.label + ' · 跌破概率 ' + (dec.breachWarn * 100).toFixed(0) + '%') : (S.running ? '训练中' : '待训练'), dec ? dec.level.color : '#94a3b8', '🔻'),
      kpi('测试集 RMSE', best ? best.sets.test.rmse.toFixed(3) + ' mg/L' : '—', best ? ('R² ' + best.sets.test.r2.toFixed(3) + ' · 可用率 ' + best.sets.test.usable.toFixed(0) + '%') : '按时间三分集', '#0f766e', '🧪'),
      kpi('最优处置', bestPlan ? bestPlan.name : '—', bestPlan ? ('合计代价 ¥' + Math.round(bestPlan.total).toLocaleString() + ' · 死损 ' + (bestPlan.mortal * 100).toFixed(1) + '%') : '含死损与处置成本', '#4f46e5', '🛠')
    ].join('');
  }

  function paintData() {
    const box = $('do-data'); if (!box) return;
    const qc = D.qc;
    const raw = D.raw;
    const stat = qc.sensors.map(function (s) {
      return '<div class="do-sensor"><div class="ds-top"><span class="ds-name">' + s.name + '</span><span class="ds-unit">' + (s.unit || '—') + '</span></div>' +
        '<div class="ds-val">' + s.mean.toFixed(2) + '</div>' +
        '<div class="ds-bar"><i style="width:' + Math.max(4, s.cleanRate.toFixed(0)) + '%;background:' + (s.cleanRate > 98 ? '#0d9488' : s.cleanRate > 95 ? '#0284c7' : '#f59e0b') + '"></i></div>' +
        '<div class="ds-meta">区间 ' + s.min.toFixed(1) + ' ~ ' + s.max.toFixed(1) + ' · 有效率 ' + s.cleanRate.toFixed(1) + '% · 缺失 ' + s.missing + ' · 越界 ' + s.oob + ' · 卡死 ' + s.flatRuns + '</div></div>';
    }).join('');
    const timeOf = function (i) {
      const t = D.hf && D.hf.times && D.hf.times[i];
      return t ? String(t).slice(5) : ('#' + i);
    };
    const actionOf = function (t) {
      return t === 'missing' ? '按前后点线性插值补齐'
        : t === 'oob' ? '越界置空后线性插值'
          : t === 'spike' ? '取前后均值替换'
            : '整段标记为卡死并剔除，不参与训练';
    };
    const issueRows = qc.issues.slice(0, 8).map(function (it) {
      return '<tr><td class="num">' + timeOf(it.i) + '</td><td>' + it.key + '</td><td><span class="badge ' + (it.type === 'missing' || it.type === 'oob' || it.type === 'spike' ? 'b-warn' : 'b-mute') + '">' + it.text + '</span></td>' +
        '<td class="num">' + (it.v == null ? '—' : it.v) + '</td><td class="text-xs text-slate-500">' + actionOf(it.type) + '，动作留痕并计入质量得分</td></tr>';
    }).join('');
    const faultRows = (function () {
      const agg = {};
      D.faults.forEach(function (f) { const k = f.key + '|' + f.type; agg[k] = agg[k] || { n: 0, note: f.note, type: f.type, key: f.key, from: f.time }; agg[k].n++; });
      const keys = Object.keys(agg);
      if (!keys.length) return '<tr><td colspan="4" class="text-xs text-slate-500">当前是导入的真实数据，没有人工注入故障；下表异常全部来自真实体检结果</td></tr>';
      return keys.map(function (k) {
        const a = agg[k];
        return '<tr><td>' + a.key + '</td><td><span class="badge ' + (a.type === '缺失' ? 'b-warn' : 'b-mute') + '">' + a.type + '</span></td><td class="num">' + a.n + '</td><td class="text-xs text-slate-500">' + a.note + '（起 ' + a.from + '）</td></tr>';
      }).join('');
    })();
    const src = D.source || { mode: 'demo' };
    box.innerHTML = box0('① 数据接入与体检',
      STEP() + ' 分钟粒度 · ' + (src.mode === 'import' ? '外部导入数据' : '内置演示数据') + ' · 5 路传感器 · 质量得分 ' + qc.score,
      '<div id="do-io"></div>' +
      '<p class="card-desc">数据来自塘口 5 路探头（DO / 水温 / 电导率 / 浊度 / pH），采样间隔 <b>' + STEP() + ' 分钟</b>，共 <b>' + qc.n + ' 个时间点</b>。' +
      '体检逻辑：越界按量程判定、尖峰用 5 点滚动中位数的稳健 z 分数、卡死按"连续相同读数超过本传感器 95 分位 2.5 倍"判定，' +
      '修复策略是越界置空后线性插值、尖峰取前后均值、缺失按前后点插值，全部修复动作留痕。<b>质量得分 ' + qc.score + '（' + qc.grade + '）</b>。</p>' +
      '<div class="do-sensors">' + stat + '</div>' +
      '<div class="do-two">' +
      '<div><div class="do-sub">异常明细（前 8 条 / 共 ' + qc.issues.length + ' 条）</div>' +
      table(['时间', '通道', '类型', '读数', '处理'], issueRows.length ? [issueRows] : ['<tr><td colspan="5" class="text-sm text-slate-400">无异常</td></tr>']) + '</div>' +
      '<div><div class="do-sub">注入的故障场景（用于验证鲁棒性）</div>' +
      table(['通道', '故障', '点数', '说明'], [faultRows]) + '</div>' +
      '</div>' +
      '<p class="do-note">说明：高频层用于模型训练与预警推理；日尺度层（' + D.daily.length + ' 天，含投喂/密度/天气）用于与销售单据对齐的业务联动。两层共享同一时间口径（截至 ' + D.daily[D.daily.length - 1].date + '）。</p>');
    if (window.DOCEAN_IMPORT) { try { window.DOCEAN_IMPORT.paint(); } catch (e) { console.warn(e); } }
  }

  function paintSplit() {
    const box = $('do-split'); if (!box) return;
    const ctx = D.ctx, n = ctx.n;
    const seg = function (v, col, lab, sub) {
      return '<div class="split-seg" style="width:' + (v / n * 100).toFixed(2) + '%;background:' + col + '"><b>' + lab + '</b><span>' + v + ' 点 · ' + (v / n * 100).toFixed(1) + '%</span><i>' + sub + '</i></div>';
    };
    box.innerHTML = box0('② 数据集三分（严格按时间顺序，不打乱、不交叉）',
      '训练 70% 拟合参数 · 验证 15% 早停与选型 · 测试 15% 只做最终复核',
      '<div class="split-bar do-splitbar">' +
      seg(ctx.nTrain, 'linear-gradient(90deg,#0d9488,#14b8a6)', '训练集', '拟合参数') +
      seg(ctx.nVal, 'linear-gradient(90deg,#0284c7,#38bdf8)', '验证集', '早停/选型') +
      seg(ctx.nTest, 'linear-gradient(90deg,#6366f1,#a78bfa)', '测试集', '最终评估') +
      '</div>' +
      '<div class="do-three">' +
      '<div class="metric-box"><div class="m-lab">训练集 · ' + ctx.nTrain + ' 点</div><div class="do-mini">' + D.hf.times[0] + ' → ' + D.hf.times[ctx.nTrain - 1] + '</div><p class="do-p">只用于拟合权重与系数。标准化均值 / 方差也只从这里估计，验证与测试段的信息不参与，杜绝信息泄漏。</p></div>' +
      '<div class="metric-box"><div class="m-lab">验证集 · ' + ctx.nVal + ' 点</div><div class="do-mini">' + D.hf.times[ctx.nTrain] + ' → ' + D.hf.times[ctx.nValEnd - 1] + '</div><p class="do-p">只用于早停、WOA 适应度与八项准则选型。它决定"用哪个模型"，但绝不进入最终报告的数字。</p></div>' +
      '<div class="metric-box"><div class="m-lab">测试集 · ' + ctx.nTest + ' 点</div><div class="do-mini">' + D.hf.times[ctx.nValEnd] + ' → ' + D.hf.times[n - 1] + '</div><p class="do-p">封存到选型结束才打开，只算一次泛化指标与 DM 检验。因此"测试集 RMSE"就是模型面对新数据的真实水平。</p></div>' +
      '</div>' +
      '<p class="do-note">为什么按时间切而不随机切：溶氧是强自相关序列，随机打乱会让"未来"泄漏到训练段，测试误差会虚低 30%~60%。按时间切虽然更严格，但得到的误差才是上线后能兑现的误差。</p>');
  }

  function paintTrain() {
    const box = $('do-train'); if (!box) return;
    const p = S.progress;
    const keyBox = D.ALL_KEYS.map(function (k) {
      const on = S.keys.indexOf(k) >= 0;
      const sp = D.SPECS[k] || {};
      return '<label class="do-key' + (on ? ' on' : '') + '"><input type="checkbox" ' + (on ? 'checked' : '') + ' onchange="DOCEAN_UI.toggleKey(\'' + k + '\',this.checked)">' +
        '<span><b>' + (sp.name || k) + '</b><i>' + (sp.cat || '') + '</i></span></label>';
    }).join('');
    const bud = [['fast', '快速', '12 轮 · 约数十秒'], ['full', '精细', '40 轮 · 数分钟']].map(function (b) {
      return '<button class="do-seg' + (S.budget === b[0] ? ' on' : '') + '" onclick="DOCEAN_UI.setBudget(\'' + b[0] + '\')" title="' + b[2] + '">' + b[1] + '<i>' + b[2] + '</i></button>';
    }).join('');
    const hb = [6, 12, 18].map(function (h) {
      return '<button class="do-seg' + (S.H === h ? ' on' : '') + '" onclick="DOCEAN_UI.setH(' + h + ')">' + (h * STEP()) + ' 分钟</button>';
    }).join('');
    box.innerHTML = box0('③ 训练控制台',
      '端侧训练，不上传任何数据；同一数据与种子结果可复现',
      '<div class="do-ctrl">' +
      '<div class="do-ctrl-col"><div class="do-sub">候选模型（勾选参与本次同台竞技）</div><div class="do-keys">' + keyBox + '</div></div>' +
      '<div class="do-ctrl-col">' +
      '<div class="do-sub">训练预算</div><div class="do-segbar">' + bud + '</div>' +
      '<div class="do-sub" style="margin-top:12px">预警步长 H（向前滚动预测）</div><div class="do-segbar">' + hb + '</div>' +
      '<div class="do-sub" style="margin-top:12px">阈值（mg/L）</div>' +
      '<div class="do-thr"><label>预警线<input id="do-warn-input" type="number" step="0.1" value="' + S.warn + '" onchange="DOCEAN_UI.setWarn(this.value)"></label>' +
      '<label>死鱼临界<input id="do-stress" type="number" step="0.1" value="' + S.stress + '" onchange="DOCEAN_UI.setStress(this.value)"></label></div>' +
      '<button class="do-run" id="do-run-btn" onclick="DOCEAN_UI.run()" ' + (S.running ? 'disabled' : '') + '>' + (S.running ? '训练中…' : '开始训练并预警') + '</button>' +
      '<div class="do-prog"><i id="do-prog-bar" style="width:' + (p.pct || 0) + '%"></i></div>' +
      '<div class="do-prog-txt" id="do-prog-txt">' + p.msg + '</div>' +
      '</div></div>' +
      '<p class="do-note">每个模型都只用训练窗口拟合；验证集用于早停与 WOA 适应度；混合模型（ARIMA + 多传感器线性旁路 + 神经残差）在验证集上拟合调配系数 α，网络若无增益会自动退化为线性部分，不会把噪声硬加进预测。</p>');
  }

  function paintModels() {
    const box = $('do-models'); if (!box) return;
    const res = S.res;
    if (!res) {
      box.innerHTML = box0('④ 模型对比与选型论证', '等待训练', '<div class="do-empty">数据已就绪，九种模型尚未训练。请在上方「③ 训练控制台」选择模型、预算与预警步长后，点「开始训练并预警」——训练只在点击后启动。</div>');
      return;
    }
    const rows = res.rows.slice().sort(function (a, b) {
      if (a.baseline !== b.baseline) return a.baseline ? 1 : -1;
      return (b._score ? b._score.score : -1) - (a._score ? a._score.score : -1);
    });
    const tr = rows.map(function (r) {
      const isBest = r.key === res.best.key;
      const sc = r._score ? (r._score.score * 100).toFixed(1) : '—';
      const dm = r.key === res.best.key ? '—' : (r.dm != null ? (typeof r.dm === 'number' ? r.dm : r.dm.p) : null);
      /* 小样本（如 30 行）时个别模型某些集可能无指标：一律呈示「—」，绝不因一个空值中断整域投影 */
      const st = r.sets || {}, tr0 = st.train || {}, va = st.val || {}, te = st.test || {};
      const msTest = (r.ms && r.ms.test) || {}, alTest = (r.alarm && r.alarm.test) || {};
      return '<tr class="' + (isBest ? 'best-row' : '') + '">' +
        '<td><b>' + r.name + '</b>' + (isBest ? ' <span class="badge b-ok">★ 选用</span>' : '') + (r.baseline ? ' <span class="text-[10px] text-slate-400">参照</span>' : '') + '</td>' +
        '<td class="text-xs text-slate-500">' + (r.cat || '—') + '</td>' +
        '<td class="num">' + num(tr0.rmse, 3) + '</td>' +
        '<td class="num">' + num(va.rmse, 3) + '</td>' +
        '<td class="num font-semibold">' + num(te.rmse, 3) + '</td>' +
        '<td class="num">' + num(te.r2, 3) + '</td>' +
        '<td class="num">' + (te.usable == null ? '—' : num(te.usable, 0) + '%') + '</td>' +
        '<td class="num">' + num(msTest.rmse, 3) + '</td>' +
        '<td class="num">' + num(alTest.f1, 2) + '</td>' +
        '<td class="num">' + (alTest.leadMin == null ? '—' : num(alTest.leadMin, 0) + '′') + '</td>' +
        '<td class="num">' + (dm == null ? '—' : (typeof dm === 'number' ? dm.toFixed(3) : '—')) + '</td>' +
        '<td class="num">' + sc + '</td></tr>';
    }).join('');
    const reason = D.pickReason(res);

    // 关键对比：验证最优 vs 测试最优
    const testBest = res.testBest || res.best;
    const note = (testBest.key === res.best.key)
      ? '验证集选出的模型在测试集上同样最优，说明选型没有过拟合验证集。'
      : '注意：测试集上误差最低的是 ' + testBest.name + '，但它在验证集上并非最优（' + num(testBest.sets && testBest.sets.val && testBest.sets.val.rmse, 3) + ' vs ' + num(res.best.sets && res.best.sets.val && res.best.sets.val.rmse, 3) + '）。按预注册规则仍采用验证集最优模型，避免"用测试集挑模型"的乐观偏差。';

    box.innerHTML = box0('④ 模型对比与选型论证',
      '九模型同台 · 三集指标并列 · 验证集八项准则加权 · 测试集只复核',
      '<div class="do-table-wrap"><table class="do-table do-model-table"><thead><tr>' +
      ['模型', '类别', '训练<br>RMSE', '验证<br>RMSE', '测试<br>RMSE', '测试<br>R²', '测试<br>可用率', '6步<br>RMSE', '预警<br>F1', '平均<br>提前量', 'DM<br>p 值', '综合<br>得分'].map(function (h) { return '<th>' + h + '</th>'; }).join('') +
      '</tr></thead><tbody>' + tr + '</tbody></table></div>' +
      '<div class="do-reason"><b>为什么选它</b><p>' + reason + '</p>' +
      '<p class="do-warnline">' + note + '</p></div>' +
      '<div class="do-crit">' + (res.crit || []).map(function (c) { return '<span class="do-crit-item"><b>' + c.short + '</b>权重 ' + (c.weight == null ? '—' : (c.weight * 100).toFixed(0) + '%') + '<i>' + c.label + '</i></span>'; }).join('') + '</div>' +
      '<p class="do-note">指标口径：RMSE / MAE 单位 mg/L（越小越好）；可用率 = 误差 ≤ 0.3 mg/L 的样本占比；预警 F1 以预警线为界、按 6 步预报统计命中/误报/漏报；DM p 值 < 0.05 表示与选用模型的精度差异在统计上显著。</p>');
  }

  function paintDiagnose() {
    const box = $('do-diagnose'); if (!box) return;
    if (!S.res) { box.innerHTML = ''; return; }
    const row = S.res.best;
    box.innerHTML = box0('⑤ 拟合诊断：它到底学到了什么',
      '三段拟合曲线 + 验证/测试散点 + 残差自相关 + 各模型训练损失',
      '<div class="do-chart"><canvas id="do-trend"></canvas></div>' +
      '<p class="do-note">三段底色分别是训练 / 验证 / 测试段：训练段曲线贴得紧不代表什么，关键看蓝、紫两段是否同样贴合——若训练段明显更贴，就是过拟合。</p>' +
      '<div class="do-two">' +
      '<div><div class="do-sub">验证集 / 测试集 预测-实测散点</div><canvas id="do-scatter"></canvas>' +
      '<p class="do-note">点越靠近虚线（y = x）越准；验证与测试的点云形状接近，说明模型没有"只适应一段时间"。</p></div>' +
      '<div><div class="do-sub">残差自相关（测试集）</div><canvas id="do-acf"></canvas>' +
      '<p class="do-note">若前几阶显著越界，说明残差里还有规律没被吃掉；全都落在阴影内，说明模型已把可解释的结构用尽，剩下的是随机噪声。</p></div>' +
      '</div>' +
      '<div class="do-sub" style="margin-top:6px">各模型训练 / 验证损失曲线（早停位置）</div><canvas id="do-loss"></canvas>' +
      '<p class="do-note">训练损失持续下降而验证损失抬头，就是过拟合的起点；系统按验证损失回滚到最优检查点，因此"最优轮次"通常早于总轮次。</p>');
  }

  function paintWarn() {
    const box = $('do-warn'); if (!box) return;
    if (!S.res) { box.innerHTML = ''; return; }
    const a = S.res.best.alarm ? S.res.best.alarm.test : null, av = S.res.best.alarm ? S.res.best.alarm.val : null;
    const dec = S.decision || (typeof D.decision === 'function' ? D.decision() : D.decision);
    if (!dec || dec.minMed == null) { box.innerHTML = box0('⑥ 未来 ' + (S.H * STEP()) + ' 分钟预警', '多步滚动预测', '<div class="do-empty">本次数据不足以生成多步预警区间，请补充更长时间跨度的数据后重跑。</div>'); return; }
    const alarmRow = function (name, x) {
      if (!x) return '<tr><td>' + name + '</td><td class="num" colspan="7">样本不足，未统计</td></tr>';
      const pct = function (v) { return v == null ? '—' : (v * 100).toFixed(1) + '%'; };
      const ev = (x.tp || 0) + (x.fp || 0) + (x.fn || 0);
      /* 本段没有任何跌破事件时，F1/精确率/召回率在数学上无定义：呈示"—"而不是 0，规避被误读成"模型全错" */
      const noEv = ev === 0;
      return '<tr><td>' + name + (noEv ? ' <span class="text-[10px] text-slate-400">无跌破事件</span>' : '') + '</td>' +
        '<td class="num">' + (x.tp == null ? '—' : x.tp) + '</td><td class="num">' + (x.fp == null ? '—' : x.fp) + '</td><td class="num">' + (x.fn == null ? '—' : x.fn) + '</td>' +
        '<td class="num">' + (noEv ? '—' : pct(x.precision)) + '</td><td class="num">' + (noEv ? '—' : pct(x.recall)) + '</td>' +
        '<td class="num font-semibold">' + (noEv ? '—' : num(x.f1, 2)) + '</td><td class="num">' + (x.leadMin == null ? '—' : x.leadMin.toFixed(0) + ' 分钟') + '</td></tr>';
    };
    box.innerHTML = box0('⑥ 未来 ' + (S.H * STEP()) + ' 分钟预警',
      '多步滚动预测 + 残差自助区间 + 跌破概率 + 命中率复核',
      '<div class="do-chart"><canvas id="do-forecast"></canvas></div>' +
      '<div class="do-four">' +
      '<div class="metric-box"><div class="m-lab">中位最低点</div><div class="m-val" style="color:' + (dec.level ? dec.level.color : '#0f172a') + '">' + num(dec.minMed, 2) + '</div><p class="do-p">第 ' + dec.minStep + ' 步 / 共 ' + S.H + ' 步</p></div>' +
      '<div class="metric-box"><div class="m-lab">跌破预警线概率</div><div class="m-val">' + num((dec.breachWarn == null ? 0 : dec.breachWarn) * 100, 0) + '%</div><p class="do-p">300 条残差路径中最低值 &lt; ' + S.warn + ' 的比例</p></div>' +
      '<div class="metric-box"><div class="m-lab">跌破死鱼临界概率</div><div class="m-val" style="color:' + ((dec.breachStress || 0) > 0.2 ? '#ef4444' : '#0f766e') + '">' + num((dec.breachStress == null ? 0 : dec.breachStress) * 100, 0) + '%</div><p class="do-p">&lt; ' + S.stress + ' mg/L 的路径占比</p></div>' +
      '<div class="metric-box"><div class="m-lab">处置窗口</div><div class="m-val">' + (dec.firstBreach ? (dec.firstBreach * STEP()) + '′' : '暂无') + '</div><p class="do-p">' + (dec.firstBreach ? '距跌破预警线的中位时间' : '当前窗口内不跌破') + '</p></div>' +
      '</div>' +
      '<div class="do-two" style="margin-top:10px">' +
      '<div><div class="do-sub">预警命中复核（以 ' + S.warn + ' mg/L 为界）</div>' +
      table(['数据集', '命中', '误报', '漏报', '精确率', '召回率', 'F1', '平均提前量'], [alarmRow('验证集', av), alarmRow('测试集', a)]) +
      '<p class="do-note">统计方式：每 3 步设一个预警起点，向前预报 6 步（1 小时），预报"将跌破"且实际跌破 = 命中；报了没跌 = 误报；跌了没报 = 漏报。提前量 = 从发出警报到实际跌破的时间，直接决定还能不能救。' +
      ((((a && (a.tp || 0) + (a.fp || 0) + (a.fn || 0)) || 0) + ((av && (av.tp || 0) + (av.fp || 0) + (av.fn || 0)) || 0)) === 0
        ? '本次数据全程未跌破 <b>' + S.warn + ' mg/L</b>，没有可计分的预警事件，因此精确率/召回率/F1 显示"—"（无定义），而不是 0——这不代表模型失效，只说明这段数据太平稳，无法检验预警能力。'
        : '') + '</p></div>' +
      '<div><div class="do-sub">测试集预警回放</div><canvas id="do-alarm"></canvas>' +
      '<p class="do-note">每个点是一次预警起点：绿色命中、橙色误报、红色漏报。漏报集中在"骤降"处（如暴雨、突然停风），这也是需要人工巡塘兜底的地方。</p></div>' +
      '</div>');
  }

  function paintXAI() {
    const box = $('do-xai'); if (!box) return;
    if (!S.res) { box.innerHTML = ''; return; }
    const ex = S.exp;
    const top = ex && ex.players ? ex.players.slice().sort(function (a, b) { return Math.abs(b.phi) - Math.abs(a.phi); })[0] : null;
    const sl = ex && ex.slivers ? ex.slivers.slice().sort(function (a, b) { return Math.abs(b.phi) - Math.abs(a.phi); })[0] : null;
    box.innerHTML = box0('⑦ 可解释：这次预测是谁在推、谁在拉',
      '传感器 Shapley（精确枚举 2^P 联盟）+ 三时间切片 + 滞后遮挡 + 耦合矩阵',
      '<div class="do-two">' +
      '<div><div class="do-sub">各传感器对"下一个点"的边际贡献（mg/L）</div><canvas id="do-shap"></canvas>' +
      '<p class="do-note">' + (top ? '当前贡献最大的是 <b>' + top.name + '</b>（' + (top.phi >= 0 ? '+' : '') + top.phi.toFixed(3) + ' mg/L），' : '') +
      (sl ? '时间维度上主要来自 <b>' + sl.name + '</b>（' + (sl.phi >= 0 ? '+' : '') + sl.phi.toFixed(3) + ' mg/L）。' : '') +
      'Σφ 严格等于"预测值 − 基准值"，满足 Shapley 效率性，不是示意条形图。</p></div>' +
      '<div><div class="do-sub">传感器耦合矩阵（谁和谁一起动）</div><canvas id="do-corr"></canvas>' +
      '<p class="do-note">水温与溶氧通常负相关（温度越高、饱和溶氧越低）；浊度高往往意味着藻相活跃、白天光合作用强、夜间耗氧也强，所以它既是"帮手"也是"隐患"，要结合时段看。</p></div>' +
      '</div>' +
      '<div class="do-explain">' +
      '<p><b>怎么读这张图：</b>把模型当成一个"投票器"，每个传感器是一票。Shapley 值回答的是"如果这一路传感器的信息突然消失，预测会移动多少"，因此它可以跨传感器比较，也可以直接和 mg/L 相加。</p>' +
      '<p><b>业务含义：</b>如果 DO 自身历史占绝对主导，说明系统处在"惯性区"，短期可预测性强；一旦水温或浊度的贡献抬头，说明外部扰动正在接管，这时模型误差会放大，应以更保守的阈值和更短的预报步长使用。</p>' +
      '</div>');
  }

  function paintDecision() {
    const box = $('do-decision'); if (!box) return;
    if (!S.res) { box.innerHTML = ''; return; }
    const d = S.decision, sc = S.scenario;
    const planRows = sc.map(function (p) {
      return '<tr class="' + (p.id === 'both' ? 'best-row' : '') + '"><td><b>' + p.name + '</b><div class="text-xs text-slate-500">' + p.note + '</div></td>' +
        '<td class="num">' + p.min.toFixed(2) + '</td><td class="num">' + (p.pWarn * 100).toFixed(0) + '%</td><td class="num">' + (p.pStress * 100).toFixed(0) + '%</td>' +
        '<td class="num">' + (p.mortal * 100).toFixed(1) + '%</td><td class="num">¥' + Math.round(p.lossAmt).toLocaleString() + '</td>' +
        '<td class="num">¥' + Math.round(p.cost).toLocaleString() + '</td><td class="num font-semibold">¥' + Math.round(p.total).toLocaleString() + '</td></tr>';
    }).join('');
    box.innerHTML = box0('⑧ 决策：现在做什么、代价多少',
      '风险分级 → 处置动作 → 情景对比 → 成本收益',
      '<div class="do-decision-top">' +
      '<div class="do-dlevel" style="background:' + d.level.bg + ';border-color:' + d.level.color + '55">' +
      '<span>风险等级</span><b style="color:' + d.level.color + '">' + d.level.label + '</b><i>' + d.level.desc + '</i></div>' +
      '<div class="do-dsum"><p>' + d.summary + '</p>' +
      '<div class="do-dmeta"><span>存塘 <b>' + Math.round(d.stockKg).toLocaleString() + ' kg</b></span><span>塘口价 <b>' + d.price + ' 元/kg</b></span>' +
      '<span>建议增氧 <b>' + d.aeration + ' 台 × ' + d.aerHours + ' h</b></span><span>投喂下调 <b>' + Math.round(d.feedCut * 100) + '%</b></span>' +
      '<span>电费 <b>¥' + Math.round(d.aerCost) + '</b></span></div></div></div>' +
      '<ol class="do-actions">' + d.actions.map(function (a) { return '<li>' + a + '</li>'; }).join('') + '</ol>' +
      '<div class="do-sub">情景模拟：不同处置强度下的最低溶氧、跌破概率与合计代价</div>' +
      '<div class="do-chart"><canvas id="do-scenario"></canvas></div>' +
      table(['处置方案', '最低 DO', '跌破预警', '跌破临界', '预期死损', '死损金额', '处置成本', '合计'], [planRows]) +
      '<p class="do-note">合计 = 死损金额 + 处置成本。死损率按风险档位与跌破临界概率联合估计（越接近泛塘，边际损失上升越快），因此"多开一台增氧机"的几十块电费，通常远低于 1% 的死损。</p>');
  }

  function paintLink() {
    const box = $('do-link'); if (!box) return;
    if (!S.res) { box.innerHTML = ''; return; }
    const k = S.link || D.link();
    const d = S.decision || (typeof D.decision === 'function' ? D.decision() : D.decision);
    if (!d || d.cur == null) { box.innerHTML = ''; return; }
    const F = window.fcResult;
    let body = '<div class="do-linkflow">' +
      '<div class="do-lstep"><b>塘口溶氧</b><span>' + d.cur.toFixed(2) + ' mg/L · ' + d.level.label + '</span></div><i>→</i>' +
      '<div class="do-lstep"><b>预期死损</b><span>' + (d.mortal * 100).toFixed(1) + '% · ' + Math.round(d.lossKg) + ' kg</span></div><i>→</i>' +
      '<div class="do-lstep"><b>可供货量</b><span>' + Math.round(d.availKg).toLocaleString() + ' kg</span></div><i>→</i>' +
      '<div class="do-lstep"><b>销售可兑现</b><span>' + (k.hasForecast ? (k.factor * 100).toFixed(0) + '%' : '待预测') + '</span></div>' +
      '</div>';
    if (k.hasForecast) {
      body += '<div class="do-four">' +
        '<div class="metric-box"><div class="m-lab">未来 ' + k.horizon + ' 天预测需求</div><div class="m-val">' + (k.isQty ? Math.round(k.demandKg).toLocaleString() + ' kg' : '¥' + Math.round(k.forecastTotal).toLocaleString()) + '</div><p class="do-p">来自智能预测引擎（' + (F.best ? F.best.name : '') + '）</p></div>' +
        '<div class="metric-box"><div class="m-lab">可供货覆盖倍数</div><div class="m-val" style="color:' + (k.cover >= 1 ? '#0f766e' : '#b45309') + '">' + k.cover.toFixed(2) + '×</div><p class="do-p">可供货 ÷ 预测需求</p></div>' +
        '<div class="metric-box"><div class="m-lab">可兑现比例</div><div class="m-val">' + (k.factor * 100).toFixed(0) + '%</div><p class="do-p">低于 100% 时按此系数修正鲜活品类预测</p></div>' +
        '<div class="metric-box"><div class="m-lab">缺口 / 余量</div><div class="m-val" style="color:' + (k.gapKg >= 0 ? '#0f766e' : '#ef4444') + '">' + (k.gapKg >= 0 ? '+' : '') + Math.round(k.gapKg).toLocaleString() + ' kg</div><p class="do-p">' + (k.gapKg >= 0 ? '可供货有余' : '存在断档风险') + '</p></div>' +
        '</div>' +
        '<p class="do-note">' + k.verdict + '</p>' +
        '<div class="do-linkbtns"><button class="do-run sm" onclick="DOCEAN_UI.applyLink()">把联动修正应用到销售预测</button>' +
        '<button class="do-ghost" onclick="switchTab(\'forecast\')">去预测引擎查看</button></div>';
    }
    /* 统一决策链：五个环节用同一份数据、同一次运算，规避"溶氧说一套、销售说一套" */
    body += (window.chainHtml ? window.chainHtml('do') : '');
    box.innerHTML = box0('⑨ 与销售预测的闭环', '溶氧风险如何变成"能卖多少"的约束', body +
      '<p class="do-note">链路逻辑：死损直接减少可出塘量；低氧还会迫使提前出塘、集中上市，压低鲜活溢价。系统把这两件事合成一个"可供货系数"，作用在销售预测上，得到可兑现的销售额——这比单看预测更接近真实能收到的钱。</p>');
  }

  function paintAudit() {
    const box = $('do-audit'); if (!box) return;
    const hfHash = window.KM_PIPE ? KM_PIPE.hashOf(Object.keys(D.qc.cleaned).map(function (k) { return D.qc.cleaned[k]; })) : '—';
    box.innerHTML = box0('⑩ 可复现与审计',
      '任何人拿到同一份数据，都能复现同一组数字',
      '<div class="do-audit">' +
      '<div><span>数据指纹</span><b>' + hfHash + '</b></div>' +
      '<div><span>样本量</span><b>' + D.ctx.n + ' 点 × ' + D.ctx.F + ' 维特征</b></div>' +
      '<div><span>回看窗口</span><b>' + D.ctx.L + ' 步（4 小时）</b></div>' +
      '<div><span>随机种子</span><b>2021 + 模型序号×7</b></div>' +
      '<div><span>本次耗时</span><b>' + (S.trainMs / 1000).toFixed(1) + ' 秒</b></div>' +
      '<div><span>训练设备</span><b>本机 CPU（Web 端侧）</b></div>' +
      '</div>' +
      '<div class="do-linkbtns">' +
      '<button class="do-ghost" onclick="DOCEAN_UI.exportCSV()">导出预警明细 CSV</button>' +
      '<button class="do-ghost" onclick="DOCEAN_UI.exportReport()">生成处置单（可打印）</button>' +
      '<button class="do-ghost" onclick="DOCEAN_UI.copyBrief()">复制给秦思的分析简报</button>' +
      '</div>' +
      '<p class="do-note">审计要点：① 三分集边界与样本数写入导出文件；② 指标由同一份预测数组计算，不存在"页面数字与导出数字不一致"；③ 处置单包含触发阈值、模型名、误差区间与建议动作，可留档追责。</p>');
  }

  function box0(t, s, body) {
    return '<div class="card mb-4"><div class="card-head"><h3>' + t + '</h3><span class="card-sub">' + s + '</span></div>' + body + '</div>';
  }

  /* ---------------- 绘制调度 ---------------- */
  function drawAll() {
    requestAnimationFrame(function () {
      try {
        if (S.res) {
          drawTrend($('do-trend'));
          drawScatter($('do-scatter'));
          drawACF($('do-acf'));
          drawLoss($('do-loss'));
          drawForecast($('do-forecast'));
          drawShap($('do-shap'));
          drawCorr($('do-corr'));
          drawAlarm($('do-alarm'));
          drawScenario($('do-scenario'));
        }
      } catch (e) { console.warn('[DOCEAN] draw', e); }
    });
  }

  /* 每个区块单独兜底：任何一块出问题（例如小样本下某模型指标为空）都不能连累后面的区块 */
  function paintSafe(fn) {
    try { fn(); } catch (e) { console.warn('[DOCEAN_UI] paint', fn.name || '?', e && e.message); }
  }
  function paintAll() {
    if (!fullShell()) return;
    [paintHero, paintKpis, paintData, paintSplit, paintTrain,
     paintModels, paintDiagnose, paintWarn, paintXAI, paintDecision, paintLink, paintAudit]
      .forEach(paintSafe);
    drawAll();
    paintStart();
  }

  /* ---------------- 交互 ---------------- */
  const UI = {
    toggleKey: function (k, on) {
      const i = S.keys.indexOf(k);
      if (on && i < 0) S.keys.push(k);
      if (!on && i >= 0) S.keys.splice(i, 1);
      if (!S.keys.length) S.keys.push('LSTM');
      paintTrain();
    },
    setBudget: function (b) { S.budget = b; paintTrain(); },
    setH: function (h) { S.H = h; paintTrain(); if (S.ready) UI.retrainLight(); },
    setWarn: function (v) {
      const x = parseFloat(v); if (!isFinite(x) || x <= 0) return;
      S.warn = x; if (S.ready) { S.decision = null; UI.retrainLight(); }
    },
    setStress: function (v) {
      const x = parseFloat(v); if (!isFinite(x) || x <= 0) return;
      S.stress = x; if (S.ready) { S.decision = null; UI.retrainLight(); }
    },
    retrainLight: function () {
      // 只重算评估/区间/决策（复用已训练权重），不重新训练
      if (S.running || !S.res) return;
      try {
        const res = KM_PIPE.evaluateAll(D.ctx, S.models, S.H, null, S.warn);
        S.res = res; S.best = res.best;
        S.band = KM_PIPE.band(D.ctx, res.best, S.H, 300);
        S.exp = S.exp || null;
        S.decision = null; S.decision = D.rebuild().decision;
        S.scenario = D.scenario(); S.link = D.link();
        paintKpis(); paintModels(); paintWarn(); paintDecision(); paintLink(); drawAll();
      } catch (e) { console.warn(e); }
    },
    repaint: function () { paintAll(); },
    run: function () {
      if (S.running) return;
      S.progress = { stage: 'run', msg: '准备训练…', pct: 0 };
      paintTrain(); paintHero();
      D.run({
        keys: S.keys.slice(),
        onProgress: function (p) {
          const bar = document.getElementById('do-prog-bar'), txt = document.getElementById('do-prog-txt');
          if (bar) bar.style.width = (p.pct || 0) + '%';
          if (txt) txt.textContent = p.msg;
        },
        onDone: function () { paintAll(); toast('溶氧模型训练完成：' + (S.best ? S.best.name : '')); }
      }).then(function () { paintAll(); });
      setTimeout(paintHero, 0);   // D.run 起跑后 S.running 才置真，补一次刷新生效头图状态
    },
    applyLink: function () {
      const k = S.link;
      if (!k || !k.hasForecast) return toast('先在预测引擎跑一次销售预测', false);
      const F = window.fcResult;
      if (!F || !F.best) return;
      const factor = Math.max(0.5, Math.min(1, k.factor));
      F.best.fut = (F.best.fut || []).map(function (v) { return v * factor; });
      F.doLink = { factor: factor, note: '按溶氧联动修正：死损与集中出塘导致可供货仅覆盖需求的 ' + (k.cover * 100).toFixed(0) + '%' };
      try { if (typeof drawFcChart === 'function') drawFcChart(); if (typeof renderFcKpis === 'function') renderFcKpis(); } catch (e) {}
      toast('已按 ' + (factor * 100).toFixed(0) + '% 可兑现系数修正销售预测');
      paintLink();
    },
    exportCSV: function () {
      if (!S.res) return toast('先完成训练', false);
      const rows = [['时间', '实测DO', '预测DO(一步)', '残差', '预警线', '是否低于预警线']];
      const ctx = D.ctx, fit = S.res.best.fitted;
      for (let i = ctx.nTrain; i < ctx.n; i++) {
        rows.push([D.hf.times[i], ctx.values[i].toFixed(2), (fit[i] || 0).toFixed(2), (ctx.values[i] - (fit[i] || 0)).toFixed(3), S.warn, ctx.values[i] < S.warn ? '是' : '否']);
      }
      rows.push([]);
      rows.push(['模型', S.res.best.name, '训练RMSE', S.res.best.sets.train.rmse.toFixed(4), '验证RMSE', S.res.best.sets.val.rmse.toFixed(4), '测试RMSE', S.res.best.sets.test.rmse.toFixed(4)]);
      rows.push(['三分集', ctx.nTrain, ctx.nVal, ctx.nTest]);
      const csv = '\ufeff' + rows.map(function (r) { return r.join(','); }).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = '溶氧预警明细_' + D.daily[D.daily.length - 1].date + '.csv';
      a.click();
      toast('已导出预警明细 CSV');
    },
    exportReport: function () {
      if (!S.res) return toast('先完成训练', false);
      const d = S.decision, b = S.res.best;
      const w = window.open('', '_blank');
      if (!w) return toast('浏览器拦截了新窗口', false);
      const html = '<!doctype html><meta charset="utf-8"><title>溶氧风险处置单</title>' +
        '<style>body{font-family:"Microsoft YaHei",system-ui;max-width:760px;margin:32px auto;line-height:1.8;color:#0f172a}h1{font-size:22px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border:1px solid #dbe3ec;padding:8px;font-size:13px;text-align:left}th{background:#f4f8fb}.k{color:#0f766e;font-weight:700}</style>' +
        '<h1>溶氧风险处置单</h1><p>生成时间：' + new Date().toLocaleString('zh-CN') + ' · 数据指纹：' + KM_PIPE.hashOf(Object.keys(D.qc.cleaned).map(function (k) { return D.qc.cleaned[k]; })) + '</p>' +
        '<table><tr><th>当前溶氧</th><td>' + d.cur.toFixed(2) + ' mg/L（' + d.level.label + '）</td></tr>' +
        '<tr><th>未来 ' + (S.H * STEP()) + ' 分钟最低（中位）</th><td>' + d.minMed.toFixed(2) + ' mg/L，第 ' + d.minStep + ' 步</td></tr>' +
        '<tr><th>跌破预警线概率</th><td>' + (d.breachWarn * 100).toFixed(0) + '%（预警线 ' + S.warn + ' mg/L）</td></tr>' +
        '<tr><th>跌破死鱼临界概率</th><td>' + (d.breachStress * 100).toFixed(0) + '%（临界 ' + S.stress + ' mg/L）</td></tr>' +
        '<tr><th>选用模型 / 测试误差</th><td>' + b.name + ' · RMSE ' + b.sets.test.rmse.toFixed(3) + ' mg/L · R² ' + b.sets.test.r2.toFixed(3) + '</td></tr>' +
        '<tr><th>预期死损</th><td>' + (d.mortal * 100).toFixed(1) + '%（约 ' + Math.round(d.lossKg) + ' kg / ¥' + Math.round(d.lossAmt).toLocaleString() + '）</td></tr></table>' +
        '<h3>处置动作</h3><ol>' + d.actions.map(function (a) { return '<li>' + a + '</li>'; }).join('') + '</ol>' +
        '<p>责任人：__________ 执行时间：__________ 复核人：__________</p>';
      w.document.write(html); w.document.close();
      setTimeout(function () { try { w.print(); } catch (e) {} }, 400);
    },
    copyBrief: function () {
      if (!S.res) return;
      const d = S.decision, b = S.res.best;
      const txt = '【溶氧简报】当前 ' + d.cur.toFixed(2) + ' mg/L（' + d.level.label + '）；未来 ' + (S.H * STEP()) + ' 分钟最低中位 ' + d.minMed.toFixed(2) +
        '，跌破预警线概率 ' + (d.breachWarn * 100).toFixed(0) + '%，跌破临界 ' + (d.breachStress * 100).toFixed(0) + '%；选用 ' + b.name +
        '（测试 RMSE ' + b.sets.test.rmse.toFixed(3) + '，预警 F1 ' + b.alarm.test.f1.toFixed(2) + '）；建议 ' + d.aeration + ' 台增氧 ' + d.aerHours + ' 小时，投喂下调 ' + Math.round(d.feedCut * 100) + '%。';
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { toast('简报已复制，可直接粘给秦思'); }, function () { toast('复制失败', false); });
      else toast('当前浏览器不支持剪贴板', false);
    }
  };
  window.DOCEAN_UI = UI;

/* ---------------- 数据来源选择区（页内常驻，非遮罩） ---------------- */
  function gateChoice() {
    try { return (window.DOCEAN.gate && window.DOCEAN.gate.choice()) || ''; } catch (e) { return ''; }
  }
  function gateSave(v) {
    try { if (window.DOCEAN.gate) window.DOCEAN.gate.save(v); } catch (e) {}
    S.choice = v;
  }

  /* 选择区结构：三项并列，另留「先不运行」出口；不选亦可继续向下阅读说明 */
  function startPanelHtml() {
    const last = gateChoice();
    const mark = last === 'demo' ? ' · 上次的选择' : '';
    const opt = function (act, title, desc, on) {
      return '<button type="button" class="do-start-opt' + (on ? ' on' : '') + '" data-act="' + act + '">' +
        '<b>' + title + '</b><span>' + desc + '</span></button>';
    };
    return '<div class="card do-start-card" id="do-start">' +
      '<div class="card-head"><h3>先选数据来源，再开始训练</h3><span class="card-sub">溶解氧预警 · 尚未运行</span></div>' +
      '<p class="do-start-desc">进入本域不再自动跑模型。九种模型 × 时间序三分集全部在本机端侧训练，数据量偏大时会长时间占用主线程——什么时候跑、用哪份数据跑，由你决定。也可以什么都不选，直接往下看说明。</p>' +
      '<div class="do-start-opts">' +
        opt('file', '导入我的塘口数据', '.csv / .xlsx / .xls / .txt，支持拖拽；按你自己的时间列与溶解氧列重新体检、切分与建模') +
        opt('paste', '直接粘贴表格', '从 Excel 复制含表头的区域粘进来，不必先存成文件') +
        opt('demo', '跑内置示例数据' + mark, '2026-07-01 ~ 11-28 · 10 分钟粒度 · 含缺失 / 越界 / 卡死三类注入故障，先把完整管线跑通看一遍', last === 'demo') +
      '</div>' +
      '<div class="do-start-foot">' +
        '<span>全程本机运算，不上传、不下载任何数据</span>' +
        '<button type="button" class="do-start-later" data-act="later">先不运行，直接看说明</button>' +
      '</div>' +
      '</div>';
  }

  function hideStart() {
    const slot = $('do-start-slot');
    if (slot) { slot.innerHTML = ''; slot.dataset.built = ''; }
  }

  /* 渲染选择区：已训练 / 进行中 / 已选定 / 已明确跳过 时一律不渲染 */
  function paintStart() {
    const slot = $('do-start-slot');
    if (!slot) return;
    if (S.ready || S.running || S.opted || S.gateDismissed) { if (slot.innerHTML) hideStart(); return; }
    if (slot.dataset.built === '1') return;
    slot.innerHTML = startPanelHtml();
    slot.dataset.built = '1';
    slot.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      chooseStart(btn.getAttribute('data-act'));
    });
  }

  function chooseStart(act) {
    if (act === 'later') {
      S.gateDismissed = true;
      hideStart();
      miniBar();
      return;
    }
    if (act === 'demo') {
      gateSave('demo');
      if (window.DOCEAN.optIn) window.DOCEAN.optIn('demo');
      hideStart();
      S.progress = { stage: 'auto', msg: '正在用内置示例数据训练…', pct: 2 };
      paintTrain();
      UI.run();
      return;
    }
    if (act === 'file') {
      gateSave('file');
      hideStart();
      miniBar();
      const io = $('do-io');
      if (io) io.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (window.DOCEAN_IMPORT && window.DOCEAN_IMPORT.pick) window.DOCEAN_IMPORT.pick();
      else toast('数据接入面板未就绪，请在下方「数据接入」中导入', false);
      return;
    }
    if (act === 'paste') {
      gateSave('paste');
      hideStart();
      miniBar();
      const io = $('do-io');
      if (io) io.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(function () {
        const ta = $('do-paste');
        if (ta && !ta.classList.contains('open') && window.DOCEAN_IMPORT && window.DOCEAN_IMPORT.togglePaste) window.DOCEAN_IMPORT.togglePaste();
        const el = $('do-paste');
        if (el) el.focus();
      }, 320);
    }
  }

  function openStart() {
    S.gateDismissed = false;
    hideStart();
    paintStart();
    const el = $('do-start');
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function miniBar() {
    const box = $('page-docean');
    if (!box) return;
    if (document.getElementById('do-gate-mini')) return;
    let src = {};
    try { src = window.DOCEAN.source || {}; } catch (e) {}
    const imported = src.mode === 'import';
    const el = document.createElement('div');
    el.id = 'do-gate-mini';
    el.className = 'do-gate-mini';
    el.innerHTML = '<span>' + (imported
      ? '已恢复上次导入的数据（' + (src.name || '外部文件') + ' · ' + (src.rows || 0) + ' 行 · ' + (src.stepMin || 10) + ' 分钟粒度），模型尚未训练，不会自动开跑。'
      : '溶氧模型尚未运行 —— 当前只是静态说明，图表与指标为空。') + '</span>' +
      '<button type="button" class="btn btn-primary" onclick="' + (imported ? 'DOCEAN_UI.run()' : 'DOCEAN_START.open()') + '">' +
      (imported ? '用这份数据开始训练' : '选择数据来源') + '</button>';
    box.insertBefore(el, box.firstChild);
  }

  window.DOCEAN_START = { open: openStart, choose: chooseStart };
  window.DOCEAN_GATE = { open: openStart, close: hideStart };

  /* ---------------- 入口 ---------------- */
  /* 由轻量壳切换为完整壳，仅在确需绘制时调用 */
  function fullShell() {
    const pb = $('page-docean');
    if (!pb) return null;
    if (pb.dataset.mode !== 'full' || !pb.dataset.built) {
      pb.innerHTML = skeleton();
      pb.dataset.mode = 'full';
      pb.dataset.built = '1';
    }
    return pb;
  }

  window.renderDoceanPage = function (box) {
    if (!box) return;
    /* 常规页面形态：骨架与静态说明照常铺开，数据来源选择区内嵌于页首，不弹遮罩、不自动训练 */
    fullShell();
    paintAll();
    paintStart();
  };
})();

