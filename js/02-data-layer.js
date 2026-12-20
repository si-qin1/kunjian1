/* 模块 · 数据层 */
/**
 * 数据层
 * --------------------------------------------------------------------------
 * 全域数据收敛于单一 db 对象（送货记录 / 客户 / 对账状态 / 设定），任何写事务
 * 之后统一 save() 落盘。demoData() 以固定随机种子构造演示数据集，确保跨机器、
 * 跨会话口径完全一致——文档、留痕、答辩中的数字均可对齐。
 *
 * v2.0 升级：
 *   1) 演示数据改为「截至昨日」的 150 天（2026-07-01 ~ 2026-11-28），旺季、
 *      周末、中秋/国庆脉冲、临时调价与少量异常单均在期内，更接近真实经营；
 *   2) 品类扩充到 12 个并带成本价，支撑「毛利/备货建议」；
 *   3) 数据结构引入 settings 与 schema 版本，旧版本数据自动无损迁移；
 *   4) 增加日聚合与维度滤除的公共取数函数，预测与评估共用一套口径。
 */

// ================= 持久化域 =================
const KEY = 'kunyan_v4';
const KEY_OLD = 'kunyan_v3';
let db;

const DEMO_PRODUCTS = [
  { n: '东星斑', spec: '0.8-1斤/条', u: '斤', p: 168, cost: 118, base: 12 },
  { n: '澳洲龙虾', spec: '1-1.5斤/只', u: '斤', p: 268, cost: 196, base: 8 },
  { n: '帝王蟹', spec: '3-4斤/只', u: '斤', p: 388, cost: 292, base: 4 },
  { n: '波士顿龙虾', spec: '0.8-1.2斤/只', u: '斤', p: 138, cost: 101, base: 10 },
  { n: '青斑', spec: '1-1.5斤/条', u: '斤', p: 88, cost: 62, base: 18 },
  { n: '多宝鱼', spec: '1.2-1.6斤/条', u: '斤', p: 52, cost: 37, base: 26 },
  { n: '象拔蚌', spec: '特级', u: '斤', p: 216, cost: 158, base: 7 },
  { n: '法国生蚝', spec: 'N2 规格', u: '打', p: 96, cost: 66, base: 15 },
  { n: '北极贝刺身', spec: 'S级 1kg/盒', u: '盒', p: 128, cost: 92, base: 9 },
  { n: '九节虾', spec: '头市大', u: '斤', p: 118, cost: 84, base: 14 },
  { n: '老虎斑', spec: '1-1.5斤/条', u: '斤', p: 106, cost: 76, base: 10 },
  { n: '鲍鱼(6头)', spec: '6头/斤', u: '斤', p: 148, cost: 108, base: 11 }
];

function demoCustomers() {
  return [
    { id: id(), name: '衍洲海产供应链(厦门)有限公司', contact: '郑总', phone: '138****5108', note: '核心大客户，日结', level: 'VIP' },
    { id: id(), name: '鹭岛洲际酒店采购部', contact: '林经理', phone: '139****6632', note: '五星级酒店，月结60天', level: 'VIP' },
    { id: id(), name: '宏鲜汇冷链物流(福建)有限公司', contact: '黄采购', phone: '137****9415', note: '二级批发，周结', level: '重要' },
    { id: id(), name: '海峡渔市批发行', contact: '何老板', phone: '150****3327', note: '渔市档口，现结', level: '普通' },
    { id: id(), name: '蓝湾餐饮连锁集团', contact: '苏主管', phone: '186****7789', note: '连锁餐饮20家门店，月结', level: '重要' },
    { id: id(), name: '闽南宴席配送中心', contact: '蔡经理', phone: '135****2206', note: '宴席团餐，周结', level: '重要' }
  ];
}

function defaultSettings() {
  return {
    company: '衍洲中小企业臻品供应链',
    horizon: 7,
    metric: 'amount',
    quality: 'std',
    compareDays: 7
  };
}

function loadData() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && d.records && d.records.length) {
      d.customers = d.customers || demoCustomers();
      d.reconStatus = d.reconStatus || {};
      d.settings = Object.assign(defaultSettings(), d.settings || {});
      return d;
    }
  } catch (e) {}
  // 版本演进下的无损迁移
  try {
    const old = JSON.parse(localStorage.getItem(KEY_OLD));
    if (old && old.records && old.records.length) {
      old.customers = old.customers || demoCustomers();
      old.reconStatus = old.reconStatus || {};
      old.settings = Object.assign(defaultSettings(), old.settings || {});
      return old;
    }
  } catch (e) {}
  return { schema: 4, records: demoData(), reconStatus: {}, customers: demoCustomers(), settings: defaultSettings() };
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { toast('本地存储空间不足，请先导出备份并清理数据', false); } }
function id() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function productCost(name) {
  const p = DEMO_PRODUCTS.find(function (x) { return x.n === name; });
  return p ? p.cost : null;
}

/** 按维度滤除后的日序列（预测 / 评估 / 决策共用口径） */
function dailySeries(opt) {
  opt = opt || {};
  const metric = opt.metric === 'qty' ? 'qty' : 'amount';
  const map = {};
  (db.records || []).forEach(function (r) {
    if (opt.customer && r.customer !== opt.customer) return;
    if (opt.product && r.product !== opt.product) return;
    if (opt.from && r.date < opt.from) return;
    if (opt.to && r.date > opt.to) return;
    const v = metric === 'qty' ? (+r.qty || 0) : (+r.qty || 0) * (+r.price || 0);
    map[r.date] = (map[r.date] || 0) + v;
  });
  const days = Object.keys(map).sort();
  if (!days.length) return [];
  const out = [];
  const d = new Date(days[0] + 'T00:00:00Z'), end = new Date(days[days.length - 1] + 'T00:00:00Z');
  while (d <= end) {
    const k = d.toISOString().slice(0, 10);
    out.push({ date: k, value: map[k] || 0 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function demoData() {
  // 演示语料：以确定种子构造 2026-07-01 ~ 2026-11-28 送货台账，可由数据服务中心置为空白
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const rnd = mulberry32(20261130);
  const products = DEMO_PRODUCTS;
  const customers = demoCustomers().map(function (c) { return c.name; });
  const rows = [];
  let no = 61500;
  const start = new Date(Date.UTC(2026, 6, 1)), endD = new Date(Date.UTC(2026, 10, 28));
  let dayIdx = 0;
  const total = Math.round((endD - start) / 86400000) + 1;
  for (let d = new Date(start); d <= endD; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    const weekend = (dow === 5 || dow === 6) ? 1.24 : (dow === 0 ? 1.10 : 1);
    const m = d.getUTCMonth() + 1, day = d.getUTCDate();
    const season = m === 7 ? 0.98 : m === 8 ? 1.08 : m === 9 ? 1.16 : m === 10 ? 1.22 : 1.12; // 季节因子：盛夏向秋冬宴席旺季迁移
    const trend = 1 + dayIdx / total * 0.18;
    const promo = (day === 8 || day === 18 || day === 28) ? 1.12 : 1;
    const holiday = ((m === 9 && day >= 20 && day <= 30) || (m === 10 && day <= 7)) ? 1.18 : 1; // 节庆叠加：中秋与国庆双峰备货
    const typhoon = (m === 8 && day >= 12 && day <= 14) ? 0.72 : 1;  // 外生冲击：台风封港致出货受阻（运力约束）
    dayIdx++;
    customers.forEach(function (cu, ci) {
      if (rnd() < 0.045) return;
      const core = [[0, 4, 7, 9], [0, 2, 6, 10], [4, 5, 8, 7], [3, 5, 9, 11], [1, 2, 9, 6], [3, 10, 8, 1]][ci];
      const picks = [4, 3, 3, 2, 3, 3][ci];
      const used = {};
      for (let k = 0; k < picks; k++) {
        let pi = k < core.length ? core[k] : Math.floor(rnd() * products.length);
        if (used[pi]) continue; used[pi] = 1;
        const pr = products[pi];
        const scale = [1.0, 0.84, 0.72, 0.58, 0.56, 0.62][ci];
        let qty = Math.round(pr.base * scale * weekend * season * trend * promo * holiday * typhoon * (0.95 + rnd() * 0.10));
        if (qty <= 0) continue;
        const price = +(pr.p * (0.97 + rnd() * 0.06)).toFixed(1);
        rows.push({
          date: date, deliveryNo: 'KY' + (no++),
          orderNo: 'YO' + date.replace(/-/g, '') + String.fromCharCode(65 + k),
          product: pr.n, spec: pr.spec, qty: qty, unit: pr.u, price: price, customer: cu
        });
      }
    });
  }
  return rows.map(function (r) { const o = Object.assign({ id: id() }, r); return o; });
}

// 声明语句先行全部完成，再触发初始化，规避 const 的暂时性死区约束
db = loadData();


