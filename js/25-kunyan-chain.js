
/* js/kunyan-chain.js */
/* js/kunyan-chain.js
 * 统一决策链：把「溶氧预警」与「销售预测」串成一条可追溯的链路。
 * 两个域投影的是同一对象、同一组数字，任何一侧重跑，另一侧自动刷新，规避「各说各话」。
 */
(function () {
  function n(v, d) { return (v == null || !isFinite(v)) ? '—' : Number(v).toFixed(d == null ? 2 : d); }
  function int(v) { return (v == null || !isFinite(v)) ? '—' : Math.round(v).toLocaleString(); }

  /** 组装链路快照；任一环节缺失就如实标注"待运行"，不猜数 */
  function build() {
    const D = window.DOCEAN;
    if (!D || !D.state || !D.state.ready) return null;
    const dec = (typeof D.decision === 'function' ? D.decision() : D.decision) || null;
    if (!dec || !dec.actions) return null;
    const cur = D.current, k = D.link();
    const F = window.fcResult;
    const doBest = D.best;
    const snap = {
      builtAt: new Date().toLocaleTimeString('zh-CN'),
      do: {
        v: cur.do, level: cur.level, worst: dec.worst,
        pWarn: dec.breachWarn, pStress: dec.breachStress,
        model: doBest ? doBest.name : '—',
        /* 指标口径统一走 best.sets.{val,test}：验证集用于选型、测试集只做一次复核 */
        rmse: doBest && doBest.sets && doBest.sets.test ? doBest.sets.test.rmse : null,
        r2: doBest && doBest.sets && doBest.sets.test ? doBest.sets.test.r2 : null,
        valRmse: doBest && doBest.sets && doBest.sets.val ? doBest.sets.val.rmse : null,
        f1: doBest && doBest.alarm && doBest.alarm.test ? doBest.alarm.test.f1 : null,
        rows: D.ctx ? D.ctx.n : null,
        split: D.ctx ? [D.ctx.nTrain, D.ctx.nVal, D.ctx.nTest] : null,
        source: D.source && D.source.mode === 'import' ? '导入数据' : '样例数据'
      },
      loss: { mortal: dec.mortal, kg: dec.lossKg, stock: dec.stockKg, availKg: dec.availKg, price: dec.price },
      demand: k.hasForecast ? {
        total: k.forecastTotal, isQty: k.isQty, kg: k.demandKg, horizon: k.horizon,
        model: F && F.best ? F.best.name : '—',
        wape: F && F.best ? F.best.wape : null,
        picp: F && F.intervals ? F.intervals.open.picp80 : null
      } : null,
      cover: k.cover, factor: k.factor, revenue: k.adjustAmt, gap: k.gapKg,
      verdict: k.verdict, hasForecast: k.hasForecast
    };
    window.KUNYAN_CHAIN = snap;
    return snap;
  }

  const STEPS = ['感知', '预警', '存活', '需求', '兑现'];

  function chainHtml(side) {
    let s = null;
    try { s = build(); } catch (e) { s = null; }
    if (!s) return '';
    const lv = s.do.level || { label: '—', color: '#0f172a' };
    const on = side === 'fc' ? [3, 4] : [0, 1, 2];
    const node = function (i, k, v, sub, extra) {
      return '<div class="kc-node' + (on.indexOf(i) >= 0 ? ' on' : '') + '">' +
        '<div class="kc-tag">' + (i + 1) + ' ' + STEPS[i] + '</div>' +
        '<div class="kc-k">' + k + '</div>' +
        '<div class="kc-v"' + (extra || '') + '>' + v + '</div>' +
        '<div class="kc-s">' + sub + '</div></div>';
    };
    const dash = '<i class="kc-dash">→</i>';

    const nodes = [
      node(0, '塘口溶氧', n(s.do.v) + ' <em>mg/L</em>', '<span style="color:' + lv.color + ';font-weight:700">' + lv.label + '</span> · ' + s.do.source),
      node(1, '未来最低', n(s.do.worst.do) + ' <em>mg/L</em>', '跌破预警 ' + n(s.do.pWarn * 100, 0) + '% · 临界 ' + n(s.do.pStress * 100, 0) + '%'),
      node(2, '预期死损', n(s.loss.mortal * 100, 1) + ' <em>%</em>', int(s.loss.kg) + ' kg · 可供货 ' + int(s.loss.availKg) + ' kg'),
      s.demand
        ? node(3, '未来 ' + s.demand.horizon + ' 天需求', s.demand.isQty ? int(s.demand.total) + ' <em>kg</em>' : '¥' + int(s.demand.total), '销售预测：' + s.demand.model)
        : node(3, '未来需求', '待运行', '去智能预测引擎跑一次后自动补齐'),
      s.hasForecast
        ? node(4, '可兑现规模', '¥' + int(s.revenue), '覆盖 ' + n(s.cover) + '× · 系数 ' + n(s.factor * 100, 0) + '%')
        : node(4, '可兑现规模', '待运行', '需要需求侧输入')
    ];

    const doMetric = (function () {
      if (s.do.rmse == null) return '';
      const parts = ['验证 RMSE ' + n(s.do.valRmse, 3) + ' → 测试 RMSE ' + n(s.do.rmse, 3) + ' mg/L', '测试 R² ' + n(s.do.r2, 3)];
      if (s.do.f1 != null) parts.push('预警 F1 ' + n(s.do.f1, 2));
      return '（' + parts.join('、') + '）';
    })();
    const salesMetric = s.demand && s.demand.wape != null
      ? '（测试集 WAPE ' + n(s.demand.wape) + '%、80% 区间覆盖 ' + n(s.demand.picp, 0) + '%）'
      : '（跑一次销售预测后，这里会补上它的测试误差与区间覆盖）';

    const ev = '<div class="kc-ev">' +
      '<span class="kc-ev-h">两侧同源</span>' +
      '<span>溶氧模型 <b>' + s.do.model + '</b>' + doMetric + '</span>' +
      '<span>销售模型 <b>' + (s.demand ? s.demand.model : '待运行') + '</b>' + salesMetric + '</span>' +
      '<span>样本 ' + (s.do.rows || '—') + ' 点' + (s.do.split ? '（训练/验证/测试 ' + s.do.split.join(' / ') + '）' : '') + '</span>' +
      '</div>';

    const jump = side === 'fc'
      ? '<div class="kc-links"><span>上游：溶氧预警决定"能不能卖、能卖多少"</span><button class="btn btn-ghost" onclick="switchTab(\'docean\')">回到溶氧预警中心 →</button></div>'
      : '<div class="kc-links"><span>下游：销售预测给出"市场要多少、值多少钱"</span><button class="btn btn-ghost" onclick="switchTab(\'forecast\')">去智能预测引擎 →</button></div>';

    return '<div class="kc' + (side === 'fc' ? ' kc-fc' : ' kc-do') + '">' +
      '<div class="kc-head"><b>统一决策链</b><span>溶氧感知 → 风险预警 → 存活折算 → 市场需求 → 可兑现规模，五个环节用同一份数据、同一次运算</span></div>' +
      '<div class="kc-rail">' + nodes.join(dash) + '</div>' +
      ev +
      '<p class="kc-verdict">' + s.verdict + '</p>' +
      jump +
      '</div>';
  }

  window.kunyanChain = build;
  window.chainHtml = chainHtml;
})();

