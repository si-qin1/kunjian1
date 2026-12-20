/* 模块 · 工具契约集 */
/**
 * 工具层（Function Calling / 工具注册表）
 * --------------------------------------------------------------------------
 * 对应评分项「MCP/工具集成」与「Agent 工作流」。
 * 设计：每个工具用 JSON Schema 声明（与 OpenAI tools 协议一致，可径直喂给模型），
 *      执行器只读为主；写操作（清空/剔除）不注册为 AI 可调用工具，从机制上杜绝
 *      "一句话删库"。另提供 MCP 风格适配：schemas() 输出可径直作为 MCP tools/list
 *      的结果，call() 等价于 tools/call，便于接入 MCP 宿主。
 * 对外：KJ_AI.TOOLS.schemas() / call(name,args) / list()
 */
window.KJ_AI = window.KJ_AI || {};
(function () {
  const T = {};

  const REG = {};
  function reg(name, meta, schema, fn) {
    REG[name] = Object.assign({ name: name, readOnly: !meta.write, write: !!meta.write, cost: meta.cost || 'low' }, schema);
    REG[name].fn = fn;
  }

  /* ---------- 数据类工具（全域只读） ---------- */
  reg('data_bounds', {}, {
    description: '获取数据集的时间区间、记录数、累计销售额。回答任何"整体/一共/区间"类问题前应先调用，避免猜测。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    const B = nlDataBounds();
    if (!B) return { ok: false, error: '当前没有业务数据' };
    return { ok: true, first: B.first.toISOString().slice(0, 10), last: B.last.toISOString().slice(0, 10), records: db.records.length, total: Math.round(nlSum(db.records)) };
  });

  reg('query_sales', {}, {
    description: '按时间区间/客户/品名汇总销售额与销量。period 支持"最近N天""本月""上个月""YYYY年M月"等自然语言表述。',
    parameters: {
      type: 'object',
      properties: {
        period: { type: 'string', description: '时间区间，如 最近30天 / 本月 / 上个月 / 2025年9月；留空表示全区间' },
        customer: { type: 'string', description: '客户全名或简称，可留空' },
        product: { type: 'string', description: '品名，可留空' }
      }, required: []
    }
  }, function (a) {
    const range = a.period ? nlParseTime(a.period) : null;
    if (a.period && !range) return { ok: false, error: '无法解析时间区间：' + a.period };
    const cust = a.customer ? (nlFindCustomer(a.customer) || null) : null;
    const prod = a.product ? (nlFindProduct(a.product) || null) : null;
    const knownC = db.records.length ? Array.from(new Set(db.records.map(function (r) { return r.customer; }))).slice(0, 8) : [];
    if (a.customer && !cust) return { ok: false, error: '未找到客户：' + a.customer, known: knownC };
    if (a.product && !prod) return { ok: false, error: '未找到品名：' + a.product, known: Array.from(new Set(db.records.map(function (r) { return r.product; }))).slice(0, 8) };
    const recs = nlFilter(range, prod, cust);
    if (!recs.length) return { ok: true, empty: true, note: '该条件下没有送货记录' };
    return {
      ok: true, period: range ? range.label : '全部区间', customer: cust || '全部', product: prod || '全部',
      records: recs.length, amount: Math.round(nlSum(recs)), qty: Math.round(recs.reduce(function (s, r) { return s + (r.qty || 0); }, 0))
    };
  });

  reg('top_rank', {}, {
    description: '取销售额排行（品名或客户），返回 Top N 及其占比。',
    parameters: {
      type: 'object',
      properties: {
        by: { type: 'string', enum: ['product', 'customer'], description: '按品名或客户排行' },
        limit: { type: 'integer', description: '返回条数，默认 5，最多 10' },
        period: { type: 'string', description: '时间区间，可留空' }
      }, required: ['by']
    }
  }, function (a) {
    const range = a.period ? nlParseTime(a.period) : null;
    const recs = nlFilter(range, null, null);
    if (!recs.length) return { ok: true, empty: true };
    const key = a.by === 'customer' ? 'customer' : 'product';
    const map = {};
    recs.forEach(function (r) { const k = r[key] || '未命名'; map[k] = (map[k] || 0) + nlAmt(r); });
    const total = nlSum(recs);
    const list = Object.keys(map).sort(function (x, y) { return map[y] - map[x]; })
      .slice(0, Math.max(1, Math.min(10, a.limit || 5)))
      .map(function (k, i) { return { rank: i + 1, name: k, amount: Math.round(map[k]), share: Math.round(map[k] / total * 1000) / 10 + '%' }; });
    return { ok: true, by: key, period: range ? range.label : '全部区间', total: Math.round(total), list: list };
  });

  reg('trend_series', {}, {
    description: '按日给出销售额序列（可指定最近的 N 天、品名或客户），并计算首尾对比与峰值。',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', description: '最近多少天，默认 30，最多 180' },
        customer: { type: 'string', description: '客户，可留空' },
        product: { type: 'string', description: '品名，可留空' }
      }, required: []
    }
  }, function (a) {
    const days = Math.max(3, Math.min(180, a.days || 30));
    const range = nlParseTime('最近' + days + '天');
    const cust = a.customer ? nlFindCustomer(a.customer) : null;
    const prod = a.product ? nlFindProduct(a.product) : null;
    const recs = nlFilter(range, prod, cust);
    const series = nlSeries(recs, range);
    const vals = series.map(function (x) { return x.v; });
    const total = vals.reduce(function (s, v) { return s + v; }, 0);
    const peak = series.reduce(function (m, x) { return x.v > m.v ? x : m; }, series[0] || { date: '', v: 0 });
    const first3 = vals.slice(0, 3).reduce(function (s, v) { return s + v; }, 0) / 3;
    const last3 = vals.slice(-3).reduce(function (s, v) { return s + v; }, 0) / 3;
    return {
      ok: true, days: days, customer: cust || '全部', product: prod || '全部',
      total: Math.round(total), avg: Math.round(total / series.length),
      peak: { date: peak.date, value: Math.round(peak.v) },
      head3: Math.round(first3), tail3: Math.round(last3),
      change: first3 ? Math.round((last3 - first3) / first3 * 1000) / 10 + '%' : 'n/a',
      series: series.filter(function (x, i) { return i % Math.max(1, Math.ceil(series.length / 12)) === 0; }).map(function (x) { return x.date.slice(5) + ':' + Math.round(x.v); })
    };
  });

  reg('customer_profile', {}, {
    description: '查询单个客户的档案：结算方式、历史采购额、笔数、最近采购日期、常购品名。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '客户名称或简称' } }, required: ['name']
    }
  }, function (a) {
    const c = nlFindCustomer(a.name);
    if (!c) {
      const all = Array.from(new Set(db.records.map(function (r) { return r.customer; })));
      return { ok: false, error: '未找到客户：' + a.name + '（请改用下列客户全名之一）', known: all.slice(0, 12) };
    }
    const recs = db.records.filter(function (r) { return r.customer === c; });
    const amt = nlSum(recs);
    const last = recs.reduce(function (m, r) { return r.date > m ? r.date : m; }, '');
    const byP = {};
    recs.forEach(function (r) { byP[r.product] = (byP[r.product] || 0) + nlAmt(r); });
    const topP = Object.keys(byP).sort(function (x, y) { return byP[y] - byP[x]; }).slice(0, 3)
      .map(function (k) { return k + ' ' + Math.round(byP[k]).toLocaleString() + '元'; });
    const meta = (db.customers || []).find(function (x) { return x.name === c; }) || {};
    return {
      ok: true, name: c, settle: meta.settle || meta.period || '未记录', amount: Math.round(amt),
      records: recs.length, lastDate: last, freqPerMonth: recs.length ? Math.round(recs.length / 4 * 10) / 10 : 0, topProducts: topP
    };
  });

  reg('reconcile_summary', {}, {
    description: '对账汇总：按客户或月份给出应收、实收、差额与状态。',
    parameters: {
      type: 'object',
      properties: {
        customer: { type: 'string', description: '客户，可留空' },
        month: { type: 'string', description: '月份，如 2025-09，可留空' }
      }, required: []
    }
  }, function (a) {
    const cust = a.customer ? nlFindCustomer(a.customer) : null;
    const recs = db.records.filter(function (r) {
      return (!cust || r.customer === cust) && (!a.month || String(r.date).slice(0, 7) === a.month);
    });
    if (!recs.length) return { ok: true, empty: true };
    const due = nlSum(recs);
    const st = db.reconStatus || {};
    let paid = 0, confirmed = 0, pending = 0;
    const map = {};
    recs.forEach(function (r) {
      const key = r.customer + '|' + String(r.date).slice(0, 7);
      if (!map[key]) map[key] = { customer: r.customer, month: String(r.date).slice(0, 7), due: 0 };
      map[key].due += nlAmt(r);
    });
    Object.keys(map).forEach(function (k) {
      const v = map[k];
      const s = st[k] || st[v.customer + '|' + v.month];
      if (s === 'confirmed' || s === true) { paid += v.due; confirmed++; }
      else if (s === 'pending') { pending++; }
    });
    return {
      ok: true, customer: cust || '全部客户', month: a.month || '全部月份',
      due: Math.round(due), confirmedGroups: confirmed, pendingGroups: pending,
      note: '差额需人工确认原因（退货/折扣/跨月结算），系统不自动冲销'
    };
  });

  reg('kb_search', {}, {
    description: '检索业务知识库与数据档案（客户/品名/月度汇总、口径定义、对账与备货规则），返回带编号的片段，回答中请用 [n] 标注来源。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词或问题' },
        k: { type: 'integer', description: '返回条数，默认 4' }
      }, required: ['query']
    }
  }, function (a) {
    const hits = KJ_AI.RAG.search(a.query, a.k || 4);
    if (!hits.length) return { ok: true, empty: true, note: '知识库无匹配条目' };
    return { ok: true, hits: hits.map(function (h, i) { return { no: i + 1, title: h.title, text: h.text.slice(0, 150) }; }) };
  });

  /* ---------- 预测 / 评估 / 归因类工具（只读，径直读内存里的本次预测结果） ---------- */
  reg('forecast_status', {}, {
    description: '查询当前预测状态：是否已运行、推荐模型、未来 N 天预测总量、训练档位与耗时。用户问"预测结果/未来能卖多少/推荐哪个模型"时先调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    if (!window.fcResult) return { ok: true, empty: true, note: '尚未运行预测，请提示用户到「智能预测引擎」点击开始预测' };
    const F = fcResult;
    const fut = F.best.fut || [];
    const sum = fut.reduce(function (a, b) { return a + b; }, 0);
    return {
      ok: true, best: F.best.name, wape: +F.best.wape.toFixed(2), mase: +(F.best.mase || 0).toFixed(3),
      horizon: F.horizon, metric: F.metric === 'qty' ? '销量' : '销售额',
      futureTotal: Math.round(sum), futureAvg: Math.round(sum / Math.max(1, fut.length)),
      models: F.models.length, quality: (F.input && F.input.qualityLabel) || '标准',
      interval80: F.intervals ? F.intervals.open.picp80.toFixed(0) + '%' : null
    };
  });

  reg('model_compare', {}, {
    description: '返回本次测试集评估中所有候选模型的指标对比（WAPE/MASE/R²/综合分/排名），用于回答"哪个模型更好、差多少"。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: '返回前 N 名，默认 8' } }, required: []
    }
  }, function (a) {
    if (!window.fcResult) return { ok: true, empty: true, note: '尚未运行预测' };
    const list = fcResult.models.slice().sort(function (x, y) { return x.wape - y.wape; })
      .slice(0, Math.max(1, Math.min(10, a.limit || 8)))
      .map(function (m, i) {
        return { rank: i + 1, name: m.name, wape: +m.wape.toFixed(2), mase: +(m.mase || 0).toFixed(3), r2: +(m.r2 || 0).toFixed(3), score: m.score, baseline: !!m.baseline };
      });
    return { ok: true, recommended: fcResult.best.name, list: list };
  });

  reg('explain_forecast', {}, {
    description: '解释推荐模型的预测依据：TimeSliver 时间段贡献、最敏感的历史日、星期效应与归因一致性。用户问"为什么预测是这个数"时调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    if (!window.fcResult || !fcResult.xai || !fcResult.xai.data) return { ok: true, empty: true, note: '尚无归因结果，请先在预测页运行一次预测' };
    const d = fcResult.xai.data;
    const dates = d.dates || [];
    const parts = (d.tsl.phi || []).map(function (p, i) {
      return { segment: ['较早片段', '中间片段', '最近片段'][i] || ('片段' + i), contribution: Math.round(p) };
    });
    const sal = d.sal || [];
    let mi = 0;
    sal.forEach(function (v, i) { if (Math.abs(v) > Math.abs(sal[mi])) mi = i; });
    return {
      ok: true, best: fcResult.best.name,
      base: Math.round(d.tsl.base), output: Math.round(d.tsl.out),
      segments: parts,
      mostSensitiveDate: dates[mi],
      spearman: +(d.agree && d.agree.spearman || 0).toFixed(3),
      weekendFactor: +(d.dow && d.dow.weekendFactor || 0).toFixed(2),
      advice: (d.advice || []).slice(0, 3)
    };
  });

  reg('stock_advice', {}, {
    description: '给出预测驱动的备货建议：Top 品名的预测需求、动量、波动率、安全系数与建议到货量。用户问"该备什么货/备多少"时调用。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: '返回前 N 个品名，默认 5' } }, required: []
    }
  }, function (a) {
    if (!window.fcResult) return { ok: true, empty: true, note: '尚未运行预测，无法给出预测驱动的备货建议' };
    const F = fcResult;
    const last = F.series[F.series.length - 1].date;
    const from = (function () { const d = new Date(last + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 13); return d.toISOString().slice(0, 10); })();
    const map = {};
    db.records.forEach(function (r) {
      if (r.date < from) return;
      const o = map[r.product] || (map[r.product] = { amt: 0, qty: 0 });
      o.amt += (+r.qty || 0) * (+r.price || 0); o.qty += (+r.qty || 0);
    });
    const total = Object.keys(map).reduce(function (s, k) { return s + map[k].amt; }, 0) || 1;
    const futTotal = (F.best.fut || []).reduce(function (x, y) { return x + y; }, 0);
    const list = Object.keys(map).map(function (k) {
      const share = map[k].amt / total;
      return { name: k, share: Math.round(share * 1000) / 10, forecast: Math.round(futTotal * share), suggestQty: Math.round(map[k].qty / 14 * F.horizon * share * 5 * 1.15) };
    }).sort(function (x, y) { return y.forecast - x.forecast; }).slice(0, Math.max(1, Math.min(10, a.limit || 5)));
    return { ok: true, horizon: F.horizon, forecastTotal: Math.round(futTotal), list: list, note: '按最近 14 天结构占比拆分，建议到货量含安全垫' };
  });

  reg('eval_summary', {}, {
    description: '返回本次评估的关键结论：推荐模型、与第二名的 DM 检验 p 值、区间覆盖率、残差自相关强度。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    if (!window.fcResult) return { ok: true, empty: true, note: '尚未运行预测' };
    const F = fcResult;
    const sorted = F.models.filter(function (m) { return !m.baseline; }).slice().sort(function (x, y) { return x.wape - y.wape; });
    const second = sorted.find(function (m) { return m !== F.best; });
    let p = null;
    try {
      if (second && F.dmMatrix) p = F.dmMatrix[F.models.indexOf(F.best)][F.models.indexOf(second)];
    } catch (e) {}
    return {
      ok: true, best: F.best.name, wape: +F.best.wape.toFixed(2), second: second ? second.name : null,
      secondWape: second ? +second.wape.toFixed(2) : null, dmP: p == null ? null : +(p.toFixed(3)),
      significant: p != null && p < 0.05,
      picp80: F.intervals ? +F.intervals.open.picp80.toFixed(0) : null,
      picp95: F.intervals ? +F.intervals.open.picp95.toFixed(0) : null,
      blocks: (F.best.foldWapes || []).map(function (v) { return +v.toFixed(1); })
    };
  });

  /* ---------- 溶氧预警 / 选型 / 联动决策工具（只读） ---------- */
  reg('chain_brief', {}, {
    description: '返回"溶氧→存活→供给→需求→兑现"统一决策链快照：两侧页面用的是同一份数字。用户问"现在该不该卖/能卖多少/要不要降量/风险怎么传到销售"时优先调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    const s = (window.kunyanChain ? window.kunyanChain() : null);
    if (!s) return { ok: true, empty: true, note: '溶氧模块尚未完成一次训练，链路结论暂不可用' };
    return {
      ok: true,
      chain: {
        currentDo: +(+s.do.v).toFixed(2), level: s.do.level.label,
        futureMinDo: +(+s.do.worst.do).toFixed(2),
        pBreachWarn: Math.round(s.do.pWarn * 100), pBreachStress: Math.round(s.do.pStress * 100),
        mortalityPct: +(s.loss.mortal * 100).toFixed(1), lossKg: Math.round(s.loss.kg),
        availableKg: Math.round(s.loss.availKg),
        demandKg: s.demand ? Math.round(s.demand.kg) : null,
        coverMultiple: s.cover ? +s.cover.toFixed(2) : null,
        realizablePct: s.factor ? Math.round(s.factor * 100) : null,
        realizableRevenue: s.revenue ? Math.round(s.revenue) : null
      },
      verdict: s.verdict,
      evidence: {
        doModel: s.do.model, doTestRmse: s.do.rmse, doTestR2: s.do.r2,
        salesModel: s.demand ? s.demand.model : null, salesTestWape: s.demand ? s.demand.wape : null,
        split: s.do.split
      },
      note: '链路数字由两侧模型实时计算，任一侧重跑后本工具自动返回最新值'
    };
  });

  reg('do_status', {}, {
    description: '查询塘口溶氧（DO）现状与预警等级：当前 DO、近 7 日均值、历史预警/危险天数、未来 7 天预测最低值与日期。用户问"溶氧/缺氧/浮头/增氧/水质"时调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    const D = window.DOCEAN;
    if (!D) return { ok: true, empty: true, note: '溶氧模块尚未初始化' };
    const cur = D.current, avg7 = D.series.slice(-7).reduce(function (a, r) { return a + r.do; }, 0) / 7;
    const worst = D.future.reduce(function (m, f) { return f.do < m.do ? f : m; }, D.future[0]);
    return {
      ok: true, currentDo: +cur.do.toFixed(2), level: cur.level.label, levelKey: cur.level.k,
      avg7: +avg7.toFixed(2), lowDays: D.lowCount,
      futureMin: { date: worst.date, do: +worst.do.toFixed(2), level: worst.level.label },
      forecast: D.future.map(function (f) { return { date: f.date, do: +f.do.toFixed(2), level: f.level.label }; })
    };
  });

  reg('do_diagnose', {}, {
    description: '诊断低氧成因：返回水温、存塘密度、投喂量、天气、滞后 DO 与 DO 的相关系数排序，以及当前主要耗氧压力因子。用于回答"为什么溶氧低/要不要增氧"。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    const D = window.DOCEAN;
    if (!D) return { ok: false, error: '溶氧模块尚未初始化' };
    const cur = D.current;
    const factors = [];
    if (cur.temp >= 27) factors.push('水温偏高（' + cur.temp.toFixed(1) + '℃），饱和溶氧下降');
    if (cur.density >= 95) factors.push('存塘密度偏高（' + cur.density.toFixed(1) + '），呼吸耗氧大');
    if (cur.feed >= 24) factors.push('投喂量偏大（' + cur.feed + '），残饵与排泄物耗氧');
    if (cur.weather === '闷热' || cur.weather === '雨') factors.push('天气为' + cur.weather + '，气压低、溶氧扩散受限');
    if (!factors.length) factors.push('当前环境压力因子不突出，DO 处于常态波动');
    return { ok: true, current: { temp: cur.temp, density: cur.density, feed: cur.feed, weather: cur.weather }, factors: factors, correlation: D.corr };
  });

  reg('model_selection', {}, {
    description: '返回销售预测的模型选型依据：推荐模型、测试集 WAPE/R²/MASE、与第二名的 DM 显著性、综合得分构成。回答"为什么选这个模型/哪个模型好"时调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    if (!window.fcResult) return { ok: true, empty: true, note: '尚未运行销售预测' };
    const F = fcResult, b = F.best;
    const sorted = F.models.filter(function (m) { return !m.baseline; }).sort(function (x, y) { return x.wape - y.wape; });
    const second = sorted.find(function (m) { return m !== b; });
    return {
      ok: true, best: b.name,
      testWape: +b.wape.toFixed(2), r2: +(b.r2 || 0).toFixed(3), mase: +(b.mase || 0).toFixed(3),
      bias: +(b.bias || 0).toFixed(1), score: b.score,
      second: second ? { name: second.name, wape: +second.wape.toFixed(2) } : null,
      dmP: b.dmP == null ? null : +b.dmP.toFixed(3),
      basis: '验证集初选短名单 → 测试集复核定档；综合精度、稳定性、速度、简洁度与可解释性。'
    };
  });

  reg('decision_chain', {}, {
    description: '返回"溶氧预警 — 存活供货 — 销售备货"联动决策：塘口处置动作、对鲜活可供货量的约束、与销售预测总量的衔接。回答"接下来怎么办/该备多少货/低氧对生意影响"时调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  }, function () {
    const D = window.DOCEAN;
    if (!D) return { ok: false, error: '溶氧模块尚未初始化' };
    const dec = (typeof D.decision === 'function' ? D.decision() : D.decision) || {};
    let sales = null;
    try {
      const FR = window.fcResult;
      if (FR && FR.best && FR.best.fut) {
        sales = { horizon: FR.horizon, futureTotal: Math.round(FR.best.fut.reduce(function (a, b) { return a + b; }, 0)), best: FR.best.name };
      }
    } catch (e) {}
    return { ok: true, actions: dec.actions,
      salesLink: sales ? ('销售预测未来 ' + sales.horizon + ' 天合计约 ' + Math.round(sales.futureTotal) + ' 元；低氧风险会压缩鲜活可供货量，备货须计入存塘存活余量，避免超卖鲜活品类。') : dec.salesLink,
      salesForecast: sales, worst: dec.worst };
  });

  /* ---------- 对外接口 ---------- */
  T.schemas = function () {
    return Object.keys(REG).filter(function (k) { return !REG[k].write; }).map(function (k) {
      return { type: 'function', function: { name: k, description: REG[k].description, parameters: REG[k].parameters } };
    });
  };

  T.list = function () {
    return Object.keys(REG).map(function (k) {
      return { name: k, description: REG[k].description, readOnly: REG[k].readOnly, schema: REG[k].parameters };
    });
  };

  /** 调用工具（等价 MCP tools/call）。统一包一层 try/catch，异常不炸整条链路 */
  T.call = async function (name, args) {
    const t0 = performance.now();
    const tool = REG[name];
    if (!tool) return { ok: false, error: '未知工具：' + name, ms: 0 };
    if (tool.write) return { ok: false, error: '该工具为写操作，AI 无权调用', ms: 0 };
    let data;
    try {
      data = await tool.fn(args || {});
    } catch (e) {
      data = { ok: false, error: '工具执行异常：' + (e.message || e) };
    }
    const ms = Math.round(performance.now() - t0);
    KJ_AI.log('tool', name + ' ' + (data && data.ok ? 'ok' : 'fail') + ' ' + ms + 'ms');
    return Object.assign({}, data, { tool: name, ms: ms });
  };

  KJ_AI.TOOLS = T;
})();

