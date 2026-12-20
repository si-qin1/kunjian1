/* 模块 · 推理轨迹呈现 */
/**
 * AI 呈现层：把 Agent 的「规划—工具—作答—核对」过程外化为可读轨迹，并提供多模态入口
 * --------------------------------------------------------------------------
 * 对应评分项：
 *   · Agent/工作流（思考轨迹、工具调用可见）
 *   · 多模态（图片识别 → 结构化、语音播报回答）
 *   · AI 安全可控（核对结果标识、审计面板、引用来源可溯）
 *   · RAG（引用卡 [n] 与来源片段一一对应）
 * 依赖 nlq.js 的 nlBubble / nlThink 装配消息块，不改变原有本地引擎路径。
 */
window.KJ_AI = window.KJ_AI || {};
(function () {
  const AI = window.KJ_AI;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function body() { return document.getElementById('nl-body'); }
  function toBottom() { const b = body(); if (b) b.scrollTop = b.scrollHeight; }

  /** 回答里的 [n] 转成可点的引用标记 */
  function markCitations(html) {
    return html.replace(/\[(\d+)\]/g, function (m, n) {
      return '<sup class="kj-cite" title="查看来源" onclick="KJ_AI.showCite(' + n + ')">[' + n + ']</sup>';
    });
  }

  AI.lastRun = null;

  AI.showCite = function (n) {
    const r = AI.lastRun;
    if (!r || !r.citations) return;
    const c = r.citations.find(function (x) { return x.no === Number(n); });
    if (!c) return;
    nlBubble('ai', '<b>来源 [' + n + '] ' + esc(c.title) + '</b><br><span style="opacity:.75">' + esc(c.snippet) + '…</span>');
  };

  /** 语音播报（本地 speechSynthesis，零外网依赖） */
  AI.speak = function (text) {
    try {
      if (!window.speechSynthesis) { nlBubble('ai', '当前浏览器不支持语音播报。'); return; }
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/\[\d+\]/g, '').replace(/<[^>]+>/g, ''));
      u.lang = 'zh-CN'; u.rate = 1.05;
      speechSynthesis.speak(u);
      AI.log('tts', '播报 ' + u.text.length + ' 字');
    } catch (e) { /* 播报失败不打断 */ }
  };

  /** 装配一条完整的 AI 回答消息块 */
  function renderRun(run) {
    const d = nlBubble('ai', '');
    const v = run.verify;
    const badge = !v ? '' :
      '<div class="kj-verify ' + (v.ok ? 'ok' : 'warn') + '">' +
      (v.ok ? (v.checked ? '✓ 已核对：' + v.checked + ' 个数字均可溯源' : '✓ 已核对：回答未包含需溯源的关键数字') : '⚠ 未通过核对：' + esc(v.note || '')) + '</div>';

    let html = markCitations(esc(run.answer).replace(/\n/g, '<br>'));

    if (run.citations && run.citations.length) {
      html += '<div class="kj-cites"><div class="kj-cites-h">检索来源（RAG）</div>' +
        run.citations.map(function (c) {
          return '<div class="kj-cite-row" onclick="KJ_AI.showCite(' + c.no + ')">[' + c.no + '] ' + esc(c.title) +
            '<span class="kj-cite-s">' + esc(c.snippet.slice(0, 46)) + '…</span></div>';
        }).join('') + '</div>';
    }

    if (run.steps && run.steps.length) {
      html += '<details class="kj-trace"><summary>思考与工具调用（' + run.steps.length + ' 步 · ' + (run.toolCount || 0) + ' 次工具）</summary>' +
        run.steps.map(function (s) {
          return '<div class="kj-step"><b>' + s.index + '.</b> ' + esc(s.think) +
            (s.tools.length ? s.tools.map(function (t) {
              return '<div class="kj-tool">↳ <code>' + esc(t.name) + '</code>(' + esc(JSON.stringify(t.args)) + ') ' +
                (t.ok ? '<i class="ok">' + esc(t.brief) + '</i>' : '<i class="bad">' + esc(t.brief) + '</i>') +
                ' <span class="ms">' + t.ms + 'ms</span></div>';
            }).join('') : '') + '</div>';
        }).join('') + '</details>';
    }

    html += '<div class="kj-acts">' +
      '<button onclick="KJ_AI.speak(' + JSON.stringify(run.answer).replace(/"/g, '&quot;') + ')">🔊 朗读</button>' +
      '<button onclick="KJ_AI.copyAnswer()">📋 复制</button>' +
      '</div>' + badge;

    d.innerHTML = html;
    toBottom();
    return d;
  }

  AI.copyAnswer = function () {
    const r = AI.lastRun; if (!r) return;
    try { navigator.clipboard.writeText(r.answer); nlBubble('ai', '已复制到剪贴板。'); } catch (e) {}
  };

  /** Agent 主流程（由 nlq.js 的发送逻辑调用） */
  AI.runChat = function (question) {
    AI.busy = true;
    const th = nlThink();
    let stepHtml = '';
    const stepBox = document.createElement('div');
    stepBox.className = 'kj-live';
    th.appendChild(stepBox);

    return AI.AGENT.run(question, {
      onStep: function (s) {
        if (s.type === 'tool') {
          stepHtml += '<div>· 调用 <code>' + esc(s.name) + '</code> → ' + esc((s.result && (s.result.ok ? '完成' : '失败')) || '') + '</div>';
          stepBox.innerHTML = stepHtml;
          toBottom();
        }
      }
    }).then(function (run) {
      AI.lastRun = run;
      th.remove();
      if (run.blocked) { nlBubble('ai', '🛡 ' + esc(run.answer)); return; }
      renderRun(run);
    }).catch(function (e) {
      th.remove();
      const msg = e && e.code === 'AI_NO_LLM'
        ? '未配置大模型，已使用本地引擎。'
        : '⚠ AI 服务暂不可用（' + esc(e.message || '网络异常') + '）。<br>本地模式仍可回答：<br>' + NL_HELP;
      nlBubble('ai', msg);
    }).finally(function () {
      AI.busy = false;
      if (typeof nlBusy !== 'undefined') nlBusy = false;
      const btn = document.getElementById('nl-send'); if (btn) btn.disabled = false;
      toBottom();
    });
  };

  /* ---------------- 多模态：图片识别 → 结构化 ---------------- */
  const IMG_PROMPT = [
    '你是单据识别助手。识别这张图片：',
    '1) 如果是送货单/订单/对账单/发票，抽取为 JSON：',
    '{"docType":"送货单|订单|对账单|发票|其他","date":"YYYY-MM-DD","billNo":"","customer":"","product":"","spec":"","qty":数值,"unit":"","price":数值,"amount":数值,"notes":""}',
    '2) 如果不是单据（如商品照片、图表截图），输出 {"docType":"其他","desc":"一句话说明图片内容"}。',
    '只输出 JSON，不要解释，不要加代码块。缺失字段留空字符串或 0，不要编造。'
  ].join('\n');

  AI.pickImage = function () {
    if (!AI.ready()) {
      nlBubble('ai', '图片识别需要大模型支持视觉能力：请在 ⚙ 中配置 API 地址、密钥与视觉模型（如 gpt-4o-mini / qwen-vl-plus / glm-4v）。');
      return;
    }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = function () {
      const f = inp.files && inp.files[0];
      if (!f) return;
      if (f.size > 6 * 1024 * 1024) { nlBubble('ai', '图片超过 6MB，请压缩后再试。'); return; }
      const th = nlThink('正在识别图片…');
      const reader = new FileReader();
      reader.onload = function () {
        AI.vision(reader.result, IMG_PROMPT, { maxTokens: 600 })
          .then(function (txt) {
            th.remove();
            const j = AI.extractJson(txt) || { docType: '其他', desc: String(txt).slice(0, 200) };
            AI.renderImageResult(j, f.name);
          })
          .catch(function (e) {
            th.remove();
            nlBubble('ai', '⚠ 图片识别失败：' + esc(e.message || '网络异常') + '<br>请确认所用模型支持视觉输入（如 gpt-4o-mini、qwen-vl-plus），或在 ⚙ 中单独填写「视觉模型」。');
          })
          .finally(function () { if (typeof nlBusy !== 'undefined') { nlBusy = false; } const b = document.getElementById('nl-send'); if (b) b.disabled = false; });
      };
      reader.readAsDataURL(f);
    };
    inp.click();
  };

  AI.renderImageResult = function (j, filename) {
    const d = nlBubble('ai', '');
    AI.lastImage = j;
    if (j.docType === '其他' || (!j.date && !j.customer && !j.product && !j.qty)) {
      d.inner文档 = '<b>图像理解结果</b><div class="kj-img-desc">' + esc(j.desc || '未识别出单据字段') + '</div>' +
        (filename ? '<div class="kj-img-f">文件：' + esc(filename) + '</div>' : '');
      return;
    }
    const rows = [
      ['单据类型', j.docType], ['日期', j.date], ['单号', j.billNo], ['客户', j.customer],
      ['品名', j.product], ['规格', j.spec], ['数量', j.qty], ['单位', j.unit],
      ['单价', j.price], ['金额', j.amount], ['备注', j.notes]
    ].filter(function (r) { return r[1] !== '' && r[1] !== 0 && r[1] != null; });
    d.inner文档 = '<b>图像识别 · 结构化抽取</b>' +
      '<table class="kj-img-tb">' + rows.map(function (r) { return '<tr><th>' + r[0] + '</th><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
      '<div class="kj-acts"><button onclick="KJ_AI.exportImageCsv()">⬇ 导出 CSV</button>' +
      '<button onclick="KJ_AI.copyImageJson()">📋 复制 JSON</button></div>' +
      '<div class="kj-img-note">识别结果仅供录入参考，写入业务数据前请人工核对。</div>';
    toBottom();
  };

  AI.copyImageJson = function () {
    if (!AI.lastImage) return;
    try { navigator.clipboard.writeText(JSON.stringify(AI.lastImage, null, 2)); nlBubble('ai', 'JSON 已复制。'); } catch (e) {}
  };

  AI.exportImageCsv = function () {
    const j = AI.lastImage; if (!j) return;
    const keys = ['docType', 'date', 'billNo', 'customer', 'product', 'spec', 'qty', 'unit', 'price', 'amount', 'notes', 'desc'];
    const head = keys.join(',');
    const row = keys.map(function (k) { return '"' + String(j[k] == null ? '' : j[k]).replace(/"/g, '""') + '"'; }).join(',');
    const blob = new Blob(['\ufeff' + head + '\r\n' + row], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '单据识别_' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
  };

  /* ---------------- AI 面板：状态与审计 ---------------- */
  AI.panel = function () {
    const c = AI.cfg();
    const s = AI.GUARD.auditSummary();
    const rag = (function () { AI.RAG.build(); return AI.RAG.stats(); })();
    const html = [
      '<div class="kj-ai-panel">',
      '<div class="kj-row"><span>运行模式</span><b>' + (AI.ready() ? 'AI Agent（在线）' : '本地规则引擎（离线）') + '</b></div>',
      '<div class="kj-row"><span>模型</span><b>' + esc(c.model || '-') + '</b></div>',
      '<div class="kj-row"><span>密钥来源</span><b>' + (c.fromEnv ? '环境变量 KJ_ENV' : (c.key ? '本机 localStorage' : '未配置')) + '</b></div>',
      '<div class="kj-row"><span>RAG 语料</span><b>' + rag.docs + ' 篇（知识库 / 客户 / 品名 / 月度）· ' + rag.terms + ' 词项</b></div>',
      '<div class="kj-row"><span>工具</span><b>' + AI.TOOLS.list().map(function (t) { return t.name; }).join('、') + '</b></div>',
      '<div class="kj-row"><span>调用统计</span><b>' + s.requests + ' 次 · 重试 ' + s.retries + ' · 失败 ' + s.errors + ' · tokens ' + (s.promptTokens + s.completionTokens) + '</b></div>',
      '<details><summary>安全审计日志（' + AI.audit.length + ' 条）</summary><pre class="kj-audit">' +
        esc(AI.audit.slice(-20).map(function (x) { return x.t.slice(11, 19) + ' ' + x.type + ' ' + x.detail; }).join('\n')) +
      '</pre></details>',
      '<div class="kj-row2"><button onclick="KJ_AI.panel()">刷新</button><button onclick="nlLlmUI()">配置密钥</button></div>',
      '</div>'
    ].join('');
    nlBubble('ai', html);
  };
})();


















/* ---- 
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
<meta name="theme-color" content="#07182c">
<meta name="description" content="面向水产供应链中小企业的可解释时序预测与经营决策平台：七模型同台评估、TimeSliver 归因、对话式智能体，浏览器端本地计算">
<title>鲲鉴智策 v3.0 Ultra · 可解释时序预测与决策平台</title>
<script src="vendor/tailwind.js"></script>
<script src="vendor/xlsx.js"></script>
<script src="js/00-env.js"></script>
<link rel="stylesheet" href="css/app.css">
</head>
<body><link rel="stylesheet" href="css/docean.css">

<div id="login-page" class="fixed inset-0 z-[100] overflow-y-auto" style="background:
     radial-gradient(1100px 760px at 82% -8%, rgba(34,211,238,.22), transparent 58%),
     radial-gradient(900px 700px at -8% 106%, rgba(45,212,191,.20), transparent 60%),
     linear-gradient(158deg,#04101f 0%,#062039 48%,#08324a 100%)">
  <div class="lg-rays"></div>
  <div class="lg-bubbles" aria-hidden="true">
    <i class="lg-bubble" style="left:6%;width:30px;height:30px;animation-duration:14s"></i>
    <i class="lg-bubble" style="left:19%;width:12px;height:12px;animation-duration:10s;animation-delay:2s"></i>
    <i class="lg-bubble" style="left:37%;width:20px;height:20px;animation-duration:17s;animation-delay:4s"></i>
    <i class="lg-bubble" style="left:55%;width:9px;height:9px;animation-duration:12s;animation-delay:1s"></i>
    <i class="lg-bubble" style="left:71%;width:26px;height:26px;animation-duration:15s;animation-delay:3s"></i>
    <i class="lg-bubble" style="left:88%;width:14px;height:14px;animation-duration:11s;animation-delay:6s"></i>
    <div id="lg-sealife"></div>
  </div>

  <div class="lg-shell">
    <div class="lg-hero">
      <div class="lg-kicker">◆ KUNJIAN ZHICE · v3.0 ULTRA</div>
      <h1>鲲鉴智策</h1>
      <p class="lg-hero-sub">可解释时序预测与决策平台</p>
      <p class="lg-lead">面向水产供应链中小企业：<b>七个深度时序模型</b>在浏览器里完成训练与测试集评估，<b>TimeSliver 时间切片归因</b>回答"为什么是这个数"，再把预测落成备货、对账与经营决策。</p>
      <div class="lg-steps">
        <div class="lg-step"><span class="n">01</span><div><b>录单 · 对账</b><span>送货明细、客户账期、逾期提醒，一处闭环</span></div></div>
        <div class="lg-step"><span class="n">02</span><div><b>训练 · 评估</b><span>PatchTST / PhaseFormer / MixLinear / FreqLite / TCN / Transformer / LSTM 同台择优</span></div></div>
        <div class="lg-step"><span class="n">03</span><div><b>归因 · 决策</b><span>片段级精确 Shapley + 智能备货建议 + 可打印报告</span></div></div>
      </div>
      <div class="lg-metrics">
        <div><b>9</b><span>候选模型（7 模型 + 融合 + 基线）</span></div>
        <div><b>3</b><span>独立数据集（训练 / 验证 / 测试）</span></div>
      </div>
    </div>

    <div class="lg-card-wrap">
      <div class="lg-emblem">
        <svg width="76" height="76" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="鲲鉴智策帝王蟹吉祥物">
          <defs>
            <linearGradient id="kjshell" x1="0.18" y1="0.05" x2="0.86" y2="0.98">
              <stop offset="0" stop-color="#ffd7a8"/><stop offset="0.28" stop-color="#fdba74"/><stop offset="0.58" stop-color="#fb923c"/><stop offset="0.84" stop-color="#ea580c"/><stop offset="1" stop-color="#c2410c"/>
            </linearGradient>
            <linearGradient id="kjclaw" x1="0.1" y1="0" x2="0.9" y2="1">
              <stop offset="0" stop-color="#fdba74"/><stop offset="0.45" stop-color="#f97316"/><stop offset="1" stop-color="#c2410c"/>
            </linearGradient>
            <linearGradient id="kjleg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fb923c"/><stop offset="1" stop-color="#b45309"/></linearGradient>
            <linearGradient id="kjgold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="0.45" stop-color="#fcd34d"/><stop offset="1" stop-color="#f59e0b"/></linearGradient>
            <radialGradient id="kjshine" cx="0.3" cy="0.22" r="0.7"><stop offset="0" stop-color="#ffffff" stop-opacity="0.85"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
          </defs>
          <g stroke="url(#kjleg)" stroke-width="21" stroke-linecap="round" fill="none">
            <path d="M158 336 C126 344 100 366 86 398"/><path d="M154 362 C124 374 104 396 94 428"/><path d="M164 388 C142 404 128 426 124 454"/><path d="M182 408 C168 428 162 448 162 468"/>
          </g>
          <g stroke="url(#kjleg)" stroke-width="21" stroke-linecap="round" fill="none" transform="translate(512,0) scale(-1,1)">
            <path d="M158 336 C126 344 100 366 86 398"/><path d="M154 362 C124 374 104 396 94 428"/><path d="M164 388 C142 404 128 426 124 454"/><path d="M182 408 C168 428 162 448 162 468"/>
          </g>
          <g>
            <path d="M170 318 C150 300 136 282 128 262" stroke="#e2590b" stroke-width="30" stroke-linecap="round" fill="none"/>
            <g transform="translate(104 224) rotate(-16)">
              <ellipse cx="0" cy="-14" rx="31" ry="44" transform="rotate(-22)" fill="url(#kjclaw)"/>
              <ellipse cx="34" cy="16" rx="27" ry="38" transform="rotate(26)" fill="url(#kjclaw)"/>
            </g>
          </g>
          <g transform="translate(512,0) scale(-1,1)">
            <path d="M170 318 C150 300 136 282 128 262" stroke="#e2590b" stroke-width="30" stroke-linecap="round" fill="none"/>
            <g transform="translate(104 224) rotate(-16)">
              <ellipse cx="0" cy="-14" rx="31" ry="44" transform="rotate(-22)" fill="url(#kjclaw)"/>
              <ellipse cx="34" cy="16" rx="27" ry="38" transform="rotate(26)" fill="url(#kjclaw)"/>
            </g>
          </g>
          <ellipse cx="256" cy="304" rx="136" ry="116" fill="url(#kjshell)"/>
          <path d="M206 246 C222 262 240 270 256 270 C272 270 290 262 306 246" stroke="#c2410c" stroke-opacity="0.28" stroke-width="7" stroke-linecap="round" fill="none"/>
          <path d="M182 300 C202 316 226 324 256 324 C286 324 310 316 330 300" stroke="#ffffff" stroke-opacity="0.4" stroke-width="6" stroke-linecap="round" fill="none"/>
          <ellipse cx="206" cy="264" rx="76" ry="52" transform="rotate(-26 206 264)" fill="url(#kjshine)"/>
          <rect x="192" y="196" width="24" height="40" rx="12" fill="#e2590b"/><rect x="296" y="196" width="24" height="40" rx="12" fill="#e2590b"/>
          <circle cx="204" cy="216" r="34" fill="#fffaf0"/><circle cx="308" cy="216" r="34" fill="#fffaf0"/>
          <circle cx="211" cy="223" r="18" fill="#4a1d0f"/><circle cx="301" cy="223" r="18" fill="#4a1d0f"/>
          <circle cx="205" cy="215" r="7" fill="#ffffff"/><circle cx="295" cy="215" r="7" fill="#ffffff"/>
          <ellipse cx="170" cy="330" rx="24" ry="14" fill="#fdba74" opacity="0.75"/><ellipse cx="342" cy="330" rx="24" ry="14" fill="#fdba74" opacity="0.75"/>
          <path d="M226 330 Q241 348 256 336 Q271 348 286 330" stroke="#7c2d12" stroke-width="7" stroke-linecap="round" fill="none"/>
          <path d="M214 148 L214 112 L238 132 L256 100 L274 132 L298 112 L298 148 Z" fill="url(#kjgold)" stroke="#b45309" stroke-width="5" stroke-linejoin="round"/>
          <circle cx="214" cy="106" r="7" fill="#fef9c3" stroke="#b45309" stroke-width="3"/><circle cx="298" cy="106" r="7" fill="#fef9c3" stroke="#b45309" stroke-width="3"/><circle cx="256" cy="94" r="8" fill="#fef9c3" stroke="#b45309" stroke-width="3"/>
        </svg>
      </div>
      <div class="lg-card">
        <div class="lg-card-head"><h2>安全登录</h2><span class="lg-badge">v3.1 · 多因子认证</span></div>
        <div class="lg-tabs" role="tablist" aria-label="登录方式">
          <button class="lg-tab is-on" data-tab="adm" onclick="lgTab('adm')">管理员</button>
          <button class="lg-tab" data-tab="qr" onclick="lgTab('qr')">扫码登录</button>
          <button class="lg-tab" data-tab="sms" onclick="lgTab('sms')">手机登录</button>
          <button class="lg-tab" data-tab="bio" onclick="lgTab('bio')">生物识别</button>
        </div>
        <div id="lgp-qr" class="lg-pane hidden">
          <div class="lg-qr-wrap">
            <div class="lg-qr" id="lg-qr" role="img" aria-label="登录二维码"></div>
            <div class="lg-qr-scan"></div>
            <div class="lg-qr-state hidden" id="lg-qr-state"></div>
          </div>
          <p class="lg-qr-tip" id="lg-qr-tip">请使用 <b>微信</b> 或 <b>鲲鉴智策 App</b> 扫一扫登录</p>
          <div class="lg-qr-bar">
            <span id="lg-qr-count">二维码有效 · <b>60</b>s</span>
            <button onclick="lgQrStart()">刷新二维码</button>
          </div>
          <div class="lg-divide"><span>或使用社交账号快捷登录</span></div>
          <div class="lg-social">
            <button class="lg-soc s-wechat" onclick="lgSocial('wechat')" title="微信授权登录">
              <span class="lg-soc-ico"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.3 4C5.5 4 2.4 6.6 2.4 9.8c0 1.9 1 3.5 2.7 4.6l-.7 2.2 2.5-1.3c.7.2 1.4.3 2.2.3h.4a5.3 5.3 0 0 1-.2-1.5c0-3.1 2.9-5.6 6.5-5.6h.4C15.6 6 12.7 4 9.3 4Zm-2.5 3a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Zm5 0a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Z"/><path d="M21.6 14.1c0-2.7-2.6-4.9-5.8-4.9s-5.8 2.2-5.8 4.9 2.6 4.9 5.8 4.9c.7 0 1.3-.1 1.9-.3l2.2 1.2-.6-2c1.4-.9 2.3-2.3 2.3-3.8Zm-7.6-.9a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6Zm3.6 0a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6Z"/></svg></span>
              <i>微信</i></button>
            <button class="lg-soc s-qq" onclick="lgSocial('qq')" title="QQ授权登录">
              <span class="lg-soc-ico"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.6c-3 0-5.4 2.4-5.4 5.6 0 .6 0 1.2.2 1.7-.8 1.3-2 3.4-2.4 5.2-.3 1.5.1 2.2.5 2.3.5.1 1.3-.6 2-1.7.2.6.6 1.2 1 1.7-.9.4-1.5 1-1.4 1.6.2 1 2.1 1.3 3.4.8.5.4 1.3.6 2.1.6s1.6-.2 2.1-.6c1.3.5 3.2.2 3.4-.8.1-.6-.5-1.2-1.4-1.6.4-.5.8-1.1 1-1.7.7 1.1 1.5 1.8 2 1.7.4-.1.8-.8.5-2.3-.4-1.8-1.6-3.9-2.4-5.2.2-.5.2-1.1.2-1.7 0-3.2-2.4-5.6-5.4-5.6Z"/></svg></span>
              <i>QQ</i></button>
            <button class="lg-soc s-weibo" onclick="lgSocial('weibo')" title="微博授权登录">
              <span class="lg-soc-ico"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10.3 19.5c-3.7.4-6.9-1.3-7.2-3.7-.3-2.4 2.4-4.8 6.1-5.2 3.7-.4 6.9 1.3 7.2 3.7.3 2.4-2.4 4.8-6.1 5.2Zm-1.5-6.4c-1.9.3-3.3 1.5-3.1 2.7.2 1.2 1.9 1.9 3.8 1.6 1.9-.3 3.3-1.5 3.1-2.7-.2-1.2-1.9-1.9-3.8-1.6Zm.7 2.7a.7.7 0 1 1-1.4.2.7.7 0 0 1 1.4-.2ZM17.5 4.3a5 5 0 0 0-4.8-1.3.9.9 0 0 0 .5 1.7 3.2 3.2 0 0 1 3.8 4.2.9.9 0 0 0 1.7.6 5 5 0 0 0-1.2-5.2Zm-2.4 2a2.2 2.2 0 0 0-2.1-.6.8.8 0 0 0 .4 1.5c.4-.1.8 0 1 .4.3.3.3.7.2 1.1a.8.8 0 0 0 1.5.5 2.6 2.6 0 0 0-1-2.9Z"/></svg></span>
              <i>微博</i></button>
          </div>
        </div>

        <div id="lgp-sms" class="lg-pane hidden">
          <label class="lg-label">手机号</label>
          <div class="lg-input-wrap">
            <span class="lg-input-ico">📱</span>
            <input id="lg-phone" class="lg-input" type="tel" maxlength="11" placeholder="请输入 11 位手机号" inputmode="numeric" autocomplete="tel">
          </div>
          <label class="lg-label" style="margin-top:12px">短信验证码</label>
          <div class="lg-sms-row">
            <input id="lg-code" class="lg-input" maxlength="6" placeholder="6 位验证码" inputmode="numeric" onkeydown="if(event.key==='Enter')lgSmsLogin()">
            <button id="lg-send" class="lg-send" onclick="lgSendSms()">获取验证码</button>
          </div>
          <p id="lg-sms-msg" class="hidden text-sm"></p>
          <button onclick="lgSmsLogin()" class="lg-btn" style="margin-top:14px">登 录</button>
          <p class="lg-foot-tip">未注册的手机号将自动创建访客账号（演示环境）</p>
        </div>

        <div id="lgp-bio" class="lg-pane hidden">
          <button class="lg-bio" onclick="lgFingerprint()" id="lg-fp">
            <span class="lg-bio-ring"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
              <path d="M12 3.5c-4.7 0-8.5 3.8-8.5 8.5 0 1.6.4 3 1.2 4.3"/><path d="M12 6.6c-3 0-5.4 2.4-5.4 5.4 0 2 .8 3.4 2.2 4.6"/><path d="M12 9.7c-1.3 0-2.3 1-2.3 2.3 0 1.6.6 2.9 1.6 3.9"/><path d="M12 12v3.4c0 1.6.4 2.9 1.2 4"/><path d="M14.6 7.9c1.7 1 2.8 2.8 2.8 4.9 0 1.9-.4 3.5-1.3 5"/><path d="M17.9 5.4A9 9 0 0 1 20.5 12c0 1.5-.3 2.9-.9 4.2"/></svg></span>
            <b>指纹识别登录</b><i>触碰设备指纹传感器 · 兼容 Windows Hello / Touch ID</i>
            <em id="lg-fp-state">点击开始</em>
          </button>
          <button class="lg-bio" onclick="lgFaceStart()" id="lg-face">
            <span class="lg-bio-ring"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
              <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/>
              <path d="M9 10h.01M15 10h.01"/><path d="M9.2 14.2a3.6 3.6 0 0 0 5.6 0"/></svg></span>
            <b>人脸识别登录</b><i>注视摄像头完成活体检测 · 人脸数据不出本机</i>
            <em id="lg-face-state">点击开始</em>
          </button>
          <div id="lg-cam" class="lg-cam hidden">
            <video id="lg-video" autoplay playsinline muted></video>
            <div class="lg-cam-frame"></div>
            <div class="lg-cam-line"></div>
            <p id="lg-cam-tip">请正对镜头 · 保持光线充足 · 眨眨眼</p>
          </div>
          <p id="lg-bio-msg" class="hidden text-sm"></p>
        </div>

        <div id="lgp-adm" class="lg-pane">
          <div class="lg-adm-note">
            <span class="lg-adm-ico">🔐</span>
            <div><b>评审专用通道</b>：账号与密码已预填，点击下方按钮即可<b>一键进入管理员视角</b>，
            可直接查看全部功能模块、账号管理与数据权限配置，无需扫码或等待验证码。</div>
          </div>
          <label class="lg-label">管理员账号</label>
          <div class="lg-input-wrap">
            <span class="lg-input-ico">👤</span>
            <input id="lg-adm-user" class="lg-input" value="admin" autocomplete="username" spellcheck="false" placeholder="请输入管理员账号" onkeydown="if(event.key==='Enter')lgAdminLogin()">
          </div>
          <label class="lg-label" style="margin-top:12px">登录密码</label>
          <div class="lg-input-wrap">
            <span class="lg-input-ico">🔑</span>
            <input id="lg-adm-pass" class="lg-input" value="admin123" autocomplete="current-password" spellcheck="false" placeholder="请输入登录密码" onkeydown="if(event.key==='Enter')lgAdminLogin()">
          </div>
          <p id="lg-adm-msg" class="hidden text-sm"></p>
          <button id="lg-adm-btn" class="lg-btn lg-adm-btn" style="margin-top:14px" onclick="lgAdminLogin()">一键登录管理员账号</button>
        </div>

        <label class="lg-check lg-terms"><input id="lg-terms" type="checkbox" checked> 已阅读并同意《服务协议》与《隐私政策》</label>
      </div>
      <p class="lg-copyright">KUNJIAN · Explainable Forecasting & Decision Platform</p>
    </div>
  </div>
</div>

<div id="app" class="hidden">
  <aside id="app-sidebar" aria-label="主导航">
    <div class="sb-brand">
      <div class="sb-logo">
        <svg width="38" height="38" viewBox="0 0 512 512" fill="none" aria-hidden="true">
          <ellipse cx="256" cy="304" rx="136" ry="112" fill="#fb923c"/>
          <path d="M206 246 C222 262 240 270 256 270 C272 270 290 262 306 246" stroke="#c2410c" stroke-opacity=".3" stroke-width="8" fill="none" stroke-linecap="round"/>
          <circle cx="204" cy="212" r="32" fill="#fffaf0"/><circle cx="308" cy="212" r="32" fill="#fffaf0"/>
          <circle cx="211" cy="219" r="17" fill="#4a1d0f"/><circle cx="301" cy="219" r="17" fill="#4a1d0f"/>
          <circle cx="205" cy="211" r="6" fill="#fff"/><circle cx="295" cy="211" r="6" fill="#fff"/>
          <path d="M214 150 L214 116 L238 136 L256 104 L274 136 L298 116 L298 150 Z" fill="#fcd34d" stroke="#b45309" stroke-width="5" stroke-linejoin="round"/>
          <path d="M170 322 C150 302 138 284 130 264" stroke="#ea580c" stroke-width="26" stroke-linecap="round"/>
          <path d="M342 322 C362 302 374 284 382 264" stroke="#ea580c" stroke-width="26" stroke-linecap="round"/>
        </svg>
      </div>
      <div class="min-w-0"><h1>鲲鉴智策</h1><p>Explainable Forecasting</p></div>
    </div>
    <nav id="sb-nav" aria-label="功能导航"></nav>
    <div class="sb-foot">
      <div class="sb-user">
        <div class="sb-ava" id="avatar">A</div>
        <div class="min-w-0"><b id="current-user">—</b><span id="current-role">—</span></div>
      </div>
      <button onclick="doLogout()" class="sb-logout"><svg class="k-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.8 4.2h3.6a1.4 1.4 0 0 1 1.4 1.4v12.8a1.4 1.4 0 0 1-1.4 1.4h-3.6"/><path d="M10 8.2 6.2 12l3.8 3.8"/><path d="M6.4 12h9.4"/></svg> 退出登录</button>
    </div>
  </aside>
  <div id="sb-mask" class="hidden" onclick="sbClose()"></div>

  <div id="app-wrap">
    <header id="app-header" class="no-print">
      <button id="hd-burger" onclick="sbToggle()" aria-label="菜单">☰</button>
      <div class="min-w-0">
        <div class="hd-title" id="hd-title">决策总览</div>
        <div class="hd-sub" id="hd-sub">全链路经营态势</div>
      </div>
      <div class="flex-1"></div>
      <button class="hd-cmd" onclick="openPalette()" title="命令面板（Ctrl / ⌘ + K）">
        <span><svg class="k-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.2"/><path d="M15.4 15.4 20.4 20.4"/></svg></span><span class="hd-cmd-txt">快速跳转 / 执行</span><kbd>K</kbd>
      </button>
      <span class="hd-live hidden sm:inline-flex"><i></i><span id="hd-live">系统在线</span></span>
      <button class="hd-ai" onclick="nlToggle()" title="唤起秦思智能体"><svg class="k-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2 13.7 8l4.8 1.7-4.8 1.7L12 16.2l-1.7-4.8L5.5 9.7 10.3 8z"/><path d="M18.2 15.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/></svg><span class="hidden sm:inline"> 智能体</span></button>
    </header>

    <main id="app-main">
      <section id="page-home" class="hidden"></section>

      <section id="page-docean" class="hidden"></section>

      <section id="page-forecast" class="hidden">
        <div class="page-hero">
          <div class="ph-main">
            <span class="ph-kicker">FORECAST ENGINE</span>
            <h2>智能销量预测</h2>
            <p>七个深度时序模型 + 误差倒数融合，在浏览器内完成训练、测试集评估与择优；预测值同时附带置信区间与逐日归因。</p>
            <div class="ph-chips">
              <span>模型原生实现</span><span>分片训练不冻屏</span><span>固定种子可复现</span><span>零数据上传</span>
            </div>
          </div>
          <div class="ph-side">
            <div class="ph-side-row"><span>候选模型</span><b>9</b></div>
            <div class="ph-side-row"><span>评估协议</span><b>三分集 70/15/15</b></div>
            <div class="ph-side-row"><span>归因机制</span><b>TimeSliver 2³</b></div>
          </div>
        </div>

        <div class="card mb-4">
          <div class="card-head">
            <h3>① 预测任务配置</h3>
            <span class="card-sub">数据区间自动锚定最新送货日，不依赖系统时间</span>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div><label class="field-label">预测指标</label>
              <select id="fc-metric" class="field">
                <option value="amount">每日销售金额（元）</option>
                <option value="qty">每日销售数量</option>
              </select></div>
            <div><label class="field-label">客户范围</label>
              <select id="fc-customer" class="field"><option value="">全部客户</option></select></div>
            <div><label class="field-label">品名范围</label>
              <select id="fc-product" class="field"><option value="">全部品名</option></select></div>
            <div><label class="field-label">预测步长</label>
              <select id="fc-horizon" class="field">
                <option value="7">未来 7 天</option>
                <option value="14">未来 14 天</option>
                <option value="30">未来 30 天</option>
              </select></div>
            <div><label class="field-label">训练档位</label>
              <select id="fc-quality" class="field">
                <option value="fast">快速 · 约 1 分钟</option>
                <option value="std" selected>标准 · 约 2 分钟</option>
                <option value="fine">精细 · 约 4 分钟</option>
              </select></div>
          </div>
          <div class="flex items-center gap-3 mt-4 flex-wrap">
            <button onclick="runForecast()" id="fc-run" class="btn btn-primary">▶ 开始预测</button>
            <button onclick="exportForecast()" class="btn btn-ghost hidden" id="fc-export-btn">导出预测 Excel</button>
            <span id="fc-status" class="text-xs text-slate-500"></span>
          </div>
          <div id="fc-progress-wrap" class="hidden mt-4">
            <div class="prog"><i id="fc-progress" style="width:0%"></i></div>
            <p class="text-xs text-slate-400 mt-1.5">训练分片执行中 · <span id="fc-progress-text"></span></p>
          </div>
        </div>

        <div id="fc-result" class="hidden">
          <div id="fc-kpis" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"></div>

          <div class="card mb-4">
            <div class="card-head">
              <h3>② 模型三集对比（验证集选型 · 测试集复核）</h3>
              <span class="card-sub">训练 70% 拟合参数 · 验证 15% 选型与早停 · 测试 15% 只算一次 · 选型只看验证 WAPE，测试列是"没见过的新数据"上的真实水平</span>
            </div>
            <div class="table-wrap">
              <table class="data-table min-w-[860px]">
                <thead><tr>
                  <th class="text-left">模型</th><th class="text-left">类别</th>
                  <th class="text-right">MAE</th><th class="text-right">RMSE</th><th class="text-right">验证 WAPE</th><th class="text-right">测试 WAPE</th>
                  <th class="text-right">sMAPE(%)</th><th class="text-right">MASE</th><th class="text-right">R²</th>
                  <th class="text-right">DM p</th><th class="text-center">结论</th>
                </tr></thead>
                <tbody id="fc-model-table"></tbody>
              </table>
            </div>
            <p class="table-note">DM p：Diebold–Mariano 检验（L1 损失差分 + Newey–West 方差）相对推荐模型的 p 值，<b class="text-teal-600">* 表示 p&lt;0.05 差异显著</b>；p 越大说明两者精度差异越不显著。MASE 以"上一步真实值"为基准，&lt;1 表示优于朴素预测。</p>
            <p class="table-note" id="fc-baseline-note" style="margin-top:4px"></p>
          </div>

          <div class="card mb-4">
            <div class="card-head">
              <h3>③ 拟合与训练过程</h3>
              <span class="card-sub">左：测试集逐日误差对比　右：LSTM 训练损失收敛</span>
            </div>
            <div class="grid md:grid-cols-2 gap-5">
              <div><canvas id="mdl-mape" class="w-full"></canvas></div>
              <div><canvas id="mdl-loss" class="w-full"></canvas></div>
            </div>
          </div>

          <div class="card mb-4">
            <div class="card-head">
              <h3>④ 模型机制透视</h3>
              <span class="card-sub">打开黑箱：注意力落在哪、门控如何分工、频域滤波改变了什么</span>
            </div>
            <p class="card-desc">PhaseFormer <b>频带注意力极坐标轮</b>（半径=频带幅值，色相=相位，底部为频带间注意力热力）｜ MixLinear <b>专家门控环形图</b>（softmax 实时权重）｜ FreqLite <b>幅频滤波前后对比</b> —— 均由模型前向传播实时计算，非示意图。</p>
            <div class="grid md:grid-cols-3 gap-5">
              <div><h4 class="mini-title">① PhaseFormer 频带注意力</h4><canvas id="mech-pf" class="w-full"></canvas></div>
              <div><h4 class="mini-title">② MixLinear 专家门控</h4><canvas id="mech-ml" class="w-full"></canvas></div>
              <div><h4 class="mini-title">③ FreqLite 频域滤波</h4><canvas id="mech-fl" class="w-full"></canvas></div>
            </div>
          </div>

          <div class="card mb-4">
            <div class="card-head">
              <h3>⑤ 历史与预测完整曲线</h3>
              <span class="card-sub">① 测试集验证：黑线为真实值，彩线为各模型测试集预测；② 未来逐日预测与置信区间</span>
            </div>
            <div id="fc-chart" class="w-full overflow-x-auto"></div>
          </div>

          <div class="card mb-4" id="fc-do-link-card">
            <div class="card-head">
              <h3>⑤.5 溶氧约束下的销售兑现（跨模块联动）</h3>
              <span class="card-sub">销售预测 → 塘口可供货能力：溶氧风险按存活率与出塘节奏折算成"可兑现系数"，不覆盖原预测，只给可兑现口径</span>
            </div>
            <div id="fc-do-link"><p class="card-desc">运行预测后自动读取「溶氧预警中心」当前风险档位，给出可兑现销量与备货修正建议。</p></div>
          </div>

          <div class="card mb-4">
            <div class="card-head">
              <h3>⑥ 未来预测明细</h3>
              <span class="card-sub" id="fc-best-note"></span>
            </div>
            <div class="table-wrap">
              <table class="data-table min-w-[680px]">
                <thead id="fc-future-head"></thead>
                <tbody id="fc-future-body"></tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-head card-head-wrap">
              <div>
                <h3>⑦ 预测解释与归因</h3>
                <span class="card-sub">TimeSliver 时间切片归因（2³=8 联盟闭式 Shapley）+ 逐日精确 SHAP（2⁷=128 联盟）对照</span>
              </div>
              <span class="pill pill-gradient">TimeSliver · 效率性严格成立</span>
            </div>
            <div id="xai-summary"></div>
            <div id="xai-agree" class="grid grid-cols-2 md:grid-cols-4 gap-2.5 mt-3"></div>
            <div class="mt-5">
              <h4 class="mini-title">① TimeSliver 时间片段贡献分解 <em>红=推高预测，绿=拉低预测</em></h4>
              <canvas id="xai-shap" class="w-full"></canvas>
            </div>
            <div class="mt-5">
              <h4 class="mini-title">② 归因热力图 <em>行=最近 7 个预测起点，列=窗口内历史日</em></h4>
              <canvas id="xai-heat" class="w-full"></canvas>
            </div>
            <div class="mt-5">
              <h4 class="mini-title">③ 贡献强度立体柱 <em>零线以上=推高，以下=拉低</em></h4>
              <canvas id="xai-3d" class="w-full"></canvas>
            </div>
            <div class="grid md:grid-cols-2 gap-5 mt-5">
              <div><h4 class="mini-title">④ 时间敏感度 <em>模型对各历史日的依赖强度</em></h4><canvas id="xai-saliency" class="w-full"></canvas></div>
              <div><h4 class="mini-title">⑤ 星期周期效应 <em>日均销量按星期分布</em></h4><canvas id="xai-dow" class="w-full"></canvas></div>
            </div>
            <div class="mt-5">
              <h4 class="mini-title">⑥ 测试集置信区间 <em id="xai-bt-note"></em></h4>
              <canvas id="xai-backtest" class="w-full"></canvas>
            </div>
            <div class="flex gap-3 mt-5 flex-wrap">
              <button onclick="exportXAI()" class="btn btn-primary">导出解读报告 Excel</button>
              <button onclick="saveXAIPng()" class="btn btn-ghost">保存归因长图 PNG</button>
              <button onclick="switchTab('eval')" class="btn btn-ghost">进入评估中心 →</button>
            </div>
          </div>
        </div>
      </section>

      <section id="page-eval" class="hidden"></section>

      <section id="page-report" class="hidden">
        <div class="card toolbar mb-4 no-print">
          <div class="min-w-0">
            <b class="text-sm text-slate-800">把数据变成经营判断</b>
            <p class="text-xs text-slate-500 mt-0.5">结构洞察 · 智能备货 · 可打印报告</p>
          </div>
          <div class="flex-1"></div>
          <button onclick="genReport()" class="btn btn-primary">生成经营报告</button>
          <button onclick="exportReport()" class="btn btn-ghost hidden" id="rp-export-btn" data-perm="data_export">导出 Excel</button>
          <button onclick="window.print()" class="btn btn-ghost">打印 / PDF</button>
        </div>
        <div id="report-content"></div>
        <div id="advice-box"></div>
      </section>

      <section id="page-records" class="hidden">
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          <div class="kpi-card"><div class="kpi-ico" style="background:linear-gradient(135deg,#0f766e,#14b8a6)">📋</div>
            <div><p class="kpi-lab">总记录数</p><p id="stat-count" class="kpi-val">0</p></div></div>
          <div class="kpi-card"><div class="kpi-ico" style="background:linear-gradient(135deg,#0d9488,#2dd4bf)">💰</div>
            <div><p class="kpi-lab">总金额（元）</p><p id="stat-amount" class="kpi-val text-teal-600">0.00</p></div></div>
          <div class="kpi-card"><div class="kpi-ico" style="background:linear-gradient(135deg,#0284c7,#38bdf8)">🤝</div>
            <div><p class="kpi-lab">客户数</p><p id="stat-customers" class="kpi-val">0</p></div></div>
          <div class="kpi-card"><div class="kpi-ico" style="background:linear-gradient(135deg,#059669,#34d399)">📈</div>
            <div><p class="kpi-lab">本月金额（元）</p><p id="stat-month" class="kpi-val text-emerald-600">0.00</p></div></div>
        </div>
        <div class="card mb-4 toolbar no-print">
          <button onclick="openEditor()" class="btn btn-primary" data-perm="record_edit">＋ 新增送货记录</button>
          <button onclick="exportRecords()" class="btn btn-soft" data-perm="data_export">导出 Excel</button>
          <div class="flex-1"></div>
          <select id="f-customer" onchange="renderRecords()" class="field w-auto max-w-[190px]"></select>
          <input id="f-month" type="month" onchange="renderRecords()" class="field w-auto">
          <input id="f-search" placeholder="搜索单号 / 品名…" oninput="renderRecords()" class="field w-44">
          <button onclick="clearFilters('records')" class="text-btn">清空</button>
        </div>
        <div class="card table-card">
          <div class="table-wrap">
            <table class="data-table min-w-[940px]">
              <thead><tr>
                <th class="text-left">送货日期</th><th class="text-left">送货单号</th><th class="text-left">订单编号</th>
                <th class="text-left">客户</th><th class="text-left">品名</th><th class="text-left">规格</th>
                <th class="text-right">数量</th><th class="text-center">单位</th><th class="text-right">单价</th>
                <th class="text-right">金额</th><th class="text-center no-print">操作</th>
              </tr></thead>
              <tbody id="records-body"></tbody>
            </table>
          </div>
          <div id="records-empty" class="hidden empty-state">暂无送货记录，点击「新增送货记录」开始录入</div>
        </div>
      </section>

      <section id="page-reconcile" class="hidden">
        <div class="card mb-4 toolbar no-print">
          <select id="r-customer" onchange="renderReconcile()" class="field w-auto max-w-[230px]"></select>
          <input id="r-month" type="month" onchange="renderReconcile()" class="field w-auto">
          <label class="check-inline"><input id="r-unpaid" type="checkbox" onchange="renderReconcile()"> 仅看未结</label>
          <div class="flex-1"></div>
          <button onclick="exportReconcileYear()" class="btn btn-soft" data-perm="data_export">导出年度汇总</button>
          <button onclick="exportReconcile()" class="btn btn-primary" data-perm="data_export">导出对账单</button>
          <button onclick="window.print()" class="btn btn-ghost">打印</button>
        </div>
        <div id="reconcile-content"></div>
      </section>

      <section id="page-customers" class="hidden">
        <div class="card mb-4 toolbar no-print">
          <button onclick="openCustomerEditor()" class="btn btn-primary" data-perm="customer_edit">＋ 新增客户</button>
          <input id="c-search" placeholder="搜索客户名称 / 联系人…" oninput="renderCustomers()" class="field w-56 ml-auto">
        </div>
        <div class="grid md:grid-cols-2 gap-4 mb-4">
          <div class="card">
            <div class="card-head"><h3>🕸️ 客户价值雷达</h3></div>
            <p class="card-desc">TOP 5 客户六维画像：采购规模 / 购买频次 / 月均采购 / 复购黏性 / 品类广度 / 近期活跃度（按全部送货数据归一化实时计算）</p>
            <canvas id="cu-radar" class="w-full"></canvas>
          </div>
          <div class="card">
            <div class="card-head"><h3>🍯 客户消费蜂窝热力</h3></div>
            <p class="card-desc">TOP 6 客户 × 最近 6 个月采购金额强度（六边形矩阵，色越暖金额占比越高）</p>
            <canvas id="cu-hex" class="w-full"></canvas>
          </div>
        </div>
        <div class="card table-card">
          <div class="table-wrap">
            <table class="data-table min-w-[780px]">
              <thead><tr>
                <th class="text-left">排名 · 客户名称</th><th class="text-center">等级</th><th class="text-left">联系人</th>
                <th class="text-left">电话</th><th class="text-right">累计笔数</th><th class="text-right">累计金额（元）</th>
                <th class="text-right">月均采购</th><th class="text-left">最近下单</th><th class="text-left">偏好品名 TOP3</th>
                <th class="text-center no-print">操作</th>
              </tr></thead>
              <tbody id="customers-body"></tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="page-data" class="hidden">
        <div class="grid md:grid-cols-2 gap-4">
          <div class="card md:col-span-2">
            <div class="card-head"><h3>📦 数据概览</h3><span class="card-sub">全部指标由当前数据集实时计算</span></div>
            <div id="data-overview" class="grid grid-cols-3 md:grid-cols-6 gap-3"></div>
          </div>
          <div class="card md:col-span-2">
            <div class="card-head"><h3>🧠 数据健康雷达 · 🍯 销售密度蜂窝</h3></div>
            <p class="card-desc">左：六维数据质量体检（完整性 / 唯一性 / 数量·价格有效性 / 日期规范性 / 品类丰富度）；右：最近 8 周 × 星期几的销售金额密度，识别旺淡节律。</p>
            <div class="grid md:grid-cols-2 gap-4">
              <canvas id="dt-radar" class="w-full"></canvas>
              <canvas id="dt-hex" class="w-full"></canvas>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>🩺 数据体检</h3></div>
            <p class="card-desc">一键检查重复单号、数量/单价异常、缺失字段与日期格式问题，保障预测数据质量。</p>
            <button onclick="checkData()" class="btn btn-soft">开始体检</button>
            <div id="data-check-result" class="text-sm mt-3 max-h-44 overflow-y-auto"></div>
          </div>
          <div class="card">
            <div class="card-head"><h3>账号与密码</h3></div>
            <p class="card-desc">修改当前登录账号 <b id="pwd-user" class="text-slate-700"></b> 的密码。</p>
            <div class="space-y-2 max-w-xs">
              <input id="pwd-old" type="password" class="field" placeholder="当前密码">
              <input id="pwd-new" type="password" class="field" placeholder="新密码（至少 6 位）">
              <input id="pwd-new2" type="password" class="field" placeholder="确认新密码">
              <button onclick="changePassword()" class="btn btn-soft">修改密码</button>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h3>导出备份</h3></div>
            <p class="card-desc">将全部数据（送货记录、客户、对账状态）导出为 JSON，可存档或迁移到其他电脑。</p>
            <button onclick="exportBackup()" class="btn btn-primary">导出 JSON 备份</button>
          </div>
          <div class="card" data-perm="data_import">
            <div class="card-head"><h3>导入备份</h3></div>
            <p class="card-desc">从 JSON 备份恢复数据。⚠️ 将覆盖当前全部数据，请先导出备份。</p>
            <input type="file" id="import-file" accept=".json" onchange="importBackup(this)" class="text-sm">
          </div>
          <div class="card" data-perm="data_import">
            <div class="card-head"><h3>导入 Excel 送货明细</h3></div>
            <p class="card-desc">支持列：送货日期 / 送货单号 / 订单编号 / 客户 / 品名 / 规格 / 数量 / 单位 / 单价</p>
            <button onclick="downloadTpl()" class="link-btn mb-2">⬇ 下载导入模板</button>
            <input type="file" id="excel-file" accept=".xlsx,.xls,.csv" onchange="importExcel(this)" class="text-sm">
            <p id="excel-result" class="text-sm mt-2"></p>
          </div>
          <div id="danger-clear-card" class="card danger-card">
            <div class="card-head"><h3 class="text-red-600">清空全部数据</h3></div>
            <p class="card-desc">删除所有送货记录和客户，操作不可恢复，请先备份！</p>
            <button id="btn-clear-all" onclick="clearAllData()" class="btn btn-danger">清空全部数据</button>
          </div>
        </div>
      </section>

      <section id="page-perm" class="hidden"></section>

      <section id="page-users" class="hidden">
        <div class="card mb-4">
          <div class="card-head"><h3>👥 账号管理</h3><span class="card-sub">仅管理员（老板）可维护账号</span></div>
          <p class="card-desc">评审也可在登录页自助注册（注册后为只读的访客角色）。单机版无后端，权限作界面层与调用层双重约束。</p>
          <div class="grid grid-cols-2 md:grid-cols-5 gap-2">
            <input id="nu-user" placeholder="登录账号" class="field">
            <input id="nu-name" placeholder="姓名（可选）" class="field">
            <input id="nu-pass" type="password" placeholder="初始口令（≥6 位）" class="field">
            <select id="nu-role" class="field"><option value="访客">访客（只读）</option><option value="分析员">分析员（模型与分析）</option><option value="经理">经理（业务全流程）</option><option value="老板">老板（管理员）</option></select>
            <button onclick="adminAddUser()" class="btn btn-primary">＋ 新增账号</button>
          </div>
        </div>
        <div class="card"><div id="user-table" class="overflow-x-auto text-sm"></div></div>
      </section>
    </main>

    <footer class="app-footer no-print">
      <span>🦀 鲲鉴智策 · 可解释时序预测与决策平台</span>
      <span class="dot">·</span><span>TimeSliver · 七模型 · XAI</span>
      <span class="dot">·</span><span>浏览器端本地计算</span>
    </footer>
  </div>
</div>

<div id="editor-modal" class="hidden modal-mask no-print">
  <div class="modal-box max-w-4xl">
    <div class="modal-head"><h3 id="editor-title">新增送货记录</h3><button onclick="closeEditor()" class="modal-x">✕</button></div>
    <div class="modal-body">
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div><label class="field-label">客户名称 *</label>
          <input id="e-customer" list="customer-list" class="field mt-1" placeholder="输入或选择客户"><datalist id="customer-list"></datalist></div>
        <div><label class="field-label">送货日期 *</label><input id="e-date" type="date" class="field mt-1"></div>
        <div><label class="field-label">送货单号</label><input id="e-delivery-no" class="field mt-1" placeholder="如 181650"></div>
        <div><label class="field-label">订单编号</label><input id="e-order-no" class="field mt-1" placeholder="如 20250825003"></div>
      </div>
      <div class="flex items-center justify-between mb-2">
        <p class="text-sm font-bold text-slate-600">产品明细</p>
        <button onclick="addDetailRow()" class="link-btn">＋ 添加一行</button>
      </div>
      <div class="table-wrap">
        <table class="data-table min-w-[660px]">
          <thead><tr>
            <th class="text-left">品名</th><th class="text-left">规格</th><th class="text-right w-20">数量</th>
            <th class="text-center w-16">单位</th><th class="text-right w-24">单价</th><th class="text-right w-24">金额</th><th class="w-8"></th>
          </tr></thead>
          <tbody id="detail-body"></tbody>
        </table>
      </div>
      <div class="text-right mt-3 text-sm">合计金额：<span id="editor-total" class="text-xl font-bold text-teal-600">0.00</span> 元</div>
    </div>
    <div class="modal-foot">
      <button onclick="closeEditor()" class="btn btn-ghost">取消</button>
      <button onclick="saveRecord()" class="btn btn-primary">保存</button>
    </div>
  </div>
</div>

<div id="customer-modal" class="hidden modal-mask no-print">
  <div class="modal-box max-w-md">
    <div class="modal-head"><h3 id="customer-modal-title">新增客户</h3><button onclick="closeCustomerEditor()" class="modal-x">✕</button></div>
    <div class="modal-body space-y-3">
      <div><label class="field-label">客户名称 *</label><input id="cu-name" class="field mt-1"></div>
      <div><label class="field-label">联系人</label><input id="cu-contact" class="field mt-1"></div>
      <div><label class="field-label">电话</label><input id="cu-phone" class="field mt-1"></div>
      <div><label class="field-label">备注</label><input id="cu-note" class="field mt-1"></div>
      <div><label class="field-label">客户等级</label>
        <select id="cu-level" class="field mt-1"><option>普通</option><option>重要</option><option>VIP</option></select></div>
    </div>
    <div class="modal-foot">
      <button onclick="closeCustomerEditor()" class="btn btn-ghost">取消</button>
      <button onclick="saveCustomer()" class="btn btn-primary" data-write="customer_edit">保存</button>
    </div>
  </div>
</div>

<div id="cmd-palette" class="hidden modal-mask no-print">
  <div class="cmd-box">
    <div class="cmd-input-wrap"><span><svg class="k-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.2"/><path d="M15.4 15.4 20.4 20.4"/></svg></span><input id="cmd-input" placeholder="输入页面、动作或关键词…" autocomplete="off"><kbd>ESC</kbd></div>
    <div id="cmd-list" class="cmd-list"></div>
    <div class="cmd-foot">↑↓ 选择 · Enter 执行 · ESC 关闭</div>
  </div>
</div>

<button id="nl-fab" onclick="nlToggle()" title="秦思智能体 · 对话查数据" style="display:none">
  <svg viewBox="0 0 72 50" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs><linearGradient id="nlFishG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2dd4bf"/><stop offset="1" stop-color="#0ea5e9"/></linearGradient></defs>
    <circle class="nl-bub" cx="16" cy="9" r="2.2" fill="#7dd3fc" opacity=".6"/>
    <circle class="nl-bub" cx="22" cy="5" r="1.4" fill="#7dd3fc" opacity=".45" style="animation-delay:.7s"/>
    <path class="nl-tail" d="M52 25 L68 13 Q63.5 25 68 37 Z" fill="#f59e0b"/>
    <path d="M28 11 Q36 2 44 11 Q38 8.5 32 13.5 Z" fill="#0d9488"/>
    <ellipse cx="34" cy="25" rx="22" ry="15" fill="url(#nlFishG)"/>
    <path d="M15 29 Q34 41 53 28 Q41 36 25 33.5 Z" fill="#ffffff" opacity=".28"/>
    <path d="M34 29 Q38.5 34.5 45 32 Q39.5 30.5 37.5 27 Z" fill="#f59e0b" opacity=".9"/>
    <circle cx="27" cy="27.5" r="2.4" fill="#fb923c" opacity=".45"/>
    <circle cx="22" cy="21.5" r="5.4" fill="#fff"/><circle cx="20.4" cy="21.8" r="2.9" fill="#1e293b"/>
    <circle cx="19.4" cy="20.7" r="1" fill="#fff"/>
    <path d="M16.5 29 Q21 32.6 26 30" stroke="#0f766e" stroke-width="1.6" fill="none" stroke-linecap="round"/>
  </svg>
  <span class="nl-dot"></span>
</button>
<div id="nl-panel" class="hidden" role="dialog" aria-label="对话式数据分析助手">
  <div class="nl-head">
    <div class="nl-ava">🐟</div>
    <div><b>秦思智能体 · 对话式数据分析</b><p>一句话查数据 · 出图表 · 🎤 语音 · 🧠 Agent 工具调用 · ⚙ 可接入大模型</p></div>
    <button onclick="KJ_AI.panel()" title="AI 能力与安全审计">🧠</button>
    <button onclick="nlLlmUI()" title="接入大模型 API（AI 增强）">⚙</button>
    <button onclick="nlToggle()" title="收起到右下角小鱼">—</button>
  </div>
  <div id="nl-body"></div>
  <div id="nl-llm" class="hidden">
    <div class="nl-llm-row"><label>API 地址</label><input id="nl-llm-base" placeholder="https://api.deepseek.com/v1 等 OpenAI 兼容地址"></div>
    <div class="nl-llm-row"><label>API Key</label><input id="nl-llm-key" type="password" placeholder="sk-…（仅存本机 localStorage）"></div>
    <div class="nl-llm-row"><label>模型</label><input id="nl-llm-model" placeholder="deepseek-chat / gpt-4o-mini…"></div>
    <div class="nl-llm-row"><label>转写模型</label><input id="nl-llm-asr" placeholder="whisper-1（可留空）"></div>
    <div class="nl-llm-row"><label>视觉模型</label><input id="nl-llm-vision" placeholder="gpt-4o-mini / qwen-vl-plus（可留空）"></div>
    <label class="nl-llm-sw"><input type="checkbox" id="nl-llm-on"> AI 增强模式：本地意图未命中时，由 Agent 自主规划并调用工具作答</label>
    <div class="nl-llm-btns"><button onclick="nlLlmSave(true)">保存</button><button class="nl-ghost" onclick="nlLlmTest()">测试连接</button></div>
    <p id="nl-llm-msg"></p>
  </div>
  <div id="nl-chips"></div>
  <div class="nl-input-row">
    <button id="nl-mic" onclick="nlVoiceToggle()" title="语音输入">🎤</button>
    <button id="nl-img" onclick="KJ_AI.pickImage()" title="上传单据/商品图片，识别为结构化数据">📎</button>
    <input id="nl-input" placeholder="例如：东星斑最近一个月卖了多少？" autocomplete="off" onkeydown="if(event.key==='Enter')nlSendBtn()">
    <button id="nl-send" onclick="nlSendBtn()">发送</button>
  </div>
</div>

<div id="toast" class="hidden"></div>

<script src="js/01-auth-identity.js"></script>
<script src="js/02-data-layer.js"></script>
<script src="js/03-core-utils.js"></script>
<script src="js/04-shell-nav.js"></script>
<script src="js/05-delivery.js"></script>
<script src="js/06-reconcile.js"></script>
<script src="js/07-customers.js"></script>
<script src="js/08-excel-io.js"></script>
<script src="js/09-insight.js"></script>
<script src="js/10-forecast-models.js"></script>
<script src="js/11-forecast-flow.js"></script>
<script src="js/12-stats-eval.js"></script>
<script src="js/13-forecast-charts.js"></script>
<script src="js/14-timesliver.js"></script>
<script src="js/15-canvas-core.js"></script>
<script src="js/16-attribution-charts.js"></script>
<script src="js/17-decision-report.js"></script>
<script src="js/18-stock-advice.js"></script>
<script src="js/19-overview.js"></script>
<script src="js/20-eval-significance.js"></script>
<script src="js/21-do-models.js"></script>
<script src="js/22-do-pipeline.js"></script>
<script src="js/23-docean-core.js"></script>
<link rel="stylesheet" href="css/docean-start.css">
<script src="js/24-docean-render.js"></script>
<script src="js/25-kunyan-chain.js"></script>
<script src="js/26-docean-import.js"></script>
<script src="js/27-auth-scene.js"></script>
<script src="js/28-agent-chat.js"></script>
<script src="js/29-llm-client.js"></script>
<script src="js/30-ai-guard.js"></script>
<script src="js/31-rag.js"></script>
<script src="js/32-tools.js"></script>
<script src="js/33-agent-workflow.js"></script>
<script src="js/34-ai-trace.js"></script>
<script src="js/35-boot.js"></script>
</body>
</html>
 ---- */
