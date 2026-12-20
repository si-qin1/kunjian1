
/* js/docean.js */
/* js/docean.js */
/**
 * 溶氧预警域 · 数据与推理层
 * --------------------------------------------------------------------------
 * 结构（两层数据 + 一个引擎 + 一条联动链）：
 *   ① 日尺度塘口序列（151 天，与销售单据同期同口径）：水温 / 存塘密度 / 投喂 / 天气 / DO；
 *   ② 高频传感器序列（10 分钟粒度，最近 21 天 × 5 路：DO / 水温 / 电导率 / 浊度 / pH），
 *      注入缺失、越界、卡死三类真实故障，用于演示数据体检与稳健建模；
 *   ③ 模型引擎：KM_DO（网络与统计内核）+ KM_PIPE（体检 / 三分集 / 九模型 / 多步回测 /
 *      预警命中 / 多准则选型 / 残差自助区间 / Shapley 解释），全域本机端侧训练；
 *   ④ 联动链：DO 风险 → 存塘死损与可供货量 → 销售预测与备货修正 → 处置建议与成本收益。
 *
 * 严谨性约定（与对外说明一一对应）：
 *   · 三分集严格按时间顺序切分，不打乱、不交叉：训练 70% 拟合参数，验证 15% 早停与选型，
 *     测试 15% 只在最后打分，绝不参与任何选型与调参；
 *   · 标准化统计量只用训练集估计，规避信息泄漏；
 *   · 模型选择用验证集上的八项准则加权（RMSE / 多步 RMSE / MAE / R² / 工程可用率 /
 *     泛化差距 / BIC / 预警 F1），测试集只作为「事后复核」；
 *   · 所有随机过程固定种子，同一宿主重复运行结果一致，可复现。
 * 对外：window.DOCEAN
 */
(function () {
  const D = window.KM_DO, P = window.KM_PIPE;
  if (!D || !P) { console.warn('[DOCEAN] 引擎未就绪'); return; }

  /* ---------------- 0. 确定性伪随机 ---------------- */
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------------- 1. 日尺度塘口序列（151 天） ---------------- */
  function genDaily() {
    const rnd = mulberry32(20261201);
    const start = Date.UTC(2026, 6, 1), end = Date.UTC(2026, 10, 28);
    const rows = []; let i = 0;
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      const dow = d.getUTCDay();
      const m = d.getUTCMonth() + 1;
      const tempBase = 29 - (m - 7) * 1.55;
      const temp = +(tempBase + Math.sin(i / 9) * 0.9 + (rnd() - 0.5) * 1.3).toFixed(1);
      const density = +(82 + i / 150 * 26 + (rnd() - 0.5) * 2.6).toFixed(1);
      const feed = Math.round((temp - 15) * 1.05 + density * 0.13 + (rnd() - 0.5) * 5);
      const w = rnd();
      const weather = w < 0.42 ? '晴' : w < 0.70 ? '阴' : w < 0.90 ? '雨' : '闷热';
      const sat = 14.6 - temp * 0.34;
      const light = weather === '晴' ? 1.0 : weather === '阴' ? 0.72 : weather === '雨' ? 0.58 : 0.62;
      const stress = (density - 80) * 0.045 + (feed - 18) * 0.028 +
        (weather === '闷热' ? 1.15 : weather === '雨' ? 0.55 : weather === '阴' ? 0.25 : 0);
      const mean = Math.max(4.35, Math.min(8.4, sat - stress + (rnd() - 0.5) * 0.5));
      const amp = 2.9 * light + (weather === '晴' ? 0.7 : 0);
      const night = Math.max(3.55, Math.min(6.2, mean - amp * 0.45));
      rows.push({
        date: date, dow: dow, temp: temp, density: density, feed: feed, weather: weather,
        do: +mean.toFixed(2), doMin: +night.toFixed(2), amp: +amp.toFixed(2)
      });
      i++;
    }
    return rows;
  }

  /* ---------------- 2. 高频传感器序列（10 分钟，最近 21 天） ---------------- */
  function genHF(daily) {
    const rnd = mulberry32(77113);
    const stepMin = 10, perDay = 144;
    const N = 21 * perDay;
    const endT = new Date(daily[daily.length - 1].date + 'T19:20:00Z').getTime();
    const times = [], series = { do: [], temp: [], ec: [], turb: [], ph: [] };
    // 事件表：用真实会发生的扰动打破"平滑曲线"，让模型必须处置非平稳
    const events = [
      { from: 0.28, to: 0.36, type: 'hot', mag: -0.62, name: '连续闷热无风' },
      { from: 0.47, to: 0.50, type: 'storm', mag: -0.55, name: '短时强降雨' },
      { from: 0.58, to: 0.66, type: 'air', mag: 0.88, name: '夜间增氧机开启' },
      { from: 0.73, to: 0.79, type: 'algae', mag: -0.50, name: '倒藻耗氧' },
      { from: 0.86, to: 0.90, type: 'air', mag: 0.82, name: '夜间增氧机开启' }
    ];
    let dev = 0;                       // OU 偏离项：让溶氧具有"记忆"，不是当天的确定函数
    for (let i = 0; i < N; i++) {
      const t = endT - (N - 1 - i) * stepMin * 60000;
      const d = new Date(t), date = d.toISOString().slice(0, 10);
      const tod = (d.getUTCHours() * 60 + d.getUTCMinutes()) / 1440;
      times.push(date + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'));
      const row = daily.find(function (r) { return r.date === date; }) || daily[daily.length - 1];
      const light = Math.max(0, Math.sin((tod - 0.22) * Math.PI / 0.62));
      const frac = i / N;
      let ev = 0, evName = '';
      events.forEach(function (e) { if (frac >= e.from && frac < e.to) { ev += e.mag; evName = e.name; } });
      // 云量：随机游走，模拟日照波动
      const cloud = 0.82 + 0.30 * Math.sin(i / 37) + (rnd() - 0.5) * 0.12;
      const eq = row.doMin + row.amp * light * cloud + ev;
      // OU：溶氧对平衡值缓慢追随，偏差项自相关 ≈ 0.93
      dev = 0.93 * dev + (rnd() - 0.5) * 0.34;
      const doV = eq + dev + (rnd() - 0.5) * 0.10;
      const temp = row.temp - 1.3 + 3.0 * light * cloud + (evName === '短时强降雨' ? -1.8 : 0) + (rnd() - 0.5) * 0.28;
      const ec = 812 + (row.density - 82) * 1.6 + 16 * light + (evName === '短时强降雨' ? -26 : 0) + (rnd() - 0.5) * 10;
      const turb = 30 + 22 * light + (row.weather === '雨' ? 14 : 0) + (evName === '倒藻耗氧' ? 46 : 0) +
        (evName === '连续闷热无风' ? 12 : 0) + (rnd() - 0.5) * 9;
      const ph = 7.45 + 0.58 * light - (evName === '倒藻耗氧' ? 0.35 : 0) + (rnd() - 0.5) * 0.12;
      series.do.push(+Math.max(2.95, Math.min(10.6, doV)).toFixed(2));
      series.temp.push(+temp.toFixed(2));
      series.ec.push(+ec.toFixed(1));
      series.turb.push(+turb.toFixed(2));
      series.ph.push(+ph.toFixed(3));
    }
    return { times: times, series: series, stepMin: stepMin, perDay: perDay, events: events };
  }

  /** 注入三类真实故障：通信中断（缺失）/ 探头越界（异常值）/ 探头卡死（连续重复值） */
  function injectFaults(hf) {
    const faults = [];
    const put = function (key, idx, val, type, note) {
      hf.series[key][idx] = val;
      faults.push({ key: key, idx: idx, time: hf.times[idx], type: type, note: note });
    };
    // ① DO 探头通信中断：4 段，每段 6~10 点（1 小时左右）
    [[268, 8], [912, 7], [1760, 9], [2596, 6]].forEach(function (f) {
      for (let k = 0; k < f[1]; k++) put('do', f[0] + k, null, '缺失', '溶氧探头 4G 回传中断');
    });
    // ② 水温越界：3 个尖峰（探头结垢导致跳变）
    [430, 1388, 2244].forEach(function (i) { put('temp', i, 63.4, '越界', '水温探头结垢，读数跳变'); });
    // ③ 浊度卡死：一段 34 点（5.7 小时）恒定不变
    for (let k = 0; k < 34; k++) put('turb', 1540 + k, 41.3, '卡死', '浊度探头被藻膜覆盖，数值冻结');
    // ④ pH 缺失：2 段
    [[640, 5], [2180, 4]].forEach(function (f) {
      for (let k = 0; k < f[1]; k++) put('ph', f[0] + k, null, '缺失', 'pH 探头校准中');
    });
    return faults;
  }

  /* ---------------- 3. 初始化：体检 + 三分集 ----------------
   * 数据层做成可替换的：内置演示数据只是默认值，导入真实塘口数据后整体替换 DATA，
   * 体检 / 三分集 / 训练 / 预警 / 联动全域走同一套管线，不再"写死"。 */
  const demoDaily = genDaily();
  const demoHF = genHF(demoDaily);
  const demoFaults = injectFaults(demoHF);

  const DATA = {
    source: { mode: 'demo', label: '内置演示数据（2026-07-01 ~ 11-28 · 10 分钟粒度 · 含注入故障）', rows: demoHF.times.length },
    daily: demoDaily,
    hf: demoHF,
    faults: demoFaults,
    raw: demoHF.series
  };

  let qc = P.inspect(DATA.raw, { stepMin: DATA.hf.stepMin });
  let ctx = P.prepare(qc.cleaned, { todMin: P.todMinutes(DATA.hf.times), stepMin: DATA.hf.stepMin });
  let corr = P.corrMatrix(ctx);

  const ALL_KEYS = ['ARIMA', 'MS-LR', 'LSTM', 'CNN-LSTM', 'ARIMA-LSTM', 'ARIMA-CNN-LSTM', 'ARIMA-WOA-LSTM', 'ARIMA-WOA-CNN-LSTM', 'MS-GRU'];
  const DEFAULT_KEYS = ['ARIMA', 'MS-LR', 'LSTM', 'ARIMA-CNN-LSTM', 'ARIMA-WOA-CNN-LSTM'];

  const LEVELS = {
    ok:     { k: 'ok',     label: '安全', color: '#0d9488', bg: '#ccfbf1', desc: 'DO ≥ 5.0 mg/L，摄食与生长正常' },
    watch:  { k: 'watch',  label: '关注', color: '#0284c7', bg: '#e0f2fe', desc: '4.6 ~ 5.0 mg/L，摄食开始下降' },
    warn:   { k: 'warn',   label: '预警', color: '#f59e0b', bg: '#fef3c7', desc: '< 4.6 mg/L，浮头风险上升' },
    danger: { k: 'danger', label: '危险', color: '#ef4444', bg: '#fee2e2', desc: '< 3.0 mg/L，泛塘死鱼临界' }
  };
  function levelOf(v, warn, stress) {
    warn = warn == null ? 4.6 : warn; stress = stress == null ? 3.0 : stress;
    if (v < stress) return LEVELS.danger;
    if (v < warn) return LEVELS.warn;
    if (v < warn + 0.4) return LEVELS.watch;
    return LEVELS.ok;
  }

  /* ---------------- 4. 状态 ---------------- */
  /* 数据入口闸门：未由用户明确选择数据来源前，绝不自动训练（避免一点进页面就卡顿） */
  const GATE_KEY = 'docean_start_choice';
  function readChoice() { try { return localStorage.getItem(GATE_KEY) || ''; } catch (e) { return ''; } }
  function saveChoice(v) { try { localStorage.setItem(GATE_KEY, v); } catch (e) {} }

  const S = {
    ready: false,
    running: false,
    opted: false,          // 是否已由用户主动选择数据来源
    choice: readChoice(),  // 上次的选择：demo / file / paste
    progress: { stage: 'idle', msg: '待训练', pct: 0 },
    H: 6,
    warn: 4.6,
    stress: 3.0,
    budget: 'fast',
    keys: DEFAULT_KEYS.slice(),
    dailyDensity: DATA.daily[DATA.daily.length - 1].density,
    onProgress: null,
    models: {},
    res: null,
    best: null,
    band: null,
    exp: null,
    decision: null,
    scenario: null,
    link: null,
    trainMs: 0,
    error: null
  };

  /* ---------------- 5. 选型理由文案（由数据构造，不是套话） ---------------- */
  function pickReason(res) {
    if (!res || !res.best) return '';
    /* 小样本时个别指标可能缺项（某模型某段没有可用点）：构造文字失败就降级成一句结论，绝不中断整块投影 */
    try { return pickReason0(res); }
    catch (e) {
      console.warn('[DOCEAN] pickReason', e && e.message);
      return res.best.name + ' 在验证集八项准则的加权得分最高，因此被选为默认模型；本次样本量偏小，部分指标未能生成，含义见下表与下方说明。';
    }
  }

  function pickReason0(res) {
    const best = res.best, rows = res.rows.filter(function (r) { return !r.baseline; });
    const byVal = rows.slice().sort(function (a, b) { return a.sets.val.rmse - b.sets.val.rmse; });
    const gap = best.sets.val.rmse / Math.max(1e-9, best.sets.train.rmse);
    const runner = rows.filter(function (r) { return r.key !== best.key; }).sort(function (a, b) { return b._score.score - a._score.score; })[0];
    const s = [];
    s.push(best.name + ' 在验证集八项准则的加权得分最高（' + (best._score.score * 100).toFixed(1) + ' 分，满分 100）：一步 RMSE ' +
      best.sets.val.rmse.toFixed(3) + ' mg/L、多步（6 步）RMSE ' + best.ms.val.rmse.toFixed(3) +
      ' mg/L、工程可用率 ' + best.sets.val.usable.toFixed(0) + '%、预警 F1 ' + best.alarm.val.f1.toFixed(2) + '。');
    s.push('泛化差距（验证 RMSE ÷ 训练 RMSE）= ' + gap.toFixed(2) + (gap <= 1.6 ? '，接近 1，说明没有明显过拟合' : '，偏大，说明该模型对训练段仍有拟合惯性，使用时需盯住误差漂移') + '。');
    if (runner) {
      const d = best.sets.test.rmse - runner.sets.test.rmse;
      const dp = runner.dm == null ? null : (typeof runner.dm === 'number' ? runner.dm : runner.dm.p);
      s.push('与次优 ' + runner.name + ' 相比，测试集 RMSE 相差 ' + (d >= 0 ? '+' : '') + d.toFixed(3) +
        ' mg/L；' + (dp != null ? 'Diebold–Mariano 检验 p = ' + dp.toFixed(3) + '（' + (dp < 0.05 ? '差异显著' : '差异不显著，属同一梯队') + '）。' : ''));
    }
    s.push('选型只看验证集：测试集在选型完成后才计算一次，仅用于复核；因此上表测试集列的数字可以当作"没见过的新数据"上的真实表现。');
    return s.join('');
  }

  /* ---------------- 6. 决策与联动 ---------------- */
  function buildDecision(st) {
    st = st || S;
    const b = st.band, best = st.best;
    if (!b || !best) return null;
    const H = st.H, warn = st.warn, stress = st.stress;
    const values = Array.from(b.med), lo = Array.from(b.lo), hi = Array.from(b.hi);
    const cur = ctx.values[ctx.n - 1];
    const paths = Array.from(b.minPath || []);
    const breachWarn = paths.filter(function (v) { return v < warn; }).length / Math.max(1, paths.length);
    const breachStress = paths.filter(function (v) { return v < stress; }).length / Math.max(1, paths.length);
    const minMed = Math.min.apply(null, values);
    const minIdx = values.indexOf(minMed);
    const firstBreach = (function () {
      for (let i = 0; i < values.length; i++) if (values[i] < warn) return i + 1;
      return null;
    })();
    const slope = values.length > 2 ? (values[values.length - 1] - values[0]) / values.length : 0;
    const lv = levelOf(minMed, warn, stress);
    const levelCur = levelOf(cur, warn, stress);

    const stockKg = 11800 + (st.dailyDensity || 0) * 12;
    const price = 58;
    const mortalityByLevel = { ok: 0.004, watch: 0.012, warn: 0.045, danger: 0.16 };
    const mortal = mortalityByLevel[lv.k] * (0.6 + 0.8 * breachStress);
    const lossKg = stockKg * mortal;
    const lossAmt = lossKg * price;
    const availKg = stockKg - lossKg;
    const aeration = Math.round((lv.k === 'danger' ? 4 : lv.k === 'warn' ? 3 : lv.k === 'watch' ? 2 : 1));
    const aerHours = lv.k === 'danger' ? 10 : lv.k === 'warn' ? 8 : lv.k === 'watch' ? 5 : 3;
    const feedCut = lv.k === 'danger' ? 0.6 : lv.k === 'warn' ? 0.3 : lv.k === 'watch' ? 0.15 : 0;
    const power = aeration * 1.5;
    const aerCost = power * aerHours * 0.68;

    const actions = [];
    if (lv.k === 'ok') actions.push('溶氧处在安全区间，维持常规 2 台增氧机夜开日停，按计划投喂。');
    if (lv.k === 'watch') actions.push('进入关注档：日落后提前 1 小时开启增氧机，投喂量下调 15%，夜间巡塘 2 次。');
    if (lv.k === 'warn') actions.push('进入预警档：' + aeration + ' 台增氧机全开并保持 ' + aerHours + ' 小时，投喂量下调 30%，每 2 小时测氧一次，备好应急增氧剂。');
    if (lv.k === 'danger') actions.push('进入危险档：立即 ' + aeration + ' 台增氧机全开 + 抛撒应急增氧剂，停料，换水 20%，必要时分塘疏苗，防止泛塘。');
    if (cur < warn && firstBreach) actions.push('当前溶氧 ' + cur.toFixed(2) + ' mg/L 已低于预警线，不是"将要跌破"而是"已经在警戒区内"，处置要立刻执行，不能等到下一个整点。');
    else if (firstBreach) actions.push('按当前中位预测，第 ' + firstBreach + ' 步（约 ' + (firstBreach * stepMinNow()) + ' 分钟后）将跌破 ' + warn + ' mg/L 预警线，处置窗口只有 ' + (firstBreach * stepMinNow()) + ' 分钟。');
    if (slope < -0.02) actions.push('趋势向下（每步约 ' + slope.toFixed(3) + ' mg/L），说明光照衰减/投喂耗氧已占上风，不能等到触线再动作。');
    if (breachStress > 0.25) actions.push('蒙特卡洛 ' + paths.length + ' 条残差路径中有 ' + (breachStress * 100).toFixed(0) + '% 跌破 ' + stress + ' mg/L 死鱼临界，属小概率高损失事件，按最坏情形备料。');

    const worstLv = levelOf(minMed, warn, stress);
    const baseT = DATA.hf.times[DATA.hf.times.length - 1] || '';
    const worst = { do: minMed, date: baseT + ' 后 ' + ((minIdx + 1) * stepMinNow()) + ' 分钟', level: worstLv, step: minIdx + 1 };
    const salesLink = '当前 ' + cur.toFixed(2) + ' mg/L（' + levelCur.label + '）→ 预期死损 ' + (mortal * 100).toFixed(1) +
      '%（约 ' + Math.round(lossKg) + ' kg）→ 可供货 ' + Math.round(availKg).toLocaleString() +
      ' kg。销售侧的鲜活出货量以此为上边界，超过部分要么改冰鲜、要么顺延。';

    return {
      cur: cur, levelCur: levelCur, level: lv, minMed: minMed, minStep: minIdx + 1,
      worst: worst, salesLink: salesLink,
      breachWarn: breachWarn, breachStress: breachStress, firstBreach: firstBreach, slope: slope,
      stockKg: stockKg, price: price, mortal: mortal, lossKg: lossKg, lossAmt: lossAmt, availKg: availKg,
      aeration: aeration, aerHours: aerHours, feedCut: feedCut, aerCost: aerCost,
      actions: actions, H: H,
      summary: '未来 ' + (H * stepMinNow()) + ' 分钟最低溶氧中位预测 ' + minMed.toFixed(2) + ' mg/L（' + lv.label + '），跌破预警线概率 ' +
        (breachWarn * 100).toFixed(0) + '%，预期死损 ' + (mortal * 100).toFixed(1) + '%（约 ' + Math.round(lossKg) + ' kg / ' + Math.round(lossAmt).toLocaleString() + ' 元）。'
    };
  }

  /** 情景模拟：不同处置强度下，最低溶氧与跌破概率的变化 */
  function buildScenario(st) {
    st = st || S;
    const base = st.band; if (!base) return null;
    const paths = Array.from(base.minPath || []);
    const plan = [
      { id: 'none', name: '维持现状', lift: 0, cut: 0, cost: 0, note: '不额外增氧、不减料' },
      { id: 'air', name: '提前 1h 增氧', lift: 0.85, cut: 0, cost: 1.5 * 3 * 0.68 * 8, note: '3 台增氧机提前 1 小时开启' },
      { id: 'feed', name: '减料 30%', lift: 0.38, cut: 0.3, cost: 0, note: '降低投喂耗氧与残饵腐败' },
      { id: 'both', name: '增氧 + 减料 + 换水', lift: 1.25, cut: 0.3, cost: 1.5 * 4 * 0.68 * 10 + 260, note: '组合处置，换水 20% 补水费计入' }
    ];
    return plan.map(function (p) {
      const mins = paths.map(function (v) { return v + p.lift; });
      const low = Math.min.apply(null, mins);
      const pw = mins.filter(function (v) { return v < st.warn; }).length / mins.length;
      const ps = mins.filter(function (v) { return v < st.stress; }).length / mins.length;
      const mortal = { ok: 0.004, watch: 0.012, warn: 0.045, danger: 0.16 }[levelOf(low, st.warn, st.stress).k] * (0.6 + 0.8 * ps);
      const loss = (st.decision ? st.decision.stockKg : 12000) * mortal * (st.decision ? st.decision.price : 58);
      return Object.assign({}, p, { min: low, pWarn: pw, pStress: ps, mortal: mortal, lossAmt: loss, total: loss + p.cost });
    });
  }

  /** 与销售预测的联动：DO 风险 → 死损 → 可供货量 → 销售预测可兑现性 */
  function buildLink(st) {
    st = st || S;
    const dec = st.decision;
    const F = window.fcResult || null;
    const out = { hasForecast: !!(F && F.best && F.best.fut), decision: dec };
    if (!dec) return out;
    const unit = dec.price;
    const availKg = dec.availKg;
    if (out.hasForecast) {
      const fut = F.best.fut || [];
      const total = fut.reduce(function (a, b) { return a + b; }, 0);
      const isQty = F.metric === 'qty';
      const demandKg = isQty ? total : total / unit;
      const cover = demandKg > 0 ? availKg / demandKg : 1;
      out.horizon = F.horizon;
      out.forecastTotal = total;
      out.isQty = isQty;
      out.demandKg = demandKg;
      out.cover = cover;
      out.gapKg = availKg - demandKg;
      out.factor = Math.max(0.55, Math.min(1, cover));
      out.adjustAmt = total * out.factor;
      out.verdict = cover >= 1.05 ? '可供货量足够覆盖预测需求，按计划出塘即可。'
        : cover >= 0.9 ? '可供货量略低于预测需求，建议优先保障 A 档客户与鲜活高毛利订单，其余顺延。'
          : '可供货量明显不足，需下调鲜活品类可售量或改用冰鲜、提前锁价，避免超卖违约。';
    } else {
      out.verdict = '尚未运行销售预测。先在「智能预测引擎」跑一次，本中心会把死损后的可供货量与未来需求对齐。';
    }
    return out;
  }

  /* ---------------- 7. 训练主流程 ---------------- */
  const yieldTick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

  async function run(opt) {
    if (S.running) return S.res;
    opt = opt || {};
    S.running = true; S.error = null;
    const t0 = Date.now();
    const keys = (opt.keys || S.keys).filter(function (k) { return ALL_KEYS.indexOf(k) >= 0; });
    if (!keys.length) keys.push('LSTM');
    const preset = P.BUDGET[S.budget] || P.BUDGET.fast;
    const setP = function (msg, pct) {
      S.progress = { stage: 'run', msg: msg, pct: pct };
      try { if (S.onProgress) S.onProgress(S.progress); } catch (e) {}
    };
    try {
      setP('数据体检与三分集划分', 4);
      await yieldTick();
      const models = {};
      const n = keys.length;
      for (let i = 0; i < n; i++) {
        const k = keys[i];
        setP('训练 ' + (D.SPECS[k] ? D.SPECS[k].name : k) + '（' + (i + 1) + '/' + n + '）', 6 + (i / n) * 66);
        await yieldTick();
        models[k] = await P.fit(ctx, k, Object.assign({}, preset, {
          async: true, yieldFn: yieldTick,
          onProgress: function (stage, info) {
            if (stage === 'epoch' && info.epoch) {
              const frac = (i + Math.min(1, info.epoch / preset.epochs)) / n;
              setP('训练 ' + D.SPECS[k].name + ' · 第 ' + info.epoch + ' 轮，验证损失 ' + (info.val != null ? info.val.toFixed(4) : '—'), 6 + frac * 66);
            } else if (stage === 'woa' || stage === 'woa-done') {
              setP('WOA 超参寻优 · ' + D.SPECS[k].name + '（第 ' + (info.evals || 1) + ' 次评估）', 6 + ((i + 0.4) / n) * 66);
            }
          }
        }));
        models[k] = models[k];
      }
      setP('三集评估 · 多步回测 · 预警命中', 76);
      await yieldTick();
      const warn = S.warn, H = S.H;
      const res = P.evaluateAll(ctx, models, H, null, warn);
      S.models = models; S.res = res; S.best = res.best;
      setP('残差自助区间（300 条路径）', 88);
      await yieldTick();
      S.band = P.band(ctx, res.best, H, 300);
      setP('Shapley 归因与耦合分析', 94);
      await yieldTick();
      try {
        const exKey = (D.SPECS[res.best.key].kind === 'nn' || D.SPECS[res.best.key].kind === 'hybrid')
          ? res.best.key
          : keys.filter(function (k) { return D.SPECS[k].kind === 'nn' || D.SPECS[k].kind === 'hybrid'; })[0];
        if (exKey && models[exKey]) S.exp = P.finalizeExp(P.explain(ctx, models[exKey], ctx.n - 1), ctx);
        else S.exp = null;
      }
      catch (e) { console.warn('[DOCEAN] explain', e); S.exp = null; }
      S.corr = P.corrMatrix(ctx);
      S.trainMs = Date.now() - t0;
      S.decision = buildDecision(S);
      S.scenario = buildScenario(S);
      S.link = buildLink(S);
      S.ready = true;
      S.progress = { stage: 'done', msg: '训练完成，用时 ' + (S.trainMs / 1000).toFixed(1) + ' 秒', pct: 100 };
      /* 训练完成通知：销售域联动单元 / 智能体面板 / 评估域据此自动刷新，规避「先开哪域就先坏」 */
      try { if (typeof window.onDoceanReady === 'function') window.onDoceanReady(S); } catch (e) { console.warn('[DOCEAN] onReady', e); }
      if (opt.onDone) opt.onDone(S);
    } catch (e) {
      console.error('[DOCEAN] run', e);
      S.error = (e && e.message) || String(e);
      S.progress = { stage: 'error', msg: '训练失败：' + S.error, pct: 0 };
    } finally {
      S.running = false;
      try { if (S.onProgress) S.onProgress(S.progress); } catch (e) {}
    }
    return S.res;
  }

  /* ---------------- 7.5 外部数据接入（不写死） ----------------
   * 体检 / 三分集 / 训练 / 预警 / 决策全域只依赖 DATA，故"换数据"就是换 DATA 再重跑管线。 */
  const LSKEY = 'kunyan_do_dataset_v2';
  const stepSecOf = function () { return (DATA.hf.stepMin || 10) * 60; };
  function stepMinNow() { return DATA.hf.stepMin || 10; }

  function parseTime(v) {
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number' && isFinite(v)) {
      if (v > 20000 && v < 80000) return Math.round((v - 25569) * 86400000);   // Excel 序列号纪元换算
      return v > 1e12 ? v : NaN;
    }
    const s = String(v == null ? '' : v).trim();
    if (!s) return NaN;
    const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(s);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    const t = Date.parse(s.replace(/-/g, '/'));
    return isFinite(t) ? t : NaN;
  }
  function fmtTime(ms) {
    const d = new Date(ms), p = function (x) { return String(x).padStart(2, '0'); };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  const num = function (v) {
    if (v == null) return null;
    if (typeof v === 'string' && /^\s*$/.test(v)) return null;
    const x = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d.\-eE+]/g, ''));
    return isFinite(x) ? x : null;
  };

  /** 行数据 → 规范化序列（序化、去重、补列、推步长、聚合日尺度） */
  function normalize(rows, meta) {
    meta = meta || {};
    const recs = [];
    (rows || []).forEach(function (r) {
      const t = parseTime(r.t != null ? r.t : r.time);
      if (!isFinite(t)) return;
      recs.push({ t: t, do: num(r.do), temp: num(r.temp), ec: num(r.ec), turb: num(r.turb), ph: num(r.ph) });
    });
    if (!recs.length) throw new Error('没有解析出任何有效时间行，请检查第一列是否为时间');
    recs.sort(function (a, b) { return a.t - b.t; });
    const uni = [];
    for (let i = 0; i < recs.length; i++) {
      if (uni.length && recs[i].t === uni[uni.length - 1].t) uni[uni.length - 1] = recs[i];
      else uni.push(recs[i]);
    }
    const cap = 20000;
    const cut = uni.length > cap ? uni.slice(uni.length - cap) : uni;
    const skipped = uni.length - cut.length;

    // 门限：16 行——此即「回看窗 6 步 + 验证 4 + 测试 4」各占一段的最小可行样本量；
    // 16~47 行落入「小样本降级」分支（收窄回看窗、压缩预测步长），并对外显式标注可信度，
    // 只要时标可分辨至分钟，即不因「行数不足」拒斥导入主体。
    if (cut.length < 16) {
      let hint = '至少要 16 行（10 分钟粒度约 2.5 小时）才能切出训练/验证/测试三集';
      if (recs.length >= 16 && cut.length < 16) hint = '原表 ' + recs.length + ' 行时间被去重压成了 ' + cut.length + ' 个时刻，通常是时间列只有日期、没有时分秒，请确认时间格式或把日期与时间分两列一起导入';
      throw new Error('有效样本仅 ' + cut.length + ' 条，' + hint);
    }

    // 采样步长：相邻时差的中位数（以分钟计）
    const diffs = [];
    for (let i = 1; i < cut.length; i++) { const d = (cut[i].t - cut[i - 1].t) / 60000; if (d > 0 && d < 1440) diffs.push(d); }
    diffs.sort(function (a, b) { return a - b; });
    const stepMin = diffs.length ? Math.max(1, Math.min(720, Math.round(diffs[diffs.length >> 1]))) : 10;

    const times = cut.map(function (r) { return fmtTime(r.t); });
    const keys = ['do', 'temp', 'ec', 'turb', 'ph'];
    const series = {}, filled = [], valid = {};
    keys.forEach(function (k) {
      const col = cut.map(function (r) { return r[k]; });
      const nValid = col.filter(function (v) { return v != null; }).length;
      valid[k] = nValid;
      if (!nValid) {
        // 该通道缺载：以占位常量代入并在报告中显式标注（DO 通道不允许为空）
        const fb = { temp: 16, ec: 800, turb: 5, ph: 7.4 }[k];
        series[k] = cut.map(function () { return fb; });
        filled.push(k);
      } else series[k] = col;
    });
    if (!valid.do) throw new Error('第二列（溶解氧）全部为空，无法建模');

    // 日尺度聚合：日均取真实导入值；密度 / 投喂未随数据传入，沿用台账默认值（对外标注）
    const byDate = {};
    times.forEach(function (t, i) {
      const d = t.slice(0, 10);
      (byDate[d] = byDate[d] || []).push(i);
    });
    const dates = Object.keys(byDate).sort();
    const demoMap = {};
    demoDaily.forEach(function (r) { demoMap[r.date] = r; });
    const dailyRows = dates.map(function (d) {
      const idx = byDate[d];
      const dos = idx.map(function (i) { return series.do[i]; }).filter(function (v) { return v != null; });
      const tps = idx.map(function (i) { return series.temp[i]; }).filter(function (v) { return v != null; });
      const dmean = dos.length ? dos.reduce(function (a, b) { return a + b; }, 0) / dos.length : null;
      const dmin = dos.length ? Math.min.apply(null, dos) : null;
      const dmax = dos.length ? Math.max.apply(null, dos) : null;
      const dm = demoMap[d];
      return {
        date: d,
        temp: tps.length ? +(tps.reduce(function (a, b) { return a + b; }, 0) / tps.length).toFixed(1) : 16,
        density: dm ? dm.density : 95,
        feed: dm ? dm.feed : 22,
        weather: dm ? dm.weather : '阴',
        do: dmean == null ? 0 : +dmean.toFixed(2),
        doMin: dmin == null ? 0 : +dmin.toFixed(2),
        amp: dmin == null ? 0 : +((dmax - dmin) / 2).toFixed(2),
        imported: true
      };
    });

    // 阈值基准线建议：渔业标准线（4.6 / 3.0）仅适用于常规淡水塘口。
    // 若导入数据整体远离该区间（如冬季高溶氧水体常年高于 10 mg/L），则按本塘口自身波动分位标定，
    // 否则预警线永不触发，亦无从习得该塘口的异常基线。
    const dos = series.do.filter(function (v) { return v != null; }).sort(function (a, b) { return a - b; });
    const q = function (p) { return dos[Math.min(dos.length - 1, Math.max(0, Math.round(p * (dos.length - 1))))]; };
    const p10 = q(0.10), p02 = q(0.02), med = q(0.5);
    let sw, ss, mode;
    if (p10 >= 6) {
      mode = 'relative';
      sw = +p10.toFixed(1);
      ss = +Math.min(p02, p10 - 1).toFixed(1);
    } else {
      mode = 'standard';
      sw = +Math.min(4.6, p10).toFixed(2);
      ss = +Math.min(3.0, p02).toFixed(2);
    }
    if (ss >= sw - 0.3) ss = +(sw - 0.6).toFixed(2);
    if (ss < 0.4) ss = 0.4;
    const suggest = { warn: sw, stress: ss, mode: mode, p02: +p02.toFixed(2), p10: +p10.toFixed(2), med: +med.toFixed(2) };

    const metaOut = Object.assign({
      mode: 'import',
      label: '导入数据：' + (meta.name || '未命名文件') + ' · ' + cut.length + ' 行 · ' + times[0] + ' ~ ' + times[times.length - 1] + ' · ' + stepMin + ' 分钟粒度',
      name: meta.name || '', rows: cut.length, skipped: skipped, stepMin: stepMin,
      from: times[0], to: times[times.length - 1], days: dates.length,
      valid: valid, filled: filled, suggest: suggest,
      importedAt: new Date().toLocaleString('zh-CN'),
      smallSample: cut.length < 48,
      sampleNote: cut.length < 48 ? ('样本偏少（' + cut.length + ' 行）：已自动缩短回看窗并降级评估，结论用于看趋势，建议补充 ≥3 天 10 分钟粒度数据后再对外引用') : ''
    }, meta.extra || {});

    return { times: times, series: series, stepMin: stepMin, daily: dailyRows, meta: metaOut };
  }

  /** 导入并立刻重跑体检 + 三分集（训练由指令入口或自动触发） */
  function importRows(rows, meta, opt) {
    opt = opt || {};
    const norm = normalize(rows, meta);
    try { localStorage.setItem(LSKEY, JSON.stringify({ meta: norm.meta, rows: rows.map(function (r) { return [r.t, r.do, r.temp, r.ec, r.turb, r.ph]; }) })); } catch (e) {}
    ingest(norm.series, norm.times, { stepMin: norm.stepMin, daily: norm.daily, meta: norm.meta });
    if (opt.applySuggest) { S.warn = norm.meta.suggest.warn; S.stress = norm.meta.suggest.stress; }
    return norm.meta;
  }

  /** 回到内置演示数据 */
  function resetData() {
    try { localStorage.removeItem(LSKEY); } catch (e) {}
    DATA.daily = demoDaily; DATA.hf = demoHF; DATA.faults = demoFaults; DATA.raw = demoHF.series;
    DATA.source = { mode: 'demo', label: '内置演示数据（2026-07-01 ~ 11-28 · 10 分钟粒度 · 含注入故障）', rows: demoHF.times.length };
    ingest(demoHF.series, demoHF.times, { stepMin: demoHF.stepMin, daily: demoDaily, replace: false });
    S.warn = 4.6; S.stress = 3.0;
    return DATA.source;
  }

  /** 重新体检（手工改数据 / 外部调用） */
  function ingest(rawSeries, times, opt) {
    opt = opt || {};
    const stepMin = opt.stepMin || 10;
    if (opt.replace !== false) {
      DATA.raw = rawSeries;
      DATA.hf = { times: times || [], series: rawSeries, stepMin: stepMin, perDay: Math.max(1, Math.round(1440 / stepMin)) };
      DATA.faults = opt.faults || [];
      if (opt.daily && opt.daily.length) DATA.daily = opt.daily;
      DATA.source = Object.assign({ mode: 'import' }, opt.meta || {});
    }
    qc = P.inspect(rawSeries, { stepMin: stepMin });
    const todMin = times && times.length ? P.todMinutes(times) : null;
    // 回看窗与预测步长随样本量自适应：小样本取短窗，确保三集切分均成立
    const nRaw = (qc.cleaned && qc.cleaned.do ? qc.cleaned.do.length : (times || []).length);
    const L = Math.max(6, Math.min(24, Math.round(nRaw * 0.20)));
    S.H = Math.max(2, Math.min(6, Math.floor(nRaw / 40) || 2));
    ctx = P.prepare(qc.cleaned, { todMin: todMin, stepMin: stepMin, L: L });
    // 极短序列（16~19 行）下验证 / 测试各占 4 点会使训练段压缩至回看窗之下，故按实际训练段二次收窗
    if (!(ctx.nTrain > ctx.L) && ctx.nTrain >= 5) {
      const L2 = Math.max(3, Math.min(ctx.L, Math.floor(ctx.nTrain * 0.7)));
      if (L2 < ctx.L) { ctx = P.prepare(qc.cleaned, { todMin: todMin, stepMin: stepMin, L: L2 }); }
    }
    // 预测段步长不得越出验证 / 测试段可容纳的滚动回测长度，否则评估将得到空窗口
    const capH = Math.max(2, Math.min(6, Math.floor(Math.min(ctx.nVal, ctx.nTest) / 3)));
    S.H = Math.max(2, Math.min(S.H, capH));
    if (!(ctx.nTrain > ctx.L)) throw new Error('样本量 ' + nRaw + ' 行不足以构成一个回看窗（L=' + ctx.L + '），请至少提供 16 行连续数据');
    corr = P.corrMatrix(ctx);
    S.ready = false; S.res = null; S.best = null; S.band = null; S.decision = null; S.scenario = null; S.link = null;
    S.dailyDensity = DATA.daily.length ? DATA.daily[DATA.daily.length - 1].density : 95;
    return ctx;
  }

  /* ---------------- 8. 对外接口 ---------------- */
  window.DOCEAN = {
    get daily() { return DATA.daily; },
    get hf() { return DATA.hf; },
    get raw() { return DATA.raw; },
    get faults() { return DATA.faults; },
    get source() { return DATA.source; },
    stepMin: stepMinNow,
    /* 供秦思智能体 / 其他域回读的只读快照（与导入数据保持同步） */
    get current() {
      const d = DATA.daily[DATA.daily.length - 1] || {};
      const v = ctx.values[ctx.n - 1];
      return { date: d.date, do: v, temp: d.temp, density: d.density, feed: d.feed, weather: d.weather, level: levelOf(v, S.warn, S.stress) };
    },
    get series() { return DATA.daily; },
    get lowCount() { return DATA.daily.filter(function (r) { return r.doMin != null && r.doMin < S.warn; }).length; },
    get future() {
      if (!S.band || !S.band.med) return [];
      const med = Array.from(S.band.med), base = DATA.hf.times[DATA.hf.times.length - 1] || '';
      return med.map(function (v, i) {
        return { date: base + ' +' + ((i + 1) * stepMinNow()) + 'min', do: v, level: levelOf(v, S.warn, S.stress) };
      });
    },
    get qc() { return qc; }, get ctx() { return ctx; }, get corr() { return corr; },
    /* 训练产物只读快照：销售域 / 智能体 / 评估域均由此回读，规避各自拼装 */
    get best() { return S.best; },
    get band() { return S.band; },
    get exp() { return S.exp; },
    get res() { return S.res; },
    get ready() { return !!S.ready; },
    ALL_KEYS: ALL_KEYS, DEFAULT_KEYS: DEFAULT_KEYS, SPECS: D.SPECS, BUDGET: P.BUDGET,
    LEVELS: LEVELS, levelOf: levelOf,
    state: S,
    run: run, ingest: ingest, importRows: importRows, resetData: resetData,
    pickReason: pickReason,
    decision: function () { return S.decision; },
    scenario: function () { return S.scenario; },
    link: function () { return S.link; },
    rebuild: function () {
      S.decision = buildDecision(S); S.scenario = buildScenario(S); S.link = buildLink(S);
      return { decision: S.decision, scenario: S.scenario, link: S.link };
    },
    snapshot: function () {
      const s = S, r = s.res;
      return {
        ready: s.ready,
        best: r ? { key: r.best.key, name: r.best.name, valRmse: r.best.sets.val.rmse, testRmse: r.best.sets.test.rmse, r2: r.best.sets.test.r2, usable: r.best.sets.test.usable, f1: r.best.alarm.test.f1, lead: r.best.alarm.test.leadMin } : null,
        split: { train: ctx.nTrain, val: ctx.nVal, test: ctx.nTest, n: ctx.n },
        current: ctx.values[ctx.n - 1],
        decision: s.decision,
        scenario: s.scenario,
        link: s.link,
        threshold: { warn: s.warn, stress: s.stress },
        horizon: s.H,
        source: DATA.source
      };
    }
  };

  // 会话级导入留痕：重载后自动回放真实数据，免于每次重开会话重复导入
  (function restoreSaved() {
    try {
      const raw = localStorage.getItem(LSKEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || !saved.rows || saved.rows.length < 24) return;
      const rows = saved.rows.map(function (a) { return { t: a[0], do: a[1], temp: a[2], ec: a[3], turb: a[4], ph: a[5] }; });
      importRows(rows, saved.meta || { name: '上次导入' });
    } catch (e) { console.warn('恢复导入数据失败', e); }
  })();

  // 投影函数由深海生境呈现模块注册
  window.renderDocean = function () {
    const box = document.getElementById('page-docean');
    if (!box) return;
    if (typeof window.renderDoceanPage === 'function') window.renderDoceanPage(box);
  };

  // 首批进入不再自动训练：只有用户主动选了数据来源（opted）才允许补跑
  window.DOCEAN.autoRun = function () {
    if (!S.opted) return false;
    if (S.ready || S.running) return;
    run({});
  };

  /* 闸门对外接口 */
  window.DOCEAN.gate = { choice: readChoice, save: saveChoice };
  window.DOCEAN.optIn = function (c) {
    S.opted = true;
    if (c) { S.choice = c; saveChoice(c); }
  };
})();

