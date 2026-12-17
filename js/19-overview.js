/* 模块 · 经营总览 */
/**
 * 决策总览（首域）
 * --------------------------------------------------------------------------
 * 一屏回答三个问题：生意怎么样、数据够不够、下一步做什么。
 * 所有数字均由当前数据集实时求值（锚定数据最大日期，而非系统时间），
 * 预测相关单元在未跑预测时给出明确的「去跑一次」入口，不编造结果。
 */
(function () {
  const DOW = ['日', '一', '二', '三', '四', '五', '六'];
  const fmtW = function (v) {
    if (v >= 10000) { const n = v / 10000; return (Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : n.toFixed(1)) + ' 万'; }
    return Math.round(v).toLocaleString('zh-CN');
  };
  // 轴刻度取「整齐」步长，规避出现 1.1 万 / 3.4 万 这类读数别扭的刻度
  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
    const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return m * p;
  }

  function dailyMap() {
    const map = {};
    (db.records || []).forEach(function (r) {
      if (!r.date) return;
      map[r.date] = (map[r.date] || 0) + (+r.qty || 0) * (+r.price || 0);
    });
    const keys = Object.keys(map).sort();
    if (!keys.length) return { days: [], map: map };
    const out = [];
    const d = new Date(keys[0] + 'T00:00:00Z'), end = new Date(keys[keys.length - 1] + 'T00:00:00Z');
    while (d <= end) {
      const k = d.toISOString().slice(0, 10);
      out.push({ date: k, v: map[k] || 0 });
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return { days: out, map: map };
  }

  function health() {
    const rs = db.records || [];
    if (!rs.length) return { score: 0, items: [] };
    let miss = 0, dupMap = {}, dup = 0, zero = 0, priceBad = 0, badDate = 0;
    rs.forEach(function (r) {
      if (!r.customer || !r.product || !r.date || r.qty == null || r.price == null) miss++;
      if (r.deliveryNo) { if (dupMap[r.deliveryNo]) dup++; dupMap[r.deliveryNo] = 1; }
      if (!(+r.qty > 0)) zero++;
      if (!(+r.price > 0)) priceBad++;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) badDate++;
    });
    const days = new Set(rs.map(function (r) { return r.date; })).size;
    const comp = 1 - miss / rs.length;
    const uniq = 1 - dup / rs.length;
    const valid = 1 - (zero + priceBad) / (rs.length * 2);
    const dateOk = 1 - badDate / rs.length;
    const cover = clamp(days / 120, 0, 1);
    const score = Math.round((comp * .3 + uniq * .2 + valid * .25 + dateOk * .1 + cover * .15) * 100);
    return { score: score, miss: miss, dup: dup, zero: zero, priceBad: priceBad, badDate: badDate, days: days, rows: rs.length };
  }

  function todos(h, days, unpaid) {
    const list = [];
    if (unpaid) list.push({ ico: '💰', html: '<b>' + unpaid + ' 个</b>客户×月度结算单未结清，去「智能对账」批量核销。', tab: 'reconcile' });
    if (!fcResult) list.push({ ico: '🔮', html: '还没有运行预测，<b>先跑一次七模型评估</b>，总览才会显示推荐模型与备货建议。', tab: 'forecast' });
    if (h.miss) list.push({ ico: '🧩', html: '<b>' + h.miss + ' 条</b>记录缺字段（客户/品名/数量/单价），会影响聚合口径。', tab: 'data' });
    if (h.dup) list.push({ ico: '🔁', html: '发现 <b>' + h.dup + ' 条</b>重复送货单号，建议核对后再做对账。', tab: 'data' });
    if (h.zero || h.priceBad) list.push({ ico: '⚠️', html: '存在数量或单价为 0 的记录，已按 0 参与统计，请确认是否补录。', tab: 'records' });
    if (days.length < 60) list.push({ ico: '📅', html: '当前仅 <b>' + days.length + ' 天</b>有效数据，建议补到 60 天以上再追求预测精度。', tab: 'data' });
    if (!list.length) list.push({ ico: '✅', html: '数据完整、对账清晰、预测已就绪，可以生成经营报告。', tab: 'report' });
    return list.slice(0, 4);
  }

  function sparkline(cv, vals, color) {
    if (!cv) return;
    const { ctx, w, h } = setupCanvas(cv, 34);
    if (!vals.length) return;
    const max = Math.max.apply(null, vals) || 1, min = Math.min.apply(null, vals);
    const x = function (i) { return i * w / Math.max(1, vals.length - 1); };
    const y = function (v) { return h - 3 - (v - min) / Math.max(1e-9, max - min) * (h - 8); };
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, color + '55'); g.addColorStop(1, color + '00');
    ctx.beginPath(); ctx.moveTo(0, h);
    vals.forEach(function (v, i) { ctx.lineTo(x(i), y(v)); });
    ctx.lineTo(w, h); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath();
    vals.forEach(function (v, i) { i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
    ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.stroke();
    const last = vals.length - 1;
    ctx.beginPath(); ctx.arc(x(last), y(vals[last]), 2.6, 0, 7); ctx.fillStyle = color; ctx.fill();
  }

  function trendChart(cv, days) {
    if (!cv) return;
    const { ctx, w, h } = setupCanvas(cv, 210);
    const padL = 46, padR = 14, padT = 14, padB = 26;
    const iw = w - padL - padR, ih = h - padT - padB;
    const vals = days.map(function (d) { return d.v; });
    const ma = vals.map(function (_, i) {
      const s = Math.max(0, i - 6);
      let sum = 0, c = 0;
      for (let k = s; k <= i; k++) { sum += vals[k]; c++; }
      return sum / c;
    });
    const peak = Math.max.apply(null, vals.concat(ma)) || 1;
    const axisStep = niceStep(peak / 4);
    const max = axisStep * 4;
    const x = function (i) { return padL + i * iw / Math.max(1, vals.length - 1); };
    const y = function (v) { return padT + ih * (1 - v / max); };
    ctx.clearRect(0, 0, w, h);
    for (let g = 0; g <= 4; g++) {
      const yv = max * g / 4;
      ctx.beginPath(); ctx.moveTo(padL, y(yv)); ctx.lineTo(w - padR, y(yv));
      ctx.strokeStyle = '#eef3f8'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(fmtW(yv), padL - 6, y(yv));
    }
    const g = ctx.createLinearGradient(0, padT, 0, padT + ih);
    g.addColorStop(0, 'rgba(45,212,191,.34)'); g.addColorStop(1, 'rgba(45,212,191,0)');
    ctx.beginPath(); ctx.moveTo(x(0), padT + ih);
    vals.forEach(function (v, i) { ctx.lineTo(x(i), y(v)); });
    ctx.lineTo(x(vals.length - 1), padT + ih); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); vals.forEach(function (v, i) { i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
    ctx.strokeStyle = '#2dd4bf'; ctx.lineWidth = 1.4; ctx.globalAlpha = .65; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.beginPath(); ma.forEach(function (v, i) { i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
    ctx.strokeStyle = '#0f766e'; ctx.lineWidth = 2.4; ctx.stroke();
    ctx.fillStyle = '#94a3b8'; ctx.font = '10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const step = Math.ceil(days.length / 7);
    days.forEach(function (d, i) { if (i % step === 0 || i === days.length - 1) ctx.fillText(d.date.slice(5), x(i), h - padB + 6); });
    ctx.fillStyle = '#0f766e'; ctx.textAlign = 'left'; ctx.font = '11px system-ui';
    ctx.fillText('— 7 日移动平均', padL + 4, padT + 4);
    ctx.fillStyle = '#2dd4bf'; ctx.fillText('— 日销售额', padL + 110, padT + 4);
  }

  window.renderHome = function () {
    const box = document.getElementById('page-home');
    if (!box) return;
    const dm = dailyMap();
    const days = dm.days;
    const h = health();
    const rs = db.records || [];
    const total = rs.reduce(function (s, r) { return s + (+r.qty || 0) * (+r.price || 0); }, 0);
    const last = days[days.length - 1] || { date: '—', v: 0 };
    const win = function (k, off) { return days.slice(Math.max(0, days.length - off - k), Math.max(0, days.length - off)).reduce(function (s, d) { return s + d.v; }, 0); };
    const l30 = win(30, 0), p30 = win(30, 30), l7 = win(7, 0), p7 = win(7, 7);
    const growth30 = p30 > 0 ? (l30 - p30) / p30 * 100 : 0;
    const growth7 = p7 > 0 ? (l7 - p7) / p7 * 100 : 0;
    const active = new Set(rs.filter(function (r) { return days.length && r.date >= days[Math.max(0, days.length - 30)].date; }).map(function (r) { return r.customer; })).size;
    const openBills = (function () {
      const groups = {};
      rs.forEach(function (r) { groups[r.customer + '|' + monthOf(r.date)] = 1; });
      let c = 0;
      Object.keys(groups).forEach(function (k) {
        if ((((db.reconStatus || {})[k]) || {}).st !== 'paid') c++;
      });
      return c;
    })();
    const unpaid = openBills;
    const name = (typeof currentUser !== 'undefined' && currentUser && (currentUser.name || currentUser.username)) || '老板';
    const hour = new Date().getHours();
    const greet = hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';

    const kpi = function (lab, val, sub, color, spark) {
      return '<div class="home-kpi">' +
        '<div class="hk-top"><span class="hk-lab">' + lab + '</span><span class="badge ' + (color === 'up' ? 'b-ok' : color === 'down' ? 'b-risk' : 'b-info') + '">' + (color === 'up' ? '↑' : color === 'down' ? '↓' : '·') + '</span></div>' +
        '<p class="hk-val">' + val + '</p><p class="hk-sub">' + sub + '</p>' +
        (spark ? '<canvas class="hk-spark" data-spark="' + spark + '"></canvas>' : '') + '</div>';
    };

    const reco = fcResult ? fcResult.best : null;
    const rank = fcResult ? fcResult.models.filter(function (m) { return !m.baseline; }).slice().sort(function (a, b) { return b.score - a.score; }).slice(0, 3) : [];

    const pipeline = [
      { n: '01', t: '录单', v: rs.length + ' 笔 · ' + (db.customers || []).length + ' 客户', tab: 'records', c: '#0d9488' },
      { n: '02', t: '对账', v: unpaid ? unpaid + ' 单待结' : '全部已结清', tab: 'reconcile', c: '#0891b2' },
      { n: '03', t: '溶氧预警', v: (window.DOCEAN && DOCEAN.current) ? DOCEAN.current.do.toFixed(1) + ' mg/L · ' + DOCEAN.current.level.label : '待加载', tab: 'docean', c: '#06b6d4' },
      { n: '04', t: '特征', v: days.length + ' 天 · 日聚合', tab: 'data', c: '#0284c7' },
      { n: '05', t: '七模型', v: fcResult ? fcResult.models.filter(function (m) { return !m.baseline; }).length + ' 个已训练' : '待训练', tab: 'forecast', c: '#4f46e5' },
      { n: '06', t: '评估择优', v: reco ? 'WAPE ' + reco.wape.toFixed(1) + '%' : '待评估', tab: 'eval', c: '#7c3aed' },
      { n: '07', t: '归因', v: fcResult && fcResult.xai ? 'TimeSliver 就绪' : '待生成', tab: 'forecast', c: '#c026d3' },
      { n: '08', t: '决策', v: reportData ? '报告已生成' : '待生成', tab: 'report', c: '#db2777' },
      { n: '09', t: '归档', v: '本地存储 · 可导出', tab: 'data', c: '#0f766e' }
    ];

    box.innerHTML =
      '<div class="page-hero">' +
        '<div class="ph-main">' +
          '<span class="ph-kicker">DECISION OVERVIEW · ' + last.date + '</span>' +
          '<h2>' + greet + '，' + esc(name) + '</h2>' +
          '<p>' + (days.length
            ? '当前数据覆盖 <b style="color:#a5f3fc">' + days[0].date + ' ~ ' + last.date + '</b>（' + days.length + ' 天）。近 7 天销售 ' +
              '<b style="color:#fff">¥' + fmtW(l7) + '</b>，环比 <b style="color:' + (growth7 >= 0 ? '#5eead4' : '#fda4af') + '">' + (growth7 >= 0 ? '+' : '') + growth7.toFixed(1) + '%</b>；' +
              (reco ? '当前推荐模型为 <b style="color:#fff">' + reco.name + '</b>（WAPE ' + reco.wape.toFixed(1) + '%）。' : '尚未运行预测，建议先跑一次七模型评估。')
            : '还没有数据，先去「数据服务中心」导入 Excel 或录入第一笔送货记录。') + '</p>' +
          '<div class="hero-actions">' +
            '<button class="hero-btn solid" onclick="switchTab(\'forecast\')">▶ 运行预测</button>' +
            '<button class="hero-btn" onclick="switchTab(\'eval\')">查看评估中心</button>' +
            '<button class="hero-btn" onclick="switchTab(\'report\');setTimeout(function(){try{genReport()}catch(e){}},150)">生成经营报告</button>' +
          '</div>' +
        '</div>' +
        '<div class="ph-side">' +
          '<div class="ph-side-row"><span>数据健康分</span><b>' + h.score + ' / 100</b></div>' +
          '<div class="ph-side-row"><span>未结对账</span><b>' + unpaid + ' 单</b></div>' +
          '<div class="ph-side-row"><span>预测就绪度</span><b>' + (days.length >= 60 ? '充足' : days.length >= 30 ? '勉强可用' : '不足') + '</b></div>' +
        '</div>' +
      '</div>' +

      '<div class="home-kpis">' +
        kpi('累计销售额', '¥' + fmtW(total), days.length + ' 天累计 · ' + rs.length + ' 笔', 'info', 'all') +
        kpi('近 30 天销售额', '¥' + fmtW(l30), '环比 ' + (growth30 >= 0 ? '+' : '') + growth30.toFixed(1) + '%', growth30 >= 0 ? 'up' : 'down', 'd30') +
        kpi('近 7 天销售额', '¥' + fmtW(l7), '环比 ' + (growth7 >= 0 ? '+' : '') + growth7.toFixed(1) + '% · 日均 ¥' + fmtW(l7 / 7), growth7 >= 0 ? 'up' : 'down', 'd7') +
        kpi('活跃客户', active + ' 家', '近 30 天有进货 · 共 ' + (db.customers || []).length + ' 家', 'info') +
      '</div>' +

      '<div class="home-main">' +
        '<div style="display:flex;flex-direction:column;gap:14px;min-width:0">' +
          '<div class="card">' +
            '<div class="card-head"><h3>📈 销售走势与 7 日移动平均</h3><span class="card-sub">' + (days.length ? days[0].date + ' 起 · 共 ' + days.length + ' 天' : '暂无数据') + '</span></div>' +
            '<canvas id="hm-trend" class="w-full"></canvas>' +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><h3>🧭 决策链路</h3><span class="card-sub">点任一环节直达对应页面 · 当前真实进度</span></div>' +
            '<div class="pipeline">' + pipeline.map(function (p) {
              return '<div class="pipe-item" style="--c:' + p.c + '" onclick="switchTab(\'' + p.tab + '\')">' +
                '<div class="pn">' + p.n + '</div><div class="pt">' + p.t + '</div><div class="pv">' + p.v + '</div></div>';
            }).join('') + '</div>' +
          '</div>' +
          '<div class="cap-grid">' +
            '<div class="cap-card"><h4>🧠 算法</h4><p>七个深度时序模型原生 JS 实现，含相位频带注意力、Patch 注意力与门控专家。</p><p class="cap-num">7 + 融合</p></div>' +
            '<div class="cap-card"><h4>🔍 可解释</h4><p>TimeSliver 闭式 Shapley + 逐日精确 SHAP 对照，效率性严格成立。</p><p class="cap-num">2³ / 2⁷</p></div>' +
            '<div class="cap-card"><h4>🤖 智能体</h4><p>本地意图 + 工具调用 + 引用核对；可接入 OpenAI 兼容大模型增强。</p><p class="cap-num">17 工具</p></div>' +
            '<div class="cap-card"><h4>🛡️ 工程</h4><p>单文件打包、固定随机种子可复现、断网环境可直接运行。</p><p class="cap-num">1 文件</p></div>' +
          '</div>' +
        '</div>' +
        '<div class="home-side">' +
          '<div class="card">' +
            '<div class="card-head"><h3>🏆 模型排行</h3><span class="card-sub">' + (fcResult ? '综合得分' : '未运行') + '</span></div>' +
            (rank.length ? '<div class="model-rank">' + rank.map(function (m) {
              return '<div class="model-rank-row"><span style="width:78px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + m.name.replace(/ .*/, '') + '</span>' +
                '<span class="bar"><i style="width:' + m.score + '%"></i></span><b style="width:30px;text-align:right">' + m.score + '</b></div>';
            }).join('') + '</div><p class="card-sub" style="margin-top:8px">综合分 = 精度 55% + 稳定性 20% + 速度 15% + 简洁度 10%；上线模型按 <b style="color:#0f766e">WAPE 最小</b> 推荐：<b>' + (fcResult.best.name) + '（' + fcResult.best.wape.toFixed(2) + '%）</b></p>'
              : '<p class="card-desc" style="margin:0 0 10px">还没有模型结果。跑一次预测即可看到七模型 + 融合的排名与得分。</p><button class="btn btn-soft" onclick="switchTab(\'forecast\')">去运行预测</button>') +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><h3>🩺 待办与提醒</h3><span class="card-sub">按影响排序</span></div>' +
            '<div class="todo-list">' + todos(h, days, unpaid).map(function (t) {
              return '<div class="todo-item" style="cursor:pointer" onclick="switchTab(\'' + t.tab + '\')"><span class="ti">' + t.ico + '</span><span>' + t.html + '</span></div>';
            }).join('') + '</div>' +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><h3>⚡ 快捷操作</h3></div>' +
            '<div class="quick-grid">' +
              '<div class="quick-item" onclick="openEditor()"><span class="qi">➕</span>新增送货记录</div>' +
              '<div class="quick-item" onclick="switchTab(\'reconcile\')"><span class="qi">🧾</span>月度对账</div>' +
              '<div class="quick-item" onclick="switchTab(\'data\')"><span class="qi">📥</span>导入 Excel</div>' +
              '<div class="quick-item" onclick="exportBackup()"><span class="qi">💾</span>导出备份</div>' +
              '<div class="quick-item" onclick="nlToggle()"><span class="qi">🐟</span>问智能体</div>' +
              '<div class="quick-item" onclick="openPalette()"><span class="qi">⌘</span>命令面板</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    // 绘制区：待节点插入结构树后再落笔
    setTimeout(function () {
      try {
        trendChart(document.getElementById('hm-trend'), days.slice(-90));
        const all = days.map(function (d) { return d.v; });
        const sAll = box.querySelector('[data-spark="all"]');
        const s30 = box.querySelector('[data-spark="d30"]');
        const s7 = box.querySelector('[data-spark="d7"]');
        sparkline(sAll, all, '#0284c7');
        sparkline(s30, all.slice(-30), '#0d9488');
        sparkline(s7, all.slice(-7), '#f59e0b');
      } catch (e) { console.warn('home charts', e); }
    }, 30);
  };
})();


