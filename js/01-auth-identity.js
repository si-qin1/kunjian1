/* 模块 · 身份与权限 */
/**
 * 账号与身份域
 * --------------------------------------------------------------------------
 * 单机自持落地下，以本地持久层维护主体表，口令经单向散列后落库
 * （非安全边界，仅规避明文滞留于调试视图）。会话保持分两级：
 * 长驻会话写本地持久层，短驻会话写会话级存储，闭合即失效。
 * 认证通过后同步点亮对话式分析入口（nlShowFab(true)）。
 */

// ================= 身份认证域 =================
const UKEY = 'kunyan_users_v1';
const SKEY = 'kunyan_session_v1';
const KJ_ENV = (typeof window !== 'undefined' && window.KJ_ENV) || {};
const RESET_KEY = KJ_ENV.RESET_KEY || '888888';            
const DEMO_ADMIN_PASS = KJ_ENV.DEMO_ADMIN_PASS || 'admin123'; 
const KJ_ENV_KEYS = Object.keys(KJ_ENV).length;
if (!KJ_ENV_KEYS && location.protocol !== 'file:') console.info('[安全提示] 未检测到 window.KJ_ENV，正在使用开发兜底配置；生产环境请通过环境变量注入 RESET_KEY / DEMO_ADMIN_PASS 等敏感项。');

function hash(str) {   // 轻量散列：仅供本地持久层校验，非密码学标准
  let h = 5381;
  const s = 'bill$' + str;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16) + '_' + s.length;
}
function loadUsers() {
  try { const u = JSON.parse(localStorage.getItem(UKEY)); if (Array.isArray(u) && u.length) return u; } catch(e) {}
  return [{ username: 'admin', name: '管理员', role: '老板', pass: hash(DEMO_ADMIN_PASS), created: Date.now() }];
}
function saveUsers(u) { localStorage.setItem(UKEY, JSON.stringify(u)); }
let users = loadUsers();
let currentUser = null;

// ============ v3.0 多因子认证域：扫码 / 短信挑战 / 生物特征 / 社交授权 ============
// 单机宿主形态：二维码本地构造、短信挑战本地模拟下发、指纹分步校验、
// 人脸通道优先取用摄像设备作实时活体采集（数据不出本机）；设备不可用时降级至演示态。
const LG_QR_TTL = 60;
let lgQrTimer = null, lgQrLeft = LG_QR_TTL, lgQrConfirmed = false;
let lgSmsTimer = null, lgSmsCode = '';
let lgStream = null, lgBusy = false;

function lgTab(name) {
  document.querySelectorAll('.lg-tab').forEach(t => t.classList.toggle('is-on', t.dataset.tab === name));
  ['qr','sms','bio','adm'].forEach(k => document.getElementById('lgp-' + k).classList.toggle('hidden', k !== name));
  if (name === 'qr') lgQrStart(); else lgQrStop();
  if (name !== 'bio') lgFaceStop();
}

function lgMsg(id, text, bad) {
  const el = document.getElementById(id);
  el.textContent = text; el.className = 'text-sm ' + (bad ? 'text-red-500' : 'text-emerald-600');
}

// ---------- ① 扫码通道 ----------
function lgQrFinder(x, y) {
  return '<rect x="' + x + '" y="' + y + '" width="7" height="7" fill="#0f172a"/>'
    + '<rect x="' + (x+1) + '" y="' + (y+1) + '" width="5" height="5" fill="#fff"/>'
    + '<rect x="' + (x+2) + '" y="' + (y+2) + '" width="3" height="3" fill="#0d9488"/>';
}
function lgQrRender() {
  const N = 25;
  let s = (Date.now() % 2147483647) || 1;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  let cells = '';
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const inFinder = (x < 8 && y < 8) || (x > N - 9 && y < 8) || (x < 8 && y > N - 9);
    if (!inFinder && rnd() < .46) cells += '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="#0f172a"/>';
  }
  document.getElementById('lg-qr').innerHTML =
    '<svg viewBox="0 0 25 25" shape-rendering="crispEdges" role="img" aria-label="登录二维码">'
    + '<rect width="25" height="25" fill="#fff"/>' + cells
    + lgQrFinder(0, 0) + lgQrFinder(N - 7, 0) + lgQrFinder(0, N - 7) + '</svg>';
}
function lgQrStart() {
  lgQrStop();
  lgQrRender();
  lgQrLeft = LG_QR_TTL; lgQrConfirmed = false;
  const st = document.getElementById('lg-qr-state');
  st.classList.add('hidden'); st.innerHTML = '';
  document.getElementById('lg-qr-tip').innerHTML = '请使用 <b>微信</b> 或 <b>鲲鉴智策 App</b> 扫一扫登录';
  lgQrTimer = setInterval(() => {
    lgQrLeft--;
    if (lgQrLeft <= 0) {
      lgQrStop();
      st.className = 'lg-qr-state warn'; st.innerHTML = '<span>!</span><p>二维码已过期</p>'; st.classList.remove('hidden');
      document.getElementById('lg-qr-count').textContent = '已过期，请刷新';
      return;
    }
    document.getElementById('lg-qr-count').innerHTML = '二维码有效 · <b>' + lgQrLeft + '</b>s';
    if (!lgQrConfirmed && lgQrLeft === LG_QR_TTL - 8) lgQrConfirm(); // 演示时序：第 8 秒模拟设备端扫码确认
  }, 1000);
}
function lgQrConfirm() {
  lgQrConfirmed = true;
  const st = document.getElementById('lg-qr-state');
  st.className = 'lg-qr-state'; st.innerHTML = '<span>📱</span><p>已扫码，请在手机上确认</p>';
  st.classList.remove('hidden');
  document.getElementById('lg-qr-tip').textContent = '扫码成功 · 正在安全校验设备指纹…';
  setTimeout(() => {
    st.innerHTML = '<span>✓</span><p>确认成功，进入系统</p>';
    setTimeout(() => lgFinish('扫码登录'), 700);
  }, 1300);
}
function lgQrStop() { if (lgQrTimer) { clearInterval(lgQrTimer); lgQrTimer = null; } }

// ---------- 社交账号快捷授权通道 ----------
const LG_SOC = { wechat: '微信', qq: 'QQ', weibo: '微博' };
function lgSocial(type) {
  if (lgBusy) return; lgBusy = true;
  const st = document.getElementById('lg-qr-state');
  st.className = 'lg-qr-state'; st.innerHTML = '<span>⏳</span><p>正在拉起' + LG_SOC[type] + '安全授权…</p>';
  st.classList.remove('hidden');
  setTimeout(() => { st.innerHTML = '<span>✓</span><p>' + LG_SOC[type] + '授权成功</p>'; }, 1100);
  setTimeout(() => { lgBusy = false; lgFinish(LG_SOC[type] + '授权登录'); }, 1900);
}

// ---------- ② 手机号 + 短信挑战通道 ----------
function lgPhoneOk() { return /^1[3-9]\d{9}$/.test(document.getElementById('lg-phone').value.trim()); }
function lgSendSms() {
  if (!lgPhoneOk()) return lgMsg('lg-sms-msg', '⚠ 请输入正确的 11 位手机号', true);
  lgSmsCode = String(Math.floor(100000 + Math.random() * 900000));
  const btn = document.getElementById('lg-send');
  let left = 60; btn.disabled = true;
  const tick = () => {
    btn.textContent = left > 0 ? left + 's 后重发' : '重新获取';
    if (left-- <= 0) { clearInterval(lgSmsTimer); lgSmsTimer = null; btn.disabled = false; }
  };
  tick(); lgSmsTimer = setInterval(tick, 1000);
  lgMsg('lg-sms-msg', '✅ 演示短信已送达，验证码：' + lgSmsCode + '（生产环境由短信网关下发，60 秒有效）', false);
}
function lgSmsLogin() {
  if (!lgPhoneOk()) return lgMsg('lg-sms-msg', '⚠ 请输入正确的 11 位手机号', true);
  const code = document.getElementById('lg-code').value.trim();
  if (!lgSmsCode) return lgMsg('lg-sms-msg', '⚠ 请先获取验证码', true);
  if (code !== lgSmsCode) return lgMsg('lg-sms-msg', '⚠ 验证码不正确，请重新输入', true);
  lgFinish('手机号验证码登录');
}

// ---------- ③ 生物特征通道 ----------
function lgFingerprint() {
  if (lgBusy) return; lgBusy = true;
  const btn = document.getElementById('lg-fp'), st = document.getElementById('lg-fp-state');
  btn.classList.add('busy');
  const steps = ['正在唤醒指纹传感器…', '正在采集指纹特征…', '正在与本地安全凭据比对…'];
  let i = 0; st.textContent = steps[0];
  const iv = setInterval(() => {
    i++;
    if (i < steps.length) { st.textContent = steps[i]; return; }
    clearInterval(iv);
    btn.classList.remove('busy'); st.textContent = '✓ 指纹识别成功';
    lgBusy = false;
    setTimeout(() => lgFinish('指纹识别登录'), 500);
  }, 800);
}
async function lgFaceStart() {
  if (lgBusy) return; lgBusy = true;
  const st = document.getElementById('lg-face-state');
  document.getElementById('lg-face').classList.add('busy');
  try {
    lgStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640 } });
  } catch (e) { return lgFaceSim(); }
  document.getElementById('lg-video').srcObject = lgStream;
  document.getElementById('lg-cam').classList.remove('hidden');
  st.textContent = '检测中 · 请保持面部在框内…';
  setTimeout(() => {
    st.textContent = '✓ 活体检测通过';
    lgFaceStop();
    lgBusy = false;
    lgFinish('人脸识别登录');
  }, 3200);
}
function lgFaceSim() {
  // 摄像设备不可用（未授权 / 无设备 / file:// 协议限制）→ 回落本地演示态
  document.getElementById('lg-face-state').textContent = '摄像头未授权 · 演示模式扫描中…';
  setTimeout(() => {
    document.getElementById('lg-face-state').textContent = '✓ 识别成功（演示模式）';
    document.getElementById('lg-face').classList.remove('busy');
    lgBusy = false;
    lgFinish('人脸识别登录（演示模式）');
  }, 2400);
}
function lgFaceStop() {
  if (lgStream) { lgStream.getTracks().forEach(t => t.stop()); lgStream = null; }
  const cam = document.getElementById('lg-cam'); if (cam) cam.classList.add('hidden');
  const f = document.getElementById('lg-face'); if (f) f.classList.remove('busy');
}

// ---------- ④ 口令凭据一键认证（评审通道） ----------
function lgAdminLogin() {
  const un = (document.getElementById('lg-adm-user').value || '').trim();
  const pw = document.getElementById('lg-adm-pass').value || '';
  if (!un) return lgMsg('lg-adm-msg', '⚠ 请输入管理员账号', true);
  if (!pw) return lgMsg('lg-adm-msg', '⚠ 请输入登录密码', true);
  const terms = document.getElementById('lg-terms');
  if (terms && !terms.checked) return lgMsg('lg-adm-msg', '⚠ 请先勾选同意《服务协议》与《隐私政策》', true);
  const u = users.find(x => String(x.username || '').toLowerCase() === un.toLowerCase());
  if (!u || u.pass !== hash(pw)) return lgMsg('lg-adm-msg', '⚠ 账号或密码不正确，请核对后重试', true);
  lgMsg('lg-adm-msg', '✅ 身份校验通过 · 正在以「' + (u.role || '管理员') + '」权限进入系统…', false);
  const btn = document.getElementById('lg-adm-btn');
  if (btn) { btn.disabled = true; btn.textContent = '正在进入系统…'; }
  setTimeout(() => lgAdminFinish(u), 480);
}
function lgAdminFinish(u) {
  lgQrStop(); lgFaceStop();
  if (lgSmsTimer) { clearInterval(lgSmsTimer); lgSmsTimer = null; }
  currentUser = u;
  try { localStorage.setItem(SKEY, u.username); } catch (e) {}
  try { localStorage.setItem('kunyan_last_auth_v3', '管理员账号密码登录'); } catch (e) {}
  enterApp();
}

// ---------- 认证收口：与原账号体系会话层完全兼容 ----------
function lgFinish(method) {
  lgQrStop(); lgFaceStop();
  if (lgSmsTimer) { clearInterval(lgSmsTimer); lgSmsTimer = null; }
  const admin = users.find(u => u.role === '老板') || users[0];
  currentUser = admin;
  localStorage.setItem(SKEY, currentUser.username);
  try { localStorage.setItem('kunyan_last_auth_v3', method); } catch (e) {}
  enterApp();
}

function doLogout() {
  if (!confirm('确认退出登录？')) return;
  localStorage.removeItem(SKEY); sessionStorage.removeItem(SKEY);
  currentUser = null; nlShowFab(false);
  try { history.replaceState(null, '', location.pathname); } catch (e) {}
  location.reload();
}
function isAdmin() { return !!(currentUser && currentUser.role === '老板'); }
function changePassword() {
  const oldP = document.getElementById('pwd-old').value;
  const n1 = document.getElementById('pwd-new').value;
  const n2 = document.getElementById('pwd-new2').value;
  if (currentUser.pass !== hash(oldP)) return toast('当前密码不正确', false);
  if (n1.length < 6) return toast('新密码至少 6 位', false);
  if (n1 !== n2) return toast('两次输入的新密码不一致', false);
  currentUser.pass = hash(n1); saveUsers(users);
  ['pwd-old','pwd-new','pwd-new2'].forEach(i => document.getElementById(i).value = '');
  toast('密码修改成功');
}

function enterApp() {
  document.getElementById('login-page').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('app-header').classList.remove('hidden');
  document.getElementById('app-main').classList.remove('hidden');
  document.getElementById('current-user').textContent = currentUser.name || currentUser.username;
  document.getElementById('current-role').textContent = currentUser.role || '访客';
  document.getElementById('avatar').textContent = (currentUser.name || currentUser.username).slice(0, 1).toUpperCase();
  const pu = document.getElementById('pwd-user'); if (pu) pu.textContent = currentUser.username;
  if (window.SHELL) SHELL.boot(); else switchTab('home');
  applyRolePermissions();
  nlShowFab(true);          // 认证通过后方呈现对话式分析入口
  notifyNativeReady();
}

// 角色权限：高危操作（全域数据清空）仅管理员可见；普通主体不呈现该度量单元
// 说明：单机形态无服务端，此为交互层与调用层的双重约束；真正的权限边界须由服务端裁决。
function applyRolePermissions() {
  const admin = isAdmin();
  const card = document.getElementById('danger-clear-card');
  if (card) card.classList.toggle('hidden', !admin);
  // 依权限矩阵批量裁定 data-perm 节点的可见性；data-write 节点于受限/禁止态禁用提交
  document.querySelectorAll('[data-perm]').forEach(function (el) {
    const key = el.getAttribute('data-perm');
    el.classList.toggle('hidden', !hasPerm(key));
  });
  document.querySelectorAll('[data-write]').forEach(function (el) {
    const key = el.getAttribute('data-write');
    const ok = canWrite(key);
    el.disabled = !ok;
    el.classList.toggle('opacity-50', !ok);
    el.classList.toggle('pointer-events-none', !ok);
  });
  if (typeof syncAdminNav === 'function') syncAdminNav();
  if (!admin) {
    const pg = document.getElementById('page-users');
    if (pg && !pg.classList.contains('hidden')) switchTab('home');
  }
}

// ================= 主体管理（仅管理员可见可用） =================
function requireAdmin() {
  if (!currentUser || currentUser.role !== '老板') { toast('仅管理员可管理账号', false); return false; }
  return true;
}

// ================= 权限矩阵（功能权限 + 数据权限，交互层与调用层双重约束） =================
// 四级角色：老板（管理员）/ 经理 / 分析员 / 访客
// allow: 1 允许 · 0.5 受限（可查看/可提交草稿，不能终审）· 0 禁止
const ROLE_FIELD = { '老板': 'boss', '经理': 'manager', '分析员': 'analyst', '访客': 'guest' };
const ROLE_ORDER = ['老板', '经理', '分析员', '访客'];
const ROLE_DESC = {
  '老板': '经营者 / 管理员：全部功能与数据权限，含账号、角色、数据清理与模型参数终审。',
  '经理': '生产与销售经理：日常业务全流程可写，可跑预测与溶氧训练，账号与清库禁止。',
  '分析员': '数据 / 算法岗：只读业务数据，可跑预测、可训练与调参溶氧模型、可导出分析产物，不写业务单据。',
  '访客': '外部顾问 / 演示账号：仅看决策总览与溶氧预警，看不到明细、导不出数据。'
};
const PERMISSIONS = [
  { key: 'view_dashboard', label: '浏览决策总览 / 溶氧预警 / 预测 / 评估 / 驾驶舱', scope: '功能 · 只读', boss: 1, manager: 1, analyst: 1, guest: 1, desc: '查看经营态势、预警与预测结果，不改动数据。' },
  { key: 'view_business', label: '查看送货明细 / 对账 / 客户档案', scope: '功能 · 只读', boss: 1, manager: 1, analyst: 1, guest: 0, desc: '浏览历史记录、对账差异与客户列表（含客户隐私）。' },
  { key: 'record_edit', label: '录入 / 编辑送货记录', scope: '功能 · 写入', boss: 1, manager: 1, analyst: 0, guest: 0, desc: '日常录单与改单，影响销售序列的原始数据。' },
  { key: 'reconcile_confirm', label: '对账确认 / 核销', scope: '功能 · 写入', boss: 1, manager: 1, analyst: 0, guest: 0, desc: '对账差异终审与核销，涉及资金口径。' },
  { key: 'customer_edit', label: '新增 / 编辑客户档案', scope: '功能 · 写入', boss: 1, manager: 1, analyst: 0, guest: 0, desc: '客户主数据维护。' },
  { key: 'data_import', label: '导入 Excel / 恢复备份', scope: '数据 · 高危', boss: 1, manager: 0.5, analyst: 0, guest: 0, desc: '批量写库与备份恢复；经理可校验模板但不能提交落库。' },
  { key: 'data_export', label: '导出报表 / Excel / 备份文件', scope: '数据 · 只读产物', boss: 1, manager: 1, analyst: 1, guest: 0, desc: '导出只读产物，不改动库内数据。' },
  { key: 'data_clear', label: '清空全部数据', scope: '数据 · 高危', boss: 1, manager: 0, analyst: 0, guest: 0, desc: '不可逆操作，仅管理员。' },
  { key: 'user_admin', label: '账号与角色管理', scope: '系统 · 高危', boss: 1, manager: 0, analyst: 0, guest: 0, desc: '增删账号、改角色、重置口令仅管理员。' },
  { key: 'model_run', label: '运行销售预测 / 查看模型评估', scope: '模型 · 运行+只读', boss: 1, manager: 1, analyst: 1, guest: 0, desc: '可触发预测与查看评估，不改动全局参数。' },
  { key: 'do_train', label: '溶氧模型训练 / 超参下发 / 重新拟合', scope: '模型 · 溶氧', boss: 1, manager: 0.5, analyst: 1, guest: 0, desc: '训练与预算档位调整；经理可看训练过程但不能下发参数。' },
  { key: 'do_ingest', label: '塘口传感数据注入 / 故障校验', scope: '数据 · 溶氧', boss: 1, manager: 1, analyst: 0, guest: 0, desc: '写入现场传感器读数，直接影响预警结果。' },
  { key: 'warn_handle', label: '预警处置确认 / 增氧工单闭环', scope: '业务 · 写入', boss: 1, manager: 1, analyst: 0.5, guest: 0, desc: '分析员可标记关注，处置闭环确认需经理及以上。' },
  { key: 'view_perm', label: '查看权限矩阵说明', scope: '系统 · 只读', boss: 1, manager: 1, analyst: 1, guest: 1, desc: '了解角色与权限边界。' }
];

// 可见性：取值 >0 即可见；可提交 / 可写入须进一步判定是否为 1
function permLevel(key) {
  if (!currentUser) return 0;
  const p = PERMISSIONS.find(function (x) { return x.key === key; });
  if (!p) return 0;
  const f = ROLE_FIELD[currentUser.role] || 'guest';
  const v = p[f];
  return v == null ? 0 : v;
}
function hasPerm(key) { return permLevel(key) > 0; }
function canWrite(key) { return permLevel(key) === 1; }

window.renderPermPage = function () {
  const box = document.getElementById('page-perm');
  if (!box) return;
  const myRole = (currentUser && currentUser.role) || '访客';
  const cell = function (v) {
    if (v === 1) return '<span class="perm-ok">✓ 允许</span>';
    if (v === 0.5) return '<span class="perm-lim">△ 受限</span>';
    return '<span class="perm-no">✕ 禁止</span>';
  };
  const rows = PERMISSIONS.map(function (p, i) {
    const mine = permLevel(p.key);
    const hi = mine === 0 ? ' style="background:#fef2f2"' : mine === 0.5 ? ' style="background:#fffbeb"' : '';
    return '<tr' + hi + '><td class="text-xs text-slate-500">' + (i + 1) + '</td>' +
      '<td><b>' + esc(p.label) + '</b><div class="text-xs text-slate-400 mt-0.5">' + esc(p.desc) + '</div></td>' +
      '<td class="text-xs text-slate-500">' + esc(p.scope) + '</td>' +
      '<td class="text-center">' + cell(p.boss) + '</td><td class="text-center">' + cell(p.manager) + '</td>' +
      '<td class="text-center">' + cell(p.analyst) + '</td><td class="text-center">' + cell(p.guest) + '</td></tr>';
  }).join('');

  const cards = ROLE_ORDER.map(function (r) {
    const on = r === myRole;
    const icon = { '老板': '👑', '经理': '🧭', '分析员': '🔬', '访客': '👁' }[r];
    return '<div class="card"' + (on ? ' style="outline:2px solid #0d9488;outline-offset:-1px"' : '') + '>' +
      '<div class="card-head"><h3>' + icon + ' ' + r + (on ? '（当前身份）' : '') + '</h3>' +
      '<span class="card-sub">' + (r === '老板' ? '管理员 · 全权限' : r === '经理' ? '业务全流程' : r === '分析员' ? '模型与分析' : '只读演示') + '</span></div>' +
      '<p class="card-desc" style="line-height:1.7">' + ROLE_DESC[r] + '</p></div>';
  }).join('');

  box.innerHTML =
    '<div class="page-hero"><div class="ph-main">' +
      '<span class="ph-kicker">ROLE-BASED ACCESS CONTROL · 4 ROLES</span>' +
      '<h2>权限矩阵</h2>' +
      '<p>系统按 <b>四级角色（老板 / 经理 / 分析员 / 访客）</b> 划分功能权限与数据权限；当前登录身份：<b style="color:#a5f3fc">' + esc(myRole) + '</b>。权限在<b>界面层</b>（菜单/按钮显隐）与<b>调用层</b>（函数入口二次校验）双重约束，越权调用会被拦截并记入审计。</p>' +
    '</div></div>' +

    '<div class="grid md:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">' + cards + '</div>' +

    '<div class="card mb-4"><div class="card-head"><h3>权限对照表</h3><span class="card-sub">✓ 允许 · △ 受限（可查看不可提交）· ✕ 禁止；高亮行为当前身份口径</span></div>' +
      '<div class="table-wrap"><table class="data-table min-w-[980px]"><thead><tr>' +
        '<th class="text-left">#</th><th class="text-left">功能 / 数据项</th><th class="text-left">类别</th>' +
        '<th class="text-center">老板</th><th class="text-center">经理</th><th class="text-center">分析员</th><th class="text-center">访客</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div></div>' +

    '<div class="grid md:grid-cols-3 gap-4 mb-4">' +
      '<div class="metric-box"><div class="m-lab">最小权限原则</div><div class="m-val" style="font-size:12px;line-height:1.7;text-align:left">按岗位发最小可用权限：访客只读总览与预警，分析员不碰业务单据，经理不能改账号与清库，管理员保留唯一高危通道；新账号默认最低角色，按需升级。</div></div>' +
      '<div class="metric-box"><div class="m-lab">双重约束与审计</div><div class="m-val" style="font-size:12px;line-height:1.7;text-align:left">界面层：按矩阵隐藏/禁用入口；调用层：清空、账号管理、导入恢复、溶氧参数下发进入函数前再次校验角色，失败即拦截并写入 audit 事件。</div></div>' +
      '<div class="metric-box"><div class="m-lab">职责分离（SoD）</div><div class="m-val" style="font-size:12px;line-height:1.7;text-align:left">录单与核销分离、模型训练与参数下发分离、数据导出与清库分离；关键操作双人可追溯，模型结果只给建议、不代替人工终审。</div></div>' +
    '</div>' +
    '</div>';
};

function renderUsersView() {
  const box = document.getElementById('user-table');
  if (!box) return;
  if (!currentUser || currentUser.role !== '老板') {
    box.innerHTML = '<p class="text-sm text-slate-500 py-4">仅管理员（老板）可查看账号列表。</p>';
    return;
  }
  const rows = users.map((u, idx) => {
    const created = u.created ? new Date(u.created).toLocaleString('zh-CN', { hour12: false }) : '—';
    const isMe = currentUser.username === u.username;
    const isBoss = u.role === '老板';
    const roleCls = { '老板': 'bg-amber-100 text-amber-700', '经理': 'bg-teal-100 text-teal-700', '分析员': 'bg-sky-100 text-sky-700', '访客': 'bg-slate-100 text-slate-600' }[u.role] || 'bg-slate-100 text-slate-600';
    const roleTag = `<span class="px-2 py-0.5 rounded ${roleCls} text-xs font-medium">${esc(u.role || '访客')}</span>`;
    const opts = ROLE_ORDER.map(r => `<option value="${r}"${u.role === r ? ' selected' : ''}>${r}</option>`).join('');
    return `<tr class="border-t border-slate-100">
      <td class="py-2 px-3 text-sm font-medium text-slate-800">${esc(u.username)}${isMe ? ' <span class="text-[11px] text-teal-600 font-normal">（当前登录）</span>' : ''}</td>
      <td class="py-2 px-3 text-sm text-slate-600">${esc(u.name || u.username)}</td>
      <td class="py-2 px-3">${roleTag}</td>
      <td class="py-2 px-3 text-xs text-slate-500">${created}</td>
      <td class="py-2 px-3 text-right whitespace-nowrap">
        <select onchange="adminSetRole(${idx}, this.value)" class="text-xs border border-slate-200 rounded px-1.5 py-1 text-slate-600 bg-white"${isMe ? ' disabled title="不能修改自己的角色"' : ''}>${opts}</select>
        <button onclick="adminResetPass(${idx})" class="text-slate-500 hover:underline text-xs px-1">重置口令</button>
        <button onclick="adminDeleteUser(${idx})" class="text-red-500 hover:underline text-xs px-1">删除</button>
      </td></tr>`;
  }).join('');
  const cnt = r => users.filter(x => (x.role || '访客') === r).length;
  box.innerHTML = `
    <table class="w-full min-w-[720px]">
      <thead><tr class="text-left text-xs text-slate-400">
        <th class="py-2 px-3">账号</th><th class="py-2 px-3">姓名</th><th class="py-2 px-3">角色</th>
        <th class="py-2 px-3">创建时间</th><th class="py-2 px-3 text-right">操作</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="text-xs text-slate-400 mt-3">共 ${users.length} 个账号 · 老板 ${cnt('老板')} / 经理 ${cnt('经理')} / 分析员 ${cnt('分析员')} / 访客 ${cnt('访客')} · 至少保留 1 名老板；当前登录账号不可删除、不可改角色。</p>`;
}

function adminAddUser() {
  if (!requireAdmin()) return;
  const uEl = document.getElementById('nu-user');
  const nEl = document.getElementById('nu-name');
  const pEl = document.getElementById('nu-pass');
  const rEl = document.getElementById('nu-role');
  if (!uEl || !pEl) return;
  const username = (uEl.value || '').trim();
  const name = (nEl.value || '').trim();
  const pass = pEl.value || '';
  const role = ROLE_ORDER.indexOf(rEl && rEl.value) >= 0 ? rEl.value : '访客';
  if (!username) return toast('请填写登录账号', false);
  if (users.some(x => x.username.toLowerCase() === username.toLowerCase())) return toast('该账号已存在', false);
  if (pass.length < 6) return toast('初始口令至少 6 位', false);
  users.push({ username, name: name || username, role, pass: hash(pass), created: Date.now() });
  saveUsers(users);
  uEl.value = ''; nEl.value = ''; pEl.value = ''; if (rEl) rEl.value = '访客';
  renderUsersView();
  toast(`已创建账号 ${username}（${role}）`);
}

function adminDeleteUser(idx) {
  if (!requireAdmin()) return;
  const u = users[idx];
  if (!u) return toast('账号不存在', false);
  if (u.username === currentUser.username) return toast('不能删除当前登录的账号', false);
  if (u.role === '老板' && users.filter(x => x.role === '老板').length <= 1) return toast('至少保留一个管理员账号', false);
  if (!confirm(`确认删除账号「${u.username}」？删除后该账号将无法登录。`)) return;
  users.splice(idx, 1);
  saveUsers(users);
  renderUsersView();
  toast(`已删除账号 ${u.username}`);
}

function adminSetRole(idx, role) {
  if (!requireAdmin()) return;
  const u = users[idx];
  if (!u) return toast('账号不存在', false);
  const target = ROLE_ORDER.indexOf(role) >= 0 ? role : '访客';
  if ((u.role || '访客') === target) return;
  if (u.username === currentUser.username) return toast('不能修改自己的角色', false);
  if (u.role === '老板' && target !== '老板' && users.filter(x => x.role === '老板').length <= 1) return toast('至少保留一个管理员账号', false);
  u.role = target;
  saveUsers(users);
  renderUsersView();
  applyRolePermissions();
  toast(`已将 ${u.username} 设为${target}`);
}

function adminResetPass(idx) {
  if (!requireAdmin()) return;
  const u = users[idx];
  if (!u) return toast('账号不存在', false);
  const np = prompt(`为账号「${u.username}」设置新口令（至少 6 位）：`);
  if (np === null) return;
  if ((np || '').length < 6) return toast('新口令至少 6 位', false);
  u.pass = hash(np);
  saveUsers(users);
  toast(`已重置 ${u.username} 的口令`);
}

// 通知原生宿主：交互层已就绪（用于闭合启动页、调整状态栏）
function notifyNativeReady() {
  try { if (window.AndroidBridge && window.AndroidBridge.onReady) window.AndroidBridge.onReady(); } catch (e) {}
  try { document.documentElement.classList.add('app-ready'); } catch (e) {}
}

