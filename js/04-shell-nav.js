/* 模块 · 系统壳与导航 */
/**
 * 系统壳：导航域 / 页头 / 全局指令面板 / 窄屏导航栏
 * --------------------------------------------------------------------------
 * 导航以数据描述装配，域与元信息只有一份真源（NAV 规格），规避「加域忘登记」
 * 这类隐患。switchTab 负责内容切换，SHELL.sync 负责外壳同步。
 */
(function () {
  // 符号一律以内联矢量承载：跨宿主字形不漂移，不依赖系统彩色字形集；字形缺载的宿主会退化为方块
  const ICONS = {
    home: '<path d="M3.5 10.4 12 3.4l8.5 7"/><path d="M5.8 9.6V20a1 1 0 0 0 1 1h4V15h2.4v6h4a1 1 0 0 0 1-1V9.6"/>',
    forecast: '<path d="M3.5 16.6l4.6-5.4 3.6 2.8 4.4-7 4.4 5.2"/><path d="M16.6 3.6h3.8v3.8"/><circle cx="8.1" cy="11.2" r="1.1"/>',
    eval: '<path d="M9.2 3h5.6"/><path d="M10.2 3v6.2L5.4 18.4A1.7 1.7 0 0 0 6.9 21h10.2a1.7 1.7 0 0 0 1.5-2.6L13.8 9.2V3"/><path d="M7.6 14.4h8.8"/>',
    report: '<circle cx="12" cy="12" r="8.6"/><path d="M15.6 8.4 13.1 13l-4.7 2.6 2.6-4.6z"/>',
    records: '<path d="M8.4 6.2h12"/><path d="M8.4 12h12"/><path d="M8.4 17.8h12"/><path d="M4 6.2h.02M4 12h.02M4 17.8h.02"/>',
    reconcile: '<path d="M6.2 2.8h8.4l4.2 4.2v14.2H6.2z"/><path d="M14.4 2.8v4.4h4.4"/><path d="M9.2 12.4h6.2M9.2 16.2h6.2"/>',
    customers: '<circle cx="9.2" cy="8.2" r="3.3"/><path d="M3.2 20c0-3.4 2.7-5.7 6-5.7s6 2.3 6 5.7"/><path d="M16.2 11.2a3 3 0 1 0 0-6"/><path d="M17.2 20c0-2.5-.8-4.1-2-5.1"/>',
    data: '<ellipse cx="12" cy="5.6" rx="7.4" ry="2.9"/><path d="M4.6 5.6v12.8c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9V5.6"/><path d="M4.6 12c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9"/>',
    users: '<circle cx="12" cy="7.8" r="3.6"/><path d="M4.8 20.4c0-3.7 3.2-6.3 7.2-6.3s7.2 2.6 7.2 6.3"/><path d="M18.4 4.6 19.8 6l2.3-2.3"/>',
    lock: '<rect x="4.8" y="10.2" width="14.4" height="9.6" rx="2"/><path d="M8.2 10.2V7.4a3.8 3.8 0 0 1 7.6 0v2.8"/>',
    logout: '<path d="M14.8 4.2h3.6a1.4 1.4 0 0 1 1.4 1.4v12.8a1.4 1.4 0 0 1-1.4 1.4h-3.6"/><path d="M10 8.2 6.2 12l3.8 3.8"/><path d="M6.4 12h9.4"/>',
    play: '<path d="M8.2 4.8 19 12 8.2 19.2z"/>',
    save: '<path d="M12 3.6v10.8"/><path d="M7.6 10.4 12 14.8l4.4-4.4"/><path d="M4.4 17.2v1.6a1.6 1.6 0 0 0 1.6 1.6h12a1.6 1.6 0 0 0 1.6-1.6v-1.6"/>',
    download: '<path d="M12 3.6v10.8"/><path d="M7.6 10.4 12 14.8l4.4-4.4"/><path d="M4.4 17.4v1.4a1.6 1.6 0 0 0 1.6 1.6h12a1.6 1.6 0 0 0 1.6-1.6v-1.4"/>',
    ai: '<path d="M12 3.2 13.7 8l4.8 1.7-4.8 1.7L12 16.2l-1.7-4.8L5.5 9.7 10.3 8z"/><path d="M18.2 15.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.2"/><path d="M15.4 15.4 20.4 20.4"/>'
  };
  function ico(name, cls) {
    const p = ICONS[name] || ICONS.home;
    return '<svg class="k-ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  window.kIcon = ico;

  const NAV = [
    {
      group: '决策智能', items: [
        { id: 'home', ico: 'home', label: '决策总览', sub: '全链路经营态势 · 一屏看清', badge: '', perm: 'view_dashboard' },
        { id: 'docean', ico: 'eval', label: '溶氧预警中心', sub: '塘口环境监测 · DO 分级预警 · 与销售预测联动', badge: 'NEW', perm: 'view_dashboard' },
        { id: 'forecast', ico: 'forecast', label: '智能预测引擎', sub: '七模型训练 · 测试集评估 · TimeSliver 归因', perm: 'model_run' },
        { id: 'eval', ico: 'eval', label: '评估中心', sub: '三分集划分 · 指标矩阵 · 拟合诊断 · 选型论证', badge: 'NEW', perm: 'model_run' },
        { id: 'report', ico: 'report', label: '决策驾驶舱', sub: '结构洞察 · 智能备货 · 可打印报告', perm: 'view_dashboard' }
      ]
    },
    {
      group: '业务经营', items: [
        { id: 'records', ico: 'records', label: '送货明细', sub: '录单 / 筛选 / 导出', perm: 'view_business' },
        { id: 'reconcile', ico: 'reconcile', label: '智能对账', sub: '月度结算 · 逾期提醒 · 对账单', perm: 'view_business' },
        { id: 'customers', ico: 'customers', label: '客户管理', sub: '客户画像 · 价值雷达 · 消费热力', perm: 'view_business' }
      ]
    },
    {
      group: '系统与数据', items: [
        { id: 'data', ico: 'data', label: '数据服务中心', sub: '导入导出 · 数据体检 · 账号安全', perm: 'data_export' },
        { id: 'perm', ico: 'lock', label: '权限矩阵', sub: '角色 · 功能与数据权限对照', perm: 'view_perm' },
        { id: 'users', ico: 'users', label: '用户管理', sub: '账号与角色', admin: true }
      ]
    }
  ];

  const META = {};
  NAV.forEach(function (g) { g.items.forEach(function (it) { META[it.id] = it; }); });

  const S = {};
  S.NAV = NAV;
  S.current = 'home';

  S.renderNav = function () {
    const box = document.getElementById('sb-nav');
    if (!box) return;
    box.innerHTML = NAV.map(function (g) {
      return '<div class="sb-group">' + g.group + '</div>' + g.items.map(function (it) {
        return '<div class="sb-item" data-tab="' + it.id + '" id="nav-' + it.id + '" onclick="switchTab(\'' + it.id + '\')">' +
          '<span class="sb-ico">' + ico(it.ico) + '</span>' +
          '<span class="sb-txt">' + it.label + '</span>' +
          (it.badge ? '<span class="sb-badge">' + it.badge + '</span>' : '') +
          (it.admin ? '<span class="sb-lock" title="仅管理员">' + ico('lock') + '</span>' : '') +
          '</div>';
      }).join('');
    }).join('');
  };

  S.sync = function (tab) {
    S.current = tab;
    const it = META[tab] || META.home;
    const navs = document.querySelectorAll('#sb-nav .sb-item');
    for (let i = 0; i < navs.length; i++) navs[i].classList.toggle('on', navs[i].dataset.tab === tab);
    const t = document.getElementById('hd-title'), s = document.getElementById('hd-sub');
    if (t) t.textContent = it.label;
    if (s) s.textContent = it.sub;
    document.title = it.label + ' · 鲲鉴智策';
    const live = document.getElementById('hd-live');
    if (live && db) live.textContent = db.records.length ? '数据在线 · ' + db.records.length + ' 笔' : '等待录入数据';
  };

  S.meta = function (tab) { return META[tab] || META.home; };

  window.sbToggle = function () {
    const sb = document.getElementById('app-sidebar'), mask = document.getElementById('sb-mask');
    const open = !sb.classList.contains('open');
    sb.classList.toggle('open', open);
    mask.classList.toggle('hidden', !open);
  };
  window.sbClose = function () {
    const sb = document.getElementById('app-sidebar'), mask = document.getElementById('sb-mask');
    if (sb) sb.classList.remove('open');
    if (mask) mask.classList.add('hidden');
  };

  window.syncAdminNav = function () {
    const admin = (typeof isAdmin === 'function') && isAdmin();
    NAV.forEach(function (g) { g.items.forEach(function (it) {
      const el = document.getElementById('nav-' + it.id);
      if (!el) return;
      let visible = true;
      if (it.admin) visible = admin;
      else if (it.perm) visible = hasPerm(it.perm);
      el.style.display = visible ? '' : 'none';
    }); });
    if (!admin && S.current === 'users') switchTab('home');
  };

  let cmdIndex = 0, cmdItems = [];

  function commands() {
    const list = [];
    NAV.forEach(function (g) {
      g.items.forEach(function (it) {
        if (it.admin && !(typeof isAdmin === 'function' && isAdmin())) return;
        list.push({ ico: it.ico, label: it.label, hint: '页面 · ' + g.group, run: function () { switchTab(it.id); } });
      });
    });
    list.push({ ico: 'play', label: '开始预测', hint: '动作', run: function () { switchTab('forecast'); setTimeout(function () { try { runForecast(); } catch (e) {} }, 120); } });
    list.push({ ico: 'report', label: '生成经营报告', hint: '动作', run: function () { switchTab('report'); setTimeout(function () { try { genReport(); } catch (e) {} }, 120); } });
    list.push({ ico: 'save', label: '导出 JSON 备份', hint: '动作', run: function () { try { exportBackup(); } catch (e) {} } });
    list.push({ ico: 'download', label: '下载 Excel 导入模板', hint: '动作', run: function () { try { downloadTpl(); } catch (e) {} } });
    list.push({ ico: 'ai', label: '唤起秦思智能体', hint: 'AI', run: function () { nlToggle(); } });
    list.push({ ico: 'logout', label: '退出登录', hint: '账号', run: function () { doLogout(); } });
    return list;
  }

  function renderCmd(q) {
    const box = document.getElementById('cmd-list');
    const all = commands();
    q = (q || '').trim().toLowerCase();
    cmdItems = !q ? all : all.filter(function (c) { return (c.label + ' ' + c.hint).toLowerCase().indexOf(q) >= 0; });
    if (!cmdItems.length) { box.innerHTML = '<div class="empty-state">没有匹配项</div>'; return; }
    cmdIndex = Math.min(cmdIndex, cmdItems.length - 1);
    box.innerHTML = cmdItems.map(function (c, i) {
      return '<div class="cmd-item' + (i === cmdIndex ? ' on' : '') + '" data-i="' + i + '" onclick="SHELL.runCmd(' + i + ')">' +
        '<span class="ci">' + ico(c.ico) + '</span><span>' + c.label + '</span><span class="cs">' + c.hint + '</span></div>';
    }).join('');
  }

  S.runCmd = function (i) {
    const c = cmdItems[i];
    closePalette();
    if (c) setTimeout(c.run, 30);
  };

  window.openPalette = function () {
    if (document.getElementById('app').classList.contains('hidden')) return;
    document.getElementById('cmd-palette').classList.remove('hidden');
    const inp = document.getElementById('cmd-input');
    inp.value = ''; cmdIndex = 0; renderCmd('');
    setTimeout(function () { inp.focus(); }, 30);
  };
  window.closePalette = function () { document.getElementById('cmd-palette').classList.add('hidden'); };

  document.addEventListener('keydown', function (e) {
    const pal = document.getElementById('cmd-palette');
    const open = pal && !pal.classList.contains('hidden');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open ? closePalette() : openPalette();
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') { closePalette(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); cmdIndex = Math.min(cmdIndex + 1, cmdItems.length - 1); renderCmd(document.getElementById('cmd-input').value); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cmdIndex = Math.max(0, cmdIndex - 1); renderCmd(document.getElementById('cmd-input').value); }
    else if (e.key === 'Enter') { e.preventDefault(); S.runCmd(cmdIndex); }
  });

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'cmd-input') { cmdIndex = 0; renderCmd(e.target.value); }
  });
  document.addEventListener('click', function (e) {
    const pal = document.getElementById('cmd-palette');
    if (pal && !pal.classList.contains('hidden') && e.target === pal) closePalette();
  });

  // 初态定向：以 #forecast 作定位锚
  S.boot = function () {
    S.renderNav();
    let tab = (location.hash || '').replace('#', '');
    if (KJ_PAGES.indexOf(tab) < 0) tab = 'home';
    if (tab === 'users' && !(typeof isAdmin === 'function' && isAdmin())) tab = 'home';
    switchTab(tab);
  };

  window.SHELL = S;
})();


