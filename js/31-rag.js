/* 模块 · 检索增强与引用 */
/**
 * RAG 检索层：语料构造 + 混合检索（BM25 + 实体加权）+ 引用输出
 * --------------------------------------------------------------------------
 * 对应评分项「RAG 技术应用」。语料分三类，全域由本应用真实数据/文档派生：
 *   ① 领域知识库：指标口径、模型评估、对账规则、备货原则、系统用法、AI 说明等静态条目；
 *   ② 业务数据切片：客户档案、品名档案、月度汇总（随数据变化自动重建）；
 *   ③ 检索策略：中文二元切分 + BM25（k1=1.2,b=0.75）+ 实体命中加权 + 去重，
 *      返回 Top-K 片段并构造编号引用，供 Agent 在回答中标注 [n]。
 * 对外：KJ_AI.RAG.build() / search() / context() / stats()
 */
window.KJ_AI = window.KJ_AI || {};
(function () {
  const RAG = {};

  /* ---------------- ① 静态知识库 ---------------- */
  const KB = [
    { id: 'kb-metric-amount', title: '销售额口径', text: '本系统「销售额」= 送货数量 × 单价，逐笔求和后汇总。所有报表、预测目标与对账金额均使用这一口径，不含退货冲减，退货在单独列示。' },
    { id: 'kb-metric-qty', title: '销量口径', text: '「销量」指送货数量合计，单位随品名不同（kg / 箱 / 件）。跨单位求和没有业务意义，比较销量时须限定同一品名。' },
    { id: 'kb-metric-margin', title: '毛利估算', text: '毛利 = 销售额 − 成本额，成本额按品名档案里的单位成本 × 数量估算。若品名未维护单位成本，毛利显示为空，不做默认填充，避免误导。' },
    { id: 'kb-model-error', title: '预测误差指标', text: '系统同时报告七个指标：MAE 为平均绝对误差；RMSE 对大误差更敏感；WAPE = Σ|实际−预测|/Σ实际，衡量整体偏差、对量级不敏感，是推荐模型的主口径；sMAPE 为对称百分比误差；MASE 以"上一步真实值"为基准，小于 1 表示优于朴素预测；R² 衡量对波动的解释力；偏差率反映系统性高估或低估。' },
    { id: 'kb-model-tuning', title: '训练与复现原则', text: '七个模型全部用固定随机种子初始化，同一数据集重复运行结果一致。训练档位分快速、标准、精细三档，只改 epoch 预算，不改模型结构；数据严格按时间顺序三分：训练集 70% 拟合、验证集 15% 初选、测试集 15% 复核，绝不打乱时间顺序，也不在测试集上调参。' },
    { id: 'kb-eval-protocol', title: '评估协议', text: '训练集只用于拟合参数，验证集用于候选模型初选与档位判断，测试集只做最终泛化评估、不回灌选型，未来段只用于业务外推。推荐模型取测试集 WAPE 最小的非基线候选，并用 Diebold–Mariano 检验（L1 损失差分 + Newey–West 方差）判断它与其它模型的差异是否显著；p 大于 0.05 视为同一梯队。' },
    { id: 'kb-interval', title: '预测区间', text: '区间由测试集残差标准差构造：第 i 步 σ_i = σ×√(1+i/7)，80% 与 95% 分别取 1.2816σ 与 1.96σ。系统同时报告 PICP 覆盖率（目标 80%/95%）与平均区间宽度；覆盖率偏离过大时，区间只能当风险提示，不能当硬约束。' },
    { id: 'kb-recon-rule', title: '对账规则', text: '对账以「客户 × 月份」为粒度：汇总该客户当月送货金额，与实收金额比对，差额需人工确认原因（退货、折扣、跨月结算）。未确认的差额保留在待办列表，不自动冲销。' },
    { id: 'kb-recon-month', title: '月结时点', text: '月结日为每月最后一天，跨月送货按送货日期归属月份。月末最后 3 天的单据允许延迟 2 天入账，但归属月份不变。' },
    { id: 'kb-stock-rule', title: '备货建议原则', text: '备货建议 = 未来 N 天预测需求 × 安全系数。预测需求按最近 14 天品名结构占比拆分；安全系数 = 1 + 近 14 天销量波动率×0.5 + 区间宽度修正，上限 1.55。系统没有库存台账，因此给出的是"建议到货量"，不是净补货量。' },
    { id: 'kb-season', title: '季节性影响', text: '水产经营受休渔期（5—8 月）、春节、中秋影响明显。模型已把星期与月份作为季节项，但极端天气、封港属于外生冲击，不在模型能力范围内，需人工判断。' },
    { id: 'kb-cust-level', title: '客户分级标准', text: '客户按近 90 天采购额分三档：A 档 ≥ 30 万元，B 档 10—30 万元，C 档 < 10 万元。分级用于确定回访频次与账期，不直接影响价格。' },
    { id: 'kb-data-struct', title: '数据结构说明', text: '业务数据存于浏览器 localStorage 的 kunyan_v4 键，结构为 {schema, records:[], reconStatus:{}, customers:[], settings:{}}。records 每条含 date、deliveryNo、orderNo、customer、product、spec、qty、unit、price 字段；账号存于 kunyan_users_v1。旧版 kunyan_v3 数据会自动无损迁移。' },
    { id: 'kb-module-map', title: '系统模块地图', text: '系统分四层：决策层（决策总览、智能预测引擎、评估中心、决策驾驶舱）、业务层（送货明细、智能对账、客户管理）、数据层（数据服务中心）、AI 层（秦思智能体）。预测引擎内置 PhaseFormer 频带注意力、MixLinear 门控混合专家、轻量 TCN、Transformer 编码器、PatchTST、FreqLite 频域滤波、LSTM 集成，共七个模型，另有中位数融合与季节朴素基线。' },
    { id: 'kb-xai', title: '可解释机制', text: '解释采用 TimeSliver 时间切片归因：把 7 天窗口按远/中/近切成 3 个片段，枚举 2³=8 个联盟，闭式精确计算 Shapley 值，严格满足效率性（Σφ = 预测值 − 基线值）；再用逐日精确 SHAP（2⁷=128 联盟）做对照，报告排序一致性 Spearman 与平均偏差。所有归因都基于模型真实前向传播，不是示意图。' },
    { id: 'kb-ai-design', title: 'AI 能力设计说明', text: '秦思智能体采用双引擎：本地规则引擎负责高频确定性问题（零延迟、可离线），大模型 Agent 负责开放性问题（规划—工具调用—作答）。未配置密钥时自动降级为本地引擎，保证系统始终可用。' },
    { id: 'kb-ai-safety', title: 'AI 安全策略', text: 'AI 侧限制：不接收密钥类输入；回答中的关键数字须与工具结果或检索资料一致，否则标注未通过核对；引用编号必须落在本次检索来源内；危险写操作（清空数据、删除记录）不经 AI 执行。' },
    { id: 'kb-forecast-horizon', title: '预测时长建议', text: '日粒度预测建议不超过 14 天，超过后误差快速放大；月度汇总预测可到 3 个月。对外汇报时应同时给出误差区间，而非单一数值。' },
    { id: 'kb-do-mechanism', title: '溶氧（DO）机理', text: '溶解氧单位 mg/L，饱和溶氧随水温升高而下降；存塘密度越大、投喂越多、天气闷热或阴雨，耗氧压力越高，DO 越容易下探。高温叠加闷热天气最易出现低氧浮头。' },
    { id: 'kb-do-level', title: '溶氧预警分级', text: 'DO ≥ 6.0 mg/L 为正常；5.0—6.0 偏低（关注、备妥增氧）；4.0—5.0 预警（开启增氧、减料、加密测氧）；< 4.0 危险（紧急增氧换水、防泛塘）。' },
    { id: 'kb-do-link', title: '溶氧—供货—销售链路', text: '低氧会增大死损与浮头风险，压低鲜活出塘量并影响供货稳定性；因此溶氧预警要与销售预测合并判断：低氧阶段需在备货与到货承诺中预留存活余量，避免超卖鲜活品类。' },
    { id: 'kb-model-select', title: '模型选型与决策口径', text: '选型先看验证集表现形成短名单，再用测试集复核泛化；依据精度（WAPE/R²/MASE）、分块稳定性、推理速度、参数简洁度与可解释性综合定档。结论必须落到可执行决策：备货基准、安全库存、是否叠加人工经验，以及溶氧风险对可供货量的约束。' }
  ];

  /* ---------------- 语料构造 ---------------- */
  let docs = [];
  let index = null;
  let sig = '';

  function sigOf() {
    const n = (db && db.records ? db.records.length : 0);
    const ds = db && db.records && db.records.length ? db.records[db.records.length - 1].date : '';
    return n + '|' + ds + '|' + ((db && db.customers) ? db.customers.length : 0);
  }

  function addDoc(id, title, text, kind, meta) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length < 8) return;
    docs.push({ id: id, title: title, text: t, kind: kind || 'kb', meta: meta || {} });
  }

  function buildDynamic() {
    if (!db || !db.records || !db.records.length) return;
    const B = nlDataBounds();
    const recs = db.records;
    const byP = {}, byC = {}, byM = {};
    recs.forEach(function (r) {
      byP[r.product] = byP[r.product] || { amt: 0, qty: 0, n: 0 };
      byP[r.product].amt += nlAmt(r); byP[r.product].qty += (r.qty || 0); byP[r.product].n++;
      byC[r.customer] = byC[r.customer] || { amt: 0, n: 0, last: '' };
      byC[r.customer].amt += nlAmt(r); byC[r.customer].n++;
      if (r.date > byC[r.customer].last) byC[r.customer].last = r.date;
      const m = String(r.date || '').slice(0, 7);
      byM[m] = byM[m] || { amt: 0, n: 0 };
      byM[m].amt += nlAmt(r); byM[m].n++;
    });
    if (B) addDoc('ds-bounds', '数据集区间与总量',
      '数据区间 ' + B.first.toISOString().slice(0, 10) + ' 至 ' + B.last.toISOString().slice(0, 10) +
      '，共 ' + recs.length + ' 笔送货记录，累计销售额 ' + Math.round(nlSum(recs)).toLocaleString() + ' 元。', 'data');

    Object.keys(byC).forEach(function (c, i) {
      const v = byC[c];
      addDoc('cust-' + i, '客户档案：' + c,
        c + ' 累计采购 ' + Math.round(v.amt).toLocaleString() + ' 元，共 ' + v.n + ' 笔，最近一次 ' + v.last + '。',
        'customer', { name: c });
    });
    Object.keys(byP).forEach(function (p, i) {
      const v = byP[p];
      addDoc('prod-' + i, '品名档案：' + p,
        p + ' 累计销售额 ' + Math.round(v.amt).toLocaleString() + ' 元，销量 ' + Math.round(v.qty).toLocaleString() + '，' + v.n + ' 笔记录。',
        'product', { name: p });
    });
    Object.keys(byM).sort().forEach(function (m) {
      const v = byM[m];
      addDoc('month-' + m, '月度汇总：' + m,
        m + ' 销售额 ' + Math.round(v.amt).toLocaleString() + ' 元，' + v.n + ' 笔送货。', 'month', { month: m });
    });
  }

  function tokenize(s) {
    const out = [];
    const low = String(s || '').toLowerCase().replace(/[，。、；：！？（）()“”"'《》\s]+/g, ' ');
    low.split(/\s+/).forEach(function (w) {
      if (!w) return;
      if (/^[\x00-\x7f]+$/.test(w)) { if (w.length > 1) out.push(w); return; }
      out.push(w);
      for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));   // 中文二元切分
    });
    return out;
  }

  function buildIndex() {
    index = { df: {}, docs: [], avg: 0, N: docs.length };
    let total = 0;
    docs.forEach(function (d) {
      const toks = tokenize(d.title + ' ' + d.text);
      const tf = {};
      toks.forEach(function (t) { tf[t] = (tf[t] || 0) + 1; });
      d._tf = tf; d._len = toks.length;
      total += d._len;
      Object.keys(tf).forEach(function (t) { index.df[t] = (index.df[t] || 0) + 1; });
    });
    index.avg = docs.length ? total / docs.length : 1;
  }

  function bm25(qTokens, k1, b) {
    const N = index.N;
    const scores = docs.map(function (d) {
      let s = 0;
      qTokens.forEach(function (t) {
        const f = d._tf[t] || 0;
        if (!f) return;
        const df = index.df[t] || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d._len / index.avg));
      });
      return { d: d, s: s };
    });
    return scores;
  }

  RAG.build = function (force) {
    const s = sigOf();
    if (!force && index && s === sig) return RAG.stats();
    docs = [];
    KB.forEach(function (x) { addDoc(x.id, x.title, x.text, 'kb'); });
    buildDynamic();
    buildIndex();
    sig = s;
    return RAG.stats();
  };

  RAG.stats = function () {
    const kinds = {};
    docs.forEach(function (d) { kinds[d.kind] = (kinds[d.kind] || 0) + 1; });
    return { docs: docs.length, kinds: kinds, terms: Object.keys(index && index.df ? index.df : {}).length };
  };

  /**
   * 检索
   * @param {string} query 自然语言问题
   * @param {number} k 返回条数
   * @returns {Array<{id,title,text,score,kind}>}
   */
  RAG.search = function (query, k) {
    RAG.build();                                   // 数据变化即重建
    k = k || 4;
    const q = String(query || '');
    const qt = tokenize(q);
    if (!qt.length) return [];
    const scored = bm25(qt, 1.2, 0.75);

    // 实体加权：问题里出现的客户/品名，若命中对应档案则加分（提升"问谁就查谁"的召回）
    const prod = (typeof nlFindProduct === 'function') ? nlFindProduct(q) : null;
    const cust = (typeof nlFindCustomer === 'function') ? nlFindCustomer(q) : null;
    scored.forEach(function (x) {
      if (prod && x.d.meta && x.d.meta.name === prod) x.s += 3.2;
      if (cust && x.d.meta && x.d.meta.name === cust) x.s += 3.2;
      if (x.d.kind === 'data' && /多少|总量|区间|一共/.test(q)) x.s += 1.0;
    });

    return scored.filter(function (x) { return x.s > 0; })
      .sort(function (a, b) { return b.s - a.s; })
      .slice(0, k)
      .map(function (x) {
        return { id: x.d.id, title: x.d.title, text: x.d.text, kind: x.d.kind, score: Math.round(x.s * 100) / 100 };
      });
  };

  /** 生成给模型用的资料块 + 引用列表（编号与 [n] 一致） */
  RAG.context = function (query, k) {
    const hits = RAG.search(query, k);
    if (!hits.length) return { text: '', citations: [] };
    const lines = hits.map(function (h, i) {
      return '【资料' + (i + 1) + '｜' + h.title + '】' + h.text;
    });
    return {
      text: lines.join('\n'),
      citations: hits.map(function (h, i) { return { no: i + 1, id: h.id, title: h.title, snippet: h.text.slice(0, 110), score: h.score, kind: h.kind }; })
    };
  };

  KJ_AI.RAG = RAG;
})();

