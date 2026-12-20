/* 模块 · 通用能力 */
/**
 * 通用能力：域切换 / 消息提示 / 选项域 / 格式化
 * --------------------------------------------------------------------------
 * v2.0 升级点：
 *   1) 域切换改由 SHELL 统一编排（导航高亮、页头标题、层级路径、状态定位符）；
 *   2) 惰性求值：总览、评估域仅在须时求解，规避启动期空窗；
 *   3) 栅格基元先入树后绘制，杜绝容器未定宽时宽度为 0 的空投影；
 *   4) 窄屏端切域时自动回收导航栏。
 */

// ================= 通用算子 =================
function fmt(n) { return Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtInt(n) { return Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 }); }
function pct(v, d) { return (v == null || !isFinite(v)) ? '—' : (v * 100).toFixed(d == null ? 1 : d) + '%'; }

function toast(msg, ok) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.style.background = ok === false ? 'linear-gradient(90deg,#dc2626,#e11d48)' : 'linear-gradient(90deg,#0d9488,#0284c7)';
  t.classList.remove('hidden');
  clearTimeout(t._tm);
  t._tm = setTimeout(function () { t.classList.add('hidden'); }, 2400);
}
function monthOf(dateStr) { return (dateStr || '').slice(0, 7); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

// ================= 页面切换 =================
var KJ_PAGES = ['home', 'docean', 'forecast', 'eval', 'report', 'records', 'reconcile', 'customers', 'data', 'perm', 'users'];

function switchTab(tab) {
  if (KJ_PAGES.indexOf(tab) < 0) tab = 'home';
  if (tab === 'users' && typeof isAdmin === 'function' && !isAdmin()) {
    toast('该页面仅管理员（老板）可访问', false); tab = 'home';
  }
  KJ_PAGES.forEach(function (t) {
    const pg = document.getElementById('page-' + t);
    if (!pg) return;
    const on = t === tab;
    pg.classList.toggle('hidden', !on);
    if (on) {
      pg.classList.remove('page-enter'); void pg.offsetWidth; pg.classList.add('page-enter');
      // 动画结束后清除入场类，避免在隐藏状态启动动画时停留在透明起始帧
      setTimeout(function () { pg.classList.remove('page-enter'); }, 420);
    } else {
      pg.classList.remove('page-enter');
    }
  });

  refreshSelects();
  if (tab === 'home') { try { renderHome(); } catch (e) { console.warn(e); } }
  if (tab === 'docean') { try { renderDocean(); } catch (e) { console.warn(e); } }
  if (tab === 'perm') { try { renderPermPage(); } catch (e) { console.warn(e); } }
  if (tab === 'records') renderRecords();
  if (tab === 'reconcile') renderReconcile();
  if (tab === 'customers') renderCustomers();
  if (tab === 'data') renderDataStats();
  if (tab === 'users') renderUsersView();
  if (tab === 'forecast') refreshFcSelects();
  if (tab === 'eval') { try { renderEvalPage(); } catch (e) { console.warn(e); } }
  if (tab === 'report') {
    if (!reportData && typeof genReport === 'function') { try { genReport(); } catch (e) { console.warn('genReport', e); } }
    else if (reportData) setTimeout(drawReportCharts, 30);
    setTimeout(function () { try { renderAdvice(); } catch (e) {} }, 40);
  }
  if (tab === 'forecast' && fcResult) setTimeout(function () {
    try {
      drawFcChart();
      if (fcResult.xai && fcResult.xai.data) {
        drawShapChart(); drawHeatChart(); drawEsen3D(); drawSaliencyChart(); drawDowChart(); drawBacktestChart();
      }
      if (fcResult.modelLoss || (fcResult.xai && fcResult.xai.lossHist)) drawModelCharts();
      if (typeof renderFcKpis === 'function') renderFcKpis();
    } catch (e) { console.warn(e); }
  }, 30);

  if (window.SHELL) SHELL.sync(tab);
  if (typeof syncAdminNav === 'function') syncAdminNav();
  if (window.innerWidth <= 1024 && typeof sbClose === 'function') sbClose();
  try { history.replaceState(null, '', '#' + tab); } catch (e) {}
}

// ================= 下拉选项 =================
function refreshSelects() {
  const names = Array.from(new Set(db.records.map(function (r) { return r.customer; }).filter(Boolean))).sort();
  const opts = function (allLabel) {
    return '<option value="">' + allLabel + '</option>' + names.map(function (n) { return '<option>' + esc(n) + '</option>'; }).join('');
  };
  const fc = document.getElementById('f-customer');
  if (fc) fc.innerHTML = opts('全部客户');
  const rc = document.getElementById('r-customer');
  if (rc) rc.innerHTML = opts('请选择客户');
  const cl = document.getElementById('customer-list');
  if (cl) cl.innerHTML = (db.customers || []).map(function (c) { return '<option value="' + esc(c.name) + '">'; }).join('');
  const fcs = ['fc-customer', 'fc-product'];
  const fcNames = fcs.map(function (id) { return document.getElementById(id); });
  if (fcNames[0]) {
    fcNames[0].innerHTML = opts('全部客户');
    if (fcNames[0].dataset.keep) fcNames[0].value = fcNames[0].dataset.keep;
  }
  if (fcNames[1]) {
    const ps = Array.from(new Set(db.records.map(function (r) { return r.product; }).filter(Boolean))).sort();
    fcNames[1].innerHTML = '<option value="">全部品名</option>' + ps.map(function (p) { return '<option>' + esc(p) + '</option>'; }).join('');
  }
}


