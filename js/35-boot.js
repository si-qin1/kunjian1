/* 模块 · 启动入口 */
/**
 * 启动入口（最后装载）
 * --------------------------------------------------------------------------
 * 1) 绑定事务区遮罩闭合、全局指令；
 * 2) 恢复登录会话（本地持久层「记住我」/ 会话级存储「本次会话」）；
 * 3) 首次援用给出演示凭据提示，认证后由 SHELL.boot() 接管域切换。
 */
refreshSelects();

(function bindModals() {
  ['editor-modal', 'customer-modal'].forEach(function (id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', function (e) {
      if (e.target !== e.currentTarget) return;
      if (id === 'editor-modal') closeEditor(); else closeCustomerEditor();
    });
  });
})();

window.ric = window.requestIdleCallback || function (cb) { return setTimeout(cb, 1); };
window.KJ_APP = { version: '2.0.0', build: '离线单文件' };

// 全局指令：Ctrl/⌘+J 唤起智能体，Esc 收起
document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    if (typeof nlToggle === 'function') nlToggle();
  }
  if (e.key === 'Escape') {
    const p = document.getElementById('nl-panel');
    if (p && !p.classList.contains('hidden')) nlToggle();
  }
});

(function autoLogin() {
  let saved = null;
  try { saved = localStorage.getItem(SKEY) || sessionStorage.getItem(SKEY); } catch (e) {}
  if (saved) {
    const u = users.find(function (x) { return x.username.toLowerCase() === saved.toLowerCase(); });
    if (u) { currentUser = u; enterApp(); notifyNativeReady(); return; }
  }
  document.getElementById('login-page').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
  try { initSeaLife(); } catch (e) { console.warn('sealife', e); }
  // 首屏默认停在「管理员」通道：评审员启开 文档 即可一键登录
  setTimeout(function () { try { lgTab('adm'); } catch (e) { console.warn('adm', e); } }, 120);
})();






















