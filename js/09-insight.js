/* 模块 · 数据洞察 */
/**
 * 数据洞察：概览 / 体检 / 雷达谱 / 蜂窝谱
 * --------------------------------------------------------------------------
 * 两类谱图均由栅格内核手绘。时间窗口一律锚定数据集最大日期，
 * 不可用系统时钟——演示数据为 2025 年，以当日筛选会得到空谱。
 */

// ================= 数据中心扩展：概览 / 体检 / 模板 =================
// ================= 高级数据洞察图谱：雷达谱 / 蜂窝六边形热度谱 =================
// 雷达谱 drawRadar(cv, cfg)：cfg = { axes:['A','B',...], series:[{name,color,vals:[0-1,...]}], max? }
// 蜂窝谱 drawHexbin(cv, cfg)：cfg = { rowLabels:[...], colLabels:[...], mat:[[0-1,...],...], legend? }
// 两类谱图全域由栅格内核手绘，无第三方图谱依赖，值域统一归一化至 [0,1]。

function drawRadar(cv, cfg) {
  if (!cv) return;
  const axes = cfg.axes, series = cfg.series || [];
  const cssH = cfg.cssH || 300;
  const { ctx, w, h } = setupCanvas(cv, cssH);
  ctx.clearRect(0, 0, w, h);
  const _multi = (cfg.series || []).length > 1;   // 多系列时底部预留一行作语义图注
  const cx = w / 2, cy = h / 2 + 6 - (_multi ? 11 : 0), R = Math.min(w, h) / 2 - 42 - (_multi ? 13 : 0);
  const n = axes.length;
  const pt = (i, r) => {
    const a = -Math.PI / 2 + i * 2 * Math.PI / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  // 背景网格（4 层同轴多边形 + 轴线）
  for (let g = 1; g <= 4; g++) {
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const [x, y] = pt(i, R * g / 4); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.closePath();
    ctx.fillStyle = g === 4 ? 'rgba(241,245,249,.9)' : 'rgba(248,250,252,.55)';
    ctx.fill(); ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.strokeStyle = '#cbd5e1';
  for (let i = 0; i < n; i++) { const [x, y] = pt(i, R); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(x, y); ctx.stroke(); }
  // 轴注记：长注记按可用宽度截断，规避贴边或重叠
  ctx.font = '11px system-ui'; ctx.fillStyle = '#475569';
  const maxLab = Math.max(28, (w - R * 2) / 2 - 6);
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, R + 15);
    let t = String(axes[i]);
    if (ctx.measureText(t).width > maxLab) { while (t.length && ctx.measureText(t + '…').width > maxLab) t = t.slice(0, -1); t += '…'; }
    ctx.textAlign = Math.abs(x - cx) < 12 ? 'center' : (x > cx ? 'left' : 'right');
    ctx.textBaseline = Math.abs(y - cy) < 12 ? 'middle' : (y > cy ? 'top' : 'bottom');
    ctx.fillText(t, x, y);
  }
  ctx.font = '9px system-ui'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('100%', cx + 4, cy - R); ctx.fillText('50%', cx + 4, cy - R / 2);
  series.forEach(s => {
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const [x, y] = pt(i, R * Math.max(0, Math.min(1, s.vals[i]))); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.closePath();
    ctx.fillStyle = s.color + '2e'; ctx.fill();
    ctx.strokeStyle = s.color; ctx.lineWidth = 2.2; ctx.stroke();
    for (let i = 0; i < n; i++) {
      const [x, y] = pt(i, R * Math.max(0, Math.min(1, s.vals[i])));
      ctx.beginPath(); ctx.arc(x, y, 3.4, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.stroke();
    }
  });
  // 语义图注：先按 11 号度量实测宽度均分，再逐项截断——5 个长客户名同行必须靠「算宽度」才不互相压字
  if (series.length > 1) {
    ctx.font = '11px system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const maxW = Math.max(160, w - 24);
    const perItem = Math.max(40, Math.floor(maxW / series.length) - 32);
    const fit = function (nm) {
      let t = String(nm || '');
      if (ctx.measureText(t).width <= perItem) return t;
      while (t.length && ctx.measureText(t + '…').width > perItem) t = t.slice(0, -1);
      return t + '…';
    };
    const names = series.map(function (s) { return fit(s.name); });
    const items = series.map(function (s, i) { return { color: s.color, name: names[i], w: 14 + ctx.measureText(names[i]).width + 16 }; });
    const total = items.reduce(function (a, b) { return a + b.w; }, 0);
    let lx = Math.max(10, cx - total / 2), ly = h - 10;
    items.forEach(function (it) {
      ctx.fillStyle = it.color; ctx.fillRect(lx, ly - 5, 10, 10);
      ctx.fillStyle = '#334155'; ctx.fillText(it.name, lx + 14, ly);
      lx += it.w;
    });
  }
}

function hexPath(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + i * Math.PI / 3;   // pointy-top
    const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function hexColor(v) {
  // 0→冷灰蓝 · 0.5→青绿 · 1→暖橙，温度式色阶编码
  v = Math.max(0, Math.min(1, v));
  const stops = [[245, 248, 252], [125, 211, 252], [45, 212, 191], [250, 204, 21], [249, 115, 22]];
  const t = v * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(t)), f = t - i;
  const c = stops[i].map((a, k) => Math.round(a + (stops[i + 1][k] - a) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawHexbin(cv, cfg) {
  if (!cv) return;
  const rows = cfg.rowLabels || [];
  let cols = cfg.colLabels || [], mat = cfg.mat || [];
  /* 数据常含一列「空表头」占位：会使整幅蜂窝右移一格、并把首列注记压至色块之下，此处径直剔除 */
  (function () {
    const keep = cols.map(function (t, i) { return i; }).filter(function (i) { return String(cols[i] == null ? '' : cols[i]).trim() !== ''; });
    if (keep.length && keep.length < cols.length) {
      cols = keep.map(function (i) { return cols[i]; });
      mat = mat.map(function (row) { return keep.map(function (i) { return (row || [])[i]; }); });
    }
  })();
  const nR = rows.length, nC = cols.length;
  if (!nR || !nC) return;
  const gap = 2.5;
  /* 注记宽度按真实字形测量：固定 96 度量时「10/04周」这类注记会被首列蜂窝覆盖右半，视同截断 */
  let labelW = cfg.labelW || 96;
  try {
    const mc = (window.__hexMeasure || (window.__hexMeasure = document.createElement('canvas').getContext('2d')));
    mc.font = '11px system-ui';
    const maxLabel = rows.reduce(function (mx, t) { return Math.max(mx, mc.measureText(String(t)).width); }, 0);
    labelW = Math.max(cfg.labelW || 96, Math.ceil(maxLabel) + 18);
    /* 注意：此处 w 尚未定义（须待 setupCanvas 之后），须以节点实测宽度作上限 */
    labelW = Math.min(labelW, Math.max(88, Math.round((cv.clientWidth || 600) * 0.40)));
  } catch (e) {}
  const cssH0 = nR * (1.5 * (cfg.hexR || 21) + gap) + (cfg.hexR || 21) + 66;
  const { ctx, w, h } = setupCanvas(cv, cssH0);
  ctx.clearRect(0, 0, w, h);
  // 依可用宽度自适应六边形半径，规避列注记与蜂窝挤压重叠
  const availW = Math.max(180, w - labelW - 12);
  let r = cfg.hexR || 21;
  let cellW = Math.sqrt(3) * r + gap;
  if (cellW * nC > availW) { cellW = availW / nC; r = Math.max(11, (cellW - gap) / Math.sqrt(3)); cellW = Math.sqrt(3) * r + gap; }
  const cellH = 1.5 * r + gap;                   
  const x0 = labelW + r * 0.95, y0 = 26 + r;   // 起点偏移半个六边形，注记与格体不再互压
  // 列注记：字阶随列宽自适应，过窄时截断，杜绝重叠
  const colFont = cellW >= 34 ? 11 : (cellW >= 26 ? 10 : 9);
  ctx.font = colFont + 'px system-ui'; ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let c = 0; c < nC; c++) {
    let t = String(cols[c]);
    if (ctx.measureText(t).width > cellW - 2) t = t.slice(0, Math.max(1, Math.floor((cellW - 2) / (colFont * 0.55))));
    ctx.fillText(t, x0 + c * cellW, 14);
  }
  ctx.textAlign = 'right';
  for (let rr = 0; rr < nR; rr++) {
    const y = y0 + rr * cellH;
    ctx.fillStyle = '#475569'; ctx.font = '11px system-ui';
    let lt = String(rows[rr]);
    const lim = labelW - 10;
    if (ctx.measureText(lt).width > lim) {
      while (lt.length && ctx.measureText(lt + '…').width > lim) lt = lt.slice(0, -1);
      lt += '…';
    }
    /* 白色描边打底：长客户名贴近首列六边形时，注记亦不被色块吞没 */
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.lineJoin = 'round';
    ctx.strokeText(lt, labelW - 8, y);
    ctx.fillText(lt, labelW - 8, y);
    for (let c = 0; c < nC; c++) {
      const v = mat[rr] ? mat[rr][c] : 0;
      const cx = x0 + c * cellW;
      const cy = y;
      hexPath(ctx, cx, cy, r - gap / 2);
      ctx.fillStyle = hexColor(v);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.2; ctx.stroke();
      if (cfg.showValues !== false && r >= 18) {
        ctx.fillStyle = v > 0.55 ? '#ffffff' : '#334155';
        ctx.font = '9.5px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(cfg.fmtVal ? cfg.fmtVal(v, rr, c) : Math.round(v * 100), cx, cy);
      }
    }
  }
  // 行注记最后落笔（叠于六边形之上）：白底 + 右对齐，任意长度均不被色块覆盖
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let rr2 = 0; rr2 < nR; rr2++) {
    const y2 = y0 + rr2 * cellH;
    ctx.font = '11px system-ui';
    let t2 = String(rows[rr2]);
    const lim2 = labelW - 10;
    if (ctx.measureText(t2).width > lim2) {
      while (t2.length && ctx.measureText(t2 + '…').width > lim2) t2 = t2.slice(0, -1);
      t2 += '…';
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, y2 - 9, labelW + 1, 18);
    ctx.fillStyle = '#475569';
    ctx.fillText(t2, labelW - 8, y2);
  }
  const lgW = Math.min(180, w - 40), lgX = w - lgW - 24, lgY = h - 14;
  for (let i = 0; i <= 40; i++) {
    ctx.fillStyle = hexColor(i / 40);
    ctx.fillRect(lgX + i * lgW / 40, lgY - 5, lgW / 40 + 1, 10);
  }
  ctx.fillStyle = '#64748b'; ctx.font = '10px system-ui'; ctx.textAlign = 'right';
  ctx.fillText(cfg.legendLow || '低', lgX - 6, lgY);
  ctx.textAlign = 'left'; ctx.fillText(cfg.legendHigh || '高', lgX + lgW + 6, lgY);
}

// ---------- 客户管理域：价值雷达谱 + 消费蜂窝谱 ----------
function drawCustomerAnalytics() {
  const rows = db.customers.map(c => {
    const recs = db.records.filter(r => r.customer === c.name);
    const total = recs.reduce((s, r) => s + r.qty * r.price, 0);
    const months = new Set(recs.map(r => r.date.slice(0, 7)));
    const kinds = new Set(recs.map(r => r.product)).size;
    const last = recs.map(r => r.date).sort().pop() || '';
    const days = last ? Math.max(0, Math.round((Date.now() - new Date(last)) / 864e5)) : 999;
    return { name: c.name, total, n: recs.length, months: months.size, kinds, days };
  }).sort((a, b) => b.total - a.total).filter(x => x.n > 0);
  if (!rows.length) return;

  // ① 价值雷达谱：TOP5 六维画像
  const top5 = rows.slice(0, 5);
  const mx = k => Math.max(...top5.map(x => x[k]), 1e-9);
  const colors = ['#0ea5e9', '#f59e0b', '#10b981', '#6366f1', '#ef4444'];
  drawRadar(document.getElementById('cu-radar'), {
    axes: ['采购规模', '购买频次', '月均采购', '复购黏性', '品类广度', '近期活跃'],
    series: top5.map((x, i) => ({
      name: x.name.length > 8 ? x.name.slice(0, 8) + '…' : x.name, color: colors[i],
      vals: [x.total / mx('total'), x.n / mx('n'), x.total / x.months / mx('total') * Math.min(x.months, 6) / 6,
             Math.min(1, x.months / 6), x.kinds / mx('kinds'), 1 - Math.min(1, x.days / 60)],
    })),
  });

  // ② 消费蜂窝谱：TOP6 × 数据集最近 6 个自然月（锚定数据最大日期，与系统时钟无关）
  const monthKeys = [];
  const anchorD = new Date((db.records.map(r => r.date).sort().pop() || '') + 'T00:00:00');
  const nowD = isNaN(anchorD) ? new Date() : anchorD;
  for (let i = 5; i >= 0; i--) { const d = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1); monthKeys.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')); }
  const top6 = rows.slice(0, 6);
  const mat = top6.map(x => {
    const recs = db.records.filter(r => r.customer === x.name);
    const per = monthKeys.map(m => recs.filter(r => r.date.slice(0, 7) === m).reduce((s, r) => s + r.qty * r.price, 0));
    const mx2 = Math.max(...per, 1e-9);
    return per.map(v => v / mx2);
  });
  drawHexbin(document.getElementById('cu-hex'), {
    rowLabels: top6.map(x => x.name.length > 9 ? x.name.slice(0, 9) + '…' : x.name),
    colLabels: monthKeys.map(m => m.slice(5) + '月'),
    mat, fmtVal: (v) => v > 0.02 ? Math.round(v * 100) : '',
    legendLow: '淡季', legendHigh: '旺月',
  });
}

// ---------- 数据服务域：健康雷达谱 + 销售密度蜂窝谱 ----------
function drawDataAnalytics() {
  const recs = db.records;
  if (!recs.length) return;
  // ① 数据健康雷达谱（五维体检，与 checkData 同源规则实时求值）
  const ratio = pred => recs.filter(pred).length / recs.length;
  const noDup = {};
  recs.forEach(r => { if (r.deliveryNo) noDup[r.deliveryNo] = (noDup[r.deliveryNo] || 0) + 1; });
  const dupKeys = Object.values(noDup).filter(v => v > 1).length;
  const uniq = Object.keys(noDup).length ? 1 - dupKeys / Object.keys(noDup).length : 1;
  const nKinds = new Set(recs.map(r => r.product)).size;
  drawRadar(document.getElementById('dt-radar'), {
    axes: ['字段完整性', '单号唯一性', '数量有效性', '价格有效性', '日期规范性', '品类丰富度'],
    cssH: 360,
    series: [{
      name: '当前数据集', color: '#0d9488',
      vals: [ratio(r => r.customer && r.product && r.date), uniq,
             ratio(r => r.qty > 0), ratio(r => r.price > 0),
             ratio(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date || '')),
             Math.min(1, nKinds / 8)],
    }],
  });

  // ② 销售密度蜂窝谱：最近 8 周 × 星期几（色阶越亮 = 当日销售额越高）
  const daySum = {};
  recs.forEach(r => { daySum[r.date] = (daySum[r.date] || 0) + r.qty * r.price; });
  const weeks = 8, days = [];
  const anchorD2 = new Date((recs.map(r => r.date).sort().pop() || '') + 'T00:00:00');
  const baseD = isNaN(anchorD2) ? new Date() : anchorD2;
  for (let i = weeks * 7 - 1; i >= 0; i--) {
    const d = new Date(baseD); d.setDate(d.getDate() - i);
    days.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
  }
  const dowNames = ['一', '二', '三', '四', '五', '六', '日'];
  const rowLabels = [], mat = [];
  for (let w2 = 0; w2 < weeks; w2++) {
    const vals = new Array(7).fill(0);
    for (let k = 0; k < 7; k++) {
      const ds = days[w2 * 7 + k]; if (!ds) continue;
      const dow = (new Date(ds + 'T00:00:00').getDay() + 6) % 7;
      vals[dow] = daySum[ds] || 0;
    }
    const mx = Math.max(...vals, 1e-9);
    const wk = days[w2 * 7].slice(5).replace('-', '/');
    rowLabels.push(w2 === weeks - 1 ? '本周' : w2 === weeks - 2 ? '上周' : wk + '周');
    mat.push(vals.map(v => v / mx));
  }
  drawHexbin(document.getElementById('dt-hex'), {
    rowLabels, colLabels: dowNames, mat,
    fmtVal: v => v > 0.15 ? '●' : '', legendLow: '淡', legendHigh: '旺',
  });
}

function renderDataStats() {
  const el = document.getElementById('data-overview'); if (!el) return;
  const recs = db.records;
  const total = recs.reduce((s,r) => s + r.qty*r.price, 0);
  const cm = new Date().toISOString().slice(0,7);
  const items = [
    ['送货记录', recs.length + ' 条'],
    ['累计销售额', '¥' + fmt(total)],
    ['合作客户', new Set(recs.map(r=>r.customer)).size + ' 家'],
    ['在售品名', new Set(recs.map(r=>r.product)).size + ' 个'],
    ['本月新增', recs.filter(r=>(r.date||'').slice(0,7)===cm).length + ' 条'],
    ['最近备份', db.lastBackupAt ? new Date(db.lastBackupAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '尚未备份'],
  ];
  el.innerHTML = items.map(([k,v]) => '<div class="bg-slate-50 rounded-lg p-3 text-center"><div class="text-xs text-slate-500 mb-1">'+k+'</div><div class="text-sm font-bold text-slate-700">'+v+'</div></div>').join('');
  setTimeout(drawDataAnalytics, 30);
}
function checkData() {
  const problems = [];
  const byNo = {};
  db.records.forEach(r => { if (r.deliveryNo) (byNo[r.deliveryNo] = byNo[r.deliveryNo]||[]).push(r); });
  Object.entries(byNo).filter(([,v]) => v.length > 1).forEach(([k]) => problems.push('重复送货单号 ' + k + '（' + byNo[k].length + ' 条）'));
  db.records.forEach((r, i) => {
    if (!(r.qty > 0)) problems.push('第 ' + (i+1) + ' 行数量异常（' + r.qty + '）');
    if (!(r.price > 0)) problems.push('第 ' + (i+1) + ' 行单价异常（' + r.price + '）');
    if (!r.customer) problems.push('第 ' + (i+1) + ' 行缺少客户');
    if (!r.product) problems.push('第 ' + (i+1) + ' 行缺少品名');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date||'')) problems.push('第 ' + (i+1) + ' 行日期格式异常（' + r.date + '）');
  });
  const el = document.getElementById('data-check-result');
  if (!problems.length) { el.innerHTML = '<span class="text-emerald-600 font-medium">✅ 体检通过：未发现任何数据问题</span>'; toast('数据体检通过'); return; }
  el.innerHTML = '<div class="text-rose-600 font-medium mb-1">发现 ' + problems.length + ' 个问题：</div>' +
    problems.slice(0,30).map(p => '• ' + esc(p)).join('<br>') + (problems.length > 30 ? '<br>…' : '');
  toast('数据体检完成：' + problems.length + ' 个问题', false);
}
function downloadTpl() {
  const aoa = [['送货日期','送货单号','订单编号','客户','品名','规格','数量','单位','单价'],
    ['2025-10-01','KY61500','YO20251001A','衍洲海产供应链(厦门)有限公司','东星斑','0.8-1斤/条',12,'斤',168],
    ['2025-10-01','KY61501','YO20251001B','蓝湾餐饮连锁集团','法国生蚝','N2 规格',10,'打',96]];
  const wb = XLSX.utils.book_new(); const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{wch:12},{wch:12},{wch:14},{wch:32},{wch:12},{wch:14},{wch:8},{wch:6},{wch:8}];
  XLSX.utils.book_append_sheet(wb, ws, '导入模板');
  downloadBlob(writeWorkbook(wb), '送货明细导入模板.xlsx', (m, bad) => toast(m, !bad));
}


