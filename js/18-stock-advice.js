/* 模块 · 备货建议 */
/**
 * 预测驱动的备货建议
 * --------------------------------------------------------------------------
 * 逻辑透明、可核对：
 *   1) 用推荐模型未来 N 天预测总额，作为需求总量；
 *   2) 按最近 14 天的品名结构占比拆分到品名，再按均价折回数量；
 *   3) 结合"近 7 天 vs 前 7 天"动量与 14 天波动率给出加单/维持/控量；
 *   4) 安全库存参考 80% 区间宽度（不确定性越大，安全垫越厚）；
 *   5) 客户集中度与未结账单一起提示经营风险。
 * 不伪造库存数据：系统没有库存表，故给的是"建议到货量"，不是"净补货量"。
 */
(function () {
  function agg(days) {
    const map = {};
    (db.records || []).forEach(function (r) {
      if (!days || r.date < days) return;
      const o = map[r.product] || (map[r.product] = { amt: 0, qty: 0 });
      o.amt += (+r.qty || 0) * (+r.price || 0);
      o.qty += (+r.qty || 0);
    });
    return map;
  }

  window.renderAdvice = function () {
    const box = document.getElementById('advice-box');
    if (!box) return;
    if (!fcResult) {
      box.innerHTML = '<div class="card mt-4" style="text-align:center;padding:26px">' +
        '<b class="text-sm text-slate-800">🧊 还没有预测结果，备货建议暂不可用</b>' +
        '<p class="card-desc" style="margin:6px auto 12px;max-width:520px">备货建议不是拍脑袋：它需要推荐模型的未来预测与区间宽度。先跑一次预测，回到本页即可看到品名级建议。</p>' +
        '<button class="btn btn-soft" onclick="switchTab(\'forecast\')">去运行预测</button></div>';
      return;
    }
    const F = fcResult, isQty = F.metric === 'qty';
    const dates = F.series.map(function (r) { return r.date; });
    const lastDate = dates[dates.length - 1];
    const D = function (n) { const d = new Date(lastDate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n + 1); return d.toISOString().slice(0, 10); };
    const recent = agg(D(14)), prev = agg(D(28));
    const totalAmt14 = Object.keys(recent).reduce(function (s, k) { return s + recent[k].amt; }, 0) || 1;
    const futTotalAmt = (F.best.fut || []).reduce(function (a, b) { return a + b; }, 0);
    const futTotalQty = F.metric === 'qty' ? futTotalAmt : 0;
    const avgPrice = {};
    Object.keys(recent).forEach(function (k) { avgPrice[k] = recent[k].qty > 0 ? recent[k].amt / recent[k].qty : 0; });

    const rows = Object.keys(recent).map(function (k) {
      const share = recent[k].amt / totalAmt14;
      const before = prev[k] ? prev[k].amt - recent[k].amt : 0;
      const momentum = before > 0 ? (recent[k].amt - before) / before * 100 : 0;
      const dailyQ = recent[k].qty / 14;
      const sd = (function () {
        const vals = (db.records || []).filter(function (r) { return r.product === k && r.date >= D(14); })
          .reduce(function (m, r) { m[r.date] = (m[r.date] || 0) + (+r.qty || 0); return m; }, {});
        const arr = [], dd = new Date(D(14) + 'T00:00:00Z'), end = new Date(lastDate + 'T00:00:00Z');
        while (dd <= end) { arr.push(vals[dd.toISOString().slice(0, 10)] || 0); dd.setUTCDate(dd.getUTCDate() + 1); }
        const mu = arr.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, arr.length);
        const v = arr.reduce(function (a, b) { return a + (b - mu) * (b - mu); }, 0) / Math.max(1, arr.length);
        return mu > 0 ? Math.sqrt(v) / mu : 0;
      })();
      const futAmt = futTotalAmt * share;
      const futQty = isQty ? futTotalQty * share : (avgPrice[k] > 0 ? futAmt / avgPrice[k] : dailyQ * F.horizon * share * 5);
      const safe = 1 + clamp(sd * 0.5, 0, 0.35) + (F.intervals ? clamp(F.intervals.open.width80 / 200, 0, 0.2) : 0);
      const suggest = futQty * safe;
      const act = momentum > 12 ? ['加单', 'b-ok'] : momentum < -12 ? ['控量', 'b-warn'] : ['维持', 'b-mute'];
      return { name: k, share: share, momentum: momentum, futAmt: futAmt, futQty: futQty, safe: safe, suggest: suggest, act: act, sd: sd, cost: productCost(k) };
    }).sort(function (a, b) { return b.futAmt - a.futAmt; });

    const topShare = rows.slice(0, 3).reduce(function (s, r) { return s + r.share; }, 0);
    const riskLevel = F.best.wape <= 10 ? ['低', 'b-ok'] : F.best.wape <= 18 ? ['中', 'b-warn'] : ['高', 'b-risk'];
    const unpaidAmt = (function () {
      const groups = {};
      (db.records || []).forEach(function (r) {
        const k = r.customer + '|' + monthOf(r.date);
        groups[k] = (groups[k] || 0) + (+r.qty || 0) * (+r.price || 0);
      });
      let s = 0;
      Object.keys(groups).forEach(function (k) { if ((((db.reconStatus || {})[k]) || {}).st !== 'paid') s += groups[k]; });
      return s;
    })();
    const gross = rows.reduce(function (s, r) { return s + (r.cost ? r.futQty * (r.futAmt / Math.max(1, r.futQty) - r.cost) : 0); }, 0);

    const trend = (function () {
      const l7 = F.series.slice(-7).reduce(function (s, r) { return s + r.v; }, 0);
      const p7 = F.series.slice(-14, -7).reduce(function (s, r) { return s + r.v; }, 0);
      return p7 > 0 ? (l7 - p7) / p7 * 100 : 0;
    })();

    box.innerHTML =
      '<div class="card mt-4">' +
        '<div class="card-head"><div><h3>📦 预测驱动备货建议</h3>' +
          '<span class="card-sub">预测总量 × 近 14 天结构占比 × 波动安全垫 · 到货参考，不是净补货</span></div>' +
          '<span class="pill ' + (riskLevel[1] === 'b-ok' ? 'badge b-ok' : riskLevel[1] === 'b-warn' ? 'badge b-warn' : 'badge b-risk') + '">预测风险：' + riskLevel[0] + '</span></div>' +
        '<div class="metric-grid mb-4">' +
          '<div class="metric-box"><div class="m-lab">未来 ' + F.horizon + ' 天预测' + (isQty ? '数量' : '金额') + '</div><div class="m-val text-teal-600">' + (isQty ? fmtInt(futTotalQty) : '¥' + fmt(futTotalAmt)) + '</div></div>' +
          '<div class="metric-box"><div class="m-lab">近 7 天环比</div><div class="m-val" style="color:' + (trend >= 0 ? '#0d9488' : '#e11d48') + '">' + (trend >= 0 ? '+' : '') + trend.toFixed(1) + '%</div></div>' +
          '<div class="metric-box"><div class="m-lab">前三品名集中度</div><div class="m-val">' + (topShare * 100).toFixed(0) + '%</div></div>' +
          '<div class="metric-box"><div class="m-lab">未结账单金额</div><div class="m-val" style="color:#b45309">¥' + fmt(unpaidAmt) + '</div></div>' +
        '</div>' +
        '<div class="table-wrap"><table class="data-table min-w-[760px]"><thead><tr>' +
          '<th class="text-left">品名</th><th class="text-right">近14天占比</th><th class="text-right">动量</th>' +
          '<th class="text-right">预测需求</th><th class="text-right">波动率</th><th class="text-right">安全系数</th>' +
          '<th class="text-right">建议到货量</th><th class="text-center">动作</th></tr></thead><tbody>' +
          rows.slice(0, 8).map(function (r) {
            return '<tr><td class="font-semibold">' + esc(r.name) + '</td>' +
              '<td class="num">' + (r.share * 100).toFixed(1) + '%</td>' +
              '<td class="num" style="color:' + (r.momentum >= 0 ? '#0d9488' : '#e11d48') + '">' + (r.momentum >= 0 ? '+' : '') + r.momentum.toFixed(0) + '%</td>' +
              '<td class="num">' + (isQty ? fmtInt(r.futQty) : '¥' + fmt(r.futAmt)) + '</td>' +
              '<td class="num">' + (r.sd * 100).toFixed(0) + '%</td>' +
              '<td class="num">×' + r.safe.toFixed(2) + '</td>' +
              '<td class="num font-bold text-teal-700">' + fmtInt(r.suggest) + ' 单位</td>' +
              '<td class="text-center"><span class="badge ' + r.act[1] + '">' + r.act[0] + '</span></td></tr>';
          }).join('') +
        '</tbody></table></div>' +
        '<p class="table-note">动量 =（近 14 天 − 前 14 天）/ 前 14 天；波动率 = 近 14 天日销量标准差 / 均值；安全系数 = 1 + 波动率×0.5 + 区间宽度修正（上限 1.55）。' +
          (gross > 0 ? '按演示成本价估算，本期预测毛利约 ¥' + fmt(gross) + '，可作为议价与采购优先级参考。' : '') + '</p>' +
        '<div class="insight-box mt-4"><h4>🎯 本周动作建议</h4><ul>' +
          '<li>' + (rows[0] ? '优先保障 <b>' + esc(rows[0].name) + '</b>：占比 ' + (rows[0].share * 100).toFixed(0) + '%，预测需求 ' + (isQty ? fmtInt(rows[0].futQty) : '¥' + fmt(rows[0].futAmt)) + '，建议提前 1–2 天锁货。' : '暂无品名结构数据。') + '</li>' +
          '<li>' + (F.intervals && F.intervals.open.width80 > 55 ? '区间宽度偏大（' + F.intervals.open.width80.toFixed(0) + '%），备货按建议量的下限执行，避免压货。' : '区间宽度可控，可按建议量正常备货，保留 10% 机动量应对临时加单。') + '</li>' +
          '<li>' + (unpaidAmt > 0 ? '未结账单 ¥' + fmt(unpaidAmt) + '，建议先对账再放账期，避免"货出去了钱没回来"。' : '账单已全部结清，现金流健康。') + '</li>' +
          '<li>毛利估算基于内置成本价，若与实际采购价差异较大，请在数据服务中心补充真实成本后再决策。</li>' +
        '</ul></div>' +
      '</div>';
  };

  // genReport 之后自动刷新建议
  const _gen = window.genReport;
  if (typeof _gen === 'function') {
    window.genReport = function () {
      const r = _gen.apply(null, arguments);
      try { renderAdvice(); } catch (e) { console.warn(e); }
      return r;
    };
  }
})();


