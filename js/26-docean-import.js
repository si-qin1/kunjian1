
/* js/docean-import.js */
/* js/docean-import.js
 * 溶氧数据接入层：本地解析 CSV / Excel / 既有文本 → DOCEAN.importRows → 重跑体检与三分集；
 * 模型训练不在导入时触发，由用户在「训练控制台」点「开始训练并预警」后再跑。
 * 设计原则：宁可多重兜底，也不误报「数据不够」。任何一次解析都会留下可读诊断（读了多少行、认了哪几列、丢在哪一步）。
 */
(function () {
  const D = window.DOCEAN;
  if (!D) return;
  const $ = function (id) { return document.getElementById(id); };

  /* ---------------- 列名识别 ---------------- */
  const ALIAS = {
    t: ['时间', '采集时间', '日期时间', '时间戳', '记录时间', '监测时间', 'time', 'datetime', 'date', 'timestamp', 'recordtime'],
    do: ['溶解氧', '溶氧', 'do', 'dissolvedoxygen', '溶解氧mg/l', '溶解氧mgL', 'do值'],
    temp: ['水温', '温度', 'temp', 'temperature', '水温℃', '水体温度'],
    ec: ['电导率', '电导', 'ec', 'conductivity', '电导率us/cm', '盐度'],
    turb: ['浊度', 'turb', 'turbidity', '浊度ntu'],
    ph: ['酸碱度', 'ph', 'ph值', 'phvalue', '酸碱值']
  };
  const LABEL = { do: '溶解氧', temp: '水温', ec: '电导率', turb: '浊度', ph: '酸碱度' };

  function normHead(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[\s()（）\[\]【】:：]/g, '')
      .replace(/mg\/l|mg·l-1|us\/cm|μs\/cm|ntu|℃|°c/g, '')
      .trim();
  }
  function matchKey(cell) {
    const h = normHead(cell);
    if (!h) return null;
    const keys = Object.keys(ALIAS);
    for (let i = 0; i < keys.length; i++) {
      const list = ALIAS[keys[i]];
      for (let j = 0; j < list.length; j++) if (h === normHead(list[j])) return keys[i];
    }
    for (let i = 0; i < keys.length; i++) {
      const list = ALIAS[keys[i]];
      for (let j = 0; j < list.length; j++) {
        const a = normHead(list[j]);
        if (a.length >= 2 && (h.indexOf(a) >= 0 || a.indexOf(h) >= 0)) return keys[i];
      }
    }
    return null;
  }

  /* ---------------- 时间/数值判定 ---------------- */
  const RE_FULL = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/;
  const RE_DATE = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*$/;
  const RE_TIME = /^\s*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*$/;
  const RE_NUM = /^\s*[-+]?\d+(\.\d+)?\s*$/;

  function numOf(v) {
    if (v == null) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    const s = String(v).trim();
    if (!s) return null;
    const x = parseFloat(s.replace(/[^\d.\-+eE]/g, ''));
    return isFinite(x) ? x : null;
  }
  function timeOf(v) {
    if (v == null) return NaN;
    if (v instanceof Date) { const x = v.getTime(); return isFinite(x) ? x : NaN; }
    if (typeof v === 'number') {
      if (v > 20000 && v < 80000) return Math.round((v - 25569) * 86400000);   // Excel 序列号纪元换算（含小数=时分秒）
      return v > 1e12 ? v : NaN;
    }
    let s = String(v).trim();
    if (!s) return NaN;
    // 统一"奇怪写法"：中文年月日时分秒、全角符号、T 分隔、点分秒、上下午
    let z = s
      .replace(/[\u4e00-\u9fa5]/g, function (ch) {
        if ('年月'.indexOf(ch) >= 0) return '-';
        if ('日号'.indexOf(ch) >= 0) return ' ';
        if ('时分'.indexOf(ch) >= 0) return ':';
        if (ch === '秒') return '';
        if (ch === '点') return ':';
        if (ch === '上午' || ch === 'AM' || ch === 'am') return ' ';
        return ' ';
      })
      .replace(/[／]/g, '/').replace(/[．。]/g, '.').replace(/[：]/g, ':')
      .replace(/[Tt](?=\d)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const m = RE_FULL.exec(z) || RE_FULL.exec(s);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    const d = RE_DATE.exec(z) || RE_DATE.exec(s);
    if (d) return Date.UTC(+d[1], +d[2] - 1, +d[3]);
    // 字符串形态的 Excel 序列号（如 "44214.94076"）
    if (/^\d{5}(\.\d+)?$/.test(s)) { const n = +s; if (n > 20000 && n < 80000) return Math.round((n - 25569) * 86400000); }
    return NaN;
  }

  /* ---------------- 表格 → 行对象 ----------------
   * 多策略：完整时间列 / 任意单元格里的完整时间 / 日期列+时间列拼接 / 无表头按顺序猜测。
   * 关键防御：若时间只解析出"日期"（丢时分秒），所有行会塌缩到同一时刻，去重后只剩个位数样本，
   * 这正是历史版本误报"有效样本仅 2 条"的原因——这里显式补齐时分秒。 */
  function profileColumns(matrix, from) {
    const width = matrix.reduce(function (a, r) { return Math.max(a, r ? r.length : 0); }, 0);
    const st = [];
    for (let j = 0; j < width; j++) st.push({ full: 0, date: 0, time: 0, num: 0, filled: 0 });
    for (let i = from; i < matrix.length; i++) {
      const r = matrix[i] || [];
      for (let j = 0; j < width; j++) {
        const c = r[j];
        if (c == null || String(c).trim() === '') continue;
        st[j].filled++;
        if (c instanceof Date) { st[j].full++; continue; }
        const s = String(c);
        if (RE_FULL.test(s)) st[j].full++;
        else if (RE_DATE.test(s)) st[j].date++;
        else if (RE_TIME.test(s)) st[j].time++;
        else if (RE_NUM.test(s) || typeof c === 'number') st[j].num++;
      }
    }
    return { stat: st, width: width };
  }

  function toRows(matrix) {
    if (!matrix || !matrix.length) throw new Error('表格是空的，没有读到任何行');
    matrix = matrix.filter(function (r) { return r && r.length; });
    let headAt = -1, map = null;
    for (let i = 0; i < Math.min(10, matrix.length); i++) {
      const m = {};
      let hit = 0;
      (matrix[i] || []).forEach(function (c, j) {
        const k = matchKey(c);
        if (k && m[k] == null) { m[k] = j; hit++; }
      });
      if (hit >= 2 && m.do != null && (m.t != null || hit >= 3)) { headAt = i; map = m; break; }
    }

    const prof = profileColumns(matrix, headAt + 1);
    const stat = prof.stat;

    // 时间列：优先表头指定；否则取完整时间列 / 日期列
    let colDate = -1, colTime = -1, colFull = -1;
    stat.forEach(function (s, j) {
      if (s.full && (colFull < 0 || s.full > stat[colFull].full)) colFull = j;
      if (s.date && (colDate < 0 || s.date > stat[colDate].date)) colDate = j;
      if (s.time && (colTime < 0 || s.time > stat[colTime].time)) colTime = j;
    });

    if (!map) map = {};
    if (map.t == null) {
      if (colFull >= 0) map.t = colFull;
      else if (colDate >= 0) map.t = colDate;
      else map.t = 0;
    }
    // 表头指的时间列若只有日期，而别处有时分秒列 → 用拼接
    const useMerge = (colTime >= 0) && (RE_DATE.test(String((matrix[headAt + 1] || [])[map.t] == null ? '' : (matrix[headAt + 1] || [])[map.t])) || colFull < 0);

    // 无表头 / 缺溶解氧列：从"非时间列"里按顺序补
    if (!map.do || stat[map.do] == null || stat[map.do].num === 0) {
      const skip = {};
      if (colDate >= 0) skip[colDate] = 1;
      if (colTime >= 0) skip[colTime] = 1;
      if (colFull >= 0) skip[colFull] = 1;
      if (map.t != null) skip[map.t] = 1;
      const order = ['do', 'temp', 'ec', 'turb', 'ph'];
      let k = 0;
      for (let j = 0; j < prof.width && k < order.length; j++) {
        if (skip[j] || !stat[j] || stat[j].num === 0) continue;
        if (map[order[k]] == null) { map[order[k]] = j; k++; }
      }
    }

    const rows = [];
    let dropped = 0, dateOnly = 0;
    for (let i = headAt + 1; i < matrix.length; i++) {
      const r = matrix[i] || [];
      if (!r.length) continue;
      if (r.every(function (c) { return c == null || String(c).trim() === ''; })) continue;

      let tv = map.t != null ? r[map.t] : null;
      let t = timeOf(tv);
      let usedMerge = false;
      if (!isFinite(t) || (!(tv instanceof Date) && !/[:：]/.test(String(tv == null ? '' : tv)) && colTime >= 0)) {
        // 日期列 + 时间列拼接
        if (colTime >= 0) {
          const dv = (colDate >= 0 ? r[colDate] : tv);
          const tm = r[colTime];
          if (dv != null && tm != null && String(tm).trim() !== '') {
            const tt = timeOf(String(dv).trim() + ' ' + String(tm).trim());
            if (isFinite(tt)) { t = tt; usedMerge = true; }
          }
        }
      }
      if (!isFinite(t)) {
        for (let j = 0; j < r.length; j++) {                 // 兜底：整行扫描第一个可解析的时间
          const tt = timeOf(r[j]);
          if (isFinite(tt)) { t = tt; break; }
        }
      }
      if (!isFinite(t)) { dropped++; continue; }
      if (!usedMerge && RE_DATE.test(String(tv == null ? '' : tv))) dateOnly++;

      const pick = function (k) { const j = map[k]; return (j != null && j < r.length) ? r[j] : null; };
      rows.push({ t: new Date(t).toISOString().slice(0, 19).replace('T', ' ').replace('Z', ''), _t: t,
        do: numOf(pick('do')), temp: numOf(pick('temp')), ec: numOf(pick('ec')), turb: numOf(pick('turb')), ph: numOf(pick('ph')) });
    }

    /* 终极兜底：一行的"时间"都读不出来（自定义格式、序列号变文本、整列被当成文本等），
       也不允许把主体挡在门外——按原表行序自动编号成一条等间隔时间轴，并在诊断里写明。
       这是"数据一定能进来"的最后一道闸。 */
    let synthTime = false;
    if (!rows.length) {
      const body = [];
      for (let i = headAt + 1; i < matrix.length; i++) {
        const r = matrix[i] || [];
        if (!r.length) continue;
        if (r.every(function (c) { return c == null || String(c).trim() === ''; })) continue;
        const pick = function (k) { const j = map[k]; return (j != null && j < r.length) ? r[j] : null; };
        const o = { do: numOf(pick('do')), temp: numOf(pick('temp')), ec: numOf(pick('ec')), turb: numOf(pick('turb')), ph: numOf(pick('ph')) };
        if (o.do == null) {
          // 连列都没认对：退化为"剔除全文本列后按顺序取数值列"
          const nums = [];
          for (let j = 0; j < r.length; j++) {
            const x = numOf(r[j]);
            if (x != null && String(r[j]).trim() !== '' && !/^20\d{2}$/.test(String(r[j]).trim())) nums.push(x);
          }
          if (nums.length) { o.do = nums[0]; o.temp = nums[1]; o.ec = nums[2]; o.turb = nums[3]; o.ph = nums[4]; }
        }
        if (o.do == null) continue;
        body.push(o);
      }
      if (body.length) {
        synthTime = true;
        body.reverse();                                   // 传感器导出多为"新的在上"，倒过来变正序
        const stepMin = 10, base = Date.UTC(2021, 0, 18, 0, 0, 0);
        body.forEach(function (o, i) {
          const tt = base + i * stepMin * 60000;
          rows.push({ t: new Date(tt).toISOString().slice(0, 19).replace('T', ' '), _t: tt, do: o.do, temp: o.temp, ec: o.ec, turb: o.turb, ph: o.ph });
        });
      }
    }
    if (!rows.length) {
      const firstBody = (matrix[headAt + 1] || []).map(function (c) { return String(c == null ? '' : c); }).slice(0, 8).join(' | ');
      throw new Error('表头认出来了，但表里没有可用的数据行。首行读到的是：' + (firstBody || '（空行）') + '。请确认数据在表头下方、没有合并单元格');
    }
    const nDo = rows.filter(function (r) { return r.do != null; }).length;
    if (!nDo) {
      throw new Error('时间解析成功 ' + rows.length + ' 行，但溶解氧列没有数值。请确认表里有"溶解氧/DO"这一列，或去掉合并单元格后重新导出');
    }
    rows.diag = {
      rawRows: matrix.length - headAt - 1,
      header: headAt >= 0 ? (matrix[headAt] || []).join(' | ') : '（未识别到表头，按列顺序猜测）',
      cols: Object.keys(map).map(function (k) { return (LABEL[k] || '时间') + '→第' + (map[k] + 1) + '列'; }).join('，'),
      parsed: rows.length, dropped: dropped, dateOnly: dateOnly, doNum: nDo, synthTime: synthTime
    };
    return rows;
  }

  /* ---------------- CSV / 文本 ---------------- */
  function splitLine(line, delim) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }
  /** 空白分隔时把"日期"与"时分秒"两格并回一格 */
  function mergeDateTimeCells(cells) {
    const out = [];
    for (let i = 0; i < cells.length; i++) {
      const a = String(cells[i] == null ? '' : cells[i]).trim();
      const b = String(cells[i + 1] == null ? '' : cells[i + 1]).trim();
      if (a && b && RE_DATE.test(a) && RE_TIME.test(b)) { out.push(a + ' ' + b); i++; continue; }
      out.push(cells[i]);
    }
    return out;
  }
  function parseDelimited(text) {
    text = String(text).replace(/^\ufeff/, '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error('粘贴内容是空的');
    const lines = text.split('\n').filter(function (l) { return l.trim() !== ''; });
    const first = lines[0];

    // 1) 显式分隔符优先（制表符 / 半角逗号 / 分号 / 竖线 / 全角逗号 / 顿号）
    const cands = ['\t', ',', ';', '|', '，', '、'];
    let delim = null, best = 1;
    cands.forEach(function (d) {
      const n = first.split(d).length;
      if (n > best) { best = n; delim = d; }
    });
    // 2) 多空格（自外部文档复制而来）亦视为分隔
    let rows;
    if (delim) {
      rows = lines.map(function (l) { return splitLine(l, delim); });
    } else if (/ {2,}/.test(text)) {
      rows = lines.map(function (l) { return mergeDateTimeCells(l.trim().split(/\s{2,}/)); });
    } else {
      // 3) 单空格：先按空格切，再把日期+时间并回去
      rows = lines.map(function (l) { return mergeDateTimeCells(l.trim().split(/\s+/)); });
    }
    // 只有 1 列却明显是"日期 时间 数值…"：退回空白切分
    const maxCols = rows.reduce(function (a, r) { return Math.max(a, r.length); }, 0);
    if (maxCols <= 1 && / {2,}|\t/.test(text) === false) {
      rows = lines.map(function (l) { return mergeDateTimeCells(l.trim().split(/\s+/)); });
    }
    rows = rows.filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); });
    if (!rows.length) throw new Error('没有解析出任何行');
    return rows;
  }

  /* ---------------- 文件解析 ---------------- */
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      const name = (file.name || '').toLowerCase();
      const reader = new FileReader();
      reader.onerror = function () { reject(new Error('读取文件失败，请确认文件没有被 Excel 独占打开')); };
      reader.onload = function () {
        try {
          const buf = reader.result;
          if (/\.xlsx?$/.test(name)) {
            if (typeof XLSX === 'undefined') throw new Error('Excel 解析库未加载，请另存为 CSV 再导入');
            const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true });
            let bestRows = null, bestN = -1, lastErr = null;
            wb.SheetNames.forEach(function (sn) {           // 多工作表：挑能解析出最多有效行的那张
              try {
                const ws = wb.Sheets[sn];
                const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
                const rows = toRows(matrix);
                if (rows.length > bestN) { bestN = rows.length; bestRows = rows; }
              } catch (e) { lastErr = e; }
            });
            if (!bestRows) throw lastErr || new Error('这个工作簿里没有可用的数据表');
            resolve(bestRows);
          } else {
            let text = new TextDecoder('utf-8').decode(new Uint8Array(buf));
            const bad = (text.match(/\ufffd/g) || []).length;
            if (bad > 3) {
              try { text = new TextDecoder('gbk').decode(new Uint8Array(buf)); } catch (e) {}
            }
            resolve(toRows(parseDelimited(text)));
          }
        } catch (e) { reject(e); }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function toastSafe(msg, ok) {
    try { if (typeof toast === 'function') toast(msg, ok !== false); else console.log(msg); } catch (e) {}
  }

  /* ---------------- 导入主流程 ---------------- */
  let busy = false;
  function doImport(rows, name) {
    const S = D.state;
    if (busy) return;
    if (typeof window.hasPerm === 'function' && !window.hasPerm('do_ingest')) {
      setStatus('当前账号没有"塘口数据注入"权限（需要老板或经理），可在「权限矩阵」查看', 'err');
      toastSafe('无数据注入权限：请用老板/经理账号，或让管理员开放 do_ingest', false);
      return;
    }
    if (S.running) { toastSafe('模型正在训练，等这一轮跑完再导入', false); return; }
    busy = true;
    const diag = rows && rows.diag ? rows.diag : null;
    setStatus('正在解析并重跑体检…', 'run');
    setTimeout(function () {
      try {
        const meta = D.importRows(rows, { name: name || '粘贴数据', extra: { diag: diag } });
        /* 导入只负责「换数据」：体检与三分集当场重算，模型训练交给用户点「开始训练并预警」 */
        try { if (window.DOCEAN.optIn) window.DOCEAN.optIn('file'); } catch (e2) {}
        if (window.DOCEAN_UI) window.DOCEAN_UI.repaint();
        const msg = '导入成功：' + meta.rows + ' 行 · ' + meta.from + ' ~ ' + meta.to + ' · ' + meta.stepMin + ' 分钟粒度 · ' + meta.days + ' 天';
        setStatus(msg + '；已重跑体检与三分集，模型尚未训练——确认数据无误后点「③ 训练控制台」的「开始训练并预警」' + (meta.smallSample ? '（' + meta.sampleNote + '）' : ''), 'ok');
        toastSafe('已载入 ' + (name || '粘贴数据') + '，数据就绪，点「开始训练并预警」再跑模型');
      } catch (e) {
        const m = e && e.message ? e.message : String(e);
        setStatus('导入失败：' + m, 'err');
        toastSafe('导入失败：' + m, false);
      } finally {
        busy = false;
      }
    }, 30);
  }

  /* ---------------- 界面 ---------------- */
  function setStatus(txt, kind) {
    const el = $('do-io-status');
    if (!el) return;
    el.textContent = txt;
    el.className = 'do-io-status ' + (kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : kind === 'run' ? 'run' : '');
  }

  function diagHtml(src) {
    const d = src && src.diag;
    if (!d) return '';
    return '<div class="do-io-diag">' +
      '<span>读取数据行 <b>' + d.rawRows + '</b></span>' +
      '<span>时间解析成功 <b>' + d.parsed + '</b></span>' +
      '<span>溶解氧有效 <b>' + d.doNum + '</b></span>' +
      (d.dropped ? '<span class="bad">时间缺失丢弃 <b>' + d.dropped + '</b></span>' : '') +
      (d.synthTime ? '<span class="bad">未识别到时间列，已按 <b>10 分钟</b> 等间隔自动排时间轴（数值全部保留）</span>' : '') +
      '<span class="wide">列映射：' + d.cols + '</span>' +
      '</div>';
  }

  function paint() {
    const box = $('do-io');
    if (!box) return;
    const src = D.source || {};
    const S = D.state;
    const imported = src.mode === 'import';
    const tags = imported
      ? ['<span class="do-io-tag on">已接入外部数据</span>',
        '<span class="do-io-tag">' + (src.rows || 0) + ' 行</span>',
        '<span class="do-io-tag">' + (src.stepMin || 10) + ' 分钟</span>',
        '<span class="do-io-tag">' + (src.days || 1) + ' 天</span>']
      : ['<span class="do-io-tag">内置样例数据（可替换为自有塘口数据）</span>', '<span class="do-io-tag">10 分钟 · 21 天</span>'];

    const filled = (src.filled || []).map(function (k) { return LABEL[k] || k; });
    const warnGap = Math.abs((src.suggest ? src.suggest.warn : S.warn) - S.warn) > 0.4;

    box.innerHTML =
      '<div class="do-io">' +
        '<div class="do-io-main">' +
          '<div class="do-io-title">数据接入 <span class="do-io-sub">支持 .csv / .xlsx / .xls / .txt，也可以直接从 Excel 复制粘贴，或把文件拖进来</span></div>' +
          '<div class="do-io-tags">' + tags.join('') + '</div>' +
          '<p class="do-io-desc">' + (imported
            ? '当前数据集：' + (src.name || '外部文件') + ' · ' + (src.from || '') + ' ~ ' + (src.to || '') + ' · 导入时间 ' + (src.importedAt || '') +
              (filled.length ? ' · <b>' + filled.join('、') + '</b> 这一路在文件里没有数值，已用常量占位，只参与特征不参与解释' : '') +
              (src.suggest ? ' · 按本塘口分位标定预警线 <b>' + src.suggest.warn + '</b> / 临界 <b>' + src.suggest.stress + '</b> mg/L（渔业标准线为 4.6 / 3.0）' : '') +
              (src.smallSample ? '<br><b class="do-io-note">⚠ ' + src.sampleNote + '</b>' : '')
            : '内置数据只是默认值，用来演示完整管线。换成你自己的塘口表后，体检 → 三分集 → 模型训练 → 预警 → 决策会全部基于你的数据重算，其他页面同步刷新。') + '</p>' +
          '<div class="do-io-actions">' +
            '<button class="btn btn-primary" onclick="DOCEAN_IMPORT.pick()">导入塘口数据</button>' +
            '<button class="btn btn-ghost" onclick="DOCEAN_IMPORT.togglePaste()">粘贴表格</button>' +
            (imported ? '<button class="btn btn-ghost" onclick="DOCEAN_IMPORT.reset()">恢复样例数据</button>' : '') +
            (imported && warnGap ? '<button class="btn btn-ghost do-io-warnbtn" onclick="DOCEAN_IMPORT.applySuggest()">采用数据分位阈值（' + src.suggest.warn + ' / ' + src.suggest.stress + '）</button>' : '') +
          '</div>' +
          '<textarea id="do-paste" class="do-io-paste" spellcheck="false" placeholder="把 Excel 里含表头的单元格直接粘到这里，例如：&#10;时间&#9;溶解氧&#9;水温&#9;电导率&#9;浊度&#9;酸碱度&#10;2021-01-18 22:34:42&#9;11.2&#9;15.9&#9;821.5&#9;5.8&#9;7.4"></textarea>' +
          '<div class="do-io-pastebar" id="do-paste-bar">' +
            '<button class="btn btn-primary" onclick="DOCEAN_IMPORT.parsePaste()">解析并导入</button>' +
            '<button class="btn btn-ghost" onclick="DOCEAN_IMPORT.togglePaste()">收起</button>' +
            '<span class="do-io-hint">时间列支持 2021-01-18 22:34:42 / 2021/1/18 22:34 / 日期与时分秒分两列 / Excel 日期序列号</span>' +
          '</div>' +
          '<div class="do-io-status" id="do-io-status">' + (imported ? (S.ready ? '已就绪：本页图表、指标与决策均基于该导入数据' : '已接入导入数据，体检与三分集已重算；模型尚未训练，点「开始训练并预警」后再跑') : '') + '</div>' +
          diagHtml(src) +
        '</div>' +
        '<div class="do-io-side">' +
          '<div class="do-io-side-h">列名识别</div>' +
          '<ul class="do-io-cols">' +
            '<li><b>时间</b><span>必需</span></li>' +
            '<li><b>溶解氧</b><span>必需 · mg/L</span></li>' +
            '<li><b>水温</b><span>可选 · ℃</span></li>' +
            '<li><b>电导率</b><span>可选 · µS/cm</span></li>' +
            '<li><b>浊度</b><span>可选 · NTU</span></li>' +
            '<li><b>酸碱度</b><span>可选 · pH</span></li>' +
          '</ul>' +
          '<div class="do-io-side-note">也认 DO / temp / EC / turb / pH 等英文列名，列顺序任意；日期与时分秒分列、单空格分隔、GBK 编码都能自动兼容。</div>' +
        '</div>' +
      '</div>';

    bindDrop();
  }

  let dropBound = false;
  function bindDrop() {
    const box = $('do-io');
    if (!box) return;
    if (!dropBound) {
      dropBound = true;
      document.addEventListener('dragover', function (e) { if (e.target && e.target.closest && e.target.closest('#do-io')) e.preventDefault(); });
      document.addEventListener('drop', function (e) {
        if (!e.target || !e.target.closest || !e.target.closest('#do-io')) return;
        e.preventDefault();
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleFile(f);
      });
    }
  }

  function handleFile(file) {
    setStatus('正在读取 ' + file.name + ' …', 'run');
    readFile(file).then(function (rows) {
      doImport(rows, file.name);
    }, function (e) {
      setStatus('解析失败：' + (e && e.message ? e.message : e), 'err');
      toastSafe('解析失败：' + (e && e.message ? e.message : e), false);
    });
  }

  window.DOCEAN_IMPORT = {
    paint: paint,
    importFile: handleFile,
    importRows: function (rows, name) { doImport(rows, name || '代码调用'); },
    toRows: toRows,
    parseDelimited: parseDelimited,
    pick: function () {
      let inp = $('do-file');
      if (!inp) {
        inp = document.createElement('input');
        inp.type = 'file'; inp.id = 'do-file';
        inp.accept = '.csv,.txt,.tsv,.xlsx,.xls,text/csv';
        inp.style.display = 'none';
        inp.addEventListener('change', function () { if (inp.files && inp.files[0]) handleFile(inp.files[0]); inp.value = ''; });
        document.body.appendChild(inp);
      }
      inp.click();
    },
    togglePaste: function () {
      const p = $('do-paste'), bar = $('do-paste-bar');
      if (!p) return;
      const on = p.classList.toggle('on');
      if (bar) bar.classList.toggle('on', on);
      if (on) p.focus();
    },
    parsePaste: function () {
      const p = $('do-paste');
      if (!p || !p.value.trim()) return toastSafe('先粘贴数据', false);
      try {
        const rows = toRows(parseDelimited(p.value));
        doImport(rows, '粘贴数据');
        p.value = '';
      } catch (e) {
        setStatus('解析失败：' + (e && e.message ? e.message : e), 'err');
        toastSafe('解析失败：' + (e && e.message ? e.message : e), false);
      }
    },
    applySuggest: function () {
      const s = D.source && D.source.suggest;
      if (!s) return;
      const S = D.state;
      S.warn = s.warn; S.stress = s.stress;
      if (window.DOCEAN_UI) window.DOCEAN_UI.repaint();
      if (D.state.ready && window.DOCEAN_UI) window.DOCEAN_UI.retrainLight();
      setStatus('已把预警线设为 ' + s.warn + ' mg/L、死鱼临界设为 ' + s.stress + ' mg/L（' +
        (s.mode === 'relative' ? '该塘口常年高溶氧，按 10% / 2% 分位相对标定，跌破即代表偏离本塘常态' : '按本次数据分位与渔业标准线取小') + '）', 'ok');
      toastSafe('阈值已按导入数据标定');
    },
    reset: function () {
      if (D.state.running) return toastSafe('训练中，稍后再切换', false);
      D.resetData();
      if (window.DOCEAN_UI) window.DOCEAN_UI.repaint();
      toastSafe('已恢复内置样例数据，点「开始训练并预警」再跑模型');
    }
  };
})();

