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
  // =============================================================================
// 自检 demo：合成五路传感器数据 → 体检 → 三集切分 → 训练 → 评估 → 解释
// 编译：g++ -std=c++17 -O2 km_core.cpp -o km_core
// =============================================================================
#ifndef KM_NO_DEMO

int main() {
    using namespace km;

    const int n = 600;
    std::vector<double> doV, tmp, ec, turb, ph;
    doV.resize(size_t(n)); tmp.resize(size_t(n)); ec.resize(size_t(n));
    turb.resize(size_t(n)); ph.resize(size_t(n));
    Rng rr(12345u);
    for (int t = 0; t < n; t++) {
        double day = 2.0 * PI * t / 144.0;                       // 日周期（10 分钟一步）
        double base = 7.2 + 1.1 * std::sin(day) + 0.35 * std::sin(2.0 * day + 0.7);
        double dip = (t > 420 && t < 480)                         // 一次低氧事件
                         ? -2.4 * std::exp(-std::pow((t - 450) / 14.0, 2)) : 0.0;
        doV[size_t(t)] = std::max(0.6, base + dip + 0.05 * normal(rr));
        tmp[size_t(t)] = 24.0 + 3.5 * std::sin(day + 1.2) + 0.15 * normal(rr);
        ec[size_t(t)] = 620.0 + 45.0 * std::sin(day * 0.5) + 2.0 * normal(rr);
        turb[size_t(t)] = 90.0 + 30.0 * std::cos(day * 0.8) + 1.5 * normal(rr);
        ph[size_t(t)] = 7.6 + 0.25 * std::sin(day * 1.5) + 0.02 * normal(rr);
    }
    for (int k = 0; k < 6; k++) doV[size_t(180 + k)] = std::numeric_limits<double>::quiet_NaN();  // 缺失
    doV[300] = 19.5;                                              // 越界
    doV[330] = 12.8;                                              // 尖峰

    std::map<std::string, Vec> raw = {
        {"do", doV}, {"temp", tmp}, {"ec", ec}, {"turb", turb}, {"ph", ph}};

    std::vector<std::string> times;
    times.resize(size_t(n));
    for (int t = 0; t < n; t++) {
        int mins = 8 * 60 + t * 10;
        char buf[32];
        std::snprintf(buf, sizeof(buf), "2026-05-01 %02d:%02d", (mins / 60) % 24, mins % 60);
        times[size_t(t)] = buf;
    }

    QC q = inspect(raw, 10.0);
    std::printf("[数据体检] 样本 %d，问题 %zu 项，质量得分 %d（%s），越界/尖峰/缺失合计 %d，卡死段 %d\n",
                q.n, q.issues.size(), q.score, q.grade.c_str(), q.bad, q.flat);

    PrepOpt po;
    po.L = LB;
    po.stepMin = 10.0;
    po.todMin = todMinutes(times);
    Ctx ctx = prepare(q.cleaned, po);
    std::printf("[三集切分] 训练 %d / 验证 %d / 测试 %d，在岗通道 %zu，输入维度 %d，指纹 %s\n",
                ctx.nTrain, ctx.nVal, ctx.nTest, ctx.ch.size(), ctx.F, ctx.hash.c_str());

    FitOpts fo;
    fo.epochs = 6;
    fo.patience = 3;
    std::map<std::string, Trained> models;
    for (const char* key : {"ARIMA", "MS-LR", "LSTM"}) {
        Trained tr = fit(ctx, key, fo);
        std::printf("[训练] %-22s 参数 %6ld，轮次 %d/%d，验证损失 %.5f\n",
                    tr.name.c_str(), tr.params, tr.bestEpoch, tr.epochs,
                    std::isfinite(tr.bestVal) ? tr.bestVal : 0.0);
        models[key] = std::move(tr);
    }

    EvalResult er = evaluateAll(ctx, models, 6, 4.0);
    std::printf("\n%-22s %8s %8s %6s %7s %7s %8s %6s\n",
                "模型", "验证RMSE", "测试RMSE", "R²", "可用率%", "预警F1", "参数", "DM p");
    for (size_t i : er.order) {
        const Row& r = er.rows[i];
        std::printf("%-22s %8.3f %8.3f %6.2f %7.1f %7.2f %8.0f %6.3f\n",
                    r.name.c_str(), r.val.rmse, r.test.rmse, r.test.r2,
                    r.test.usable, r.alarmVal.f1, r.params, r.dmP);
    }
    for (const Row& r : er.rows)
        if (r.baseline)
            std::printf("%-22s %8.3f %8.3f %6.2f %7.1f %7.2f %8.0f %6s\n",
                        r.name.c_str(), r.val.rmse, r.test.rmse, r.test.r2,
                        r.test.usable, r.alarmVal.f1, r.params, "-");

    if (er.best >= 0) {
        const Row& b = er.rows[size_t(er.best)];
        std::printf("\n[推荐模型] %s（验证集多准则加权第 1，得分 %.3f）\n", b.name.c_str(), b.score);

        Trained& best = models[b.key];
        int H = 12;
        Vec fcZ = forecast(ctx, best, H);
        double mu = ctx.mu.at("do"), sd = ctx.sd.at("do");
        Vec fc(fcZ.size(), 0.0);
        for (size_t i = 0; i < fcZ.size(); i++) fc[i] = fcZ[i] * sd + mu;
        Band bd = band(ctx, b.fittedVals, fc, H, 200);

        std::printf("\n[未来 %d 步（每步 10 分钟）]\n%6s %8s %8s %8s %10s\n", H, "步", "中位", "下限", "上限", "跌破4.0概率");
        int below = 0;
        for (double v : bd.minPath) if (v < 4.0) below++;
        for (int h = 0; h < H; h++)
            std::printf("%6d %8.3f %8.3f %8.3f %10.2f%%\n", h + 1, bd.med[size_t(h)],
                        bd.lo[size_t(h)], bd.hi[size_t(h)],
                        double(below) / double(bd.minPath.size()) * 100.0);

        int t = ctx.n - 1;
        Exp ex = explain(ctx, best, t);
        finalizeExp(ex, &ctx);
        std::printf("\n[可解释性 @t=%d] 基线 %.3f → 预测 %.3f（真实 %.3f），六步斜率 %+.3f mg/L\n",
                    t, ex.base, ex.pred, ex.hasTrue ? ex.trueNext : 0.0, ex.slope6);
        for (size_t i = 0; i < ex.playerKeys.size(); i++)
            std::printf("  传感器 %-6s 贡献 %+7.4f（占比 %5.1f%%）\n",
                        ex.playerKeys[i].c_str(), ex.playerPhi[i], ex.playerShare[i] * 100.0);
        for (int i = 0; i < 3; i++)
            std::printf("  时段   %-22s 贡献 %+7.4f（占比 %5.1f%%）\n",
                        ex.sliverNames[size_t(i)].c_str(), ex.sliverPhi[size_t(i)],
                        ex.sliverShare[size_t(i)] * 100.0);

        CorrMat cm = corrMatrix(ctx);
        std::printf("\n[传感器耦合矩阵（一阶差分 Pearson）]\n%8s", "");
        for (auto& nm : cm.names) std::printf("%8s", nm.c_str());
        std::printf("\n");
        for (size_t i = 0; i < cm.m.size(); i++) {
            std::printf("%8s", cm.names[i].c_str());
            for (double v : cm.m[i]) std::printf("%8.2f", v);
            std::printf("\n");
        }
    }
    return 0;
}

#endif  // KM_NO_DEMO
 ---- */
  // 首屏默认停在「管理员」通道：评审员启开 文档 即可一键登录
  setTimeout(function () { try { lgTab('adm'); } catch (e) { console.warn('adm', e); } }, 120);
})();

