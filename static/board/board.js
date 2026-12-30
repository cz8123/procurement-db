/* ============================================================
   采购支出分析看板（单页）— 零依赖前端
   数据：/api/board/{options,data,top,rows,export.csv}
   ============================================================ */
(function () {
  'use strict';

  /* 集团色卡（Our brand colours）单一色源：
     Trusted Blue #0E385E / Progressive Orange #FF6B12 / Cool Grey #DFDFDF；
     辅助 Futuristic Blue #2D69CD、Optimistic Yellow #F0AA00、
     Innovative Purple #7A46A0、Inspiring Green #5AB482。
     全看板柱图、饼/环形图、图例、占比条与热力图共用此色板，
     同一系列在所有月份/所有柱子上保持固定颜色，不按数值做深浅色阶。 */
  var BRAND = '#0E385E', ACCENT = '#FF6B12', BLUE2 = '#2D69CD',
      GREEN = '#5AB482', YELLOW = '#F0AA00', PURPLE = '#7A46A0',
      NEUTRAL = '#5B7087', NEUTRAL_L = '#8FAFC9', GRID = '#DFDFDF',
      SIGNAL = '#C4314B';
  var CAT_COLORS = [BRAND, BLUE2, ACCENT, GREEN, YELLOW, PURPLE, NEUTRAL_L, NEUTRAL];
  var PALETTE = CAT_COLORS;
  var PAIR_FRM = BRAND, PAIR_OTHER = NEUTRAL_L;
  /* Geo Spend 页暂时下线（2026-12-18 用户要求先去掉页面、保留搭建脚本）：
     GEO_PAGE_ENABLED=false 时不注册页签、不绑定地图事件、#geo 回退 Overview；
     页面 DOM（#pgGeo）与地图/同比相关代码原样保留，改回 true 即可恢复。
     离线单文件另有 noGeo=true（file:// 下腾讯地图 SDK 不可用）。 */
  var GEO_PAGE_ENABLED = false;
  var NO_GEO = !GEO_PAGE_ENABLED || !!(window.__SNAP__ && window.__SNAP__.noGeo);
  /* Card 视觉对象的顶部色条：主题里所有卡片同一个 ColorId，故不按指标区分 */
  var KPI_COLORS = ['#0E385E'];
  /* 2026-12-28 侧栏 6 个顶层切片器重排 + 简化名称：
     Region → Brand → Expense Type → Method → Category → Sub-Cat.
     业务子类别（cat1）从 Category 二级下拉中独立出来，替换原 Supplier Cat.（level）；
     Company 仍收在 Region 下拉内，两个理由仍收在 Method 下拉内，保持 6 格不变。 */
  var FDEFS = [
    { k: 'region', name: 'Region' },
    /* Company 是 Region 的下级：不再单独占一格，收在 Region 下拉的第二段 */
    { k: 'company', name: 'Company', parent: 'region' },
    { k: 'brand', name: 'Brand' },
    { k: 'expense', name: 'Expense Type' },
    { k: 'method', name: 'Method' },
    /* 两个单一来源理由跟 Company 一样是「下级」：不单独占筛选格，
       收在 Method 下拉的第二/第三段（用户 11-26 明确：类似 region 切片器的方式）。
       只在 Method 选中对应 SS 时才出现，两个字段互斥。 */
    { k: 'exempt_reason', name: 'Exemption Reason', parent: 'method', cond: 'SS-Exempt' },
    { k: 'single_reason', name: 'Single Source Reason', parent: 'method', cond: 'SS-Non Exempt' },
    { k: 'category', name: 'Category' },
    { k: 'cat1', name: 'Sub-Cat.' }
  ];
  /* 全局三段式开关（6 枚，统一放在一个大胶囊里）：
       only    = 仅含：只保留命中项
       exclude = 不含：排除命中项（默认中段）
       include = 包含：命中与非命中都保留，不加条件
       internal → FC「是否内部采购」='是'
       oemp     → FC「是否厂家采购」='是'
       closed   → dim_company_map."Closed" 为是
       pa       → FC「厂家指定供应商」='是'
       vehicle  → FC「业务子类别」='整车'
       mkt      → FC「市场活动类型」='厂家联合'
  */
  var BOOL_TOGGLES = [
    { k: 'internal', name: 'Internal',     tip: 'FC "Internal Purchase" = Yes' },
    { k: 'oemp',     name: 'Principal',    tip: 'FC "Principal Purchase" = Yes' },
    { k: 'closed',   name: 'Closed',       tip: 'Company map "Closed" = Yes' },
    { k: 'pa',       name: 'PA Appointed', tip: 'FC "PA Appointed Supplier" = Yes' },
    { k: 'vehicle',  name: 'Vehicle',      tip: 'FC "Sub-Cat." = Vehicle' },
    { k: 'mkt',      name: 'PA Marketing', tip: 'FC "Marketing Activity Type" = Joint Promotion' }
  ];
  var TRI_MODES = [
    { v: 'only',    t: 'Only',    tip: 'Only — keep matching orders' },
    { v: 'exclude', t: 'Exclude', tip: 'Exclude — remove matching orders (default)' },
    { v: 'include', t: 'Include', tip: 'Include — keep matching and non-matching orders' }
  ];
  var TRI_LABEL = { only: 'Only', exclude: 'Exclude', include: 'Include' };
  function triMode(v) {
    v = (Array.isArray(v) ? v[0] : v) || '';
    if (v === 'only' || v === '仅含') return 'only';
    if (v === 'include' || v === '包含' || v === '是') return 'include';
    return 'exclude';
  }
  function isTri(k) { return BOOL_TOGGLES.some(function (f) { return f.k === k; }); }
  /** 六枚三段式开关大胶囊；attr='data-tgl'（首页）或 'data-dtgl'（三张表格页） */
  function triCapsuleHtml(attr, getMode) {
    return '<div class="tri-capsule" role="group" aria-label="Scope switches">' +
      BOOL_TOGGLES.map(function (f) {
        var mode = triMode(getMode(f.k));
        return '<div class="tri-item' + (mode === 'exclude' ? '' : ' active') +
          '" ' + attr + '="' + f.k + '" data-mode="' + mode +
          '" title="' + f.name + ' · ' + f.tip + ' · Only / Exclude (default) / Include">' +
          '<span class="tri-name"><i class="tri-dot"></i>' + f.name + '</span>' +
          '<div class="tri-seg" role="radiogroup" aria-label="' + f.name + '">' +
          '<span class="tri-thumb" data-mode="' + mode + '"></span>' +
          TRI_MODES.map(function (m) {
            var on = mode === m.v;
            return '<button type="button" class="tri-btn' + (on ? ' on' : '') +
              '" data-v="' + m.v + '" role="radio" aria-checked="' + on +
              '" title="' + m.tip + '">' + m.t + '</button>';
          }).join('') +
          '</div></div>';
      }).join('') + '</div>';
  }
  var REASON_KEYS = {
    exempt_reason: { name: 'Exemption Reason', method: 'SS-Exempt' },
    single_reason: { name: 'Single Source Reason', method: 'SS-Non Exempt' }
  };
  function isReason(k) { return Object.prototype.hasOwnProperty.call(REASON_KEYS, k); }
  /** 该理由切片器当前是否该出现：顶部 Procurement Method 里选了这个 SS */
  function reasonVisible(k) {
    return !!REASON_KEYS[k] && (S.sel.method || []).indexOf(REASON_KEYS[k].method) >= 0;
  }
  function reasonOpts(k) { return (S.reasonOpts && S.reasonOpts[k]) || []; }
  /* 抽屉 = 按公司聚合（用户要求）：一行一家公司，不列 PRPO 单号，已去掉 Avg Days；
     Category / Sub-Cat. / Description 三列（同一合并单元格）放在
     Orders 之前，按单据逐行对齐：业务类别、业务子类别、说明（悬浮显示单号·日期），超过 3 条可展开 */
  var AG_COLS = [
    { k: 'company', t: 'Company', w: 138 },
    { k: 'region', t: 'Region', w: 62 },
    { k: 'cat', t: 'Category', w: 120 },
    { k: 'sub', t: 'Sub-Cat.', w: 135 },
    { k: 'note', t: 'Description', w: 285 },
    { k: 'n', t: 'Orders', num: 1, w: 56 },
    { k: 'amount', t: 'Spend', num: 1, w: 84 },
    { k: 'poPaid', t: 'PO Paid', num: 1, w: 86 }
  ];

  /* 三张表格页（Company / By Supplier / By Category）各自独立的状态。
     药丸、财年、日期、底表数据、加载态都按页分开：改一页绝不影响另一页。
     列筛选/排序/展开态本来就挂在各自的 S.detail / S.sup / S.cat 上。 */
  function newBool() {
    var o = {};
    /* 2026-12-29 用户要求：PA Appointed 默认 Include（包含命中项），其余五枚默认 Exclude */
    BOOL_TOGGLES.forEach(function (f) { o[f.k] = [f.k === 'pa' ? 'include' : 'exclude']; });
    return o;
  }
  /** 按页取状态：scope = detail | sup | cat */
  function pg(scope) { return scope === 'detail' ? S.detail : (scope === 'cat' ? S.cat : S.sup); }
  /** 页签 key → 表格 scope（非表格页返回 null） */
  function pageScope(page) {
    return page === 'detail' ? 'detail' : page === 'supplier' ? 'sup' : page === 'category' ? 'cat' : null;
  }

  var S = {
    fy: null, fyList: null, from: '', to: '',
    cur: 'RMB', rate: 1, page: 'overview',
    fyRange: {},              // 每个财年的实际日期区间（选财年 → 自动填日期切片器）
    range: null,              // 全库日期范围（日期框 min/max 用，不能取当前财年的）
    latestFy: '',
    sel: newBool(),   // Overview 默认六枚三段式开关（PA Appointed=Include，其余 Exclude）
    options: {},
    companyMap: {},   // 英文简称 → 公司中文名（导出时 Company 拆两列用）
    data: null,
    catDept: {},              // 类别明细里已展开业务类别的部门名（默认全部折叠）
    mMode: 'region',          // 月度图：region=区域堆叠 / pair=Total vs Framework
    monthLevel: 'region',     // 月度图下钻层级：region → city → company
    methodDrill: null,        // 采购方式饼图下钻：null | SS-Exempt | SS-Non Exempt
    subLevel: null,           // 帕累托下钻：null=类别层 | 'sub'=子类别层
    hlOn: (localStorage.getItem('board-hl') !== '0'),   // 突出显示（PBI highlight）默认开
    exportFmt: (localStorage.getItem('board.exportFmt') === 'xlsx' ? 'xlsx' : 'csv'), // Export View 点击默认 CSV
    exportFmtApi: { set: null, get: null },
    hl: null,                 // {src, key, vals, base}：当前高亮的来源视觉对象 + 点击前数据
    hlFresh: false,
    drill: {},                // 下钻数据缓存 {method: {rows,...}}（筛选变化时清空）
    reasonOpts: {},           // 两个理由切片器的选项（method-drill 的 rows，含原始值）
    // 框架协议统计（独立数据源 vw_fa_analysis，不吃 PRPO 全局筛选）
    fc: { page: 1, size: 50, sort: 'start', dir: 'desc',
          q: '', sup: '', type: '', df: '', dt: '', status: '', qop: '', supop: '' },
    drawer: { page: 1, size: 50, q: '', filters: null },
    geo: { metric: 'prpo', fy: '', data: null, selected: [], q: '',
           loaded: false, stale: true, seq: 0, map: null, overlay: null },
    detail: { sort: 'region', dir: 'asc',
              /* 五级折叠：区域 expR / 城市 expY / 公司 expC / 业务类别 expD / 业务子类别 expS */
              q: {}, f: {}, min: {}, max: {},
              expR: {}, expY: {}, expC: {}, expD: {}, expS: {}, expG: {},
              from: '', to: '', fy: '', bool: newBool(),
              /* 本页自己的底表数据 + 加载态；与 sup/cat 完全独立 */
              data: null, loaded: false, stale: true, seq: 0,
              pending: false, queued: false, pop: null, tmp: null },
    /* Detail 下方 By Supplier 表自己的状态：列筛选 / 排序 / 展开态 / 分页（默认全部折叠）
       四级折叠：supplier → deptcat → cat1 → cat2（保险类别），exp/expC/expS/expI 各管一级 */
    sup: { q: {}, f: {}, min: {}, max: {},
           sort: 'amount', dir: 'desc',
           from: '', to: '', fy: '', bool: newBool(),
           data: null, loaded: false, stale: true, seq: 0, pending: false, queued: false,
           exp: {}, expC: {}, expS: {}, expI: {}, pop: null, tmp: null,
           _data: null, _list: null, _map: null, _lazy: null, _limit: 80 },
    /* By Category 页：与 By Supplier 共用渲染逻辑，但数据/筛选各自独立，
       列顺序不同（Supplier 移到 Note 前）并按 类别→子类别→保险类别→供应商 折叠 */
    cat: { q: {}, f: {}, min: {}, max: {},
           sort: 'amount', dir: 'desc',
           from: '', to: '', fy: '', bool: newBool(),
           data: null, loaded: false, stale: true, seq: 0, pending: false, queued: false,
           exp: {}, expC: {}, expS: {}, expI: {}, pop: null, tmp: null,
           _data: null, _list: null, _map: null, _lazy: null, _limit: 80 },
    heatN: 10, heatDim: 'cat', heatDrill: null,             // 热力图 Top N、列维度与点击表头下钻的父类别
    heat: null,               // 非默认 N / 维度时的独立接口数据
    heatSeq: 0,
    seq: 0, rowSeq: 0, drawerSeq: 0
  };

  /* ------------------------------------------------ 工具 */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return [].slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trunc(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }
  /** 供应商名在库里是「中文全称-English name」。看板显示英文段（英文界面更好认），
      hover / 抽屉副标题给全称。顺序不保证（个别是 English-中文），两个方向都认。 */
  function supEn(s) {
    s = String(s == null ? '' : s);
    var out = s, i = s.indexOf('-');
    if (i > 1 && i < s.length - 2) {
      var head = s.slice(0, i).trim(), tail = s.slice(i + 1).trim();
      var zhH = /[\u4e00-\u9fa5]/.test(head), enH = /[A-Za-z]/.test(head);
      var zhT = /[\u4e00-\u9fa5]/.test(tail), enT = /[A-Za-z]/.test(tail);
      if (zhH && enT && !zhT) out = tail;      // 中文-English
      else if (enH && zhT && !zhH) out = head; // English-中文
    }
    /* 源系统常把英文名里的空格吞掉（ShenzhenXinchimediaCo.,LTD）。
       离线快照里没有后端清洗，用内嵌的 enFix（20 万字符级）就地还原。 */
    var fix = (window.__SNAP__ && window.__SNAP__.enFix) || null;
    return (fix && fix[out]) || out;
  }
  /** 按像素宽度截断：中文按 1 个字号宽，英文按 0.56。中英混排的名字
      （供应商名都是「中文-english」）用字符数截断会把左边裁掉。 */
  function truncPx(s, maxPx, fs) {
    s = String(s == null ? '' : s);
    var w = 0, out = '';
    for (var i = 0; i < s.length; i++) {
      var cw = s.charCodeAt(i) > 255 ? fs * 1.02 : fs * 0.64;
      if (w + cw > maxPx) return out + '…';
      w += cw; out += s[i];
    }
    return s;
  }
  function nf(v, d) {
    if (v == null || isNaN(v)) return '—';
    return Number(v).toLocaleString('en-US', {
      minimumFractionDigits: d || 0, maximumFractionDigits: d == null ? 0 : d
    });
  }
  function money(v, d) {
    if (v == null) return '—';
    var x = v / S.rate, a = Math.abs(x);
    if (a >= 1e9) return sym() + nf(x / 1e9, d == null ? 2 : d) + ' B';
    if (a >= 1e6) return sym() + nf(x / 1e6, d == null ? 1 : d) + ' M';
    if (a >= 1e3) return sym() + nf(x / 1e3, 0) + ' K';
    return sym() + nf(x, 0);
  }
  function sym() { return S.cur === 'RM' ? 'RM ' : '¥'; }
  function pct(v, d) {
    if (v == null || isNaN(v)) return '—';
    return (v * 100).toFixed(d == null ? 1 : d) + '%';
  }
  function days(v) { return v == null ? '—' : Number(v).toFixed(1) + ' d'; }
  function qs(extra, skip, noFy) {
    var p = new URLSearchParams();
    var fys = activeFyList('overview');
    if (!noFy) fys.forEach(function (f) { p.append('fy', f); });
    /* 财年与日期互斥：选财年时日期仅跟随显示、查询仍走 fy（命中预热缓存）；
       手动设日期时财年已置空，查询只走 dateFrom/dateTo */
    if (!fys.length) {
      if (S.from) p.set('dateFrom', S.from);
      if (S.to) p.set('dateTo', S.to);
    }
    p.set('cur', S.cur);
    /* 月度堆叠图的下钻层级（Region → City → Company）：仅区域视图需要 */
    if (S.mMode === 'region' && S.monthLevel && S.monthLevel !== 'region') {
      p.set('mLevel', S.monthLevel);
    }
    Object.keys(S.sel).forEach(function (k) {
      if (skip && skip.indexOf(k) >= 0) return;
      (pageSel()[k] || []).forEach(function (v) { p.append(k, v); });
    });
    if (extra) Object.keys(extra).forEach(function (k) {
      if (extra[k] !== '' && extra[k] != null) p.set(k, extra[k]);
    });
    return p;
  }
  /** 下载：在线时 fetch 后端 CSV/XLSX 并落盘（可感知成功/失败）；静态快照由垫片接管 */
  function download(url) {
    if (window.__SNAP_DOWNLOAD__) {
      if (url.indexOf('export.xlsx') >= 0 && window.__SNAP_XLSX__) {
        window.__SNAP_XLSX__(url); return Promise.resolve();
      }
      window.__SNAP_DOWNLOAD__(url); return Promise.resolve();
    }
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          throw new Error('HTTP ' + r.status + (t ? ': ' + t.slice(0, 80) : ''));
        });
      }
      return r.blob().then(function (blob) {
        if (!blob || !blob.size) throw new Error('empty file');
        var cd = r.headers.get('Content-Disposition') || '';
        var m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
        var name = m ? decodeURIComponent(m[1]) : (/filename="?([^";]+)"?/i.exec(cd) || [])[1];
        if (!name) {
          var sp = new URL(url, location.href).searchParams;
          name = 'Procurement_View_' + (sp.get('fy') || '') + '_' + (sp.get('cur') || 'RMB') +
            (url.indexOf('export.xlsx') >= 0 ? '.xlsx' : '.csv');
        }
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
        return name;
      });
    });
  }
  /** 统一导出反馈：正在导出 → 成功 / 失败 */
  function exportWithFeedback(run, label) {
    toast('Exporting ' + label + '…', 8000);
    try {
      var res = run();
      if (res && typeof res.then === 'function') {
        return res.then(function (name) {
          toast('Export successful' + (name ? ': ' + name : ''), 2600);
        }).catch(function (err) {
          toast('Export failed: ' + ((err && err.message) || 'unknown error'), 4500);
        });
      }
      toast('Export successful: ' + label, 2600);
      return Promise.resolve();
    } catch (err) {
      toast('Export failed: ' + ((err && err.message) || 'unknown error'), 4500);
      return Promise.resolve();
    }
  }
  /* 前端生成 CSV 下载（Detail / By Supplier 当前视图；离线快照同样可用） */
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsvText(header, rows) {
    var out = [header.map(csvCell).join(',')];
    rows.forEach(function (r) { out.push(r.map(csvCell).join(',')); });
    return out.join('\r\n');
  }
  function saveCsvFile(text, name) {
    var blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  /* 极简 XLSX 写出（零第三方依赖）：所有单元格显式 wrapText="0"、锁定行高、
     列宽封顶，避免 Excel 打开后自动换行把长 Note 单元格撑成巨型行。 */
  var XLSX_CRC = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function xlsxCrc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = XLSX_CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function xlsxZip(files) {
    var enc = new TextEncoder(), parts = [], central = [], off = 0;
    files.forEach(function (f) {
      var nm = enc.encode(f.name), data = f.data, crc = xlsxCrc32(data);
      var lh = new Uint8Array(30 + nm.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true); dv.setUint16(12, 0, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true); dv.setUint16(26, nm.length, true);
      dv.setUint16(28, 0, true); lh.set(nm, 30);
      parts.push(lh, data);
      var ch = new Uint8Array(46 + nm.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true); cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, nm.length, true); cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true); cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true); cv.setUint32(38, 0, true);
      cv.setUint32(42, off, true); ch.set(nm, 46);
      central.push(ch);
      off += lh.length + data.length;
    });
    var csize = central.reduce(function (a, b) { return a + b.length; }, 0);
    var eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, csize, true); ev.setUint32(16, off, true); ev.setUint16(20, 0, true);
    return new Blob(parts.concat(central, [eocd]),
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function xlsxEsc(s) {
    return String(s == null ? '' : s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }
  function xlsxColLetter(i) {
    var s = ''; i++;
    while (i > 0) {
      var r = (i - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      i = Math.floor((i - 1) / 26);
    }
    return s;
  }
  function xlsxWidth(h) {
    if (/^No\.$/i.test(h)) return 32;
    if (/Date/i.test(h)) return 14;
    if (/Note|Reason/i.test(h)) return 48;
    if (/Amount|Paid/i.test(h)) return 16;
    return Math.max(10, Math.min(26, h.length * 1.3 + 3));
  }
  function saveXlsxFile(head, rows, name) {
    var enc = new TextEncoder();
    var cols = head.map(function (h, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) +
        '" width="' + xlsxWidth(String(h)) + '" customWidth="1"/>';
    }).join('');
    var cellXml = function (v, ref, style) {
      if (typeof v === 'number' && isFinite(v)) {
        return '<c r="' + ref + '" s="' + style + '"><v>' + v + '</v></c>';
      }
      return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' +
        xlsxEsc(v) + '</t></is></c>';
    };
    var xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="18"/><cols>' + cols + '</cols><sheetData>' +
      '<row r="1" ht="20" customHeight="1">' +
      head.map(function (h, i) { return cellXml(h, xlsxColLetter(i) + '1', 1); }).join('') +
      '</row>' +
      rows.map(function (r, ri) {
        return '<row r="' + (ri + 2) + '" ht="18" customHeight="1">' +
          head.map(function (_, ci) { return cellXml(r[ci], xlsxColLetter(ci) + (ri + 2), 0); }).join('') +
          '</row>';
      }).join('') + '</sheetData></worksheet>';
    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0F6CBD"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">' +
      '<alignment horizontal="left" vertical="center" wrapText="0"/></xf>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">' +
      '<alignment horizontal="left" vertical="center" wrapText="0"/></xf>' +
      '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    var types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';
    var wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="View" sheetId="1" r:id="rId1"/></sheets></workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';
    var u = function (s) { return enc.encode(s); };
    var blob = xlsxZip([
      { name: '[Content_Types].xml', data: u(types) },
      { name: '_rels/.rels', data: u(rels) },
      { name: 'xl/workbook.xml', data: u(wbXml) },
      { name: 'xl/_rels/workbook.xml.rels', data: u(wbRels) },
      { name: 'xl/styles.xml', data: u(styles) },
      { name: 'xl/worksheets/sheet1.xml', data: u(xml) }
    ]);
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  window.__BOARD_SAVE_XLSX__ = saveXlsxFile;
  function api(path, params) {
    var q = params ? params.toString() : '';
    return fetch(path + (q ? '?' + q : ''), { headers: { 'X-Requested-With': 'fetch' } })
      .then(function (r) {
        if (!r.ok) throw new Error(path + ' ' + r.status);
        return r.json();
      });
  }
  var toastT = null;
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.classList.remove('on'); }, ms || 1800);
  }

  /* 顶部刷新提示：慢请求期间常驻文案、数据落地后转绿并短暂驻留。
     与 toast 分开：这是请求级反馈，不能被下一条 toast 顶掉。
     延迟 180ms 才显示——热切换（缓存命中，几毫秒）不闪横幅，只有真正慢时才提示。 */
  var fyBannerShowT = null, fyBannerHideT = null, fySwitching = false;
  var FYB_DELAY = 180, FYB_HOLD = 1600;
  function fyBannerSwitch(msg) {
    var b = $('#fyBanner'); if (!b) return;
    clearTimeout(fyBannerShowT); clearTimeout(fyBannerHideT);
    var wasOn = b.classList.contains('on');
    b.classList.remove('done');
    /* 已在显示（如重建中→重载数据）时不闪烁，直接换文案；否则延迟判定慢请求 */
    if (wasOn) {
      b.innerHTML = '<i class="fy-spin"></i><span>' + esc(msg) + '</span>';
    } else {
      b.classList.remove('on');
    }
    fySwitching = true;
    if (!wasOn) {
      fyBannerShowT = setTimeout(function () {
        b.innerHTML = '<i class="fy-spin"></i><span>' + esc(msg) + '</span>';
        b.classList.add('on');
      }, FYB_DELAY);
    }
  }
  function fyBannerDone(doneMsg) {
    clearTimeout(fyBannerShowT);
    var b = $('#fyBanner'); if (!b || !fySwitching) return;
    clearTimeout(fyBannerHideT);
    if (b.classList.contains('on')) {
      b.innerHTML = '<i class="fy-spin">✓</i><span>' + esc(doneMsg) + '</span>';
      b.classList.add('done');
      fyBannerHideT = setTimeout(function () { b.classList.remove('on', 'done'); }, FYB_HOLD);
    }
    fySwitching = false;   // 请求已落地：即使横幅没显示过也复位
  }
  function fyBannerDismiss() {
    clearTimeout(fyBannerShowT); clearTimeout(fyBannerHideT);
    var b = $('#fyBanner'); if (!b) return;
    b.classList.remove('on', 'done'); fySwitching = false;
  }

  /* ------------------------------------------------ 提示框 */
  function showTip(html, x, y) {
    var t = $('#tip');
    t.innerHTML = html; t.classList.add('on');
    placeTip(x, y);
  }
  function placeTip(x, y) {
    var t = $('#tip'), r = t.getBoundingClientRect();
    var left = x + 14, top = y + 16;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 12;
    t.style.left = Math.max(6, left) + 'px';
    t.style.top = Math.max(6, top) + 'px';
  }
  function hideTip() { $('#tip').classList.remove('on'); }

  /* ------------------------------------------------ 图表基元 */
  function svg(W, H, inner, cls) {
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H +
      '" class="' + (cls || '') + '" style="max-width:100%;height:auto" ' +
      'preserveAspectRatio="xMidYMid meet">' + inner + '</svg>';
  }
  /* 全看板图表统一字体规范：坐标轴 / 类别 / 数值标签一律 11.5px / 600 / #0E385E */
  var AX_FS = 11.5, AX_FW = 600, AX_INK = '#0E385E';
  /** 图表容器可用内高：SVG 按它生成，保证图元与坐标轴永不越出卡片 */
  function chartH(id, fallback) {
    var el = $('#' + id);
    if (!el) return fallback;
    var cs = window.getComputedStyle(el);
    var h = el.getBoundingClientRect().height -
      (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    return Math.max(150, Math.floor(h) || fallback);
  }
  function axisMoney(v) {
    var x = v / S.rate;
    /* 坐标轴只显示整数：带小数会让刻度看起来参差 */
    if (Math.abs(x) >= 1e9) return nf(x / 1e9, 0) + 'B';
    if (Math.abs(x) >= 1e6) return nf(x / 1e6, 0) + 'M';
    if (Math.abs(x) >= 1e3) return nf(x / 1e3, 0) + 'K';
    return nf(x, 0);
  }
  /** 柱内金额标签：带一位小数、不带币种（币种由坐标轴与卡片口径说明） */
  function barMoney(v) {
    var x = (v || 0) / S.rate, a = Math.abs(x);
    if (a >= 1e9) return nf(x / 1e9, 1) + 'B';
    if (a >= 1e6) return nf(x / 1e6, 1) + 'M';
    if (a >= 1e3) return nf(x / 1e3, 0) + 'K';
    return nf(x, 0);
  }
  /** 矩阵单元格里的数字：比坐标轴更紧凑（K 不带小数，避免 264.1K 这类噪声） */
  function cellMoney(v) {
    var x = v / S.rate, a = Math.abs(x);
    if (a >= 1e9) return nf(x / 1e9, 1) + 'B';
    if (a >= 1e6) return nf(x / 1e6, a >= 1e8 ? 0 : 1) + 'M';
    if (a >= 1e3) return nf(x / 1e3, 0) + 'K';
    return nf(x, 0);
  }
  function niceMax(v) {
    if (!v || v <= 0) return 1;
    var e = Math.pow(10, Math.floor(Math.log10(v))), m = v / e;
    var s = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return s * e;
  }
  /* 图表内宽：必须扣掉容器左右 padding，否则 svg 的 width 属性会比实际可绘制区宽
     16px，CSS 的 max-width:100% 再把它压回来 → 整张图被缩小 2~5%，线条与文字全部
     重采样发糊（锯齿感的根源）。取整到整数 px 才能 1:1 落像素。 */
  function chartW(id, fallback) {
    var el = $('#' + id);
    if (!el) return fallback;
    var cs = window.getComputedStyle(el);
    /* 用 getBoundingClientRect 的**小数**宽度：clientWidth 会四舍五入，
       取整后可能比真实内容宽多 1px，反而被 max-width:100% 压回去产生 0.1% 缩放 */
    var w = el.getBoundingClientRect().width -
      (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    /* 纵向滚动条（如固定高度可滚动的热力图）会占掉一部分宽度：
       扣掉滚动条/gutter 宽，否则 svg 多出这几 px 会被 max-width 裁切色阶或压扁 */
    var sb = el.offsetWidth - el.clientWidth;
    if (sb > 0) w -= sb;
    return Math.max(240, Math.floor(w) || fallback);
  }
  function emptyBox(id, msg) {
    var el = $('#' + id);
    if (el) el.innerHTML = '<div class="no-data">' + esc(msg) + '</div>';
  }

  /* ================================================ KPI */
  /* KPI 卡的图标（统一 24×24 视框、fill 风格，颜色由 CSS 的 currentColor 给） */
  var KPI_ICONS = {
    amount: '<rect x="3.6" y="12.2" width="4.1" height="8.2" rx="1.3"/>' +
            '<rect x="9.95" y="6.4" width="4.1" height="14" rx="1.3"/>' +
            '<rect x="16.3" y="9.4" width="4.1" height="11" rx="1.3"/>',
    cp: '<rect x="8.4" y="3.4" width="7.2" height="6.6" rx="1.6"/>' +
        '<rect x="3.4" y="12.4" width="7.2" height="7.4" rx="1.6"/>' +
        '<rect x="13.4" y="12.4" width="7.2" height="7.4" rx="1.6"/>',
    poSpend: '<rect x="2.6" y="6.4" width="18.8" height="11.2" rx="2.2"/>' +
             '<circle cx="12" cy="12" r="2.7" fill="#fff"/>',
    txn: '<path d="M6.2 3.4h7.3l4.3 4.3v12.9H6.2z"/>' +
         '<rect x="8.8" y="11.2" width="6.4" height="1.6" rx=".8" fill="#fff"/>' +
         '<rect x="8.8" y="14.6" width="6.4" height="1.6" rx=".8" fill="#fff"/>',
    suppliers: '<circle cx="12" cy="8" r="3.5"/>' +
               '<path d="M4.4 20.6c0-3.7 3.4-6.1 7.6-6.1s7.6 2.4 7.6 6.1z"/>',
    stores: '<path d="M3.6 9.4h16.8l-1.3 10.8H4.9z"/>' +
            '<path d="M6.6 9.4V5.2h10.8v4.2"/>',
    days: '<circle cx="12" cy="12" r="8.4" fill-opacity=".2"/>' +
          '<path d="M12 6.6v5.9l3.7 2.3" stroke="currentColor" stroke-width="2.1" ' +
          'fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
  };

  function kpiVal(k, x) {
    if (x == null) return '—';
    if (k.fmt === 'money') return money(x, 1).replace(/ ([KMB])$/, '$1');   /* ¥138.7M，贴参考写法 */
    if (k.fmt === 'days') return days(x);
    if (k.fmt === 'pct') return (x * 100).toFixed(1) + '%';
    return nf(x, 0);
  }

  /** 差额带正负号：-¥627.7 M / +12 orders */
  function kpiSigned(k, x) {
    var sgn = x < 0 ? '-' : (x > 0 ? '+' : '');
    return sgn + kpiVal(k, Math.abs(x));
  }
  /** KPI 右侧的一行差额：ΔPY +4.2M ↑ / -1.9M ↓
      箭头用 1:1 像素的描边箭头（12×12 视框、不缩放），细线带杆，
      关于圆心对称绘制，避免缩放后亚像素模糊看起来"偏了"。 */
  function kDelta(label, txt, dir) {
    var d = dir === 'up'
      ? 'M6 8.8V3.3M3.3 5.9 6 3.3l2.7 2.6'
      : 'M6 3.2v5.5M3.3 6.1 6 8.7l2.7-2.6';
    return '<span class="k-delta ' + dir + '"><b>' + esc(label) + '</b>' +
      '<em>' + esc(txt) + '</em><i class="k-bd"><svg viewBox="0 0 12 12" ' +
      'width="12" height="12" aria-hidden="true" fill="none" stroke="#fff" ' +
      'stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="' + d + '"/></svg></i></span>';
  }

  function renderKpis() {
    var d = S.data, box = $('#kpis');
    var fy = d.fy || '';
    var pFy = (d.params && d.params.prevFy) || 'prev FY';
    box.innerHTML = (d.kpi || []).map(function (k, ki) {
      var hasPrev = k.pv != null && k.v != null;
      var diff = hasPrev ? (k.v - k.pv) : null;
      var dir = diff == null ? '' : (diff < 0 ? 'down' : (diff > 0 ? 'up' : 'flat'));

      /* 参考图样式：右侧两行 ΔPY / Δ%，每行「灰色标签 + 彩色数值 + 彩色圆形箭头」。
         颜色按国内习惯：增加红、减少绿。 */
      var pills = '';
      if (hasPrev) {
        var yoyTxt = k.yoy == null ? '—'
          : (k.yoy < 0 ? '-' : '+') + Math.abs(k.yoy * 100).toFixed(1) + '%';
        pills = kDelta('ΔPY', kpiSigned(k, diff), dir) +
          kDelta('Δ%', yoyTxt, dir);
      }
      return '<div class="kpi' + (ki === 0 ? ' kpi-hero' : '') +
        '" data-k="' + k.k + '" style="--c:' +
        KPI_COLORS[0] + '">' +
        '<div class="k-top">' +
        '<span class="k-label">' + esc(k.label) + '</span>' +
        '<span class="k-fy">(' + esc(fy) + ')</span></div>' +
        '<div class="k-mid">' +
        '<div class="k-val">' + kpiVal(k, k.v) + '</div>' +
        (pills ? '<div class="k-bot">' + pills + '</div>' : '') +
        '</div>' +
        '</div>';
    }).join('');

  }

  /* ================================================ 筛选 */
  /** 当前页的切片器筛选状态：Overview 用 S.sel，其余页各自独立，保证「功能统一但状态独立」 */
  function pageSel(scope) {
    scope = scope || sliceScope();
    if (scope === 'overview' || !scope) return S.sel;
    var st = pg(scope);
    if (!st) return S.sel;
    if (!st.sel) st.sel = newBool();
    return st.sel;
  }
  /** 某个筛选（或它的下级筛选）是否有选中值 —— 有下级时按钮也要高亮 */
  function hasAny(k) {
    if ((pageSel()[k] || []).length) return true;
    return FDEFS.some(function (x) {
      return x.parent === k && (pageSel()[x.k] || []).length;
    });
  }
  /** 按钮上的取值文字；Region 有下级 Company 时附上公司计数 */
  function fdText(f) {
    if (isReason(f.k)) return reasonText(f.k);
    var sel = pageSel()[f.k] || [];
    var txt = sel.length === 0 ? 'All' : (sel.length === 1 ? sel[0] : sel.length + ' selected');
    var kids = FDEFS.filter(function (x) { return x.parent === f.k; });
    if (kids.length) {
      /* 理由子项按「聚合名」计数（原始值可能一对多），其余按取值数 */
      var n = kids.reduce(function (a, x) {
        return a + (isReason(x.k) ? chipSel(x.k).length : (pageSel()[x.k] || []).length);
      }, 0);
      /* 多个下级（Method 下挂两个理由）用统称，别拿第一个的名字硬套 */
      var nm = kids.length === 1 ? kids[0].name.toLowerCase() : 'reason';
      if (n) txt += ' · ' + n + ' ' + nm + (n > 1 ? 's' : '');
    }
    return txt;
  }
  /** 理由切片器按钮上的文字：pageSel() 里存原始值，展示用聚合名 */
  function reasonText(k) {
    var sel = pageSel()[k] || [];
    if (!sel.length) return 'All';
    var names = reasonOpts(k).filter(function (o) {
      return o.raws.some(function (r) { return sel.indexOf(r) >= 0; });
    }).map(function (o) { return o.v; });
    if (!names.length) return sel.length + ' selected';
    return names.length === 1 ? names[0] : names.length + ' selected';
  }
  /** chips 的展示单位：普通键一个值一项；理由键按聚合名合并（多个原始值 = 一个 chip） */
  function chipSel(k) {
    var sel = pageSel()[k] || [];
    if (!isReason(k)) return sel.map(function (v) { return { label: v, vals: [v] }; });
    var out = [], used = {};
    reasonOpts(k).forEach(function (o) {
      var hit = o.raws.filter(function (r) { return sel.indexOf(r) >= 0; });
      if (!hit.length) return;
      out.push({ label: o.v, vals: hit });
      hit.forEach(function (r) { used[r] = 1; });
    });
    sel.forEach(function (v) { if (!used[v]) out.push({ label: v, vals: [v] }); });
    return out;
  }
  function optBody(k) {
    if (isReason(k)) {
      var ro = reasonOpts(k), rs = pageSel()[k] || [];
      if (!ro.length) return '<div class="fempty">Loading…</div>';
      return ro.map(function (o) {
        var on = o.raws.some(function (r) { return rs.indexOf(r) >= 0; });
        return '<label><input type="checkbox" value="' + esc(o.v) + '" data-raws="' +
          esc(JSON.stringify(o.raws)) + '"' + (on ? ' checked' : '') + '><span>' + esc(o.v) +
          '</span><span class="cnt">' + nf(o.n, 0) + '</span></label>';
      }).join('');
    }
    var opts = S.options[k] || [], sel = pageSel()[k] || [];
    var body = opts.map(function (o) {
      return '<label><input type="checkbox" value="' + esc(o.v) + '"' +
        (sel.indexOf(o.v) >= 0 ? ' checked' : '') + '><span>' + esc(o.v) +
        '</span><span class="cnt">' + nf(o.n, 0) + '</span></label>';
    }).join('');
    return body || '<div class="fempty">No options</div>';
  }
  /** 下拉里的一段：表头 + 取值列表，各自带 data-k 供勾选/清空定位 */
  function fsec(f, note) {
    return '<div class="fsec" data-k="' + f.k + '">' +
      '<div class="fpop-h"><span>' + f.name +
      (note ? '<i class="fh-note">' + note + '</i>' : '') + '</span>' +
      '<span class="fh-acts"><a data-act="all">All</a><a data-act="none">Clear</a></span></div>' +
      '<div class="fpop-b">' + optBody(f.k) + '</div></div>';
  }

  function parseRaws(inp) {
    try {
      var a = JSON.parse(inp.dataset.raws || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  /** 理由不是独立切片器，而是 Method 下拉里的第二段（同 Region → Company）。
      只增删/刷新这两个 .fsec，不重建 .fpop —— 用户可能正开着 Method 下拉在勾选。 */
  function syncReasonSlicers() {
    var drop = $('#fbar .fdrop[data-k="method"]');
    if (!drop) return;
    /* 抽屉打开时 .fpop 被搬进 #slicerPopBody，宿主不再是 drop */
    var pop = $('#slicerPopBody .fpop');
    if (pop && pop._host !== drop) pop = null;
    if (!pop) pop = drop.querySelector('.fpop');
    if (!pop) return;
    Object.keys(REASON_KEYS).forEach(function (k) {
      var sec = pop.querySelector('.fsec[data-k="' + k + '"]');
      if (!reasonVisible(k)) {
        if (sec) sec.parentNode.removeChild(sec);
        if ((pageSel()[k] || []).length) delete pageSel()[k];
        return;
      }
      if (!sec) {
        var host = document.createElement('div');
        host.innerHTML = fsec({ k: k, name: REASON_KEYS[k].name },
                              'within procurement method');
        var node = host.firstChild;
        /* 按 FDEFS 顺序插到后面第一个已存在的理由段之前，两个同显时顺序稳定 */
        var idx = FDEFS.map(function (x) { return x.k; }).indexOf(k), anchor = null;
        for (var j = idx + 1; j < FDEFS.length && !anchor; j++) {
          if (FDEFS[j].parent !== 'method') continue;
          anchor = pop.querySelector('.fsec[data-k="' + FDEFS[j].k + '"]');
        }
        if (anchor) pop.insertBefore(node, anchor);
        else pop.appendChild(node);
      } else {
        /* 选项异步到位后只换列表，不动表头/勾选焦点 */
        var body = sec.querySelector('.fpop-b');
        if (body) body.innerHTML = optBody(k);
      }
    });
    var val = drop.querySelector('.fd-val');
    if (val) val.textContent = fdText({ k: 'method', name: 'Method' });
    drop.classList.toggle('has', hasAny('method'));
    renderChips();
  }
  /** 选项来自 method-drill（已排除 method / 理由自身的筛选，等于"其他筛选下的可选值"） */
  function loadReasonOpts() {
    Object.keys(REASON_KEYS).forEach(function (k) {
      if (!reasonVisible(k) || S.reasonOpts[k]) return;
      loadMethodDrill(REASON_KEYS[k].method, function (d) {
        S.reasonOpts[k] = ((d && d.rows) || []).map(function (r) {
          return { v: r.k || 'Unassigned', n: r.n || 0,
                   raws: (r.raws && r.raws.length) ? r.raws : [r.k || ''] };
        });
        syncReasonSlicers();
      }, true);
    });
  }

  function slicerHtml(f, sub) {
    sub = sub || [];
    return '<div class="fdrop' + (hasAny(f.k) ? ' has' : '') +
      '" data-k="' + f.k + '">' +
      '<div class="fd-row">' +
      '<button type="button" class="fd-btn"><span class="fd-name">' + f.name + '</span>' +
      '<span class="fd-val">' + esc(fdText(f)) + '</span>' +
      '<span class="fd-caret" aria-hidden="true"></span></button>' +
      '</div>' +
      '<div class="fpop">' + fsec(f) +
      sub.map(function (c) { return fsec(c, 'within ' + f.name.toLowerCase()); }).join('') +
      '</div></div>';
  }

  /* 每页卡片头的财年/日期只同步自己那一页，绝不跨页写值 */
  var PG_SEL = {
    detail: { fy: '#dtFy', from: '#dtFrom', to: '#dtTo', prefix: '#dt',   chips: '#dtChips',  empty: '#dtFbarEmpty',  toggles: '#dtToggles' },
    sup:    { fy: '#supFy', from: '#supFrom', to: '#supTo', prefix: '#sup', chips: '#supChips', empty: '#supFbarEmpty', toggles: '#supToggles' },
    cat:    { fy: '#catFy', from: '#catFrom', to: '#catTo', prefix: '#cat', chips: '#catChips', empty: '#catFbarEmpty', toggles: '#catToggles' }
  };
  function syncFy(scope) {
    var ids = PG_SEL[scope]; if (!ids) return;
    var el = $(ids.fy); if (!el) return;
    var v = pg(scope).fy || '';
    if (el.value !== v) el.value = v;
    /* 值不在选项里（如自定义日期置空）时回落到空选项 */
    if (v && el.value !== v) el.value = '';
    /* 外部代码直接改了 st.fy 时，把多选列表收敛到它；多选链路自身不覆盖 */
    if (Object.prototype.toString.call(pg(scope).fyList) === '[object Array]') {
      if (v && pg(scope).fyList.indexOf(v) < 0) pg(scope).fyList = [v];
      if (!v) pg(scope).fyList = [];
    } else {
      pg(scope).fyList = v ? [v] : [];
    }
  }
  function syncDates(scope) {
    var ids = PG_SEL[scope]; if (!ids) return;
    var st = pg(scope), f = $(ids.from), t = $(ids.to);
    if (f) f.value = st.from || '';
    if (t) t.value = st.to || '';
    syncDateSlicer();
  }
  /* 兼容旧调用：只刷当前页那一组（调用点下面会逐一改成显式 scope） */
  function syncPageDates(scope) {
    syncDates(scope); syncFy(scope); syncDateSlicer();
  }

  /* ---------------- 侧边统一切片器：财年多选 + 日期范围（拖动条 + 手输） ----------------
     每页独立状态：Overview=S / detail=S.detail / sup=S.sup / cat=S.cat；
     Framework 用协议开始日期（S.fc.df/dt），不吃 PRPO 财年。 */
  function sliceScope() {
    var sc = pageScope(S.page);
    return sc || (S.page === 'framework' ? 'framework' : 'overview');
  }
  function fyHolder(scope) {
    return (scope === 'overview' || !scope) ? S : pg(scope);
  }
  function activeFyList(scope) {
    var st = fyHolder(scope), list = st.fyList;
    if (Object.prototype.toString.call(list) === '[object Array]' && list.length) return list.slice();
    return st.fy ? [st.fy] : [];
  }
  function syncFyList(scope) {
    var st = fyHolder(scope);
    if (Object.prototype.toString.call(st.fyList) !== '[object Array]') st.fyList = st.fy ? [st.fy] : [];
    if (st.fy && st.fyList.indexOf(st.fy) < 0) st.fyList = [st.fy];
    if (!st.fy && st.fyList.length) st.fy = st.fyList[0];
    /* 隐藏镜像 select 与旧事件链保持一致 */
    var ids = PG_SEL[scope], sel = $(ids ? ids.fy : '#fySel');
    if (sel) sel.value = st.fy || '';
  }
  function renderFyMulti() {
    var box = $('#fyMulti'); if (!box) return;
    var scope = sliceScope();
    var fys = (S.options && S.options.fy) || (S.fyRange ? Object.keys(S.fyRange) : []);
    if (scope === 'framework') { box.innerHTML = ''; return; }
    var picked = activeFyList(scope);
    box.innerHTML = '<button type="button" class="fy-all" id="fyAllBtn">All fiscal years</button>' +
      fys.map(function (f) {
      var on = picked.indexOf(f) >= 0;
      var rg = S.fyRange && S.fyRange[f];
      var days = rg ? (rg.from + ' ~ ' + rg.to) : '';
      return '<label class="fy-opt' + (on ? ' on' : '') + '" data-fy="' + esc(f) + '">' +
        '<input type="checkbox" value="' + esc(f) + '"' + (on ? ' checked' : '') + '>' +
        '<span>' + esc(f) + '</span><span class="fy-days">' + esc(days) + '</span></label>';
    }).join('');
    syncFyList(scope);
  }
  function fyBounds() {
    return (S.range && S.range.from && S.range.to) ? S.range :
      ((S.data && S.data.range) || { from: '2024-07-25', to: '2026-12-11' });
  }
  /** 选中的财年 → 合并日期边界（单财年即其精确区间，多财年取最早/最晚） */
  function fyUnionRange(list) {
    var rgs = (list || []).map(function (f) { return S.fyRange && S.fyRange[f]; })
      .filter(function (r) { return r && (r.from || r.to); });
    if (!rgs.length) return null;
    var from = rgs[0].from || '', to = rgs[0].to || '';
    rgs.forEach(function (r) {
      if (r.from && (!from || r.from < from)) from = r.from;
      if (r.to && (!to || r.to > to)) to = r.to;
    });
    return { from: from, to: to };
  }
  function boundsForScope() {
    if (sliceScope() === 'framework') {
      var b = S.fc && S.fc.bounds;
      if (b && b.mn && b.mx) return { from: b.mn, to: b.mx };
    }
    return fyBounds();
  }
  function dayNum(iso) {
    if (!iso) return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return null;
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  }
  function isoDay(n) {
    var dt = new Date(n * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  function syncDateSlicer() {
    var sl = $('#sideDateSlicer'); if (!sl) return;
    var scope = sliceScope(), b = boundsForScope();
    var lo = dayNum(b.from), hi = dayNum(b.to);
    if (lo == null || hi == null || hi <= lo) return;
    var from, to;
    if (scope === 'framework') { from = S.fc.df || ''; to = S.fc.dt || ''; }
    else if (scope === 'overview') { from = S.from || ''; to = S.to || ''; }
    else {
      var st = pg(scope);
      from = st.from || ''; to = st.to || '';
      /* 未手设日期时，日期轴跟随本页默认/已选财年（不写回 st.from/to，避免误判为自定义日期） */
      if (!from && !to) {
        var fr = fyUnionRange(activeFyList(scope));
        if (fr) { from = fr.from || ''; to = fr.to || ''; }
      }
    }
    var i1 = dayNum(from), i2 = dayNum(to);
    if (i1 == null) i1 = lo;
    if (i2 == null) i2 = hi;
    i1 = Math.max(lo, Math.min(hi, i1));
    i2 = Math.max(lo, Math.min(hi, Math.max(i1, i2)));
    var rMin = $('#drMin'), rMax = $('#drMax'), fill = $('#drFill');
    if (rMin && rMax) {
      rMin.min = rMax.min = 0;
      rMin.max = rMax.max = hi - lo;
      rMin.value = i1 - lo; rMax.value = i2 - lo;
      if (fill) { fill.style.left = ((i1 - lo) / (hi - lo) * 100) + '%';
                  fill.style.right = ((hi - i2) / (hi - lo) * 100) + '%'; }
    }
    var fIn = $('#drFrom'), tIn = $('#drTo');
    if (fIn) { fIn.value = from || ''; fIn.min = b.from; fIn.max = b.to; }
    if (tIn) { tIn.value = to || ''; tIn.min = b.from; tIn.max = b.to; }
    sl.dataset.boundsFrom = b.from; sl.dataset.boundsTo = b.to;
    /* 跟随财年自动填入的日期不算自定义日期范围 */
    sl.dataset.hasDate = ((from || to) && !activeFyList(scope).length) ? '1' : '0';
  }
  /** 拖动条或手输日期统一入口：同步镜像输入并触发既有页面级日期事件 */
  function applySlicerDates(from, to) {
    var scope = sliceScope(), b = boundsForScope();
    var lo = dayNum(b.from), hi = dayNum(b.to);
    if (lo != null && hi != null && hi > lo) {
      var i1 = dayNum(from), i2 = dayNum(to);
      if (i1 != null) { if (i1 < lo) i1 = lo; if (i1 > hi) i1 = hi; from = isoDay(i1); }
      if (i2 != null) { if (i2 < lo) i2 = lo; if (i2 > hi) i2 = hi; to = isoDay(i2); }
      if (i1 != null && i2 != null && i1 > i2) { var tmp = i1; i1 = i2; i2 = tmp; from = isoDay(i1); to = isoDay(i2); }
    }
    if (scope === 'overview') {
      S.from = from; S.to = to;
      /* 日期与财年互斥：一旦手动设了日期，财年置空；清空日期则回到默认最新财年 */
      if (from || to) { S.fy = ''; S.fyList = []; }
      else {
        if (!S.fy) { S.fy = S.latestFy || ''; S.fyList = S.fy ? [S.fy] : []; }
        var rg0 = fyUnionRange(activeFyList('overview'));
        if (rg0) { S.from = rg0.from; S.to = rg0.to; }
      }
      if ($('#fySel')) $('#fySel').value = S.fy || '';
      saveView(); renderFyMulti(); syncDateSlicer(); updateSideDropLabels();
      updateVisualTools(); loadAll();
    } else if (scope === 'framework') {
      $('#fcFrom').value = from; $('#fcTo').value = to;
      $('#fcFrom').dispatchEvent(new Event('change', { bubbles: true }));
      $('#fcTo').dispatchEvent(new Event('change', { bubbles: true }));
      syncDateSlicer();
    } else {
      var ids = PG_SEL[scope];
      $(ids.from).value = from; $(ids.to).value = to;
      $(ids.from).dispatchEvent(new Event('change', { bubbles: true }));
      syncDateSlicer();
    }
  }
  /** 财年多选变化：写回目标页状态，日期跟随财年区间；刷新镜像与查询 */
  function onFyListChange(scope, list) {
    var st = fyHolder(scope);
    st.fyList = list.slice();
    st.fy = list[0] || '';
    var rg = fyUnionRange(list);
    if (scope !== 'framework') {
      st.from = list.length && rg ? rg.from : '';
      st.to = list.length && rg ? rg.to : '';
    }
    var ids = PG_SEL[scope], sel = $(ids ? ids.fy : '#fySel');
    if (sel) sel.value = st.fy || '';
    saveView();
    renderFyMulti();
    syncDateSlicer();
    updateSideDropLabels();
    updateVisualTools();
    if (scope === 'overview') {
      S.fc.page = 1;
      var fyName = list.length ? list.join(' + ') : 'All fiscal years';
      if (S.page === 'overview') loadAll({ notice: {
        busy: 'Switching to ' + fyName + ' · refreshing…',
        done: 'Switched to ' + fyName + ' · updated' } });
    } else if (scope === 'framework') {
      loadContracts();
    } else {
      syncPageDates(scope);
      loadDetail(scope);
    }
  }
  function bindSideSlicers() {
    var fyBox = $('#fyMulti');
    if (fyBox) fyBox.addEventListener('change', function (e) {
      var inp = e.target.closest('input[type=checkbox]');
      if (!inp) return;
      var scope = sliceScope();
      var picked = [];
      $$('#fyMulti input[type=checkbox]:checked').forEach(function (x) { picked.push(x.value); });
      onFyListChange(scope, picked);
    });
    if (fyBox) fyBox.addEventListener('click', function (e) {
      if (e.target.closest('#fyAllBtn')) onFyListChange(sliceScope(), []);
    });
    var clr = $('#dateClearBtn');
    if (clr) clr.addEventListener('click', function () { applySlicerDates('', ''); });
    var rMin = $('#drMin'), rMax = $('#drMax');
    function sliderApply(which) {
      var b = boundsForScope(), lo = dayNum(b.from), hi = dayNum(b.to);
      if (lo == null || hi == null) return;
      var a = +rMin.value, z = +rMax.value;
      if (a > z) { if (which === 'min') a = z; else z = a; rMin.value = a; rMax.value = z; }
      applySlicerDates(isoDay(lo + a), isoDay(lo + z));
    }
    if (rMin) rMin.addEventListener('input', function () { sliderApply('min'); });
    if (rMax) rMax.addEventListener('input', function () { sliderApply('max'); });
    /* 点击轨道任意位置：移动离点击点更近的一端 */
    var sl = $('#drSlider');
    if (sl && rMin && rMax) sl.addEventListener('click', function (e) {
      if (e.target.closest('input[type=range]')) return;
      var r = sl.getBoundingClientRect(), max = +rMax.max || 100;
      var pos = Math.max(0, Math.min(max, Math.round((e.clientX - r.left) / r.width * max)));
      var a = +rMin.value, z = +rMax.value;
      if (Math.abs(pos - a) <= Math.abs(pos - z)) rMin.value = Math.min(pos, z);
      else rMax.value = Math.max(pos, a);
      sliderApply('click');
    });
    [['#drFrom', '#drTo'], ['#drTo', '#drFrom']].forEach(function (pair) {
      var el = $(pair[0]); if (!el) return;
      el.addEventListener('change', function () {
        applySlicerDates(($('#drFrom').value || '').trim(), ($('#drTo').value || '').trim());
      });
    });
  }

  /* ---------------- 右侧抽屉：切片器取值 / 财年下拉 / 当前筛选 ----------------
     侧栏只保留入口按钮，取值与当前筛选向右侧弹出，避免格子内挤叠与侧栏滚动条。
     面板节点在抽屉与宿主之间搬移，事件绑定不丢（与 fcParkCtl 同一模式）。 */
  var _sidePop = null;
  function parkSidePop() {
    if (_sidePop && _sidePop._host) {
      _sidePop._host.appendChild(_sidePop);
      _sidePop.hidden = true;
      delete _sidePop._host;
    }
    _sidePop = null;
    var shadow = $('#sideFbar .side-shadow');
    if (shadow) $$('#slicerPopBody > .chips').forEach(function (c) { shadow.appendChild(c); });
    var tmp = $('#sidePopTemp'); if (tmp) tmp.innerHTML = '';
  }
  function closeFyDrop() {
    var fy = $('#fyMulti'), bf = $('#fyDropBtn');
    if (fy) fy.hidden = true;
    if (bf) bf.setAttribute('aria-expanded', 'false');
  }
  function closeSideDrawer() {
    parkSidePop();
    closeFyDrop();
    var pop = $('#slicerPop'); if (pop) { pop.hidden = true; pop.style.top = ''; }
    var mask = $('#slicerMask'); if (mask) mask.hidden = true;
  }
  /** 弹窗上沿贴紧被点击的切片器按钮，底部超出视口时再向上收敛 */
  function placeSideDrawer(anchor) {
    var pop = $('#slicerPop'); if (!pop || pop.hidden) return;
    var el = anchor && anchor.querySelector
      ? (anchor.querySelector('.fd-btn') || anchor) : anchor;
    if (!el || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect();
    var hd = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--hd-h'), 10) || 48;
    var minT = hd + 6;
    var maxT = Math.max(minT, window.innerHeight - pop.offsetHeight - 12);
    pop.style.top = Math.round(Math.max(minT, Math.min(r.top, maxT))) + 'px';
  }
  function openSideDrawer(title, mode, host, anchor) {
    closeSideDrawer();
    var pop = $('#slicerPop'), body = $('#slicerPopBody'), mask = $('#slicerMask');
    if (!pop || !body) return;
    $('#slicerPopTitle').textContent = title;
    pop.hidden = false; if (mask) mask.hidden = false;
    /* 临时面板放独立容器，绝不用 body.innerHTML，避免抹掉常驻的 #fyMulti / chips */
    var tmp = $('#sidePopTemp');
    if (!tmp) { tmp = document.createElement('div'); tmp.id = 'sidePopTemp'; body.appendChild(tmp); }
    tmp.innerHTML = '';
    if (mode === 'fpop' && host) {
      var fp = $('.fpop', host);
      if (fp) { fp._host = host; fp.hidden = false; body.appendChild(fp); _sidePop = fp; }
    } else if (mode === 'active') {
      var scope = sliceScope();
      var chips = (scope === 'overview') ? $('#chips') : (PG_SEL[scope] ? $(PG_SEL[scope].chips) : $('#geoChips'));
      if (chips) body.appendChild(chips);
    }
    placeSideDrawer(anchor || host);
  }
  function updateSideDropLabels() {
    var bf = $('#fyDropBtn');
    if (bf && sliceScope() !== 'framework') {
      var scope = sliceScope(), list = activeFyList(scope), st = fyHolder(scope);
      var dateOn = !!(st && (st.from || st.to));
      /* 设了自定义日期时财年空掉，按钮显示占位横线 */
      bf.classList.toggle('empty', !list.length && dateOn);
      bf.textContent = list.length === 1 ? list[0]
        : (list.length ? list.length + ' fiscal years' : (dateOn ? '—' : 'All fiscal years'));
    }
  }
  function bindSideDrawer() {
    var bf = $('#fyDropBtn');
    if (bf) bf.addEventListener('click', function () {
      var fy = $('#fyMulti'); if (!fy) return;
      var willOpen = fy.hidden;
      closeSideDrawer();
      if (willOpen) {
        renderFyMulti();
        /* 下拉框紧贴财年按钮下沿，避免覆盖按钮本身 */
        var host = $('#sideDateSlicer');
        if (host) fy.style.top = (bf.offsetTop + bf.offsetHeight + 6) + 'px';
        fy.hidden = false;
        bf.setAttribute('aria-expanded', 'true');
      }
    });
    document.addEventListener('click', function (e) {
      var fy = $('#fyMulti');
      if (fy && !fy.hidden && !e.target.closest('#sideDateSlicer')) closeFyDrop();
    });
    window.addEventListener('resize', function () {
      var p = $('#slicerPop');
      if (p && !p.hidden) closeSideDrawer();
    });
    var cl = $('#slicerPopClose');
    if (cl) cl.addEventListener('click', closeSideDrawer);
    var mk = $('#slicerMask');
    if (mk) mk.addEventListener('click', closeSideDrawer);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeSideDrawer(); closeFyDrop(); }
    });

  }

  function renderFilters() {
    closeSideDrawer();
    var bar = $('#fbar'), tops = [], kids = {};
    FDEFS.forEach(function (f) {
      if (f.parent) (kids[f.parent] = kids[f.parent] || []).push(f);
      else tops.push(f);
    });
    bar.innerHTML = '<div class="fbar-slicers">' + tops.map(function (f) {
      /* 理由子段按 cond 过滤：Method 没选对应 SS 时，下拉里不该出现这一段
         （Region 的 Company 没有 cond，始终在下拉里） */
      var sub = (kids[f.k] || []).filter(function (c) {
        return !c.cond || (pageSel().method || []).indexOf(c.cond) >= 0;
      });
      return slicerHtml(f, sub);
    }).join('') + '</div>';
    var cap = $('#fbarCapsule');
    if (cap) cap.innerHTML = triCapsuleHtml('data-tgl', function (k) { return pageSel()[k]; });
    renderChips();
    updateSideDropLabels();
  }

  /** 只刷新按钮文字与 chips，避免勾选后整个下拉被重建（面板会闪一下关闭） */
  function updateFilterLabels() {
    FDEFS.forEach(function (f) {
      var drop = $('.fdrop[data-k="' + f.k + '"]');
      if (!drop) return;
      var el = $('.fd-val', drop);
      if (el) el.textContent = fdText(f);
      drop.classList.toggle('has', hasAny(f.k));
    });
    renderChips();
    updateSideDropLabels();
  }

  /* ---------------- 视觉对象头部工具（Power BI 模式） ----------------
     v-back  = Drill up：层级上退一级；已在顶层就清掉这张图造成的筛选（原「返回」）。
     v-down  = Go to next level：点击图元直接下钻（月度区域→城市→公司 / 方式→理由 / 类别→子类别），
               头部按钮在已有父级筛选时也可直接下钻。
     v-exp   = Expand all down one level：一次展开所有下一级（类目明细的子类别）。
     v-flt   = Filters affecting this visual：列出切片器 / 全局筛选 / 本图局部筛选。
     v-hl    = Highlight 开关：点图元时淡化其他（开）或只留当前（关）。
     每个按钮只在该图「有这个能力」时出现，避免把标题挤没。 */
  var BACK_LABEL = { region: 'Region', city: 'City', expense: 'Expense type', category: 'Category',
    cat1: 'Sub-Cat.',
    method: 'Procurement method', supplier: 'Supplier', company: 'Company',
    sub: 'Sub-Cat.' };
  var HL_ICON_ON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
    ' stroke-width="2.1" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M4 20v-6M9 20V6M14 20v-9M19 20V9"/></svg>';
  var HL_ICON_OFF = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
    ' stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/>' +
    '<path d="M6.4 17.6 17.6 6.4" stroke-linecap="round"/></svg>';
  /** 卡片上的能力名（v-flt 的 data-flt）→ 该卡的 card 元素 */
  function cardOf(name) {
    var b = document.querySelector('.v-flt[data-flt="' + name + '"]');
    return b ? b.closest('.card') : null;
  }
  function setBtn(el, show, title) {
    if (!el) return;
    el.hidden = !show;
    if (title) { el.title = title; el.setAttribute('aria-label', title); }
  }
  function updateVisualTools() {
    $$('.v-back').forEach(function (el) {
      var k = el.dataset.clear, vals = (S.sel && S.sel[k]) || [];
      var card = el.closest('.card');
      var isCat = !!(card && card.querySelector('#chCat'));
      var isPareto = !!(card && card.querySelector('#chPareto'));
      var isMonthly = !!(card && card.querySelector('#chMonthly'));
      /* 类别明细：展开过部门 → 上钻 = 收起全部（优先于清 cat1 筛选） */
      var nOpen = Object.keys(S.catDept || {}).length;
      if (isCat && nOpen) {
        el.hidden = false;
        var ct = 'Drill up — collapse ' + nOpen + ' expanded departments';
        el.title = ct; el.setAttribute('aria-label', ct);
        return;
      }
      /* 采购方式饼图下钻态：先退出下钻（回到方式层） */
      if (k === 'method' && S.methodDrill) {
        el.hidden = false;
        var dt = 'Drill up — exit ' + S.methodDrill + ' drill-down, back to procurement method';
        el.title = dt; el.setAttribute('aria-label', dt);
        return;
      }
      /* 帕累托子类别层：回到全量类别层 */
      if (isPareto && S.subLevel === 'sub') {
        el.hidden = false;
        var st = 'Drill up — back to all categories';
        el.title = st; el.setAttribute('aria-label', st);
        return;
      }
      /* 热力图点击类别表头下钻态：回到类别列 */
      if (k === 'heat' && S.heatDrill) {
        el.hidden = false;
        var ht = 'Drill up — back to all categories';
        el.title = ht; el.setAttribute('aria-label', ht);
        return;
      }
      /* 月度图下钻态：公司 → 城市 → 区域 逐级回退 */
      if (isMonthly && S.monthLevel && S.monthLevel !== 'region') {
        el.hidden = false;
        var mt = S.monthLevel === 'company'
          ? 'Drill up — back to cities' : 'Drill up — back to regions';
        el.title = mt; el.setAttribute('aria-label', mt);
        return;
      }
      if (!vals.length) {
        el.hidden = true;
        el.title = 'Drill up';
        return;
      }
      el.hidden = false;
      var txt = 'Drill up — clear ' + (BACK_LABEL[k] || k) + ' filter: ' + vals.join(', ');
      el.title = txt;
      el.setAttribute('aria-label', txt);
    });

    /* 下一级：月度（区域 → 城市 → 公司）、方式饼图（方式 → 理由）、帕累托（类别 → 子类别）
       三张图统一「点击图元直接下钻」；此按钮在已有父级筛选时也可直接进入下一级 */
    $$('.v-down').forEach(function (dn) {
      var cn = dn.closest('.card');
      var f = cn && cn.querySelector('.v-flt');
      var nm = f ? f.dataset.flt : '';
      var showDn = nm === 'monthly' ? (S.mMode === 'region' && S.monthLevel !== 'company')
        : nm === 'methodDonut' ? !S.methodDrill
        : nm === 'pareto' ? S.subLevel !== 'sub' : false;
      var tip = nm === 'monthly'
        ? (S.monthLevel === 'city'
          ? 'Drill down — view companies (click a city segment)'
          : 'Drill down — view cities (click a region segment)')
        : nm === 'methodDonut'
          ? 'Drill down — view single-source reasons (click SS-Exempt or SS-Non Exempt)'
          : 'Drill down — view business sub-categories (click a category bar)';
      setBtn(dn, showDn, tip);
    });

    /* 展开所有下一级：类别明细表一次展开所有部门 */
    $$('.v-exp').forEach(function (ex) {
      var pack = S.data && S.data.catdetail;
      var depts = (pack && pack.deptTotals) || [];
      var closed = depts.some(function (x) { return !(S.catDept || {})[x.dept]; });
      setBtn(ex, depts.length > 0,
        closed ? 'Expand all down one level — expand all departments' : 'All departments expanded');
      ex.disabled = !closed;
    });

    /* 突出显示开关 */
    $$('.v-hl').forEach(function (b) {
      b.classList.toggle('off', !S.hlOn);
      var t = S.hlOn
        ? 'Cross-highlight — dim other items on click (keeps the same scope)'
        : 'Cross-filter — keep only the selected item on click';
      b.title = t; b.setAttribute('aria-label', t);
      b.innerHTML = S.hlOn ? HL_ICON_ON : HL_ICON_OFF;
    });

    /* 漏斗数字高亮：财年/日期 + 生效页面筛选的数量 */
    var scope = sliceScope(), st = fyHolder(scope);
    var nF = activeFyList(scope).length || ((st && (st.from || st.to)) ? 1 : 0);
    var sel = pageSel();
    Object.keys(sel).forEach(function (k) {
      var v = sel[k] || [];
      if (!v.length || (isTri(k) && triMode(v) === 'exclude')) return;
      nF += 1;
    });
    $$('.v-flt').forEach(function (b) {
      var bd = b.querySelector('.v-badge');
      if (!bd) return;
      bd.textContent = String(nF);
      bd.hidden = nF <= 0;
      var t = 'Filters affecting this visual (' + nF + ')';
      b.setAttribute('aria-label', t);
      b.dataset.tip = t;
    });
  }
  function updateBacks() { updateVisualTools(); }

  var EXTRA_CHIP_LABEL = {
    exempt_reason: 'Exemption Reason', single_reason: 'Single Source Reason',
    cat1: 'Sub-Cat.', sub: 'Sub-Cat.', level: 'Supplier Cat.',
    supplier: 'Supplier', city: 'City',
    internal: 'Internal', oemp: 'Principal'
  };
  function renderChips() {
    var box = $('#chips'), out = [];
    FDEFS.forEach(function (f) {
      chipSel(f.k).forEach(function (c) {
        out.push('<span class="chip"><b>' + f.name + '</b><span class="chip-v">' + esc(c.label) +
          '</span><button data-k="' + f.k + '" data-v="' + esc(c.label) + '" title="Remove">×</button></span>');
      });
    });
    /* 不在 FDEFS 里的筛选（如 Sub-category）也要能看见并移除 */
    Object.keys(EXTRA_CHIP_LABEL).forEach(function (k) {
      if (FDEFS.some(function (f) { return f.k === k; })) return;
      /* 两个药丸的状态由开关自己显示，不再生成 chip */
      if (k === 'internal' || k === 'oemp') return;
      (pageSel()[k] || []).forEach(function (v) {
        out.push('<span class="chip"><b>' + EXTRA_CHIP_LABEL[k] + '</b><span class="chip-v">' + esc(v) +
          '</span><button data-k="' + k + '" data-v="' + esc(v) + '" title="Remove">×</button></span>');
      });
    });
    box.innerHTML = out.join('');
    /* 三张表格页的筛选栏各显示各的条件：本页日期范围 + 本页表头列筛选。
       不再镜像 Overview 的全局切片器（各页彻底独立），也不显示药丸（开关自己有状态）。 */
    [['detail', DT_COLS], ['sup', SUP_COLS], ['cat', CAT_COLS]].forEach(function (cfg) {
      var scope = cfg[0], st = pg(scope), ids = PG_SEL[scope], host = $(ids.chips);
      if (!host) return;
      var pageOut = [];
      /* 仅在自定义日期范围时显示 Date 药丸；跟随财年自动填入的日期不算独立筛选 */
      if (!st.fy && (st.from || st.to)) {
        var dr = (st.from || '…') + ' ~ ' + (st.to || '…');
        pageOut.push('<span class="chip"><b>Date</b><span class="chip-v">' + esc(dr) +
          '</span><button data-k="dtrange" data-scope="' + scope +
          '" title="Clear date range">×</button></span>');
      }
      cfg[1].forEach(function (c) {
        var active = scope === 'detail' ? dtActive(c.k) : supActive(c.k, scope);
        if (!active) return;
        var bits = [];
        if (st.f[c.k] && st.f[c.k].length) {
          var vals = st.f[c.k];
          bits.push(vals.length > 2 ? vals.slice(0, 2).join(', ') + ' +' + (vals.length - 2) : vals.join(', '));
        }
        if (st.q[c.k]) {
          var opName = { contains: 'contains', notcontains: 'not contains', begins: 'begins with',
                         ends: 'ends with', eq: '=', neq: '≠' }[(st.qop && st.qop[c.k]) || 'contains'];
          bits.push(opName + ' "' + st.q[c.k] + '"');
        }
        if (st.min[c.k] !== undefined && st.min[c.k] !== '') bits.push('≥' + st.min[c.k]);
        if (st.max[c.k] !== undefined && st.max[c.k] !== '') bits.push('≤' + st.max[c.k]);
        var chipK = scope === 'detail' ? 'dtcol' : (scope + 'col');
        pageOut.push('<span class="chip"><b>' + esc(c.t) + '</b><span class="chip-v">' +
          esc(bits.join(' · ')) + '</span>' +
          '<button data-k="' + chipK + '" data-col="' + esc(c.k) +
          '" title="Clear ' + esc(c.t) + ' column filter">×</button></span>');
      });
      host.innerHTML = pageOut.join('');
      var empty = $(ids.empty);
      if (empty) empty.hidden = true;
    });
    renderDtToggles();
    updateBacks();
    updateSideDropLabels();
    renderSideActive();
  }

  /* 侧栏「已激活筛选条件」紧跟当前页 Reset 一行下方（2026-12-28）：
     去掉中部 Active filters 入口按钮后，只保留这一处常驻胶囊区。 */
  function placeSideActive() {
    var box = $('#sideActive'); if (!box) return;
    var pane = $('#sideFbar .side-pane[data-pane="' + S.page + '"]');
    var row = pane && pane.querySelector('.fbar-r');
    if (row && row.nextElementSibling !== box) {
      row.parentNode.insertBefore(box, row.nextSibling);
    }
  }
  /* 侧栏常驻「已激活筛选条件」：按当前页独立筛选状态生成浅蓝胶囊，
     复用 .chips button[data-k] 的移除委托（三段开关与多值整组清除单独标记）。 */
  function renderSideActive() {
    var box = $('#sideActiveList'), wrap = $('#sideActive');
    if (!box || !wrap) return;
    placeSideActive();
    var show = (S.page !== 'framework' && S.page !== 'geo');
    wrap.hidden = !show;
    if (!show) return;
    var out = [], n = 0;
    var dims = FDEFS.map(function (f) { return [f.k, f.name]; })
      .concat(Object.keys(EXTRA_CHIP_LABEL).filter(function (k) {
        return !FDEFS.some(function (f) { return f.k === k; }) && !isTri(k);
      }).map(function (k) { return [k, EXTRA_CHIP_LABEL[k]]; }));
    dims.forEach(function (d) {
      var k = d[0], items = chipSel(k);
      if (!items.length) return;
      var lbl = items.length === 1 ? items[0].label
        : items[0].label + ' 共 ' + items.length + ' 项';
      out.push('<span class="chip"><b>' + esc(d[1]) + '</b><span class="chip-v" title="' +
        esc(items.map(function (x) { return x.label; }).join(', ')) + '">' + esc(lbl) +
        '</span><button data-k="' + esc(k) + '" data-v="' +
        esc(items.length === 1 ? items[0].label : '__all__') +
        '" title="Remove">×</button></span>');
      n += items.length;
    });
    /* 六枚三段开关由侧栏胶囊自身表达状态，不重复进 Active filters */
    box.innerHTML = out.join('');
    var bc = $('#sideActiveCnt');
    if (bc) bc.textContent = String(n);
  }

  /* 三页药丸各自独立：状态在各自 state.bool，与 Overview 的 S.sel 及其彼此互不影响 */
  function renderDtToggles() {
    ['detail', 'sup', 'cat'].forEach(function (scope) {
      var st = pg(scope), box = $(PG_SEL[scope].toggles);
      if (!box) return;
      box.innerHTML = triCapsuleHtml('data-dtgl', function (k) { return st.bool[k]; });
    });
  }

  function setSel(k, vals) {
    var sel = pageSel(); if (!vals.length) delete sel[k]; else sel[k] = vals;
    S.fc.page = 1;
  }

  /* ---------------- 突出显示（Power BI highlight） ----------------
     点图元时两种模式：
       highlight（默认）→ 本图用「点击前那份数据」重绘，未命中的项淡化但位置不变，
                          其他视觉对象照常按新筛选联动（PBI 的交叉筛选高亮）。
       filter          → 本图直接用筛选后的数据，只剩当前项（其他隐藏）。
     来源图一旦变了（别的图点击 / 筛选条改动 / 重置），高亮自动失效。 */
  function hlPack(src, key) {
    if (!S.hlOn || !S.hl || S.hl.src !== src) return null;
    if (key && S.hl.key !== key) return null;
    return S.hl;
  }
  function hlDim(src, key, val) {
    var h = hlPack(src, key);
    if (!h || !h.vals || !h.vals.length) return false;
    return h.vals.indexOf(val) < 0;
  }
  /** 本图要画的数据：高亮态用点击前的全量那份，否则用当前筛选结果 */
  function hlBase(src, pick) {
    var h = hlPack(src), d = h && h.base ? pick(h.base) : null;
    return d || pick(S.data);
  }
  function beginHl(src, key, vals) {
    if (!S.hlOn || !vals.length) { S.hl = null; S.hlFresh = false; return; }
    if (S.hl && S.hl.src === src && S.hl.key === key) {
      S.hl.vals = vals.slice();
    } else {
      S.hl = { src: src, key: key, vals: vals.slice(), base: S.data };
    }
    S.hlFresh = true;
  }
  function clearHl() { S.hl = null; S.hlFresh = false; }
  function dv(on) { return on ? ' dv' : ''; }

  /* ================================================ Chart 1 月度堆叠 */
  /* ---------------------------------------------------------------- 月度图
     两种图示，切换保留：
       region = 按区域堆叠 + 上期虚线（原样式，点柱按区域交叉筛选）
       pair   = 每月 Total / Framework Contract 两根柱 + 柱顶金额胶囊（参考样式，
                点柱下钻该月明细）
     ------------------------------------------------------------------ */
  var M_TOT = BRAND;          // Total：Trusted Blue
  var M_FC  = BLUE2;          // Framework Contract：Futuristic Blue（同集团蓝系，不用橙色）

  function mTitle(t) { var h = $('#mTitle'); if (h) h.textContent = t; }

  /* 柱顶金额胶囊（深藏青底白字，宽按字数估） */
  /* 柱宽：两种月度视图共用 —— 切换时柱子的位置、宽度、基线完全一致 */
  function barW(slot) { return Math.min(52, slot * 0.62); }

  /* 段内数字：段太矮或柱太窄就不显示；文字颜色按底色明暗自适应。
     窄图（g6，两饼图并排时）用整数紧凑格式，保证金额仍能落在段内。 */
  function segLabel(cx, yTop, h, w, v, fill) {
    if (!(v > 0) || h < 15) return '';
    var txt = money(v, w < 44 ? 0 : 1).replace(/ ([KMB])$/, '$1');
    if (txt.length * 6 > w - 4) return '';
    return '<text x="' + cx.toFixed(1) + '" y="' + (yTop + h / 2 + 4).toFixed(1) +
      '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
      '" pointer-events="none" fill="' +
      (isLight(fill) ? AX_INK : '#FFFFFF') + '">' + esc(txt) + '</text>';
  }

  /* 两种图示共用同一套坐标与 scale：切换时刻度、基线不移动 */
  /* 动态整数刻度：按当前数据最大值选「整数步长 × 段数（3~5）」，
     让最高柱贴近绘图区顶部，避免固定 niceMax(max*1.12) 留下的大片空白。
     步长以显示单位（RMB/RM）的整数倍取值，轴标签始终是 K/M/B 的整数，不出现小数或重复刻度。 */
  function monthlyAxis(maxVal) {
    var v = Math.max(1, (maxVal || 0) / S.rate);
    var target = v * 1.03;              // 只留 3% 顶空，柱顶标签仍有呼吸空间
    var unit = Math.pow(10, Math.floor(Math.log10(target / 4)));
    var mults = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < mults.length; i++) {
      var step = mults[i] * unit;
      var n = Math.max(3, Math.min(5, Math.ceil(target / step)));
      if (step * n >= target) return { ymax: step * n * S.rate, n: n };
    }
    return { ymax: 10 * unit * 5 * S.rate, n: 5 };
  }
  function monthlyGeom(d) {
    var W = chartW('chMonthly', 760), H = chartH('chMonthly', 262);
    var L = 58, R = 14, T = 30, B = 36;
    var vals = [0].concat(d.prev || [], d.total || [], d.frame || []);
    (d.series || []).forEach(function (s) { vals = vals.concat(s.vals || []); });
    var ax = monthlyAxis(Math.max.apply(null, vals));
    return { W: W, H: H, L: L, R: R, T: T, B: B,
      iw: W - L - R, ih: H - T - B, ymax: ax.ymax, n: ax.n };
  }
  /* X 轴用 3 字母月份：12 个刻度挤在 ~690px 里，全称会互相压字（AuguSemptOcto…）。
     悬停 tooltip 仍直接取 labelsLong 给全称，所以缩写只影响坐标轴。 */
  function monthLabels(d) {
    return d.labels && d.labels.length ? d.labels : (d.labelsLong || []);
  }
  function yAxisText(L, T, ih, W, R, ymax, n) {
    var steps = n || 4, g = '';
    for (var t = 0; t <= steps; t++) {
      var y = T + ih - ih * t / steps;
      g += '<text x="' + (L - 8) + '" y="' + (y + 3.5).toFixed(1) +
        '" text-anchor="end" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '">' + axisMoney(ymax * t / steps) + '</text>';
    }
    return g;
  }

  function renderMonthly() {
    if (S.mMode === 'pair') return renderMonthlyPair();
    return renderMonthlyArea();
  }

  /* ---------------- 堆叠面积流（同坐标与下钻口径） ---------------- */
  function renderMonthlyArea() {
    var d = hlBase('monthly', function (x) { return x.monthly; }), box = $('#chMonthly');
    var ml = S.monthLevel || 'region';
    mTitle('Monthly Spend by ' + (ml === 'company' ? 'Company' : ml === 'city' ? 'City' : 'Region'));
    if (!d || !d.series || !d.series.length) {
      emptyBox('chMonthly', 'No data for the current filters'); return;
    }
    var G = monthlyGeom(d), W = G.W, H = G.H, L = G.L, R = G.R,
      T = G.T, B = G.B, iw = G.iw, ih = G.ih, ymax = G.ymax;
    var mLbl = monthLabels(d);
    var idx = d.labels.map(function (_, i) { return i; });
    var totals = idx.map(function (i) {
      return d.series.reduce(function (s, x) { return s + (x.vals[i] || 0); }, 0);
    });
    if (!totals.some(function (v) { return v > 0; })) {
      emptyBox('chMonthly', 'No data for the current filters'); return;
    }
    var n = idx.length, slot = iw / n;
    var xOf = function (j) { return L + j * slot + slot / 2; };
    var yOf = function (v) { return T + ih - v / ymax * ih; };

    var g = yAxisText(L, T, ih, W, R, ymax, G.n) +
      '<line x1="' + L + '" y1="' + (T + ih).toFixed(1) + '" x2="' + (W - R) + '" y2="' +
      (T + ih).toFixed(1) + '" stroke="' + GRID + '" stroke-width="1"/>';

    var areas = '', acc = idx.map(function () { return 0; }), bands = [];
    d.series.forEach(function (s, si) {
      var upper = [], lower = [], faded = hlDim('monthly', ml, s.k);
      idx.forEach(function (mi, j) {
        var v = s.vals[mi] || 0;
        lower.push([xOf(j), yOf(acc[j])]);
        acc[j] += v;
        upper.push([xOf(j), yOf(acc[j])]);
      });
      bands.push({ k: s.k, l: s.l, upper: upper.map(function (p) { return p[1]; }),
        lower: lower.map(function (p) { return p[1]; }) });
      var top = upper.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' L ');
      var bot = lower.reverse().map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' L ');
      areas += '<path class="seg' + dv(faded) + '" data-reg="' + esc(s.k) + '" data-lvl="' + ml +
        '" d="M ' + top + ' L ' + bot + ' Z" fill="' + CAT_COLORS[si % CAT_COLORS.length] +
        '" stroke="#FFFFFF" stroke-width="1" stroke-opacity=".55"/>';
    });

    var caps = '', prevPts = [];
    idx.forEach(function (mi, j) {
      var x = xOf(j);
      if (totals[mi] > 0) caps += '<text class="mtot" x="' + x.toFixed(1) +
        '" y="' + (yOf(totals[mi]) - 6).toFixed(1) + '" text-anchor="middle">' +
        axisMoney(totals[mi]) + '</text>';
      if ((d.prev || [])[mi] > 0) prevPts.push([x, yOf(d.prev[mi])]);
      caps += '<text x="' + x.toFixed(1) + '" y="' + (H - B + 16) +
        '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '">' +
        esc(truncPx(mLbl[mi] || '', slot - 4, AX_FS)) + '</text>';
    });
    var prevLine = '';
    if (prevPts.length > 1) {
      prevLine = '<polyline points="' + prevPts.map(function (p) {
        return p[0].toFixed(1) + ',' + p[1].toFixed(1);
      }).join(' ') + '" fill="none" stroke="' + ACCENT + '" stroke-width="1.8" stroke-dasharray="5 3"/>';
    }
    $('#mLegend').innerHTML = d.series.map(function (s, i) {
      return '<span' + dv(hlDim('monthly', ml, s.k)) + ' title="' + esc(s.k) +
        '"><i style="background:' + CAT_COLORS[i % CAT_COLORS.length] + '"></i>' +
        esc(truncPx(s.l || s.k, 96, 11.5)) + '</span>';
    }).join('') +
      '<span><i style="background:repeating-linear-gradient(90deg,' + ACCENT +
      ' 0 4px,transparent 4px 7px);height:2px;border-radius:0"></i>Prior year</span>';

    box.innerHTML = svg(W, H, g + areas + prevLine + caps +
      '<text x="' + (L + iw / 2) + '" y="' + (H - 3) +
      '" class="t-note" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
      '" fill="' + AX_INK + '">Fiscal month</text>');
    S._areaBands = { L: L, T: T, iw: iw, ih: ih, slot: slot, bands: bands };
  }
  /** 面积流几何命中：按鼠标坐标反算月份与色带，避免细带 bbox 中心落空 */
  function areaHit(e) {
    var meta = S._areaBands, el = $('#chMonthly svg');
    if (!meta || !el || !meta.bands.length) return null;
    var r = el.getBoundingClientRect(), vb = el.viewBox.baseVal;
    var sx = (e.clientX - r.left) / r.width * vb.width;
    var sy = (e.clientY - r.top) / r.height * vb.height;
    if (sx < meta.L || sx > meta.L + meta.iw || sy < meta.T - 6 || sy > meta.T + meta.ih + 6) return null;
    var mi = Math.min(meta.bands[0].upper.length - 1,
      Math.max(0, Math.floor((sx - meta.L) / meta.slot)));
    for (var i = meta.bands.length - 1; i >= 0; i--) {
      var b = meta.bands[i];
      if (sy >= b.upper[mi] - 6 && sy <= b.lower[mi] + 6) {
        return { k: b.k, l: b.l, m: mi, lvl: S.monthLevel || 'region' };
      }
    }
    return null;
  }

  /* ---------------- 参考样式：Total 由 Framework + Non-framework 堆叠而成 ---------------- */
  function renderMonthlyPair() {
    var d = S.data.monthly, box = $('#chMonthly');
    mTitle('Total vs Framework Contract');
    if (!d || !d.total) { emptyBox('chMonthly', 'No monthly data'); return; }
    var tot = d.total, frm = d.frame || [];
    var lbl = monthLabels(d);
    if (!tot.some(function (v) { return v > 0; })) {
      emptyBox('chMonthly', 'No data for the current filters'); return;
    }

    var G = monthlyGeom(d), W = G.W, H = G.H, L = G.L, R = G.R,
      T = G.T, B = G.B, iw = G.iw, ih = G.ih;
    var ymax = G.ymax;

    /* 与区域视图共用同一套坐标、柱宽、基线：切换时整图完全不动 */
    var n = Math.max(lbl.length || 0, 12);
    var slot = iw / n, bw = barW(slot);

    var g = yAxisText(L, T, ih, W, R, ymax, G.n) +
      '<line x1="' + L + '" y1="' + (T + ih).toFixed(1) + '" x2="' + (W - R) + '" y2="' +
      (T + ih).toFixed(1) + '" stroke="' + GRID + '" stroke-width="1"/>';

    /* 圆角顶柱 + 柱顶总额标 + 橙色上期虚线；沿用同一 pseg 命中契约 */
  var yOf = function (v) { return T + ih - v / ymax * ih; };
    var mBars = '', prevPts = [], rr = Math.min(3, bw / 4);
    for (var mi = 0; mi < n; mi++) {
      var mt = tot[mi] || 0, mf = Math.min(frm[mi] || 0, mt);
      var mcx = L + mi * slot + slot / 2;
      var mx = L + mi * slot + (slot - bw) / 2;
      if (mt > 0) {
        var mhAll = mt / ymax * ih, mhF = mf / ymax * ih;
        var myTop = T + ih - mhAll, mOther = mt - mf, mhO = mhAll - mhF;
        if (mhO > 0.4) {
          var r2 = Math.min(rr, mhO / 2);
          mBars += '<path class="pseg" data-m="' + mi + '" data-s="other" data-v="' + mOther +
            '" d="M' + mx.toFixed(1) + ',' + (myTop + r2).toFixed(1) +
            ' Q' + mx.toFixed(1) + ',' + myTop.toFixed(1) + ' ' + (mx + r2).toFixed(1) + ',' + myTop.toFixed(1) +
            ' L' + (mx + bw - r2).toFixed(1) + ',' + myTop.toFixed(1) +
            ' Q' + (mx + bw).toFixed(1) + ',' + myTop.toFixed(1) + ' ' + (mx + bw).toFixed(1) + ',' + (myTop + r2).toFixed(1) +
            ' L' + (mx + bw).toFixed(1) + ',' + (myTop + mhO).toFixed(1) +
            ' L' + mx.toFixed(1) + ',' + (myTop + mhO).toFixed(1) + ' Z" fill="' + PAIR_OTHER + '"/>';
          mBars += segLabel(mcx, myTop, mhO, bw, mOther, PAIR_OTHER);
        }
        if (mhF > 0.4) {
          mBars += '<rect class="pseg" data-m="' + mi + '" data-s="frm" data-v="' + mf +
            '" x="' + mx.toFixed(1) + '" y="' + (myTop + mhO).toFixed(1) + '" width="' + bw.toFixed(1) +
            '" height="' + mhF.toFixed(1) + '" fill="' + PAIR_FRM + '"/>';
          mBars += segLabel(mcx, myTop + mhO, mhF, bw, mf, PAIR_FRM);
        }
        mBars += '<text class="mtot" x="' + mcx.toFixed(1) +
          '" y="' + (myTop - 6).toFixed(1) + '" text-anchor="middle">' +
          axisMoney(mt) + '</text>';
      }
      if ((d.prev || [])[mi] > 0) prevPts.push([mcx, yOf(d.prev[mi])]);
      mBars += '<text x="' + mcx.toFixed(1) + '" y="' + (H - B + 16) +
        '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '">' + esc(truncPx(lbl[mi] || '', slot - 2, AX_FS)) + '</text>';
    }
    var mPrev = prevPts.length > 1
      ? '<polyline points="' + prevPts.map(function (p) {
          return p[0].toFixed(1) + ',' + p[1].toFixed(1);
        }).join(' ') + '" fill="none" stroke="' + ACCENT +
        '" stroke-width="1.8" stroke-dasharray="5 3"/>' : '';
    $('#mLegend').innerHTML =
      '<span><i style="background:' + PAIR_FRM + '"></i>Framework Contract</span>' +
      '<span><i style="background:' + PAIR_OTHER + '"></i>Non-framework</span>' +
      '<span><i style="background:repeating-linear-gradient(90deg,' + ACCENT +
      ' 0 4px,transparent 4px 7px);height:2px;border-radius:0"></i>Prior year</span>';
    box.innerHTML = svg(W, H, g + mBars + mPrev +
      '<text x="' + (L + iw / 2) + '" y="' + (H - 3) +
      '" class="t-note" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
      '" fill="' + AX_INK + '">Fiscal month</text>');
    return;
  }

  /* ================================================ Chart 2 帕累托 */
  /* 帕累托两层的行集：
       category 层 → /data 的 pareto.rows（按类别）
       sub 层      → 当前选中类别下的子类别（/data 的 pareto.subsMap，前端合并重算累计）
     高亮态一律用「点击前」那份，保证柱子数量与位置不跳。 */
  function paretoPack() {
    var d = hlBase('pareto', function (x) { return x.pareto; });
    if (S.subLevel !== 'sub') {
      return { rows: (d && d.rows) || [], total: (d && d.total) || 0, level: 'category' };
    }
    var cats = (S.sel.category || []).slice();
    var src = (d && d.subsMap) || {};
    if (!cats.length) cats = Object.keys(src);
    var map = {}, order = [];
    cats.forEach(function (c) {
      (src[c] || []).forEach(function (it) {
        var g = map[it.k];
        if (!g) { g = map[it.k] = { k: it.k, v: 0, n: 0, po_paid: 0 }; order.push(it.k); }
        g.v += it.v || 0; g.n += it.n || 0; g.po_paid += it.po || 0;
      });
    });
    var rows = order.map(function (k) { return map[k]; })
      .sort(function (a, b) { return b.v - a.v; });
    var total = rows.reduce(function (s, r) { return s + r.v; }, 0);
    /* 子类别可能有几十个：留 Top 14 + 一根 Other，柱宽和标签才看得清 */
    if (rows.length > 15) {
      var rest = rows.slice(14);
      var o = { k: 'Other · ' + rest.length, v: 0, n: 0, po_paid: 0, other: 1 };
      rest.forEach(function (r) { o.v += r.v; o.n += r.n; o.po_paid += r.po_paid; });
      rows = rows.slice(0, 14).concat([o]);
    }
    var acc = 0;
    rows.forEach(function (r) {
      acc += r.v;
      r.cum = total ? acc / total : null;
      r.share = total ? r.v / total : null;
    });
    return { rows: rows, total: total, level: 'sub' };
  }

  function renderPareto() {
    var pack = paretoPack(), rows = pack.rows;
    var box = $('#chPareto');
    var pt = $('#pTitle');
    if (pt) {
      pt.textContent = S.subLevel === 'sub' ? 'Sub-Cat. Spend (Pareto)' : 'Category Spend (Pareto)';
    }
    if (!rows.length) {
      emptyBox('chPareto', S.subLevel === 'sub'
        ? 'No sub-categories for the current filters' : 'No categories for the current filters');
      return;
    }
    var hlKey = S.subLevel === 'sub' ? 'sub' : 'category';
    var W = chartW('chPareto', 660), narrow = W < 500;
    var H = chartH('chPareto', 275);
    var L = narrow ? 44 : 50, R = narrow ? 38 : 42, T = 16, B = 44;
    var iw = W - L - R, ih = H - T - B;
    var ymax = niceMax(Math.max.apply(null, rows.map(function (r) { return r.v || 0; })) * 1.08);

    var n = rows.length, slot = iw / n, bw = Math.min(58, slot * 0.56);

    /* 只留左右刻度文字；80% 参考线是业务判据，不是背景网格，予以保留 */
    var g = '';
    for (var t = 0; t <= 4; t++) {
      var y = T + ih - ih * t / 4;
      g += '<text x="' + (L - 8) + '" y="' + (y + 3.5).toFixed(1) +
        '" text-anchor="end" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '">' + axisMoney(ymax * t / 4) + '</text>' +
        '<text x="' + (W - R + 8) + '" y="' + (y + 3.5).toFixed(1) +
        '" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '">' + Math.round(t * 25) + '%</text>';
    }
    // 80% 参考线
    var y80 = T + ih - ih * 0.8;
    g += '<line x1="' + L + '" y1="' + y80.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y80.toFixed(1) +
      '" stroke="' + SIGNAL + '" stroke-width="1.2" stroke-dasharray="6 4"/>' +
      '<text x="' + (W - R - 6) + '" y="' + (y80 - 5).toFixed(1) +
      '" text-anchor="end" font-size="' + AX_FS + '" font-weight="' + AX_FW +
      '" fill="' + SIGNAL + '">80%</text>';

    var bars = '', pts = [];
    rows.forEach(function (r, i) {
      var h = (r.v || 0) / ymax * ih;
      var x = L + i * slot + (slot - bw) / 2, y = T + ih - h;
      /* 单一主色：金额大小由柱高表达，不再叠加色阶 */
      var faded = hlDim('pareto', hlKey, r.k);
      bars += '<rect class="pbar' + dv(faded) + '" data-cat="' + esc(r.k) + '"' +
        (r.other ? ' data-other="1"' : '') + ' x="' + x.toFixed(1) +
        '" y="' + y.toFixed(1) +
        '" width="' + bw.toFixed(1) + '" height="' + Math.max(0, h).toFixed(1) +
        '" fill="' + (faded ? NEUTRAL_L : BRAND) + '" rx="3"/>';
      pts.push([x + bw / 2, T + ih - (r.cum || 0) * ih]);

      /* 柱内金额（11-26 用户要求）：够高的柱子把金额放柱内白字；
         太矮的放在柱顶上方 4px（累计折线始终在柱顶之上，不会压字） */
      var amt = barMoney(r.v), labelW = amt.length * 7.2;
      /* 窄槽位改用整数紧凑格式（58.0M → 58M），字号字重不变；柱内放不下就放柱顶 */
      if (labelW > slot - 2) { amt = axisMoney(r.v); labelW = amt.length * 7.2; }
      var inBar = h >= 19 && labelW <= bw - 3;
      if (labelW <= slot - 2 && amt !== '0M') {
        bars += '<text class="pamt' + dv(faded) + '" x="' + (x + bw / 2).toFixed(1) +
          '" y="' + (inBar ? (y + h / 2 + 3.5).toFixed(1) : (y - 4).toFixed(1)) +
          '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
          '" fill="' + (inBar ? '#FFFFFF' : (faded ? NEUTRAL : AX_INK)) +
          '" pointer-events="none">' + amt + '</text>';
      }
      /* 横向短标签避免 45° 截断 */
      var nm = truncPx(r.k, Math.max(20, slot - 8), AX_FS);
      bars += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (T + ih + 22) +
        '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + (faded ? NEUTRAL : AX_INK) + '" pointer-events="none">' + esc(nm) + '</text>';
    });

    /* 累计面积带/折线/点/胶囊均为装饰层：必须 pointer-events="none"，
       否则半透明面积带覆盖在柱体之上会拦截 rect.pbar 的点击与悬浮 */
    var line = '<polyline points="' + pts.map(function (p) {
      return p[0].toFixed(1) + ',' + p[1].toFixed(1);
    }).join(' ') + '" fill="none" stroke="' + ACCENT + '" stroke-width="1.8" pointer-events="none"/>';
    var dots = pts.map(function (p) {
      return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) +
        '" r="2.6" fill="' + ACCENT + '" pointer-events="none"/>';
    }).join('');

    var extra = '';
    if (pts.length) {
      var areaD = 'M ' + pts.map(function (p) {
        return p[0].toFixed(1) + ',' + p[1].toFixed(1);
      }).join(' L ') + ' L ' + pts[pts.length - 1][0].toFixed(1) + ',' + (T + ih).toFixed(1) +
        ' L ' + pts[0][0].toFixed(1) + ',' + (T + ih).toFixed(1) + ' Z';
      extra += '<path d="' + areaD + '" fill="' + ACCENT + '" fill-opacity=".10" pointer-events="none"/>';
      var k80 = -1;
      for (var q = 0; q < rows.length; q++) { if ((rows[q].cum || 0) >= 0.8) { k80 = q; break; } }
      if (k80 >= 0) {
        var cx80 = W - R - 44;
        extra += '<rect x="' + (cx80 - 40).toFixed(1) + '" y="' + (y80 - 22).toFixed(1) +
          '" width="80" height="16" rx="8" fill="#FFFFFF" stroke="' + ACCENT +
          '" stroke-width="1" pointer-events="none"/>' +
          '<text class="pcap" x="' + cx80.toFixed(1) + '" y="' + (y80 - 11).toFixed(1) +
          '" text-anchor="middle" pointer-events="none">80% · Top ' + (k80 + 1) + '</text>';
      }
    }

    /* 类别名本身已经说明维度，X 轴标题省掉——字号放大后它会和旋转标签压在一起 */
    box.innerHTML = svg(W, H, g + bars + extra + line + dots);
  }

  /* ================================================ 类别明细表
     参考 AdventureWorks Sales 里「Product details by profitability」那个视觉对象：
     行 = 业务类别（父，可展开） → 业务子类别（子，点击交叉筛选）。
     业务子类别 来自 dim_fc_category 按单号 1:1 关联，与帕累托图的采购类别口径分离。 */
  function renderCatDetails() {
    var d = hlBase('catdetail', function (x) { return x.catdetail; }), box = $('#chCat');
    if (!d || !d.rows || !d.rows.length) {
      box.innerHTML = '<div class="no-data">No categories for the current filters</div>';
      return;
    }
    var q = ($('#catQ') ? $('#catQ').value : '').trim().toLowerCase();
    var rows = d.rows.filter(function (r) {
      return !q || (r.k || '').toLowerCase().indexOf(q) >= 0 ||
        (r.dept || '').toLowerCase().indexOf(q) >= 0;
    });
    var depts = (d.deptTotals || []).filter(function (t) {
      return !q || (t.dept || '').toLowerCase().indexOf(q) >= 0 ||
        rows.some(function (r) { return r.dept === t.dept; });
    });
    var tot = d.total || 0, sel = S.sel.cat1 || [], MAXB = 0.68;
    var paidTot = d.rows.reduce(function (s, r) { return s + (r.po_paid || 0); }, 0);
    /* 条形按「占最大类别的比例」缩放（PBI 数据条默认就是比最大值） */
    var maxShare = tot ? (d.rows[0].v || 0) / tot : 1;
    var shareBar = function (share, light) {
      return '<td class="cd-share"><i style="width:' +
        ((maxShare ? share / maxShare : 0) * MAXB * 100).toFixed(1) +
        '%;background:' + (light ? NEUTRAL_L : BRAND) + '"></i><b>' +
        pct(share) + '</b></td>';
    };
    var subMap = {};
    rows.forEach(function (r) { (subMap[r.dept] || (subMap[r.dept] = [])).push(r); });
    var body = depts.map(function (t) {
      var dp = t.dept || 'Unassigned';
      var kids = subMap[dp] || [];
      var open = !!S.catDept[dp] || !!q;
      var share = tot ? (t.v || 0) / tot : 0;
      var tog = '<button type="button" class="cd-tog' + (open ? ' on' : '') +
        '" data-dept="' + esc(dp) + '" title="' + (open ? 'Collapse' : 'Expand') +
        ' — ' + esc(dp) + '">' + (open ? '−' : '+') + '</button>';
      var head = '<tr class="cd-dept" data-dept="' + esc(dp) + '">' +
        '<td class="cd-cat" title="' + esc(dp) + '">' + tog + '<span>' + esc(dp) + '</span></td>' +
        '<td class="cd-sub">' + kids.length + ' types</td>' +
        '<td class="num">' + nf(t.sup, 0) + '</td>' +
        '<td class="num">' + nf(t.n, 0) + '</td>' +
        '<td class="num cd-money">' + money(t.v, 1) + '</td>' +
        '<td class="num">' + money(t.po_paid, 1) + '</td>' + shareBar(share, true) + '</tr>';
      if (!open) return head;
      return head + kids.map(function (r) {
        var ks = tot ? (r.v || 0) / tot : 0;
        var on = sel.indexOf(r.k) >= 0;
        return '<tr class="cd-row' + (on ? ' on' : '') +
          dv(hlDim('catdetail', 'cat1', r.k)) + '" data-cat="' + esc(r.k) + '">' +
          '<td class="cd-tree">└</td>' +
          '<td class="cd-cat cd-cat2" title="' + esc(r.k) + '"><span>' + esc(r.k) + '</span></td>' +
          '<td class="num">' + nf(r.sup, 0) + '</td>' +
          '<td class="num">' + nf(r.n, 0) + '</td>' +
          '<td class="num cd-money">' + money(r.v, 1) + '</td>' +
          '<td class="num">' + money(r.po_paid, 1) + '</td>' + shareBar(ks, false) + '</tr>';
      }).join('');
    }).join('');
    if (!body) body = '<tr><td class="empty" colspan="7">No matching categories</td></tr>';

    var st = S.data.status || {};
    var total = '<tr class="cd-total">' +
      '<td class="cd-cat"><span>Total</span></td><td class="cd-sub"></td>' +
      '<td class="num">' + nf(st.suppliers, 0) + '</td>' +
      '<td class="num">' + nf(st.txn, 0) + '</td>' +
      '<td class="num cd-money">' + money(tot, 1) + '</td>' +
      '<td class="num">' + money(paidTot, 1) + '</td>' +
      '<td class="cd-share"><i style="width:' + (MAXB * 100) + '%;background:var(--navy)"></i>' +
      '<b>' + pct(1) + '</b></td></tr>';

    box.innerHTML = '<table class="cd-tbl"><thead><tr>' +
      '<th class="cd-cat">Category</th><th class="cd-cat">Sub-Cat.</th>' +
      '<th class="num">Suppliers</th><th class="num">Orders</th>' +
      '<th class="num">Spend</th><th class="num">PO Paid</th><th>Share</th></tr></thead>' +
      '<tbody>' + body + (q ? '' : total) + '</tbody></table>';
    /* 铺满：等高之后再补齐高度，让合计行贴着卡片底边（否则和右侧热力卡错位） */
    requestAnimationFrame(function () { requestAnimationFrame(fitCatTable); });
    saveView();               // 展开/收起不走 loadAll，单独落一次
  }

  /** 类别表固定行高与卡片高度：筛选/展开只改变滚动行数，不撑高行或卡片 */
  function fitCatTable() {
    var tbl = $('#chCat') && $('#chCat').querySelector('.cd-tbl');
    if (tbl) tbl.style.height = '';
  }

  /** 数值色阶：柱形按 v/max 从浅色渐变到主题深色，小值也保留最低可见强度 */
  function ramp(v, max, light, dark, minK) {
    var k = max > 0 ? Math.max(minK || 0.3, Math.min(1, v / max)) : (minK || 0.3);
    return mix(light, dark, k);
  }
  function mix(a, b, k) {
    var pa = hex(a), pb = hex(b);
    var r = Math.round(pa[0] + (pb[0] - pa[0]) * k);
    var g = Math.round(pa[1] + (pb[1] - pa[1]) * k);
    var bl = Math.round(pa[2] + (pb[2] - pa[2]) * k);
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
  }
  function hex(h) {
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  }
  /** 浅色块上用深字（浅天蓝扇区里的百分比标签不能是白的） */
  function isLight(h) {
    var p = h.charAt(0) === '#' ? hex(h)
      : (h.match(/\d+/g) || [255, 255, 255]).map(Number);
    return (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255 > 0.62;
  }

  /* ================================================ Chart 3 环形 */
  function renderExpenseDonut() {
    drawDonut(hlBase('chDonut', function (x) { return x.donut; }) || [],
      'chDonut', 'donutLegend', 'chDonut', 'expense');
  }
  /* 采购方式环形：默认第一层（方式）；点 SS-Exempt / SS-Non Exempt 下钻到各自的理由层。
     下钻数据走单独接口按需取（塞在 /data 里会让整页每次刷新多跑两次全表 JOIN）。 */
  var drillPending = {};
  /** skipReason=true：给切片器取「可选值」，要排除理由自身的筛选（否则选完只剩已选值）；
      false/省略：图里下钻用，跟着当前筛选走。两种口径各存一份缓存。 */
  function loadMethodDrill(mk, cb, skipReason) {
    var key = mk + (skipReason ? '|opt' : '|f');
    if (S.drill[key]) { if (cb) cb(S.drill[key]); return; }
    if (drillPending[key]) { if (cb) drillPending[key].push(cb); return; }
    drillPending[key] = cb ? [cb] : [];
    api('/api/board/method-drill',
        qs({ method: mk }, skipReason ? ['method', 'exempt_reason', 'single_reason'] : ['method']))
      .then(function (d) {
        S.drill[key] = d;
        var q = drillPending[key] || [];
        delete drillPending[key];
        q.forEach(function (fn) { if (fn) fn(d); });
      })
      .catch(function (e) {
        delete drillPending[key];
        toast('Failed to load reasons: ' + e.message, 3500);
      });
  }
  function renderMethodDonut() {
    var t = $('#mDonutTitle'), drill = S.methodDrill;
    var pack = drill ? S.drill[drill + '|f'] : null;
    if (drill) {
      var rkey = drill === 'SS-Exempt' ? 'exempt_reason' : 'single_reason';
      t.textContent = (drill === 'SS-Exempt' ? 'Exemption Reason' : 'Single Source Reason') + ' · ' + drill;
      /* 下钻层跟筛选走（切片器选了理由就只剩该理由），不再做「淡化未选项」 */
      if (pack) drawDonut(pack.rows || [], 'chMethodDonut', 'methodDonutLegend', 'chMethodDonut', rkey);
      else emptyBox('chMethodDonut', 'Loading…');
      return;
    }
    t.textContent = 'Spend by Method';
    drawDonut(hlBase('chMethodDonut', function (x) { return x.methodDonut; }) || [],
      'chMethodDonut', 'methodDonutLegend', 'chMethodDonut', 'method');
  }
  function drawDonut(rows, chartId, legendId, src, key) {
    if (!rows.length) { emptyBox(chartId, 'No data for the current filters'); $('#' + legendId).innerHTML = ''; return; }
    return drawHalfDonut(rows, chartId, legendId, src, key);
  }

  /* ---------------- 180° 半环仪表 + 右侧排名条列 ---------------- */
  function drawHalfDonut(rows, chartId, legendId, src, key) {
    var W = chartW(chartId, 340), H = chartH(chartId, 186);
    var R = Math.min(W * 0.44, (H - 34) / 2);
    var cx = W / 2, cy = Math.round(H / 2 + R / 2 + 4), r0 = R * 0.58;
    var tot = rows.reduce(function (s, x) { return s + (x.v || 0); }, 0) || 1;
    var a0 = Math.PI, paths = '';
    rows.forEach(function (x, i) {
      var frac = (x.v || 0) / tot, a1 = a0 + frac * Math.PI;
      var col = CAT_COLORS[i % CAT_COLORS.length];
      var faded = src ? hlDim(src, key, x.k) : false;
      if (frac > 0.9999) {
        paths += '<path class="dseg" data-exp="' + esc(x.k) + '" d="' +
          arc(cx, cy, R, r0, Math.PI, Math.PI * 2) + '" fill="' + col + '"/>';
      } else {
        paths += '<path class="dseg' + dv(faded) + '" data-exp="' + esc(x.k) +
          '" d="' + arc(cx, cy, R, r0, a0, a1) + '" fill="' + col +
          '" stroke="#FFFFFF" stroke-width="2"/>';
      }
      a0 = a1;
    });
    var center = '<text x="' + cx + '" y="' + (cy - 18) + '" text-anchor="middle" font-size="' +
      AX_FS + '" font-weight="' + AX_FW + '" fill="' + AX_INK + '">Total</text>' +
      '<text x="' + cx + '" y="' + (cy - 2) + '" class="t-big" text-anchor="middle" font-size="17" ' +
      'font-weight="600" fill="' + BRAND + '">' + money(tot, 1) + '</text>';
    $('#' + chartId).innerHTML = svg(W, H, paths + center);
    var maxShare = rows.reduce(function (m, x) { return Math.max(m, x.share || 0); }, 0) || 1;
    $('#' + legendId).innerHTML = rows.map(function (x, i) {
      var col = CAT_COLORS[i % CAT_COLORS.length];
      var faded = src ? hlDim(src, key, x.k) : false;
      return '<span class="li rank' + dv(faded) + '" data-exp="' + esc(x.k) + '">' +
        '<span class="r-top"><i style="background:' + col + '"></i>' +
        '<span class="lb" title="' + esc(x.k) + ' · ' + money(x.v, 1) + ' · ' + pct(x.share) + '">' +
        esc(x.k) + '</span><span class="pc">' + pct(x.share) + '</span></span>' +
        '<span class="r-bar"><i style="width:' + ((x.share || 0) / maxShare * 100).toFixed(1) +
        '%;background:' + col + '"></i></span>' +
        '<span class="r-val">' + money(x.v, 1) + '</span></span>';
    }).join('');
  }

  function arc(cx, cy, R, r0, a0, a1) {
    var p = function (r, a) { return [(cx + r * Math.cos(a)).toFixed(2), (cy + r * Math.sin(a)).toFixed(2)]; };
    var large = (a1 - a0) > Math.PI ? 1 : 0;
    var o0 = p(R, a0), o1 = p(R, a1), i1 = p(r0, a1), i0 = p(r0, a0);
    return 'M' + o0 + 'A' + R + ',' + R + ' 0 ' + large + ' 1 ' + o1 +
      'L' + i1 + 'A' + r0 + ',' + r0 + ' 0 ' + large + ' 0 ' + i0 + 'Z';
  }

  /* ================================================ Chart 4 双色系热力图
     行 = Top N 供应商（卡头 Top 下拉），列 = 业务类别 / 业务子类别（卡头维度下拉，切换维度而非筛选）；
     单元格按「相对行均值」红蓝双色条件格式：高于行均值蓝色阶、低于红色阶。 */
  function heatCols(h) {
    if (!h || !h.cols) return [];
    return h.cols.map(function (c) { return typeof c === 'string' ? c : c.k; });
  }
  function heatData() {
    var h = S.heat;
    if (!h || h.n !== S.heatN || h.dim !== S.heatDim) {
      var d = S.data && S.data.heat;
      if (S.heatN === 10 && S.heatDim === 'cat' && d && d.dim === 'cat') h = d;
    }
    if (!h) return null;
    return { cols: heatCols(h), rows: h.rows || [], n: h.n, dim: h.dim || 'cat', max: h.max || 0 };
  }
  function syncHeatTitle() {
    var sel = $('#heatN'); if (sel) sel.value = String(S.heatN);
    var dim = $('#heatDim'); if (dim) dim.value = S.heatDim;
    var t = $('#heatTitle');
    if (t) t.textContent = 'Top ' + S.heatN + ' Suppliers × ' +
      (S.heatDim === 'sub' ? 'Sub-Cat.' : 'Category') +
      (S.heatDrill ? ' · ' + S.heatDrill : '');
  }
  function loadHeat() {
    syncHeatTitle();
    if (S.heatN === 10 && S.heatDim === 'cat' && S.data && S.data.heat) {
      renderHeat(); updateVisualTools(); return;
    }
    var seq = ++S.heatSeq, want = S.heatN, dim = S.heatDim;
    var p = qs({ n: want, dim: dim });
    api('/api/board/heat', p).then(function (h) {
      if (seq !== S.heatSeq) return;
      S.heat = h;
      renderHeat();
      updateVisualTools();
    }).catch(function (e) { toast('Failed to load heatmap: ' + e.message); });
  }
  /** 全矩阵分位数统一映射的浅蓝→深红双色渐变：有数字格金额越大越深，无数字格无底色 */
  function mxStats(rows) {
    var all = [];
    (rows || []).forEach(function (r) {
      (r.vals || []).forEach(function (v) { if (v > 0) all.push(v); });
    });
    all.sort(function (a, b) { return a - b; });
    var q = function (p) {
      return all.length ? all[Math.min(all.length - 1, Math.floor(all.length * p))] : 0;
    };
    var lo = q(0.08), hi = q(0.92);
    if (hi <= lo) hi = all.length ? all[all.length - 1] : 1;
    return { lo: lo, hi: hi };
  }
  /* 热力图数值色阶：浅中性 → Futuristic Blue → Trusted Blue，与全看板集团色系一致 */
  var MX_RAMP = [[0, '#F2F5F8'], [0.35, '#B8CFE6'], [0.7, BLUE2], [1, BRAND]];
  function mxRamp(t, stops) {
    t = Math.max(0, Math.min(1, t));
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        var a = stops[i - 1], b = stops[i];
        return mix(a[1], b[1], (t - a[0]) / (b[0] - a[0] || 1));
      }
    }
    return stops[stops.length - 1][1];
  }
  function mxK(v, st) {
    if (!v || st.hi <= st.lo) return 0;
    return Math.max(0.08, Math.min(1, (v - st.lo) / (st.hi - st.lo)));
  }
  function mxCellBg(v, st) {
    if (!v) return 'none';
    return mxRamp(mxK(v, st), MX_RAMP);
  }
  function mxInk(v, st) {
    return mxK(v, st) > 0.66 ? '#FFFFFF' : '#18222D';
  }
  function renderHeat() {
    var box = $('#chHeat'); if (!box) return;
    var h = heatData(), cols = h ? h.cols : [], rows = h ? h.rows : [];
    if (!rows.length || !cols.length) {
      box.innerHTML = '<div class="no-data">No cross data for the current filters</div>';
      return;
    }
    var W = Math.max(760, chartW('chHeat', 1080));
    var dense = cols.length > 12;
    var L = 198, R = 92, T = dense ? 104 : 88, B = 64;
    var cw = (W - L - R) / cols.length, ch = 30;
    var H = T + rows.length * ch + B;
    var st = mxStats(rows);
    var colSums = cols.map(function (_, ci) {
      return rows.reduce(function (s, r) { return s + (r.vals[ci] || 0); }, 0);
    });
    var maxCol = Math.max.apply(null, colSums.concat([1]));
    var maxRow = Math.max.apply(null, rows.map(function (r) {
      return r.total || 0;
    }).concat([1]));

    /* 列头独立成粘性 SVG：Top 15/20 图内滚动时表头固定，横向滚动时仍与数据列对齐 */
    var head = '';
    cols.forEach(function (c, i) {
      var x = L + i * cw + cw / 2;
      var lbl = dense ? truncPx(c, 62, AX_FS) : truncPx(c, 96, AX_FS);
      /* 类别层表头可点击下钻到该类别的 Sub-Cat. 列（与帕累托点击直接下钻一致） */
      if (S.heatDim === 'cat') {
        head += '<rect class="hcol hcol-hit" data-cat="' + esc(c) + '" x="' +
          (L + i * cw).toFixed(1) + '" y="6" width="' + cw.toFixed(1) +
          '" height="' + (T - 8) + '" fill="transparent"><title>Drill down to Sub-Cat. · ' +
          esc(c) + '</title></rect>';
      }
      head += '<text' + (S.heatDim === 'cat' ? ' class="hcol" data-cat="' + esc(c) + '"' : '') +
        ' transform="translate(' + x.toFixed(1) + ',' + (T - 8) + ') rotate(' +
        (dense ? -45 : -35) + ')" ' +
        'text-anchor="start" font-size="' + AX_FS + '" font-weight="' + AX_FW +
        '" fill="' + AX_INK + '" pointer-events="none">' + esc(lbl) + '</text>';
      head += '<rect class="hmargin" x="' + (L + i * cw + 1).toFixed(1) + '" y="' + (T - 3) +
        '" width="' + Math.max(2, cw - 2).toFixed(1) + '" height="3" fill-opacity="' +
        Math.max(.12, colSums[i] / maxCol).toFixed(2) + '"/>';
    });
    var g = '';
    /* 行：Top N 供应商 + 浅中性→集团深蓝渐变数据格（无数字格无底色，无网格线） */
    rows.forEach(function (r, ri) {
      var y = T + ri * ch;
      g += '<text class="hrow-label" data-sup="' + esc(r.k) + '" x="' + (L - 10) +
        '" y="' + (y + ch / 2 + 3.5) + '" text-anchor="end" font-size="' + AX_FS +
        '" font-weight="' + AX_FW + '" fill="' + AX_INK + '">' +
        esc(truncPx(r.en || supEn(r.k), L - 24, AX_FS)) + '</text>';
      r.vals.forEach(function (v, ci) {
        var x = L + ci * cw;
        g += '<rect class="hcell" data-sup="' + esc(r.k) + '" data-cat="' + esc(cols[ci]) +
          '" x="' + x.toFixed(1) + '" y="' + y + '" width="' + cw.toFixed(1) +
          '" height="' + ch + '" fill="' + (!v ? '#F7F9FC' : mxCellBg(v, st)) +
          '" stroke="none" pointer-events="all"/>';
        if (v > 0 && cw > 44) {
          g += '<text x="' + (x + cw / 2).toFixed(1) + '" y="' + (y + ch / 2 + 3.5) +
            '" text-anchor="middle" font-size="' + AX_FS + '" font-weight="' + AX_FW +
            '" pointer-events="none" fill="' + mxInk(v, st) + '">' + cellMoney(v) + '</text>';
        }
      });
      g += '<rect class="hrowbar" x="' + (L + cols.length * cw + 3).toFixed(1) +
        '" y="' + (y + ch / 2 - 2.5).toFixed(1) +
        '" width="' + Math.max(2, (r.total || 0) / maxRow * 26).toFixed(1) +
        '" height="5" rx="2"/>';
      g += '<text x="' + (L + cols.length * cw + 33).toFixed(1) + '" y="' + (y + ch / 2 + 3.5) +
        '" font-size="' + AX_FS + '" font-weight="' + AX_FW + '" fill="' + AX_INK +
        '">' + cellMoney(r.total || 0) + '</text>';
    });
    g += '<text x="' + (L + cols.length * cw / 2) + '" y="' + (H - 6) +
      '" font-size="' + AX_FS + '" font-weight="' + AX_FW + '" fill="' + AX_INK +
      '" text-anchor="middle">' +
      (S.heatDim === 'sub' ? 'Sub-Cat.' : 'Category') + '</text>';

    box.innerHTML = '<div class="heat-head" style="width:' + W + 'px;height:' + T + 'px">' +
      svg(W, T, head) + '</div>' +
      '<div class="heat-body" style="margin-top:-' + T + 'px">' + svg(W, H, g) + '</div>';

    /* 右侧渐变色条：独立固定叠层，不随图滚动，高度随可视区变化；去掉 Higher/Lower 文字 */
    var leg = $('#heatLegend');
    if (leg) {
      var cardH = $('#heatCard .card-h');
      var topOff = (cardH ? cardH.getBoundingClientRect().height : 40) + T + 2;
      var lh = Math.max(100, chartH('chHeat', 462) - T - 8);
      var lg = '<defs><linearGradient id="hg" x1="0" y1="1" x2="0" y2="0">' +
        '<stop offset="0%" stop-color="#F2F5F8"/>' +
        '<stop offset="35%" stop-color="#B8CFE6"/>' +
        '<stop offset="70%" stop-color="#2D69CD"/>' +
        '<stop offset="100%" stop-color="#0E385E"/></linearGradient></defs>' +
        '<rect x="2" y="14" width="10" height="' + (lh - 28) +
        '" fill="url(#hg)" stroke="' + GRID + '" stroke-width="0.6"/>' +
        '<text x="16" y="18" font-size="10.5" font-weight="' + AX_FW +
        '" fill="' + BRAND + '">' + axisMoney(st.hi || 1) + '</text>' +
        '<text x="16" y="' + (lh - 14) + '" font-size="10.5" font-weight="' + AX_FW +
        '" fill="' + NEUTRAL + '">' + axisMoney(st.lo || 0) + '</text>';
      leg.style.top = Math.round(topOff) + 'px';
      leg.innerHTML = svg(48, lh, lg);
    }
  }

  /* ================================================ 明细表 */
  function headHtml(cols, sort, dir) {
    return '<tr>' + cols.map(function (c) {
      var arr = sort === c.k ? '<span class="arr">' + (dir === 'asc' ? '▲' : '▼') + '</span>' : '';
      return '<th data-sort="' + c.k + '"' + (c.w ? ' style="width:' + c.w + 'px"' : '') +
        (c.num ? ' class="ta-r"' : '') + '>' + c.t + arr + '</th>';
    }).join('') + '</tr>';
  }
  function docRowHtml(d) {
    var t = (d.note || '').trim();
    var tip = [d.no, d.date].filter(Boolean).join(' · ');
    return '<tr>' +
      '<td class="dr-cat">' + (d.cat ? esc(d.cat) : '—') + '</td>' +
      '<td class="dr-sub">' + (d.sub ? esc(d.sub) : '—') + '</td>' +
      '<td class="dr-note"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
      (t ? esc(t) : '<span class="dr-nonote">No description</span>') + '</td>' +
      '</tr>';
  }
  /* 每条单据一行（类别 | 子类别 | 说明），默认 3 条，其余放 .dr-extra 折叠 */
  function docsHtml(docs) {
    if (!docs || !docs.length) return '—';
    var MAX = 3;
    var head = docs.slice(0, MAX).map(docRowHtml).join('');
    var extra = docs.slice(MAX).map(docRowHtml).join('');
    var more = '';
    if (docs.length > MAX) {
      more = '<tr class="dr-more-tr"><td colspan="3">' +
        '<button type="button" class="dr-more-btn" data-n="' + (docs.length - MAX) + '">+' +
        (docs.length - MAX) + ' more</button></td></tr>';
    }
    return '<table class="dr-doc-tbl"><colgroup>' +
      '<col style="width:120px"><col style="width:135px"><col></colgroup>' +
      '<tbody>' + head + '</tbody>' +
      (extra ? '<tbody class="dr-extra">' + extra + '</tbody>' : '') +
      (more ? '<tfoot>' + more + '</tfoot>' : '') +
      '</table>';
  }
  function rowsHtml(rows) {
    if (!rows.length) {
      return '<tr><td class="empty" colspan="' + AG_COLS.length + '">No companies for this selection</td></tr>';
    }
    return rows.map(function (r) {
      return '<tr>' +
        '<td class="strong" title="' + esc(r.company) + '">' + esc(r.company || '—') + '</td>' +
        '<td>' + esc(r.region || '—') + '</td>' +
        '<td colspan="3" class="dr-docs">' + docsHtml(r.docs) + '</td>' +
        '<td class="num">' + nf(r.n, 0) + '</td>' +
        '<td class="num">' + money(r.amount, 1) + '</td>' +
        '<td class="num">' + money(r.poPaid, 1) + '</td>' +
        '</tr>';
    }).join('');
  }
  function pagerHtml(total, page, size, unit) {
    var pages = Math.max(1, Math.ceil(total / size));
    var from = total ? (page - 1) * size + 1 : 0, to = Math.min(total, page * size);
    return '<span><b>' + nf(total, 0) + '</b> ' + (unit || 'rows') + ' · ' + from + '–' + to +
      ' · page ' + page + '/' + pages + '</span>' +
      '<span class="pg-btns">' +
      '<button data-pg="1"' + (page <= 1 ? ' disabled' : '') + '>First</button>' +
      '<button data-pg="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Prev</button>' +
      '<button data-pg="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Next</button>' +
      '<button data-pg="' + pages + '"' + (page >= pages ? ' disabled' : '') + '>Last</button>' +
      '</span>';
  }

  /* ================================================ 框架协议统计表 */
  /* 列宽不再写死 px：卡片是全宽，写死会让 Contract/Supplier 吃掉整张表、
     右侧金额与日期挤成一团。改为 CSS 里的百分比列宽（table-layout:fixed），
     见 board.css 的 .fc-tbl th:nth-child(n)。 */
  var FC_COLS = [
    { k: 'contract', t: 'Contract', hf: 'contract' },
    { k: 'supplier', t: 'Supplier', hf: 'supplier' },
    { k: 'cv', t: 'CV', num: 1 },
    { k: 'pa', t: 'PA', num: 1 },
    { k: 'usage', t: 'Usage', num: 1, tip: 'PA counts framework-contract POs only' },
    { k: 'start', t: 'Start Date' },
    { k: 'expiry', t: 'Expiry Date' },
    { k: 'remain', t: 'Remain Days', num: 1, hf: 'status' },
    { k: 'type', t: 'Type', hf: 'type' }
  ];
  function fcqs(extra) {
    var p = new URLSearchParams();
    p.set('cur', S.cur);
    ['type', 'df', 'dt', 'q', 'sup', 'status', 'qop', 'supop', 'page', 'size', 'sort', 'dir'].forEach(function (k) {
      if (S.fc[k] !== '' && S.fc[k] != null) p.set(k, S.fc[k]);
    });
    if (extra) Object.keys(extra).forEach(function (k) {
      if (extra[k] !== '' && extra[k] != null) p.set(k, extra[k]);
    });
    return p;
  }
  var FUNNEL_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" ' +
    'stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 5h18l-7.2 8.4V20l-3.6-2v-4.6z"/></svg>';
  /* Type / Status 两个下拉的实际取值仍存在隐藏池里的 <select>（事件、选项来源不变），
     表头只放一枚漏斗按钮，点开就是这两个下拉的选项 —— 与 Detail 的列头筛选同一套交互 */
  var FC_HF = {
    contract: { kind: 'text', inp: '#fcQ', t: 'Contract contains' },
    supplier: { kind: 'text', inp: '#fcSup', t: 'Supplier contains' },
    type:     { kind: 'list', sel: '#fcType', t: 'Agreement type' },
    status:   { kind: 'list', sel: '#fcStatus', t: 'Status' }
  };
  /** 浮层里的控件都要先收回隐藏池：直接 innerHTML 会把节点（和事件）一起销毁 */
  function fcParkCtl() {
    var pool = $('#sideFbar .side-pane[data-pane="framework"] .fc-side-filters') || $('#fcHdrPool');
    if (!pool) return;
    Object.keys(FC_HF).forEach(function (k) {
      var sp = FC_HF[k];
      if (sp.kind !== 'text') return;
      var inp = $(sp.inp);
      if (inp && !pool.contains(inp)) pool.appendChild(inp);
    });
  }
  function fcHeadHtml() {
    return '<tr>' + FC_COLS.map(function (c) {
      var arr = S.fc.sort === c.k ? '<span class="arr">' + (S.fc.dir === 'asc' ? '▲' : '▼') + '</span>' : '';
      var cls = 'fc-hth' + (c.num ? ' ta-r' : '');
      var flt = c.hf ? '<button type="button" class="fc-hflt" data-hf="' + c.hf + '" title="' +
        'Filter ' + esc(FC_HF[c.hf].t) + ' — search or select values">' + FUNNEL_SVG +
        fnBadgeHtml(fcFilterCount(c.hf)) + '</button>' : '';
      return '<th data-sort="' + c.k + '"' + (c.w ? ' style="width:' + c.w + 'px"' : '') +
        ' class="' + cls + '"' + (c.tip ? ' title="' + c.tip + '"' : '') + '>' +
        '<span class="fc-ht">' + c.t + arr + '</span>' + flt + '</th>';
    }).join('') + '</tr>';
  }
  /** 多选值写入通道：<select> 本身存不下逗号分隔多值，用 dataset.vals 承载，
     单选时仍同步 select.value，保持隐藏控件与原有口径兼容 */
  function fcSetListVal(k, vals) {
    var sel = $(FC_HF[k].sel);
    if (!sel) return;
    sel.dataset.vals = vals.join(',');
    sel.value = vals.length === 1 ? vals[0] : '';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  /** 表头漏斗的高亮态与数字标识：这一列正在筛（下拉看 value，搜索框看输入值） */
  function markFcHdrSel() {
    Object.keys(FC_HF).forEach(function (k) {
      var th = $('#fcTbl thead th[data-sort="' + k + '"]');
      var on = !!fcFilterCount(k);
      if (th) th.classList.toggle('has', on);
      var btn = th && th.querySelector('.fc-hflt');
      if (btn) {
        var old = btn.querySelector('.fn-badge');
        if (old) old.remove();
        var nb = fnBadgeHtml(fcFilterCount(k));
        if (nb) btn.insertAdjacentHTML('beforeend', nb);
      }
    });
  }
  /* -------- 表头筛选浮层：选项直接来自隐藏的 <select> -------- */
  var fcPopEl = null;
  function closeFcPop() {
    if (!fcPopEl || fcPopEl.hidden) return;
    fcParkCtl();
    fcPopEl.hidden = true;
    fcPopEl.dataset.k = '';
  }
  function fcPopCur(key) {
    var raw = key === 'contract' ? S.fc.q : (key === 'supplier' ? S.fc.sup : S.fc[key]);
    return String(raw || '').split(',').filter(Boolean);
  }
  function openFcPop(btn, key) {
    var sp = FC_HF[key];
    var ctl = $(sp.kind === 'text' ? sp.inp : sp.sel);
    if (!ctl) return;
    if (!fcPopEl) {
      fcPopEl = document.createElement('div');
      fcPopEl.className = 'fc-pop';
      fcPopEl.hidden = true;
      document.body.appendChild(fcPopEl);
    }
    fcParkCtl();                                  // 先收回控件，再重建浮层内容
    fcPopEl.dataset.k = key;
    fcPopEl.classList.toggle('wide', sp.kind === 'text');
    var col = FC_COLS.filter(function (c) { return c.hf === key; })[0];
    var title = key === 'status' ? 'Status' : (col ? col.t : sp.t);
    var cur = fcPopCur(key), hasF = cur.length > 0;
    var qop = key === 'contract' ? (S.fc.qop || 'contains') : (S.fc.supop || 'contains');
    fcPopEl.dataset.tfop = qop;
    fcPopEl.dataset.tfq = cur[0] || '';
    var html = '<div class="xl-menu">' + xlMenuTop(title, false, !!cur.length);
    if (sp.kind === 'text') {
      html += '<div class="xl-search"><input type="search" data-f="fcsearch" placeholder="搜索…" value="' +
        esc(cur[0] || '') + '">' +
        '<button type="button" class="xl-clr" data-act="qclear" title="清除">×</button></div>';
    } else {
      var opts = Array.prototype.filter.call(ctl.options, function (o) { return o.value !== ''; });
      html += '<div class="xl-search"><input type="search" data-f="fcsearch" placeholder="搜索候选值…" value="">' +
        '<button type="button" class="xl-clr" data-act="qclear" title="清除">×</button></div>' +
        '<div class="xl-checks">' +
        '<label class="xl-all" data-act="all"><input type="checkbox"> (选择所有搜索结果)</label>' +
        '<label class="xl-add"' + (hasF ? '' : ' hidden') + '><input type="checkbox" data-f="add" checked>' +
        ' 将当前所选内容添加到筛选器</label></div>' +
        '<div class="fc-pop-b fc-pop-checks">' + opts.map(function (o) {
          return '<label><input type="checkbox" value="' + esc(o.value) + '"' +
            (cur.indexOf(o.value) >= 0 ? ' checked' : '') + '><span>' + esc(o.textContent) + '</span></label>';
        }).join('') + '</div>';
    }
    html += '<div class="xl-tf" hidden></div>' + xlActs() + '</div>';
    fcPopEl.innerHTML = html;
    fcPopEl.hidden = false;
    var r = btn.getBoundingClientRect(), w = 300;
    /* 贴右端时改成右边对齐按钮，浮层不会顶到视口边缘 */
    var left = (r.left + w > innerWidth - 8) ? (r.right - w) : r.left;
    var top = r.bottom + 4;
    if (top + fcPopEl.offsetHeight > innerHeight - 8) {
      top = Math.max(8, r.top - fcPopEl.offsetHeight - 4);
    }
    fcPopEl.style.left = Math.max(8, left) + 'px';
    fcPopEl.style.top = top + 'px';
    setTimeout(function () {
      var inp = fcPopEl.querySelector('[data-f=fcsearch]');
      if (inp && !fcPopEl.hidden) inp.focus();
    }, 0);
  }
  function fcRowsHtml(rows) {
    if (!rows.length) {
      return '<tr><td class="empty" colspan="' + FC_COLS.length + '">No matching agreements</td></tr>';
    }
    /* 数据条按「本页最大 Usage」归一（参考样例的做法），低值也保底 4% 可见；
       分母不低于 100%，避免整页用量都低时条被放大成满格 */
    var uMax = 1;
    rows.forEach(function (r) { if (r.usage != null && r.usage > uMax) uMax = r.usage; });
    return rows.map(function (r) {
      var u = r.usage;
      var ut = u == null ? '—' : (u * 100).toFixed(1) + '%';
      /* 开方归一：usage 分布极扁（多数 <10%、少数 >100%），线性会让低值几乎看不见 */
      var uFill = u == null ? ''
        : '<i class="u-bar' + (u > 1 ? ' hi' : '') + '" style="width:' +
          Math.max(4, Math.min(100, Math.sqrt(u / uMax) * 100)).toFixed(1) + '%"></i>';
      var rd = r.remain;
      var rc = rd == null ? 'none' : (rd < 0 ? 'bad' : (rd <= 90 ? 'warn' : 'ok'));
      var rk = { ok: ['✓', 'Active — more than 90 days remaining'],
        warn: ['!', 'Expiring within 90 days'],
        bad: ['✕', 'Expired'],
        none: ['–', 'No expiry date'] }[rc];
      var rt = rd == null ? '—' : rd;
      return '<tr>' +
        '<td class="contract strong" title="' + esc(r.contract) + '">' + esc(r.contract) + '</td>' +
        '<td class="supplier" title="' + esc(r.supplier) + '">' +
          esc(r.supplier_en || supEn(r.supplier)) + '</td>' +
        '<td class="num">' + money(r.cv, 1) + '</td>' +
        '<td class="num">' + money(r.pa, 1) + '</td>' +
        '<td class="num u-cell">' + uFill +
          '<span class="u-txt' + (u != null && u > 1 ? ' hi' : '') + '">' + ut + '</span></td>' +
        '<td>' + esc(r.start || '—') + '</td>' +
        '<td>' + esc(r.expiry || '—') + '</td>' +
        '<td class="num"><span class="remain ' + rc + '" title="' + esc(rk[1]) + '">' +
          '<b>' + rt + '</b><i aria-hidden="true">' + rk[0] + '</i></span></td>' +
        '<td>' + esc(r.type || '—') + '</td></tr>';
    }).join('');
  }
  function loadContracts() {
    var seq = ++S.rowSeq;
    return api('/api/board/contracts', fcqs()).then(function (d) {
      if (seq !== S.rowSeq) return;
      S.fcSpec = d.spec || {};      // 后端仍返回实际 SQL（便于排查），前端口径说明不再展示
      var s = d.summary || {};
      var items = [
        ['Agreements', nf(s.n, 0), ''],
        ['Contract Value (CV)', money(s.cv, 1), ''],
        ['Actual Spend (PA)', money(s.pa, 1), ''],
        ['Overall Usage', pct(s.usage), (s.usage != null && s.usage > 1) ? 'warn' : ''],
        ['Usage > 100%', nf(s.overrun, 0), s.overrun ? 'warn' : ''],
        ['Expired', nf(s.expired, 0), s.expired ? 'bad' : '']
      ];
      $('#fcSummary').innerHTML = items.map(function (x) {
        return '<div class="fs"><div class="fs-l">' + x[0] + '</div>' +
          '<div class="fs-v ' + x[2] + '">' + x[1] + '</div></div>';
      }).join('');
      $('#fcTbl thead').innerHTML = fcHeadHtml();
      markFcHdrSel();
      $('#fcTbl tbody').innerHTML = fcRowsHtml(d.rows || []);
      $('#fcPager').innerHTML = pagerHtml(d.total, d.page, d.size);
      fillContractMeta(d.types, d.bounds);
      dtSyncFrozen();
    }).catch(function (e) { toast('Failed to load agreements: ' + e.message); });
  }

  /* ================================================ 抽屉 */
  function openDrawer(title, sub, filters) {
    S.drawer.filters = filters || {};
    S.drawer.page = 1; S.drawer.q = '';
    $('#drawerTitle').textContent = title;
    $('#drawerSub').textContent = sub || '';
    $('#drawerQ').value = '';
    $('#drawer').classList.add('on');
    $('#mask').classList.add('on');
    /* html 才是滚动容器，body 单独设 overflow 锁不住（见 board.css 注释） */
    _scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
    document.documentElement.classList.add('drawer-open');
    document.body.classList.add('drawer-open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    loadDrawer();
  }
  var _scrollY = null;
  function closeDrawer() {
    $('#drawer').classList.remove('on');
    $('#mask').classList.remove('on');
    document.documentElement.classList.remove('drawer-open');
    document.body.classList.remove('drawer-open');
    $('#drawer').setAttribute('aria-hidden', 'true');
    if (_scrollY != null) { window.scrollTo(0, _scrollY); _scrollY = null; }
  }
  function loadDrawer() {
    var seq = ++S.drawerSeq;
    var p = qs(Object.assign({
      page: S.drawer.page, size: S.drawer.size, q: S.drawer.q,
      sort: 'amount', dir: 'desc', by: 'company'
    }, S.drawer.filters || {}));
    api('/api/board/rows', p).then(function (d) {
      if (seq !== S.drawerSeq) return;
      $('#drawerTbl thead').innerHTML = headHtml(AG_COLS, 'amount', 'desc');
      $('#drawerTbl tbody').innerHTML = rowsHtml(d.rows || []);
      $('#drawerPager').innerHTML = pagerHtml(d.total, d.page, d.size, 'companies') +
        (d.amount != null ? '<span>Total ' + money(d.amount, 0) + '</span>' : '') +
        (d.poPaid != null ? '<span>PO Paid ' + money(d.poPaid, 0) + '</span>' : '');
      $('#drawerSub').textContent = (S.drawer.label || '') + nf(d.total, 0) +
        ' companies · total ' + money(d.amount, 0) + ' · PO Paid ' + money(d.poPaid, 0);
    }).catch(function (e) { toast('Failed to load details: ' + e.message); });
  }

  /* ================================================ 加载 */
  /* 概览区的全部可视化。隐藏状态下 chartW() 只能拿 fallback 宽度，
     所以从 Detail/Framework 切回来时要重画一次（见 PAGES.overview.enter）。 */
  /* ================================================ 概览区可视化 ==== */
  function renderOverviewVisuals() {
    if (!S.data) return;
    renderKpis(); renderMonthly(); renderPareto(); renderCatDetails();
    renderExpenseDonut(); renderMethodDonut(); renderHeat();
    updateVisualTools();
  }
  /* 顶部提示：任何 loadAll 都会挂“Refreshing data…”，数据落地转“Data updated”；
     财年切换传 opts.notice 覆盖为“Switching to X / 已切换至 X”。
     慢请求（>180ms）才显示，热命中不闪。竞态由 seq 统一裁决。 */
  function loadAll(opts) {
    var seq = ++S.seq;
    var notice = (opts && opts.notice) || { busy: 'Refreshing data…', done: 'Data updated' };
    fyBannerSwitch(notice.busy);
    /* 这次刷新是不是图内点击（高亮）造成的：不是就把高亮清掉，
       避免筛选条 / chip / 重置之后还留着上一张图的淡化形态 */
    var keepHl = S.hlFresh;
    S.hlFresh = false;
    /* 三张表格页彻底独立：Overview 全局筛选变化不再让它们的底表失效 */
    S.geo.stale = true;             // 地图 / 同比同样依赖全局筛选
    S.drill = {};                   // 下钻数据依赖筛选，一起失效
    S.reasonOpts = {};              // 理由切片器的选项同样依赖筛选
    saveView();                     // 筛选 / 下钻 / 财年 / 币种的任何变化都在这里落盘
    document.body.classList.add('loading');
    return api('/api/board/data', qs()).then(function (d) {
      if (seq !== S.seq) return;
      if (!keepHl) S.hl = null;
      S.data = d; S.rate = d.rate || 1;
      S.heat = null;                // 筛选变了：非默认 N 的缓存失效，下面按当前 heatN 重取
      /* 下钻态且缓存已清：重新拉一次理由层，保证与当前筛选一致 */
      if (S.methodDrill) loadMethodDrill(S.methodDrill, function () { renderMethodDonut(); });
      syncReasonSlicers();          // 让两个理由切片器跟上 Procurement Method
      loadReasonOpts();
      renderOverviewVisuals();
      loadHeat();   // 横向矩阵跟随筛选与 Top N 重取
      /* 首帧落在 Detail/Framework 时概览是隐藏的：这里量到的宽度是 fallback，
         回切到 Overview 时再按真实尺寸重画一次 */
      if (S.page !== 'overview') S.overviewHiddenRender = true;
      loadContracts();
      updateVisualTools();
      if (seq === S.seq) fyBannerDone(notice.done);   // 数据落地：横幅转绿并短暂驻留
    }).catch(function (e) {
      if (seq === S.seq) fyBannerDismiss();  // 失败则撤掉，不留悬挂提示
      toast('Failed to load data: ' + e.message, 4000);
      console.error(e);
    }).then(function () {
      if (seq === S.seq) document.body.classList.remove('loading');
    });
  }

  function loadOptions() {
    return api('/api/board/options').then(function (d) {
      S.options = d.options || {};
      if (d.companyMap) S.companyMap = d.companyMap;
      S.fyRange = d.fyRange || {};
      /* d.range 是**全库**日期范围；S.options 里装的是筛选值列表，没有 range，
         以前回退到 S.data.range（当前财年）会让日期框的 min/max 卡在本财年内 */
      if (d.range && d.range.from) S.range = d.range;
      S.latestFy = d.latestFy || '';
      var sel = $('#fySel');
      /* 第一项是「空财年」：设了日期范围时财年会被置空，两者不叠加 */
      sel.innerHTML = '<option value="">—</option>' + (d.fy || []).map(function (f) {
        return '<option value="' + esc(f) + '">' + esc(f) + '</option>';
      }).join('');
      /* 已选财年可能是刷新前还原的：还在列表里就保留，被删了就回落最新。
         空值是用户主动选的「All fiscal years」，与表格页完全无关，保留。 */
      var fys = d.fy || [];
      var blankOk = (S.fy === '');
      if (!blankOk && (!S.fy || fys.indexOf(S.fy) < 0)) S.fy = d.latestFy;
      sel.value = S.fy || '';
      /* 财年多选：过滤掉已不存在的财年，空选保留为「All fiscal years」 */
      if (Object.prototype.toString.call(S.fyList) === '[object Array]') {
        S.fyList = S.fyList.filter(function (f) { return fys.indexOf(f) >= 0; });
        if (!S.fy && S.fyList.length) S.fy = S.fyList[0];
      } else {
        S.fyList = S.fy ? [S.fy] : [];
      }
      /* Geo 页卡片头的独立财年下拉 */
      var gsel = $('#geoFy');
      if (gsel) {
        gsel.innerHTML = fys.map(function (f) {
          return '<option value="' + esc(f) + '">' + esc(f) + '</option>';
        }).join('');
        if (!S.geo.fy || fys.indexOf(S.geo.fy) < 0) S.geo.fy = d.latestFy || '';
        gsel.value = S.geo.fy || '';
      }
      /* 三张表格页卡片头的财年下拉：每页独立初始化，不共享状态 */
      var fyOpts = '<option value="">—</option>' + fys.map(function (f) {
        return '<option value="' + esc(f) + '">' + esc(f) + '</option>';
      }).join('');
      ['detail', 'sup', 'cat'].forEach(function (scope) {
        var el = $(PG_SEL[scope].fy);
        if (!el) return;
        el.innerHTML = fyOpts;
        var st = pg(scope), datesOn = !!(st.from || st.to);
        /* 没设日期范围时默认落在最新财年；设了跨财年/自定义日期时财年置空 */
        if (!st.fy || fys.indexOf(st.fy) < 0) {
          st.fy = (!datesOn && fys.length) ? (S.latestFy || '') : '';
        }
        syncFy(scope);
        syncFyList(scope);
      });
      renderFyMulti();
      syncDateSlicer();

      renderFilters();

      /* 框架协议表的 Type 选项 / 日期边界曾在这里单独打一次 /contracts?size=1
         （多一次 80ms 的视图扫描 + 一个串行往返）。现在 loadContracts 的响应
         本来就带 types/bounds，改由它顺手填，首屏少一个请求。 */
    });
  }

  /** 框架协议的局部下拉与日期边界（types/bounds 由 /contracts 捎带返回）
      只在还没填过时构建，避免每次翻页/筛选都把下拉重建一遍（会闪、会丢焦点） */
  function fillContractMeta(types, bounds) {
    var sel = $('#fcType');
    if (types && types.length && sel && sel.options.length <= 1) {
      sel.innerHTML = '<option value="">All types</option>' +
        types.map(function (o) {
          return '<option value="' + esc(o.k) + '">' + esc(o.k) + ' (' + o.n + ')</option>';
        }).join('');
      if (S.fc.type) sel.value = S.fc.type;
    }
    var b = bounds || {};
    if (b.mn && b.mx) S.fc.bounds = b;
    if (b.mn && !$('#fcFrom').min) {
      ['#fcFrom', '#fcTo'].forEach(function (s) {
        $(s).min = b.mn;
        if (b.mx) $(s).max = b.mx;
      });
    }
  }

  /** Region 变化后刷新 Company 下级选项（只更新这一个下拉，不动其它状态） */
  /** 公司选项随 Region 联动；只重建公司那一段，面板保持打开 */
  function refreshCompanyOptions() {
    return api('/api/board/options', qs(null, ['company'])).then(function (d) {
      S.options.company = (d.options && d.options.company) || [];
      var valid = (S.options.company || []).map(function (o) { return o.v; });
      var kept = (S.sel.company || []).filter(function (v) { return valid.indexOf(v) >= 0; });
      if (kept.length) S.sel.company = kept; else delete S.sel.company;
      var dpop = $('#slicerPopBody .fpop');
      var sec = (dpop && dpop._host && dpop._host.dataset.k === 'region')
        ? $('#slicerPopBody .fsec[data-k="company"] .fpop-b')
        : $('.fdrop[data-k="region"] .fsec[data-k="company"] .fpop-b');
      if (sec) sec.innerHTML = optBody('company');
      updateFilterLabels();
    });
  }

  /** 业务类别变化后刷新业务子类别下级选项（只重建那一段，面板保持打开） */
  function refreshCat1Options() {
    return api('/api/board/options', qs(null, ['cat1'])).then(function (d) {
      S.options.cat1 = (d.options && d.options.cat1) || [];
      var valid = (S.options.cat1 || []).map(function (o) { return o.v; });
      var kept = (S.sel.cat1 || []).filter(function (v) { return valid.indexOf(v) >= 0; });
      if (kept.length) S.sel.cat1 = kept; else delete S.sel.cat1;
      var dpop = $('#slicerPopBody .fpop');
      var sec = (dpop && dpop._host && dpop._host.dataset.k === 'cat1')
        ? $('#slicerPopBody .fsec[data-k="cat1"] .fpop-b')
        : $('.fdrop[data-k="cat1"] .fpop-b');
      if (sec) sec.innerHTML = optBody('cat1');
      updateFilterLabels();
    });
  }

  /* ================================================ 事件 */
  function bind() {
    // 热力图：供应商数量下拉（Top 5 / 10 / 15 / 20）
    var hsel = $('#heatN');
    if (hsel) hsel.addEventListener('change', function (e) {
      var n = +e.target.value || 10;
      if (n === S.heatN) return;
      S.heatN = n;
      S.heat = null;
      saveView();
      loadHeat();
    });
    // 热力图：列维度下拉（Category / Sub-Cat.，切换维度而非筛选）
    var dsel = $('#heatDim');
    if (dsel) dsel.addEventListener('change', function (e) {
      var dim = e.target.value === 'sub' ? 'sub' : 'cat';
      /* 手动切回类别列时退出点击表头造成的下钻，避免残留类别筛选 */
      if (dim === 'cat' && S.heatDrill) {
        S.heatDrill = null;
        setSel('category', []);
        renderFilters(); updateVisualTools();
      }
      if (dim === S.heatDim) return;
      S.heatDim = dim;
      S.heat = null;
      saveView();
      loadHeat();
    });
    /* 热力图：点击类别表头 → 直接下钻到该类别的 Sub-Cat. 列 */
    var hbox = $('#chHeat');
    if (hbox) hbox.addEventListener('click', function (e) {
      var c = e.target.closest('.hcol[data-cat]');
      if (!c || S.heatDim !== 'cat') return;
      var cat = c.dataset.cat;
      if (!cat) return;
      S.heatDrill = cat;
      S.heatDim = 'sub';
      S.heat = null;
      setSel('category', [cat]);
      setSel('sub', []);
      clearHl();
      renderFilters(); updateVisualTools(); saveView(); loadAll();
      toast('Drilled down to Sub-Cat. · ' + cat);
    });
    // 页签切换（右上角页签胶囊）
    var tabs = $('#pgTabList');
    if (tabs) tabs.addEventListener('click', function (e) {
      var b = e.target.closest('.pg-tab');
      if (b) goPage(b.dataset.page);
    });
    // 六枚三段式开关大胶囊（首页）：仅含 / 不含 / 包含
    var capBar = $('#fbarCapsule');
    if (capBar) capBar.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-v]');
      var tg = btn && btn.closest('[data-tgl]');
      if (!tg) return;
      e.preventDefault();
      if (triMode(pageSel()[tg.dataset.tgl]) === btn.dataset.v) return;
      setSel(tg.dataset.tgl, [btn.dataset.v]);
      renderFilters(); loadAll();
    });
    // 筛选下拉（取值面板已搬到右侧抽屉，事件委托挂 document 保持生效）
    document.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-act]');
      if (a) {
        /* All / Clear 只作用于自己那一段（Region 的按钮不清 Company） */
        var scope = a.closest('[data-k]');
        var k = scope.dataset.k;
        var all = a.dataset.act === 'all';
        if (isReason(k)) {
          var raws = [];
          if (all) $$('input', scope).forEach(function (i) { raws = raws.concat(parseRaws(i)); });
          setSel(k, raws);
        } else {
          setSel(k, all ? $$('input', scope).map(function (i) { return i.value; }) : []);
        }
        $$('input', scope).forEach(function (i) { i.checked = all; });
        updateFilterLabels();
        if (k === 'region') refreshCompanyOptions();
        if (k === 'category') refreshCat1Options();
        if (k === 'method') syncReasonSlicers();
        loadAll();
        return;
      }
      var b = e.target.closest('.fdrop .fd-btn');
      if (b) {
        var drop = b.closest('.fdrop'), f = FDEFS.filter(function (x) { return x.k === drop.dataset.k; })[0];
        openSideDrawer(f ? f.name : 'Slicers', 'fpop', drop, b);
        return;
      }
    });
    // 勾选走 change：label 的 click 会联动 input，用 click 判断会读到切换前的状态
    document.addEventListener('change', function (e) {
      var inp = e.target.closest('.fpop-b input');
      if (!inp) return;
      var scope = inp.closest('[data-k]');
      var k = scope.dataset.k;
      if (isReason(k)) {
        var raws = [];
        $$('input', scope).filter(function (i) { return i.checked; })
          .forEach(function (i) { raws = raws.concat(parseRaws(i)); });
        setSel(k, raws);
      } else {
        setSel(k, $$('input', scope).filter(function (i) { return i.checked; })
          .map(function (i) { return i.value; }));
      }
      updateFilterLabels();
      if (k === 'region') refreshCompanyOptions();
      if (k === 'category') refreshCat1Options();
      if (k === 'method') syncReasonSlicers();
      loadAll();
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.fdrop')) $$('.fdrop').forEach(function (d) { d.classList.remove('open'); });
    });

    // Company / By Supplier / By Category 药丸：控件已移入侧栏，每页只改自己那一份
    [['#dtToggles', 'detail'], ['#supToggles', 'sup'], ['#catToggles', 'cat']].forEach(function (cfg) {
      var bar = $(cfg[0]);
      if (!bar) return;
      bar.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-v]');
        var tg = btn && btn.closest('[data-dtgl]');
        if (!tg) return;
        e.preventDefault();
        var scope = cfg[1], st = pg(scope), tk = tg.dataset.dtgl;
        if (triMode(st.bool[tk]) === btn.dataset.v) return;
        st.bool[tk] = [btn.dataset.v];
        renderDtToggles();
        saveView();
        loadDetail(scope);
      });
    });

    // chips 移除（Overview 与 Detail / By Supplier 固定栏共用一套委托）
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.chips button[data-k]');
      if (!b) return;
      var k = b.dataset.k, v = b.dataset.v;
      /* 本页日期范围 chip：只清本页日期，不动其它页与全局筛选 */
      if (k === 'dtrange') {
        var scope = b.dataset.scope || 'detail', st = pg(scope);
        /* 清空日期后本页回到默认最新财年，日期跟随财年 */
        st.fy = S.latestFy || '';
        st.fyList = st.fy ? [st.fy] : [];
        var rgC = fyUnionRange(activeFyList(scope));
        st.from = rgC ? rgC.from : '';
        st.to = rgC ? rgC.to : '';
        syncPageDates(scope);
        saveView(); renderChips(); loadDetail(scope);
        return;
      }
      /* Detail 表头列筛选 chip：清掉这一列，不动其它列与全局筛选 */
      if (k === 'dtcol') {
        clearDtCol(b.dataset.col);
        renderChips();
        return;
      }
      /* By Supplier / By Category 表头列筛选 chip：只清该页这一列 */
      if (k === 'supcol' || k === 'catcol') {
        clearSmCol(k === 'catcol' ? 'cat' : 'sup', b.dataset.col);
        return;
      }
      /* 下钻态移除 method → 整个下钻退出，回采购方式层 */
      if (S.methodDrill && k === 'method') {
        S.methodDrill = null;
        var cur = pageSel(); delete cur.method; delete cur.exempt_reason; delete cur.single_reason;
        clearHl(); renderFilters(); loadAll();
        return;
      }
      /* 移掉子类别筛选 → 回到类别层（留在子类别层会把所有类别的子类别都摊出来） */
      if (k === 'sub') S.subLevel = null;
      /* 月度下钻：移掉父级/当前级 chip 时退出相应下钻层，避免空层级 */
      if (k === 'region') { S.monthLevel = 'region'; setSel('city', []); setSel('company', []); }
      if (k === 'city') { S.monthLevel = 'region'; setSel('company', []); }
      if (k === 'company' && S.monthLevel === 'company') S.monthLevel = 'city';
      /* 侧栏底部胶囊：三段开关点 × → 恢复 Include（不加该条件） */
      if (b.dataset.tri === '1') {
        clearHl(); setSel(k, ['include']); renderFilters(); loadAll(); return;
      }
      /* 侧栏底部胶囊：多项合并显示时点 × → 整组清空该维度 */
      if (v === '__all__') {
        clearHl(); setSel(k, []); renderFilters();
        if (k === 'region') refreshCompanyOptions();
        loadAll(); return;
      }
      clearHl();
      var item = chipSel(k).filter(function (x) { return x.label === v; })[0];
      var drop = item ? item.vals : [v];
      setSel(k, (pageSel()[k] || []).filter(function (x) { return drop.indexOf(x) < 0; }));
      renderFilters();
      if (k === 'region') refreshCompanyOptions();
      loadAll();
    });

    // 视觉对象「向上钻取」：层级退一级；已在顶层就清掉这张图自己造成的那个维度
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.v-back');
      if (!b || b.hidden) return;
      var k = b.dataset.clear;
      if (!k) return;
      e.preventDefault();
      var bcard = b.closest('.card');
      /* 类别明细：展开态的上钻 = 收起全部部门（不动 cat1 筛选） */
      if (bcard && bcard.querySelector('#chCat') && Object.keys(S.catDept || {}).length) {
        S.catDept = {};
        renderCatDetails(); updateVisualTools();
        toast('Collapsed departments');
        return;
      }
      /* 下钻态：先退出下钻层，回到采购方式饼图 */
      if (k === 'method' && S.methodDrill) {
        var mk = S.methodDrill;
        S.methodDrill = null;
        var cur = pageSel(); delete cur.method; delete cur.exempt_reason; delete cur.single_reason;
        clearHl(); renderFilters(); loadAll();
        toast('Back to procurement method');
        return;
      }
      /* 月度图下钻态：公司 → 城市 → 区域 逐级回退（退一级不动父级选择） */
      if (k === 'region' && S.monthLevel && S.monthLevel !== 'region' &&
          bcard && bcard.querySelector('#chMonthly')) {
        var was = S.monthLevel;
        S.monthLevel = was === 'company' ? 'city' : 'region';
        setSel('city', []); setSel('company', []);
        if (was !== 'company') setSel('region', []);
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast(was === 'company' ? 'Back to cities' : 'Back to regions');
        return;
      }
      /* 帕累托子类别层：回类别层并清掉下钻带入的类别筛选，回到全量图
         （与月度图 city → region 上钻口径一致） */
      if (k === 'category' && S.subLevel === 'sub' &&
          bcard && bcard.querySelector('#chPareto')) {
        S.subLevel = null;
        clearHl();
        setSel('sub', []);
        setSel('category', []);
        renderFilters(); updateVisualTools(); loadAll();
        toast('Back to all categories');
        return;
      }
      /* 热力图下钻态：回类别列并清掉下钻带入的类别筛选 */
      if (k === 'heat' && S.heatDrill) {
        S.heatDrill = null;
        S.heatDim = 'cat';
        S.heat = null;
        clearHl();
        setSel('category', []);
        renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast('Back to all categories');
        return;
      }
      clearHl();
      if (k === 'category') { S.subLevel = null; setSel('sub', []); }
      setSel(k, []);
      renderFilters();
      if (k === 'region') refreshCompanyOptions();
      loadAll();
      toast('Cleared ' + (BACK_LABEL[k] || k) + ' filter');
    });

    /* ------------------- 视觉对象头部：下钻 / 展开 / 筛选浮层 / 突出显示 ------------------- */
    function cardName(el) {
      var f = el.closest('.card') && el.closest('.card').querySelector('.v-flt');
      return f ? f.dataset.flt : '';
    }
    // 转至下一级（备用入口：已有父级筛选时直接下钻；常规操作是直接点图元）
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.v-down');
      if (!b || b.hidden) return;
      e.preventDefault();
      var nm = cardName(b);
      if (nm === 'monthly') {
        if (S.mMode !== 'region') { toast('Drill-down works in Region view'); return; }
        var rk = S.monthLevel === 'city' ? 'city' : 'region';
        if (!(S.sel[rk] || []).length) {
          toast('Click a ' + rk + ' segment to drill down'); return;
        }
        S.monthLevel = rk === 'city' ? 'company' : 'city';
        setSel('city', S.monthLevel === 'city' ? (S.sel.city || []) : []);
        setSel('company', []);
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast(S.monthLevel === 'city' ? 'Drilled down to cities' : 'Drilled down to companies');
        return;
      }
      if (nm === 'methodDonut') {
        var ms = (S.sel.method || []).filter(function (v) {
          return v === 'SS-Exempt' || v === 'SS-Non Exempt';
        });
        if (!ms.length) { toast('Click SS-Exempt or SS-Non Exempt to drill down'); return; }
        S.methodDrill = ms[0];
        clearHl(); renderMethodDonut(); updateVisualTools(); saveView();
        loadMethodDrill(S.methodDrill, function () { renderMethodDonut(); });
        return;
      }
      if (nm === 'pareto') {
        if (!(S.sel.category || []).length) {
          toast('Click a category bar to drill down'); return;
        }
        S.subLevel = 'sub';
        setSel('sub', []);
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast('Drilled down to sub-categories');
      }
    });
    // 展开层次中的所有下一级别（类别明细：一次展开全部部门）
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.v-exp');
      if (!b || b.hidden || b.disabled) return;
      e.preventDefault();
      var pack = (S.data && S.data.catdetail) || {};
      (pack.deptTotals || []).forEach(function (x) { S.catDept[x.dept] = 1; });
      renderCatDetails(); updateVisualTools();
      toast('Expanded all departments');
    });
    // 突出显示 / 筛选 模式开关
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.v-hl');
      if (!b) return;
      e.preventDefault();
      S.hlOn = !S.hlOn;
      try { localStorage.setItem('board-hl', S.hlOn ? '1' : '0'); } catch (err) { }
      if (!S.hlOn) clearHl();
      if (S.data) {
        renderMonthly(); renderPareto(); renderCatDetails();
        renderExpenseDonut(); renderMethodDonut();
      }
      updateVisualTools();
      toast(S.hlOn ? 'Highlight on — click dims the others'
        : 'Filter on — click hides the others');
    });

    /* 影响此视觉对象的筛选器与切片器（PBI 头部漏斗） */
    var VT_LABEL = {
      region: 'Region', city: 'City', company: 'Company', category: 'Category', cat1: 'Sub-Cat.', sub: 'Sub-Cat.',
      expense: 'Expense Type', level: 'Supplier Cat.', method: 'Method',
      brand: 'Brand', supplier: 'Supplier',
      internal: 'Internal', oemp: 'Principal', closed: 'Closed', pa: 'PA Appointed',
      vehicle: 'Vehicle', mkt: 'PA Marketing',
      exempt_reason: 'Exemption Reason', single_reason: 'Single Source Reason'
    };
    function isTri(k) { return BOOL_TOGGLES.some(function (f) { return f.k === k; }); }
    var VT_OWN = { monthly: 'region', donut: 'expense', methodDonut: 'method',
      pareto: 'category', catdetail: 'cat1' };
    var VT_FUNNEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
      ' stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7.2 8.4V20l-3.6-2v-4.6z"/></svg>';

    function vtRow(k, v, mine) {
      return '<div class="vt-row' + (mine ? ' mine' : '') + '"><b>' + esc(k) + '</b><span>' +
        esc(v) + '</span></div>';
    }
    function vtLocal(name) {
      var out = [];
      if (name === 'contracts') {
        if (S.fc.type) out.push(['Agreement type', S.fc.type]);
        if (S.fc.status) out.push(['Status', S.fc.status]);
        if (S.fc.df || S.fc.dt) out.push(['Start date', (S.fc.df || '…') + ' → ' + (S.fc.dt || '…')]);
        if (S.fc.q) out.push(['Search contract', S.fc.q]);
        if (S.fc.sup) out.push(['Search supplier', S.fc.sup]);
      } else if (name === 'catdetail') {
        var q = ($('#catQ') ? $('#catQ').value : '').trim();
        if (q) out.push(['Search business category 1', q]);
      } else if (name === 'methodDonut') {
        if (S.methodDrill) out.push(['Drill level', S.methodDrill + ' → reason']);
      } else if (name === 'pareto') {
        if (S.subLevel === 'sub') out.push(['Drill level', 'Category → Sub-Cat.']);
      } else if (name === 'monthly') {
        if (S.monthLevel !== 'region') {
          out.push(['Drill level', 'Region → City → Company (' + S.monthLevel + ')']);
        }
      }
      return out;
    }
    function openVtPop(btn) {
      var pop = $('#vtPop'), name = btn.dataset.flt;
      if (!pop) return;
      if (!pop.hidden && pop.dataset.for === name) { closeVtPop(); return; }
      var h = '<div class="vt-h">' + VT_FUNNEL + 'Filters affecting this visual' +
        (btn.dataset.tip ? ' <em>' + esc(btn.dataset.tip.replace(/^[^(]+/, '')) + '</em>' : '') + '</div>';
      h += '<div class="vt-g">Slicers</div>' +
        vtRow('Fiscal year', activeFyList(sliceScope()).join(', ') || '—') +
        ((S.from || S.to) ? vtRow('Date range', (S.from || '…') + ' ~ ' + (S.to || '…')) : '') +
        vtRow('Currency', S.cur === 'RM' ? 'RM (÷ 1.5)' : 'RMB');

      var cur = pageSel(), keys = Object.keys(cur).filter(function (k) {
        return (cur[k] || []).length && !(isTri(k) && triMode(cur[k]) === 'exclude');
      });
      h += '<div class="vt-g">Filters</div>';
      if (name === 'contracts') {
        /* 协议表是独立数据源（vw_fa_analysis），页面筛选确实不作用于它 */
        h += '<div class="vt-none">Separate source — page filters do not apply</div>';
      } else if (!keys.length) {
        h += '<div class="vt-none">No page filters — showing everything</div>';
      } else {
        keys.forEach(function (k) {
          h += vtRow(VT_LABEL[k] || k,
            isTri(k) ? TRI_LABEL[triMode(cur[k])] : cur[k].join(', '),
            VT_OWN[name] === k);
        });
      }
      var loc = vtLocal(name);
      if (loc.length) {
        h += '<div class="vt-g">This visual</div>';
        loc.forEach(function (r) { h += vtRow(r[0], r[1], true); });
      }
      pop.innerHTML = h;
      pop.dataset.for = name;
      pop.hidden = false;
      var r = btn.getBoundingClientRect(), w = pop.offsetWidth || 268;
      pop.style.top = Math.round(r.bottom + 6) + 'px';
      pop.style.left = Math.round(Math.max(8, Math.min(r.right - w,
        window.innerWidth - w - 8))) + 'px';
    }
    function closeVtPop() {
      var pop = $('#vtPop');
      if (pop && !pop.hidden) { pop.hidden = true; pop.dataset.for = ''; }
    }
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.v-flt');
      if (b) { e.preventDefault(); openVtPop(b); return; }
      if (!e.target.closest('#vtPop')) closeVtPop();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeVtPop();
    });
    /* 全局滚动判定只认页面滚动：Category Details(#chCat) 等局部容器有自己的滚动，
       不能被捕获模式一并算进来，否则内部滚动会误触发全局行为。 */
    window.addEventListener('scroll', function (e) {
      if (e.target !== document && e.target !== document.documentElement && e.target !== document.body) return;
      if ($('#vtPop') && !$('#vtPop').hidden) closeVtPop();
    }, true);

    // 重置
    $('#btnReset').addEventListener('click', function () {
      S.sel = newBool();
      S.from = ''; S.to = '';
      S.methodDrill = null; S.subLevel = null; S.monthLevel = 'region';
      S.heatDrill = null; S.heatDim = 'cat'; clearHl();
      renderFilters(); renderFyMulti(); syncDateSlicer();
      refreshCompanyOptions(); loadAll();
      toast('Filters reset');
    });

    // 隐藏镜像财年下拉：兼容旧调用，统一走侧栏财年多选链路
    $('#fySel').addEventListener('change', function (e) {
      onFyListChange('overview', e.target.value ? [e.target.value] : []);
    });
    $('#curSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-cur]');
      if (!b) return;
      S.cur = b.dataset.cur; S.rate = S.cur === 'RM' ? 1.5 : 1;
      $$('#curSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      /* 币种影响所有金额：三页各自标记失效，当前页立刻重取 */
      ['detail', 'sup', 'cat'].forEach(function (scope) { pg(scope).stale = true; });
      var sc = pageScope(S.page);
      if (sc) loadDetail(sc);
      loadAll();
    });

    // 月度图图示切换（堆叠面积流 / Total vs Framework）
    $('#mSw').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-m]');
      if (!btn) return;
      var m = btn.dataset.m;
      if (m === S.mMode) return;
      S.mMode = m;
      clearHl();       // 切到双柱视图后 region 维度不再参与绘制，高亮态作废
      $$('#mSw button').forEach(function (x) { x.classList.toggle('on', x === btn); });
      if (S.data && S.data.monthly) renderMonthly();
      saveView();
    });

    // 图表交互
    $('#chMonthly').addEventListener('click', function (e) {
      /* 双柱视图：点柱下钻该月明细（区域维度在这张图里没有） */
      var p = e.target.closest('.pseg');
      if (p) {
        var mi = +p.dataset.m;
        var mm = S.data.monthly;
        var lb = (mm.labelsLong || mm.labels)[mi];
        S.drawer.label = lb + ' · ';
        openDrawer(lb, '', { fm: mi + 1 });
        return;
      }
      var r = e.target.closest('.seg');
      if (!r && S.mMode !== 'pair') {
        var h0 = areaHit(e);
        if (h0) r = { dataset: { reg: h0.k, m: h0.m, lvl: h0.lvl } };
      }
      if (!r) return;
      var k = r.dataset.reg, lvl = S.monthLevel || 'region';
      /* 区域 → 城市 → 公司：点堆叠段进入下一级并把父级值写入全局筛选 */
      if (lvl === 'region') {
        setSel('region', [k]);
        setSel('city', []); setSel('company', []);
        S.monthLevel = 'city';
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast('Drilled down to cities · ' + k);
        return;
      }
      if (lvl === 'city') {
        setSel('city', [k]);
        setSel('company', []);
        S.monthLevel = 'company';
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast('Drilled down to companies · ' + k);
        return;
      }
      /* 公司层没有更下一级：点段做交叉筛选 / 高亮 */
      var list = (S.sel.company || []).slice();
      var i = list.indexOf(k);
      if (i >= 0) list.splice(i, 1); else list.push(k);
      beginHl('monthly', 'company', list);
      setSel('company', list); renderFilters(); refreshCompanyOptions(); loadAll();
    });
    /* 类别表头上方的「Expand all / Collapse all」：与 .v-exp / .v-back 同一口径 */
    var cx = $('#catXbar');
    if (cx) cx.addEventListener('click', function (e) {
      var b = e.target.closest('.xbtn');
      if (!b) return;
      if (b.dataset.xall === '1') {
        var pack = (S.data && S.data.catdetail) || {};
        (pack.deptTotals || []).forEach(function (x) { S.catDept[x.dept] = 1; });
      } else {
        S.catDept = {};
      }
      renderCatDetails(); updateVisualTools();
    });
    $('#chCat').addEventListener('click', function (e) {
      /* 点部门行首 +/− 只展开收起子行，不触发筛选 */
      var tog = e.target.closest('.cd-tog[data-dept]');
      if (tog) {
        e.stopPropagation();
        var dp = tog.dataset.dept;
        if (S.catDept[dp]) delete S.catDept[dp]; else S.catDept[dp] = 1;
        renderCatDetails(); updateVisualTools();
        return;
      }
      /* 点业务子类别 行 = 勾选/取消 cat1，不影响帕累托等图的采购类别口径 */
      var tr = e.target.closest('.cd-row');
      if (!tr) return;
      var cat = tr.dataset.cat;
      var list = (S.sel.cat1 || []).slice();
      var i = list.indexOf(cat);
      if (i >= 0) list.splice(i, 1); else list.push(cat);
      beginHl('catdetail', 'cat1', list);
      setSel('cat1', list); renderFilters(); loadAll();
    });
    $('#chPareto').addEventListener('click', function (e) {
      var r = e.target.closest('rect.pbar');
      if (!r || r.dataset.other) return;
      var cat = r.dataset.cat;
      if (S.subLevel !== 'sub') {
        /* 类别层：点柱直接下钻到该类别的子类别层（与月度段 / 方式扇区口径一致） */
        setSel('category', [cat]);
        setSel('sub', []);
        S.subLevel = 'sub';
        clearHl(); renderFilters(); updateVisualTools(); saveView(); loadAll();
        toast('Drilled down to sub-categories · ' + cat);
        return;
      }
      /* 子类别层没有更下一级：点柱做交叉筛选 / 高亮 */
      var list = (S.sel.sub || []).slice();
      var i = list.indexOf(cat);
      if (i >= 0) list.splice(i, 1); else list.push(cat);
      beginHl('pareto', 'sub', list);
      setSel('sub', list); renderFilters(); loadAll();
    });
    function toggleSel(key, vals, src) {
      var list = (S.sel[key] || []).slice(), hit = true;
      vals.forEach(function (v) {
        var i = list.indexOf(v);
        if (i >= 0) list.splice(i, 1); else { list.push(v); hit = false; }
      });
      if (hit && !vals.length) { /* no-op */ }
      beginHl(src, key, list);
      setSel(key, list); renderFilters(); loadAll();
    }
    function bindDonut(chartId, legendId, key) {
      [chartId, legendId].forEach(function (id) {
        $('#' + id).addEventListener('click', function (e) {
          var p = e.target.closest('[data-exp]');
          if (!p) return;
          toggleSel(key, [p.dataset.exp], chartId);
        });
      });
    }
    bindDonut('chDonut', 'donutLegend', 'expense');

    /* 采购方式环形：第一层点 SS-Exempt / SS-Non Exempt 下钻到理由层；
       理由层点扇区按该理由的原始值交叉筛选（并锁住对应采购方式）。 */
    var MD_REASON_KEY = { 'SS-Exempt': 'exempt_reason', 'SS-Non Exempt': 'single_reason' };
    function onMethodPick(v) {
      if (!S.methodDrill) {
        if (MD_REASON_KEY[v]) {
          S.methodDrill = v;
          renderMethodDonut(); updateBacks(); saveView();
          loadMethodDrill(v, function () { renderMethodDonut(); });
          return;
        }
        toggleSel('method', [v], 'chMethodDonut');
        return;
      }
      /* 下钻缓存按 mk|f（跟随筛选）/ mk|opt（切片器选项）分开存，
         这里必须取 |f 那份，否则拿不到 row.raws → 退化成写聚合名，后端 0 行 */
      var pack = S.drill[S.methodDrill + '|f'];
      var row = ((pack && pack.rows) || []).filter(function (x) { return x.k === v; })[0];
      var raws = (row && row.raws && row.raws.length) ? row.raws : [v];
      var key = MD_REASON_KEY[S.methodDrill];
      /* 锁方式 + 理由：全页口径与下钻图一致（一次 loadAll，避免重复请求） */
      S.sel.method = [S.methodDrill];
      saveView();
      toggleSel(key, raws, 'chMethodDonut');
    }
    ['chMethodDonut', 'methodDonutLegend'].forEach(function (id) {
      $('#' + id).addEventListener('click', function (e) {
        var p = e.target.closest('[data-exp]');
        if (p) onMethodPick(p.dataset.exp);
      });
    });
    // Top10 与热力图仅悬浮提示，点击不弹右侧详情抽屉

    // 悬浮提示（月度）
    $('#chMonthly').addEventListener('mousemove', function (e) {
      var pb = e.target.closest('.pseg');
      if (pb && S.data) {
        var mi2 = +pb.dataset.m, isFc = pb.dataset.s === 'frm';
        var mm2 = S.data.monthly;
        var vv = +pb.dataset.v, base2 = mm2.total[mi2] || 0;
        showTip('<b>' + esc((mm2.labelsLong || mm2.labels)[mi2]) + ' · ' +
          (isFc ? 'Framework Contract' : 'Total') + '</b>' +
          '<div class="tip-row"><span>Amount</span><span>' + money(vv, 1) + '</span></div>' +
          '<div class="tip-row"><span>Share of month</span><span>' +
          pct(base2 ? vv / base2 : 0) + '</span></div>' +
          '<div class="tip-row"><span>Click</span><span>details</span></div>',
          e.clientX, e.clientY);
        return;
      }
      var r = e.target.closest('.seg');
      if (!r && S.mMode !== 'pair') {
        var h1 = areaHit(e);
        if (h1) r = { dataset: { reg: h1.k, m: h1.m, lvl: h1.lvl } };
      }
      if (!r || !S.data) { hideTip(); return; }
      var mi = +r.dataset.m, reg = r.dataset.reg;
      var s = S.data.monthly.series.find(function (x) { return x.k === reg; });
      var v = s ? (s.vals[mi] || 0) : 0;
      var tot = S.data.monthly.cur[mi] || 1;
      var lvlName = S.monthLevel === 'city' ? 'City' : S.monthLevel === 'company' ? 'Company' : 'Region';
      showTip('<b>' + esc(S.data.monthly.labels[mi]) + ' · ' +
        esc(s && s.l ? s.l : reg) + '</b>' +
        '<div class="tip-row"><span>' + lvlName + '</span><span>' + esc(reg) + '</span></div>' +
        '<div class="tip-row"><span>Amount</span><span>' + money(v, 1) + '</span></div>' +
        '<div class="tip-row"><span>Share</span><span>' + pct(v / tot) + '</span></div>' +
        '<div class="tip-row"><span>Month total</span><span>' + money(tot, 1) + '</span></div>',
        e.clientX, e.clientY);
    });
    // 悬浮提示（帕累托）
    $('#chPareto').addEventListener('mousemove', function (e) {
      var r = e.target.closest('rect.pbar');
      if (!r || !S.data) { hideTip(); return; }
      var row = (S.data.pareto.rows || []).find(function (x) { return x.k === r.dataset.cat; });
      if (!row) { hideTip(); return; }
      showTip('<b>' + esc(row.k) + '</b>' +
        '<div class="tip-row"><span>Amount</span><span>' + money(row.v, 1) + '</span></div>' +
        '<div class="tip-row"><span>Share</span><span>' +
        pct(row.v / (S.data.pareto.total || 1)) + '</span></div>' +
        '<div class="tip-row"><span>Cumulative</span><span>' + pct(row.cum) + '</span></div>' +
        '<div class="tip-row"><span>Orders</span><span>' + nf(row.n, 0) + '</span></div>',
        e.clientX, e.clientY);
    });
    // 悬浮提示（两个环形图）
    [['chDonut', 'donut'], ['chMethodDonut', 'methodDonut']].forEach(function (pair) {
      $('#' + pair[0]).addEventListener('mousemove', function (e) {
        var p = e.target.closest('[data-exp]');
        if (!p || !S.data) { hideTip(); return; }
        var row = (S.data[pair[1]] || []).find(function (x) { return x.k === p.dataset.exp; });
        if (!row) { hideTip(); return; }
        showTip('<b>' + esc(row.k) + '</b>' +
          '<div class="tip-row"><span>Amount</span><span>' + money(row.v, 1) + '</span></div>' +
          '<div class="tip-row"><span>Share</span><span>' + pct(row.share) + '</span></div>' +
          '<div class="tip-row"><span>Orders</span><span>' + nf(row.n, 0) + '</span></div>',
          e.clientX, e.clientY);
      });
    });
    // 悬浮提示（热力 / 横条）
    $('#chHeat').addEventListener('mousemove', function (e) {
      // 左侧供应商名称标签：显示中文全称（标签是截断的英文缩写）
      var lab = e.target.closest('.hrow-label');
      if (lab) {
        showTip('<b>' + esc(lab.getAttribute('data-sup')) + '</b>' +
          '<div style="color:#A9C0D6;margin-top:3px">Supplier</div>',
          e.clientX, e.clientY);
        return;
      }
      var c = e.target.closest('.hcell');
      if (!c || !S.data) { hideTip(); return; }
      var hd = heatData();
      var row = hd && hd.rows.find(function (x) { return x.k === c.dataset.sup; });
      var v = 0;
      if (row) v = row.vals[hd.cols.indexOf(c.dataset.cat)] || 0;
      var supRow = row && (row.en || supEn(row.k));
      showTip('<b>' + esc(supRow || c.dataset.sup) + '</b>' +
        '<div class="tip-row"><span>' + (S.heatDim === 'sub' ? 'Sub-Cat.' : 'Category') +
        '</span><span>' + esc(c.dataset.cat) + '</span></div>' +
        '<div class="tip-row"><span>Amount</span><span>' + money(v, 1) + '</span></div>',
        e.clientX, e.clientY);
    });
    ['#chMonthly', '#chPareto', '#chDonut', '#chMethodDonut', '#chHeat'].forEach(function (sel) {
      $(sel).addEventListener('mouseleave', hideTip);
    });

    // 框架协议表：排序 / 翻页 / 局部筛选
    $('#fcTbl thead').addEventListener('click', function (e) {
      var flt = e.target.closest('.fc-hflt');
      if (flt) {                            // 表头漏斗：开/关这一列的选项浮层
        var key = flt.dataset.hf;
        var sameOpen = fcPopEl && !fcPopEl.hidden && fcPopEl.dataset.k === key;
        if (sameOpen) closeFcPop(); else openFcPop(flt, key);
        return;
      }
      var th = e.target.closest('th[data-sort]');
      if (!th) return;
      var k = th.dataset.sort;
      if (S.fc.sort === k) S.fc.dir = S.fc.dir === 'asc' ? 'desc' : 'asc';
      else { S.fc.sort = k; S.fc.dir = 'desc'; }
      S.fc.page = 1;
      loadContracts();
    });
    $('#fcPager').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-pg]');
      if (!b) return;
      S.fc.page = +b.dataset.pg; loadContracts();
    });
    function bindFc(id, key) {
      var t = null;
      $(id).addEventListener('input', function (e) {
        clearTimeout(t);
        t = setTimeout(function () {
          S.fc[key] = e.target.value.trim(); S.fc.page = 1; markFcHdrSel(); loadContracts();
        }, 300);
      });
    }
    bindFc('#fcQ', 'q');
    bindFc('#fcSup', 'sup');
    ['#fcType', '#fcStatus', '#fcFrom', '#fcTo'].forEach(function (sel) {
      $(sel).addEventListener('change', function (e) {
        var key = { '#fcType': 'type', '#fcStatus': 'status',
                    '#fcFrom': 'df', '#fcTo': 'dt' }[sel];
        S.fc[key] = e.target.dataset.vals !== undefined
          ? e.target.dataset.vals : e.target.value;
        markFcHdrSel();
        S.fc.page = 1; loadContracts();
      });
    });
    /* 表头漏斗浮层：Excel 式菜单，确定时才写隐藏控件并触发其 change（口径只有一处） */
    document.addEventListener('click', function (e) {
      if (!fcPopEl || fcPopEl.hidden) return;
      var key = fcPopEl.dataset.k, sp = FC_HF[key];
      if (!sp) return;
      var act = e.target.closest('.fc-pop [data-act]');
      if (act && act.dataset.act === 'tfmenu') {
        var tf = fcPopEl.querySelector('.xl-tf');
        if (tf) {
          tf.innerHTML = xlTfHtml(fcPopEl.dataset.tfop || 'contains');
          xlPlaceTf(fcPopEl, act);
        }
        return;
      }
      if (act && act.dataset.act === 'tfback') {
        var tf2 = fcPopEl.querySelector('.xl-tf');
        if (tf2) {
          tf2.innerHTML = xlTfHtml(fcPopEl.dataset.tfop || 'contains');
          xlPlaceTf(fcPopEl, fcPopEl.querySelector('[data-act=tfmenu]'));
        }
        return;
      }
      if (act && act.dataset.act === 'tfcancel') {
        var tf4 = fcPopEl.querySelector('.xl-tf'); if (tf4) tf4.hidden = true;
        return;
      }
      if (act && act.dataset.act === 'tfok') {
        var val = fcPopEl.querySelector('[data-f=tfval]').value.trim();
        fcPopEl.dataset.tfq = val;
        if (sp.kind === 'text') {
          var si0 = fcPopEl.querySelector('[data-f=fcsearch]'); if (si0) si0.value = val;
        }
        var m0 = fcPopEl.querySelector('[data-act=tfmenu]');
        if (m0) {
          var old0 = m0.querySelector('.xl-tf-chk'); if (old0) old0.remove();
          if (val) m0.insertAdjacentHTML('afterbegin', '<span class="xl-tf-chk">✓</span>');
        }
        var tf5 = fcPopEl.querySelector('.xl-tf'); if (tf5) tf5.hidden = true;
        return;
      }
      var op = e.target.closest('.xl-tf-ops button[data-op]');
      if (op) {
        var opv = op.dataset.op === 'custom' ? 'contains' : op.dataset.op;
        fcPopEl.dataset.tfop = opv;
        var tf3 = fcPopEl.querySelector('.xl-tf');
        if (tf3) {
          tf3.innerHTML = xlTfInputHtml(opv);
          xlPlaceTf(fcPopEl, fcPopEl.querySelector('[data-act=tfmenu]'));
          var iv = tf3.querySelector('[data-f=tfval]');
          if (iv) setTimeout(function () { if (!tf3.hidden) iv.focus(); }, 0);
        }
        return;
      }
      if (act && act.dataset.act === 'ok') {
        if (sp.kind === 'text') {
          var v = fcPopEl.querySelector('[data-f=fcsearch]').value.trim();
          var qop = fcPopEl.dataset.tfop || 'contains';
          var ctl = $(sp.inp);
          if (ctl) ctl.value = v;
          S.fc[key === 'contract' ? 'q' : 'sup'] = v;
          S.fc[key === 'contract' ? 'qop' : 'supop'] = qop;
          markFcHdrSel(); S.fc.page = 1; loadContracts();
        } else {
          var vals = $$('.fc-pop-checks input:checked', fcPopEl).map(function (i) { return i.value; });
          var add = fcPopEl.querySelector('[data-f=add]');
          if (add && add.checked) {
            var merged = fcPopCur(key);
            vals.forEach(function (x) { if (merged.indexOf(x) < 0) merged.push(x); });
            vals = merged;
          }
          fcSetListVal(key, vals);
        }
        closeFcPop();
        return;
      }
      if (act && act.dataset.act === 'cancel') { closeFcPop(); return; }
      if (act && (act.dataset.act === 'sortasc' || act.dataset.act === 'sortdesc')) {
        var col = FC_COLS.filter(function (c) { return c.hf === key; })[0];
        S.fc.sort = col ? col.k : key;
        S.fc.dir = act.dataset.act === 'sortasc' ? 'asc' : 'desc';
        S.fc.page = 1;
        closeFcPop(); loadContracts();
        return;
      }
      if (act && act.dataset.act === 'clear') {
        if (sp.kind === 'list') fcSetListVal(key, []);
        else {
          var ctl2 = $(sp.inp);
          if (ctl2) ctl2.value = '';
          S.fc[key === 'contract' ? 'q' : 'sup'] = '';
          S.fc[key === 'contract' ? 'qop' : 'supop'] = '';
          markFcHdrSel(); S.fc.page = 1; loadContracts();
        }
        closeFcPop();
        return;
      }
      if (act && act.dataset.act === 'qclear') {
        var inp = fcPopEl.querySelector('[data-f=fcsearch]');
        if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.focus(); }
        return;
      }
      if (act && act.dataset.act === 'all') {
        e.preventDefault();
        var cb = act.querySelector('input');
        if (cb) cb.checked = true;
        $$('.fc-pop-checks label', fcPopEl).forEach(function (l) {
          l.hidden = false;
          var i = l.querySelector('input'); if (i) i.checked = true;
        });
        xlSyncFcAll(fcPopEl);
        return;
      }
      if (!e.target.closest('.fc-pop') && !e.target.closest('.fc-hflt')) closeFcPop();
    });
    document.addEventListener('input', function (e) {
      if (!fcPopEl || fcPopEl.hidden || e.target.dataset.f !== 'fcsearch') return;
      var sv = e.target.value.trim().toLowerCase();
      $$('.fc-pop-checks label', fcPopEl).forEach(function (l) {
        l.hidden = !!(sv && l.textContent.toLowerCase().indexOf(sv) < 0);
      });
      xlSyncFcAll(fcPopEl);
    });
    function xlSyncFcAll(pop) {
      var cb = pop.querySelector('.xl-all input'); if (!cb) return;
      var boxes = $$('.fc-pop-checks label:not([hidden]) input', pop), n = 0;
      boxes.forEach(function (i) { if (i.checked) n++; });
      cb.checked = boxes.length > 0 && n === boxes.length;
      cb.indeterminate = n > 0 && n < boxes.length;
    }
    document.addEventListener('change', function (e) {
      if (!fcPopEl || fcPopEl.hidden) return;
      if (e.target.matches('.xl-all input')) {
        var on = e.target.checked;
        $$('.fc-pop-checks label:not([hidden]) input', fcPopEl).forEach(function (i) { i.checked = on; });
        xlSyncFcAll(fcPopEl);
      } else if (e.target.matches('.fc-pop-checks input[type=checkbox]')) {
        xlSyncFcAll(fcPopEl);
      }
    });
    var fcw = document.querySelector('#pgFramework .tbl-wrap');
    if (fcw) fcw.addEventListener('scroll', closeFcPop, { passive: true });
    window.addEventListener('resize', closeFcPop);
    $('#fcReset').addEventListener('click', function () {
      S.fc = { page: 1, size: 50, sort: 'start', dir: 'desc',
               q: '', sup: '', type: '', df: '', dt: '', status: '', qop: '', supop: '' };
      ['#fcQ', '#fcSup', '#fcType', '#fcStatus', '#fcFrom', '#fcTo'].forEach(function (sel) {
        $(sel).value = '';
        delete $(sel).dataset.vals;
      });
      syncDateSlicer();
      markFcHdrSel();
      loadContracts();
      toast('Agreement filters reset');
    });

    /* Overview「导出当前视图」= 当前筛选结果中有值的数据库字段全部导出（受筛选结果影响）；
       其他页签「导出当前视图」= 仅导出当前表格可见行（所见即所得）。
       点击 Export View 默认 CSV，格式下拉可切 Excel (.xlsx，不自动换行) / CSV (.csv)。
       静态快照里 window.__SNAP_DOWNLOAD__ / __SNAP_XLSX__ 会接管 Overview 导出。 */
    function exportView() {
      var q = qs({ fields: 'auto', sort: 'date', dir: 'desc' });
      var url = '/api/board/export.' + (S.exportFmt === 'csv' ? 'csv' : 'xlsx') + '?' + q.toString();
      return exportWithFeedback(function () { return download(url); }, 'current view');
    }
    function exportContracts() {
      return exportVisibleTable('#fcTbl', 'Framework_visible_' + (S.cur || 'RMB') + '.csv');
    }
    function initExportFmt() {
      var menu = $('#expFmtMenu');
      function syncMenu() {
        if (!menu) return;
        $$('#expFmtMenu button[data-fmt]').forEach(function (b) {
          b.classList.toggle('on', b.getAttribute('data-fmt') === S.exportFmt);
        });
        $$('[data-exp-caret]').forEach(function (b) {
          b.title = '导出格式：' + (S.exportFmt === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)') + '（点击切换）';
        });
      }
      syncMenu();
      document.addEventListener('click', function (e) {
        var caret = e.target.closest && e.target.closest('[data-exp-caret]');
        if (caret) {
          e.stopPropagation();
          if (!menu.hidden) { menu.hidden = true; return; }
          var r = caret.getBoundingClientRect();
          menu.hidden = false;
          var mw = menu.offsetWidth, mh = menu.offsetHeight;
          menu.style.left = Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8)) + 'px';
          menu.style.top = (r.bottom + mh + 8 > innerHeight
            ? Math.max(8, r.top - mh - 6) : r.bottom + 6) + 'px';
          syncMenu();
          return;
        }
        if (!menu || menu.hidden) return;
        var opt = e.target.closest && e.target.closest('#expFmtMenu button[data-fmt]');
        if (opt) {
          S.exportFmt = opt.getAttribute('data-fmt');
          try { localStorage.setItem('board.exportFmt', S.exportFmt); } catch (err) {}
          syncMenu();
          toast('Export format: ' + (S.exportFmt === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)'));
        }
        menu.hidden = true;
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && menu && !menu.hidden) menu.hidden = true;
      });
      return syncMenu;
    }
    var syncExportFmtMenu = initExportFmt();
    S.exportFmtApi.set = function (fmt) {
      S.exportFmt = fmt === 'csv' ? 'csv' : 'xlsx';
      try { localStorage.setItem('board.exportFmt', S.exportFmt); } catch (err) {}
      syncExportFmtMenu();
    };
    S.exportFmtApi.get = function () { return S.exportFmt; };
    $('#btnExport').addEventListener('click', exportView);
    $('#fcExport').addEventListener('click', exportContracts);

    /* 顶栏「重建底表」：导入只改事实表，看板读的是 dash_po；
       新机器拉了代码但没带底表时也能在这里一键生成。离线快照里按钮被隐藏。 */
    function rebuildDash() {
      var b = $('#btnRebuild');
      if (!b || b.disabled) return;
      if (!window.confirm('Rebuild dashboard tables dash_po from the fact tables (~10s). '
          + 'Only dash_* tables are replaced; source tables are untouched. Continue?')) return;
      var old = b.textContent;
      b.disabled = true; b.textContent = 'Rebuilding…';
      /* 重建约 10 秒：顶部横幅常驻「Rebuilding…」，完成转绿并提示，避免只剩按钮变字没反馈 */
      fyBannerSwitch('Rebuilding dashboard data… (~10s)');
      fetch('/api/dash/rebuild', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } })
        .then(function (r) {
          return r.json().then(function (j) {
            if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
            return j;
          });
        })
        .then(function (j) {
          toast('Dashboard tables rebuilt: ' + (j.rows || 0).toLocaleString() + ' rows');
          loadOptions();
          loadAll({ notice: { busy: 'Reloading dashboard data…', done: 'Dashboard tables rebuilt' } });
        })
        .catch(function (e) {
          fyBannerDismiss();
          toast('Rebuild failed: ' + e.message, 4500);
        })
        .then(function () { b.disabled = false; b.textContent = old; });
    }
    $('#btnRebuild').addEventListener('click', rebuildDash);

    // 抽屉
    var catT = null;
    $('#catQ').addEventListener('input', function (e) {
      clearTimeout(catT);
      catT = setTimeout(renderCatDetails, 150);
    });

    $('#drawerClose').addEventListener('click', closeDrawer);
    $('#mask').addEventListener('click', closeDrawer);
    /* 滚轮兜底：分页条/抽屉头部在表格滚动容器之外，滚轮会穿透到背景页 —— 直接吞掉 */
    $('#drawer').addEventListener('wheel', function (e) {
      if (!e.target.closest('.tbl-wrap')) e.preventDefault();
    }, { passive: false });
    $('#mask').addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false });
    $('#drawerPager').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-pg]');
      if (!b) return;
      S.drawer.page = +b.dataset.pg;
      loadDrawer();
      $('.drawer-b').scrollTop = 0;
    });
    $('#drawerTbl').addEventListener('click', function (e) {
      var b = e.target.closest('.dr-more-btn');
      if (!b) return;
      var tb = b.closest('.dr-doc-tbl');
      if (!tb) return;
      var open = tb.classList.toggle('open');
      b.textContent = open ? 'Show less' : ('+' + b.dataset.n + ' more');
    });
    $('#drawerSize').addEventListener('change', function (e) {
      S.drawer.size = +e.target.value; S.drawer.page = 1; loadDrawer();
    });
    var dqT = null;
    $('#drawerQ').addEventListener('input', function (e) {
      clearTimeout(dqT);
      dqT = setTimeout(function () {
        S.drawer.q = e.target.value.trim(); S.drawer.page = 1; loadDrawer();
      }, 300);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeDrawer(); $$('.fdrop').forEach(function (d) { d.classList.remove('open'); }); }
    });

    /* 同一排的卡片高度会互相牵动（右侧热力卡更高时左卡被拉高）：
       卡片尺寸一变就重铺一次类别表，合计行才始终贴着卡片底边 */
    if (window.ResizeObserver) {
      var catCard = $('#catCard');
      if (catCard) new ResizeObserver(function () {
        requestAnimationFrame(fitCatTable);
      }).observe(catCard);
    }

    // 自适应重绘
    var rt = null;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        if (!S.data) return;
        renderMonthly(); renderPareto(); renderCatDetails();
        renderExpenseDonut(); renderMethodDonut(); renderHeat();
        dtSyncFrozen();
      }, 180);
    });
  }

  /* ================================================ 取值计算逻辑说明
     每个视觉对象配一个「?」按钮，点开说明三件事：
       ① 这个数是怎么来的（大白话）
       ② 用了数据库里哪些字段、来自哪张表（一律用数据库登记的中文表名）
       ③ 这一次查询实际生效的条件（中文版筛选条件）
     不展示 SQL 语句、不做名词解释 —— 用户看的是口径，不是术语课。 */
  var SRC = {
    prpo: '采购申请 PRPO',
    po: '采购订单 PO',
    cal: '日期表',
    comp: '公司对照表',
    catmap: '采购类别映射表',
    expmap: '支出类型映射表',
    methodmap: '采购方法映射表',
    reasonEx: '豁免理由映射表',
    reasonSs: '单一来源理由映射表',
    fc: '业务类别表',
    fa: '框架协议分析'
  };

  /** 卡片漏斗与下钻图标：实时筛选条件数字徽标 */
  function injectSpecButtons() {
    $$('.card-h .card-tools').forEach(function (tools) {
      var f = tools.querySelector('.v-flt');
      if (!f || !f.dataset.flt) return;
      if (!f.querySelector('.v-badge')) f.insertAdjacentHTML('beforeend', '<span class="v-badge">1</span>');
    });
    $$('.v-down').forEach(function (b) {
      if (!b.querySelector('.v-badge')) b.insertAdjacentHTML('beforeend', '<span class="v-badge">1</span>');
    });
  }

  /* ================================================ Geo 页：地图气泡 + Category 同比
     地图底图用腾讯地图 GL JS；Key 由部署方 TMAP_KEY 注入，未配置只显示数据。
     气泡 = 公司所在城市（同一城市合并），颜色 = 该城金额最大公司的区域色。 */
  var GEO_LABELS = { prpo: 'PRPO Spend', paid: 'PO Paid',
                     micro: 'Micro Purchase', inadequate: 'SS - Inadequate Competition' };
  function geoParams() {
    /* Geo 用自己的财年（卡片头 Fiscal Year），不吃 Overview 的顶部财年 */
    var p = qs({ metric: S.geo.metric }, null, true);
    if (S.geo.fy) p.set('fy', S.geo.fy);
    (S.geo.selected || []).forEach(function (v) { p.append('company', v); });
    return p;
  }
  function enterGeo() {
    $('#pgGeo').hidden = false;
    showChrome(false);
    if (!S.geo.loaded || S.geo.stale) loadGeo();
  }
  function leaveGeo() { $('#pgGeo').hidden = true; }
  function loadGeo() {
    var seq = ++S.geo.seq;
    S.geo.stale = false;
    saveView();
    return api('/api/board/geo', geoParams()).then(function (d) {
      if (seq !== S.geo.seq) return;
      S.geo.data = d; S.geo.loaded = true;
      renderGeo(d);
    }).catch(function (e) {
      toast('Failed to load map data: ' + e.message, 4000);
    });
  }
  /* Zebra BI 贴的是纯数值 + M/K，不带币种符号 */
  function geoNum(v, d) {
    if (v == null || isNaN(v)) return '—';
    var x = Math.abs(v) / S.rate;
    if (x >= 1e6) return nf(x / 1e6, d == null ? 1 : d) + ' M';
    if (x >= 1e3) return nf(x / 1e3, 0) + ' K';
    return nf(x, 0);
  }
  function geoSigned(v, d) {
    if (v == null || isNaN(v)) return '—';
    return (v < 0 ? '-' : (v > 0 ? '+' : '')) + geoNum(v, d);
  }
  /* Zebra 参考图的数值只有纯数字（统一百万单位），不写 M / 币种 */
  function zbNum(v) {
    if (v == null || isNaN(v)) return '';
    return nf(Math.abs(v) / S.rate / 1e6, 1);
  }
  function zbSigned(v) {
    if (v == null || isNaN(v)) return '';
    return (v < 0 ? '-' : (v > 0 ? '+' : '')) + zbNum(v);
  }
  function renderGeo(d) {
    $('#geoSub').textContent = '· ' + d.fy + ' vs ' + (d.pyFy || '—') +
      ' · bubble = company city · FY in progress, so YoY looks low';
    $('#geoMetric').value = d.metric;
    renderGeoCompanies(d);
    renderGeoTable(d);
    renderGeoMap(d);
  }
  function renderGeoCompanies(d) {
    /* 记住未筛选时的完整公司清单：别的筛选（类别等）把已勾选公司暂时筛掉时，
       仍要在列表里保留它，否则勾上之后取消不掉。 */
    if (!(S.geo.selected || []).length) S.geo.baseCompanies = (d.companies || []).slice();
    var rows = (d.companies || []).slice();
    var have = {};
    rows.forEach(function (r) { have[r.company] = 1; });
    (S.geo.selected || []).forEach(function (name) {
      if (have[name]) return;
      var b = (S.geo.baseCompanies || []).filter(function (x) { return x.company === name; })[0];
      rows.push({ company: name, abbr: b ? b.abbr : name, v: null, miss: true });
    });
    var q = (S.geo.q || '').trim().toLowerCase();
    rows = rows.filter(function (r) {
      return !q || (r.company || '').toLowerCase().indexOf(q) >= 0 ||
        (r.abbr || '').toLowerCase().indexOf(q) >= 0;
    });
    $('#geoCompCount').textContent = nf(rows.length, 0) + ' / ' + nf((d.companies || []).length, 0);
    $('#geoCompList').innerHTML = rows.length ? rows.map(function (r) {
      var on = (S.geo.selected || []).indexOf(r.company) >= 0;
      return '<label' + (r.miss ? ' class="miss"' : '') +
        '><input type="checkbox" data-company="' + esc(r.company) + '"' +
        (on ? ' checked' : '') + '><span title="' + esc(r.company) + ' · ' +
        esc(r.abbr || '') + '">' + esc(r.abbr || r.company) + '</span><i>' +
        (r.miss ? '—' : esc(geoNum(r.v, 1))) + '</i></label>';
    }).join('') : '<div class="geo-comp-none">No matching company</div>';
  }
  /* Zebra BI 1:1：PY 右对齐数字 / AC 深灰条数值贴尾 / ΔPY 中心零线左右红绿条 /
     ΔPY% 细线 + 黑心圆点。数值统一深色，不用彩色字。 */
  function zebraSide(kind, diff, ratio, txt, zero) {
    var bar = kind === 'pct'
      ? '<i class="zb-line" style="width:' + ratio.toFixed(1) + '%"></i>'
      : '<i class="zb-bar" style="width:' + ratio.toFixed(1) + '%"></i>';
    return '<div class="z-side ' + (diff >= 0 ? 'pos' : 'neg') + (zero ? ' zero' : '') + '">' +
      bar + (txt ? '<span class="zv">' + esc(txt) + '</span>' : '') + '</div>';
  }
  function zebra(v, pv, kind, max) {
    if (kind === 'py') {
      return '<td class="z-py">' + (pv ? esc(zbNum(pv)) : '') + '</td>';
    }
    if (kind === 'amount') {
      var w = Math.min(86, Math.abs(v) / (max || 1) * 86);
      return '<td><div class="z-amt"><i class="zb-gray" style="width:' +
        w.toFixed(1) + '%"></i><span class="zv">' + esc(zbNum(v)) +
        '</span></div></td>';
    }
    var diff = v - pv;
    var val = kind === 'pct' ? (pv ? diff / pv : 0) : diff;
    var cap = kind === 'pct' ? 34 : 42;
    var ratio = Math.min(cap, Math.abs(val) / (max || 1) * cap);
    var zero = kind === 'pct' && Math.abs(val) < 0.0005;
    /* 参考图：ΔPY% 为 0 时只留零线上的点，不写 +0.0% */
    var txt = kind === 'pct'
      ? (pv && !zero ? (diff >= 0 ? '+' : '-') + Math.abs(diff / pv * 100).toFixed(1) + '%' : '')
      : zbSigned(diff);
    return '<td><div class="z-br' + (kind === 'pct' ? ' z-pct' : '') + '">' +
      zebraSide(kind, diff, ratio, txt, zero) + '</div></td>';
  }
  function renderGeoTable(d) {
    /* 表格点击类别时保留整张表（未选中行淡化），否则行被筛掉就没法再点一次取消 */
    var picked = S.sel.category || [];
    var src = (picked.length && d.categoriesAll) ? d.categoriesAll : (d.categories || []);
    var cats = src.slice().sort(function (a, b) { return b.v - a.v; });
    var maxV = 0, maxD = 0, maxP = 0;
    cats.forEach(function (r) {
      maxV = Math.max(maxV, Math.abs(r.v));
      maxD = Math.max(maxD, Math.abs(r.v - r.pv));
      if (r.pv) maxP = Math.max(maxP, Math.abs((r.v - r.pv) / r.pv));
    });
    $('#geoYoyNote').textContent = (d.pyFy || 'PY') + ' → ' + d.fy +
      ' · unit M · green = increase, red = decrease · FY in progress';
    $('#geoTbl thead').innerHTML = '<tr><th>Category</th><th>PY</th><th>AC ↓</th>' +
      '<th>ΔPY</th><th>ΔPY%</th></tr>';
    $('#geoTbl tbody').innerHTML = cats.map(function (r, i) {
      var on = picked.indexOf(r.cat) >= 0;
      var dim = picked.length > 0 && !on;
      return '<tr class="z-row' + (on ? ' on' : '') + (dim ? ' dim' : '') +
        (i === 5 ? ' z-group' : '') +
        '" data-cat="' + esc(r.cat) + '" title="Click to filter this category">' +
        '<td title="' + esc(r.cat) + '">' + esc(r.cat) + '</td>' +
        zebra(r.v, r.pv, 'py', 1) +
        zebra(r.v, r.pv, 'amount', maxV) +
        zebra(r.v, r.pv, 'delta', maxD) +
        zebra(r.v, r.pv, 'pct', maxP) + '</tr>';
    }).join('');
  }
  /* 表格按参考图固定行高，不再拉伸铺满容器 */
  function fitGeoTbl() { /* 保留空函数：resize 监听仍调用，无需重算 */ }
  function ensureMapSDK(cb) {
    var key = window.TMAP_KEY || '';
    var msg = $('#geoMapMsg');
    if (!key || key.indexOf('请到') === 0 || key.indexOf('Please apply') === 0) {
      msg.textContent = 'Map tiles require a Tencent Location Service key. Set TMAP_KEY on the server and restart; ' +
        '下方的公司列表与 Category 同比不受影响。';
      msg.hidden = false;
      return;
    }
    if (window.TMap) { msg.hidden = true; cb(); return; }
    if (window.__tmapQueue) { window.__tmapQueue.push(cb); return; }
    window.__tmapQueue = [cb];
    var s = document.createElement('script');
    s.src = 'https://map.qq.com/api/gljs?v=1.exp&key=' + encodeURIComponent(key);
    s.onload = function () {
      msg.hidden = true;
      var q = window.__tmapQueue.slice(); window.__tmapQueue = null;
      q.forEach(function (f) { f(); });
    };
    s.onerror = function () {
      msg.textContent = 'Map SDK failed to load. Check network access and the key domain allowlist.';
      msg.hidden = false;
      window.__tmapQueue = null;
    };
    document.head.appendChild(s);
  }
  var GEO_CENTER = [113.5, 22.9], GEO_ZOOM = 5.6;   // 默认聚焦珠三角（门店最密）
  function initGeoMap() {
    S.geo.map = new window.TMap.Map('geoMap', {
      center: new window.TMap.LatLng(GEO_CENTER[1], GEO_CENTER[0]),
      zoom: GEO_ZOOM, pitch: 0
    });
    /* 记录初始视角，便于回归断言默认落在华南 */
    $('#geoMap').dataset.zoom = String(GEO_ZOOM);
    $('#geoMap').dataset.center = GEO_CENTER.join(',');
    window.__geoMap = S.geo.map;   /* 便于回归测试调整视角验证气泡随缩放变化 */
    S.geo.overlay = new window.TMap.MultiCircle({
      map: S.geo.map, styles: {}, geometries: []
    });
    S.geo.overlay.on('click', function (e) {
      var g = e.geometry;
      if (!g || !g.id) return;
      var name = g.id, i = S.geo.selected.indexOf(name);
      if (i >= 0) S.geo.selected.splice(i, 1);
      else S.geo.selected.push(name);
      loadGeo();
    });
    /* 气泡按屏幕像素定尺寸（参考图：各缩放级别下视觉大小基本一致、仅缓慢变小），
       缩放时按当前米/像素重算地理半径。 */
    S.geo.map.on('zoom', function () {
      if (S.geo.data) drawGeoBubbles(S.geo.data);
    });
  }
  function drawGeoBubbles(d) {
    var bubbles = (d.bubbles || []).filter(function (b) {
      return b.lat != null && b.lng != null;
    });
    var max = 0;
    bubbles.forEach(function (b) { max = Math.max(max, Math.abs(b.v)); });
    var zoom = S.geo.map.getZoom() || GEO_ZOOM;
    $('#geoMap').dataset.zoom = String(zoom);
    /* 按参考图：气泡在屏幕上像素大小基本恒定（每放大一级只缩 8%），
       所以先算目标像素半径，再按 Web Mercator 米/像素反算出地理半径。 */
    var shrink = Math.pow(0.92, zoom - GEO_ZOOM);
    var styles = {}, geoms = {}, legend = {};
    bubbles.forEach(function (b) {
      var c = b.color || BRAND;
      var key = 'g_' + c.replace('#', '');
      if (!styles[key]) {
        var m = /^#?([0-9a-f]{6})$/i.exec(c || '');
        var rgb = m ? parseInt(m[1], 16) : 0x3B5E96;
        var fill = 'rgba(' + ((rgb >> 16) & 255) + ',' + ((rgb >> 8) & 255) +
          ',' + (rgb & 255) + ',.70)';
        styles[key] = new window.TMap.CircleStyle({
          color: fill, showBorder: true, borderColor: c, borderWidth: 2
        });
        legend[c] = b.region || '';
      }
      /* 屏幕半径 5~20px，再乘缩放衰减；mpp = 156543×cos(lat)/2^zoom */
      var mpp = 156543.03392 * Math.cos(b.lat * Math.PI / 180) / Math.pow(2, zoom);
      var pxR = (5 + Math.sqrt(Math.abs(b.v) / (max || 1)) * 15) * shrink;
      var radius = pxR * mpp;
      $('#geoMap').dataset.sampleRadius = String(radius);
      $('#geoMap').dataset.samplePx = String(pxR);
      (geoms[key] || (geoms[key] = [])).push({
        id: b.company, styleId: key,
        center: new window.TMap.LatLng(b.lat, b.lng), radius: radius
      });
    });
    S.geo.overlay.setStyles(styles);
    S.geo.overlay.setGeometries([].concat.apply([], Object.keys(geoms).map(function (k) {
      return geoms[k];
    })));
    $('#geoLegend').innerHTML = Object.keys(legend).map(function (c) {
      return '<span><i style="background:' + esc(c) + '"></i>' +
        esc(legend[c] || 'Region') + '</span>';
    }).join('');
  }
  function renderGeoMap(d) {
    ensureMapSDK(function () {
      try {
        if (!S.geo.map) initGeoMap();
        drawGeoBubbles(d);
      } catch (e) {
        console.error(e);
        $('#geoMapMsg').textContent = 'Map render failed: ' + e.message +
          '（下方公司列表与同比表仍可使用）';
        $('#geoMapMsg').hidden = false;
      }
    });
  }
  function bindGeo() {
    $('#geoMetric').addEventListener('change', function (e) {
      S.geo.metric = e.target.value;
      loadGeo();
    });
    var gf = $('#geoFy');
    if (gf) gf.addEventListener('change', function (e) {
      S.geo.fy = e.target.value;
      saveView();
      loadGeo();
    });
    $('#geoSearch').addEventListener('input', function (e) {
      S.geo.q = e.target.value;
      if (S.geo.data) renderGeoCompanies(S.geo.data);
      saveView();
    });
    $('#geoCompList').addEventListener('change', function (e) {
      var el = e.target;
      if (!el.dataset || !el.dataset.company) return;
      var name = el.dataset.company, i = S.geo.selected.indexOf(name);
      if (el.checked && i < 0) S.geo.selected.push(name);
      if (!el.checked && i >= 0) S.geo.selected.splice(i, 1);
      loadGeo();
    });
    /* Zebra 行点击 = 全页类别交叉筛选（再点取消），与其它视觉对象一致 */
    $('#geoTbl tbody').addEventListener('click', function (e) {
      var tr = e.target.closest('tr.z-row');
      if (!tr || !tr.dataset.cat) return;
      var list = (S.sel.category || []).slice();
      var i = list.indexOf(tr.dataset.cat);
      if (i >= 0) list.splice(i, 1); else list.push(tr.dataset.cat);
      setSel('category', list);
      renderFilters();
      loadAll();
      loadGeo();
    });
    window.addEventListener('resize', function () {
      if (S.page !== 'geo') return;
      if (S.geo.map) S.geo.map.resize();
      fitGeoTbl();
    });
  }

  /* ================================================ 页签 ↔ 页面切换
     三页：Overview（原看板）/ Detail（大表格）/ Framework（协议卡独立成页）。
     新页面：BoardPages.register(key, {label, enter, leave})。
     页签高度固定 50px、下沿齐顶栏，且只改 class → 切页不顶动顶栏控件。 */
  /* ---------------- 视图状态持久化（刷新后停在同一个层级） ----------------
     存的东西：页签、财年、币种、全局筛选、方法饼图下钻层、帕累托子类别层、
     类别明细已展开的类别、Detail 三级树展开态。
     不存高亮（S.hl 依赖「点击前那份数据」，刷新后已无从还原）与方法下钻缓存（重拉一次）。
     sessionStorage：同一标签页刷新/前进后退有效，新开标签页回到默认视图。 */
  var VIEW_KEY = 'board-view-v1';
  /* 刷新 / 关标签页前再存一次：饼图下钻、类目展开这些不经过 loadAll，
     靠 pagehide 兜底，才不至于「改了层级一刷新就丢」 */
  window.addEventListener('pagehide', function () { saveView(); });
  window.addEventListener('beforeunload', function () { saveView(); });
  function saveView() {
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify({
        fy: S.fy || '', fyList: S.fyList || [], from: S.from || '', to: S.to || '',
        cur: S.cur, page: S.page,
        sel: S.sel || {},
        methodDrill: S.methodDrill || '',
        subLevel: S.subLevel || '',
        catDept: Object.keys(S.catDept || {}),
        mMode: S.mMode, monthLevel: S.monthLevel,
        heatN: S.heatN, heatDim: S.heatDim, heatDrill: S.heatDrill || '',
        geoMetric: S.geo.metric,
        geoFy: S.geo.fy || '',
        geoSelected: S.geo.selected || [],
        geoQ: S.geo.q || '',
        expR: S.detail.expR || {},
        expY: S.detail.expY || {},
        expC: S.detail.expC || {},
        expD: S.detail.expD || {},
        expS: S.detail.expS || {},
        expG: S.detail.expG || {},
        dFrom: S.detail.from || '',
        dTo: S.detail.to || '',
        dFy: S.detail.fy || '',
        dSort: S.detail.sort, dDir: S.detail.dir,
        dQ: S.detail.q || {}, dF: S.detail.f || {},
        dMin: S.detail.min || {}, dMax: S.detail.max || {},
        dBool: S.detail.bool || {}, dSel: S.detail.sel || {},
        sQ: S.sup.q || {}, sF: S.sup.f || {},
        sMin: S.sup.min || {}, sMax: S.sup.max || {},
        sSort: S.sup.sort, sDir: S.sup.dir,
        sFrom: S.sup.from || '', sTo: S.sup.to || '', sFy: S.sup.fy || '',
        sBool: S.sup.bool || {}, sSel: S.sup.sel || {},
        cQ: S.cat.q || {}, cF: S.cat.f || {},
        cMin: S.cat.min || {}, cMax: S.cat.max || {},
        cSort: S.cat.sort, cDir: S.cat.dir,
        cFrom: S.cat.from || '', cTo: S.cat.to || '', cFy: S.cat.fy || '',
        cBool: S.cat.bool || {}, cSel: S.cat.sel || {}
      }));
    } catch (e) { /* 隐私模式 / 配额满：存不了也不影响使用 */ }
  }
  function readView() {
    try {
      var v = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch (e) { return null; }
  }
  function restoreView(v) {
    if (!v) return;
    if (v.sel && typeof v.sel === 'object') {
      Object.keys(v.sel).forEach(function (k) {
        var vals = v.sel[k];
        if (Object.prototype.toString.call(vals) === '[object Array]' && vals.length) S.sel[k] = vals;
      });
    }
    if (v.methodDrill) S.methodDrill = v.methodDrill;
    if (v.subLevel === 'sub') S.subLevel = 'sub';
    (v.catDept || []).forEach(function (k) { S.catDept[k] = 1; });
    if (v.mMode === 'pair') S.mMode = 'pair';
    if (v.monthLevel === 'city' || v.monthLevel === 'company') S.monthLevel = v.monthLevel;
    if ([5, 10, 15, 20].indexOf(+v.heatN) >= 0) S.heatN = +v.heatN;
    if (v.heatDim === 'cat' || v.heatDim === 'sub') S.heatDim = v.heatDim;
    S.heatDrill = typeof v.heatDrill === 'string' && v.heatDrill ? v.heatDrill : null;
    if (GEO_LABELS[v.geoMetric]) S.geo.metric = v.geoMetric;
    if (typeof v.geoFy === 'string') S.geo.fy = v.geoFy;
    if (Object.prototype.toString.call(v.geoSelected) === '[object Array]') {
      S.geo.selected = v.geoSelected.filter(function (x) { return typeof x === 'string'; });
    }
    if (typeof v.geoQ === 'string') S.geo.q = v.geoQ;
    if (v.cur === 'RM' || v.cur === 'RMB') S.cur = v.cur;
    if (typeof v.fy === 'string') S.fy = v.fy;
    if (Object.prototype.toString.call(v.fyList) === '[object Array]') S.fyList = v.fyList.slice();
    if (typeof v.from === 'string') S.from = v.from;
    if (typeof v.to === 'string') S.to = v.to;
    if (v.expR && typeof v.expR === 'object') S.detail.expR = v.expR;
    if (v.expY && typeof v.expY === 'object') S.detail.expY = v.expY;
    if (v.expC && typeof v.expC === 'object') S.detail.expC = v.expC;
    if (v.expD && typeof v.expD === 'object') S.detail.expD = v.expD;
    if (v.expS && typeof v.expS === 'object') S.detail.expS = v.expS;
    if (v.expG && typeof v.expG === 'object') S.detail.expG = v.expG;
    if (typeof v.dFrom === 'string') S.detail.from = v.dFrom;
    if (typeof v.dTo === 'string') S.detail.to = v.dTo;
    if (typeof v.dFy === 'string') S.detail.fy = v.dFy;
    /* Detail / By Supplier 的列筛选、排序、药丸在刷新后保留 */
    function obj(vv) {
      return vv && typeof vv === 'object' && Object.prototype.toString.call(vv) !== '[object Array]';
    }
    if (typeof v.dSort === 'string') S.detail.sort = v.dSort;
    if (v.dDir === 'asc' || v.dDir === 'desc') S.detail.dir = v.dDir;
    if (obj(v.dQ)) S.detail.q = v.dQ;
    if (obj(v.dF)) S.detail.f = v.dF;
    if (obj(v.dMin)) S.detail.min = v.dMin;
    if (obj(v.dMax)) S.detail.max = v.dMax;
    function restoreBool(target, saved) {
      if (!obj(saved)) return;
      BOOL_TOGGLES.forEach(function (f) {
        if (Object.prototype.toString.call(saved[f.k]) === '[object Array]')
          target[f.k] = saved[f.k];
      });
    }
    /* 旧的 dtBool 键映射到 Company，新键按页分开 */
    restoreBool(S.detail.bool, v.dBool || v.dtBool);
    restoreBool(S.sup.bool, v.sBool);
    restoreBool(S.cat.bool, v.cBool);
    if (obj(v.dSel)) S.detail.sel = v.dSel;
    if (obj(v.sSel)) S.sup.sel = v.sSel;
    if (obj(v.cSel)) S.cat.sel = v.cSel;
    if (obj(v.sQ)) S.sup.q = v.sQ;
    if (obj(v.sF)) S.sup.f = v.sF;
    if (obj(v.sMin)) S.sup.min = v.sMin;
    if (obj(v.sMax)) S.sup.max = v.sMax;
    if (typeof v.sSort === 'string') S.sup.sort = v.sSort;
    if (v.sDir === 'asc' || v.sDir === 'desc') S.sup.dir = v.sDir;
    if (typeof v.sFrom === 'string') S.sup.from = v.sFrom;
    if (typeof v.sTo === 'string') S.sup.to = v.sTo;
    if (typeof v.sFy === 'string') S.sup.fy = v.sFy;
    if (obj(v.cQ)) S.cat.q = v.cQ;
    if (obj(v.cF)) S.cat.f = v.cF;
    if (obj(v.cMin)) S.cat.min = v.cMin;
    if (obj(v.cMax)) S.cat.max = v.cMax;
    if (typeof v.cSort === 'string') S.cat.sort = v.cSort;
    if (v.cDir === 'asc' || v.cDir === 'desc') S.cat.dir = v.cDir;
    if (typeof v.cFrom === 'string') S.cat.from = v.cFrom;
    if (typeof v.cTo === 'string') S.cat.to = v.cTo;
    if (typeof v.cFy === 'string') S.cat.fy = v.cFy;
  }
  /* 顶栏 / 图内的分段控件要跟着还原后的状态点亮（否则按钮和实际视图对不上） */
  function syncControls() {
    if ($('#fySel')) $('#fySel').value = S.fy || '';
    ['overview', 'detail', 'sup', 'cat'].forEach(function (scope) { syncFyList(scope); });
    /* 已选财年时日期范围跟随财年显示（不额外下发查询，qs 仍走 fy） */
    if (!S.from && !S.to && S.fyList.length) {
      var rg0 = fyUnionRange(S.fyList);
      if (rg0) { S.from = rg0.from; S.to = rg0.to; }
    }
    ['detail', 'sup', 'cat'].forEach(function (scope) { syncPageDates(scope); });
    renderFyMulti();
    updateSideDropLabels();
    updateVisualTools();
    syncDateSlicer();
    syncHeatTitle();
    var cs = $('#curSeg');
    if (cs) $$('button[data-cur]', cs).forEach(function (b) {
      b.classList.toggle('on', b.dataset.cur === S.cur);
    });
    var ms = $('#mSw');
    if (ms) $$('button[data-m]', ms).forEach(function (b) {
      b.classList.toggle('on', b.dataset.m === S.mMode);
    });
  }

  var PAGES = {
    overview:  { label: 'Overview',  sub: 'Spend Overview',
                 enter: function () {
                   $('#pgOverview').hidden = false; showChrome(true);
                   if (S.overviewHiddenRender) {
                     S.overviewHiddenRender = false;
                     /* 双 rAF：等 hidden 取消后的布局真正生效再量宽重画 */
                     requestAnimationFrame(function () {
                       requestAnimationFrame(renderOverviewVisuals);
                     });
                   }
                 },
                 leave: function () { $('#pgOverview').hidden = true; } },
    detail:    { label: 'Company',   sub: 'Company Ledger', enter: enterDetail,   leave: leaveDetail },
    supplier:  { label: 'Suppliers', sub: 'By Supplier',    enter: enterSup,      leave: leaveSup }
  };
  /* 老离线快照的 HTML 里还没有 Category 页节点，缺节点时不注册这个页签 */
  if ($('#pgCategory')) PAGES.category = { label: 'Category', sub: 'By Category', enter: enterCat, leave: leaveCat };
  PAGES.framework = { label: 'Framework', sub: 'Agreements', enter: enterFramework, leave: leaveFramework };
  if (!NO_GEO) PAGES.geo = { label: 'Geo Spend', sub: 'Spend Map', enter: enterGeo, leave: leaveGeo };
  /* 侧边图标导航：每个页面一个图标 + 悬停/选中显示文字。
     图标用内联 SVG（零依赖、跟随 currentColor），label 仍取 PAGES[k].label，
     新增页面只需在 PAGES 注册，未登记图标则用通用方块兜底。 */
  var PAGE_ICONS = {
    overview: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/>',
    detail: '<path d="M4 5h16v14H4z"/><path d="M4 10h16M4 15h16M10 5v14"/>',
    supplier: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 6h5M16 11h5M16 16h5"/>',
    category: '<path d="M4 5h16M4 12h16M4 19h16"/><circle cx="8" cy="5" r="2"/><circle cx="14" cy="12" r="2"/><circle cx="10" cy="19" r="2"/>',
    framework: '<path d="M5 4h9l5 5v11H5z"/><path d="M14 4v5h5M8 14h8M8 17h6"/>',
    geo: '<circle cx="12" cy="10" r="3"/><path d="M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11z"/>'
  };
  function renderTabs() {
    var box = $('#pgTabList') || $('#pgTabs');
    if (!box) return;
    box.innerHTML = Object.keys(PAGES).map(function (k) {
      var p = PAGES[k], on = (k === S.page);
      var ico = PAGE_ICONS[k] || '<rect x="4" y="4" width="16" height="16" rx="2"/>';
      return '<button type="button" class="pg-tab' + (on ? ' on' : '') + '" data-page="' +
        esc(k) + '"' + (on ? ' aria-current="page"' : '') + ' title="' +
        esc(p.title || p.label) + '" aria-label="' + esc(p.label) + '">' +
        '<svg class="pg-tab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        ico + '</svg>' +
        '<span class="pg-tab-top">' + esc(p.label) + '</span></button>';
    }).join('');
    var np = $('#hdPage'); if (np) np.textContent = (PAGES[S.page] || {}).label || '';
    var sp = $('#sidePgName'); if (sp) sp.textContent = (PAGES[S.page] || {}).label || '';
  }

  /* 当前页签写进 URL hash（#detail / #framework）：刷新、收藏、离线单文件都停在原页面 */
  function pageFromHash() {
    var h = (location.hash || '').replace(/^#\/?/, '');
    return PAGES[h] ? h : null;
  }
  function rememberPage(key) {
    try {
      if (window.history && history.replaceState) history.replaceState(null, '', '#' + key);
      else location.hash = key;
    } catch (e) { location.hash = key; }
  }
  function goPage(key, fromHash) {
    if (!PAGES[key] || key === S.page) return false;
    var old = PAGES[S.page];
    if (old && old.leave) old.leave();
    S.page = key;
    renderTabs();
    var next = PAGES[key];
    if (next && next.enter) next.enter();
    if (!fromHash) rememberPage(key);
    saveView();
    return true;
  }

  /* 侧栏滚轮不穿透到主页面：内部滚动容器沿可滚方向正常滚，
     到边界或落在非滚动区时吞掉滚轮（兼容不支持 overscroll-behavior 的浏览器） */
  (function () {
    var nav = $('#pgTabs');
    if (!nav) return;
    function canScrollIn(el, dy) {
      for (var n = el; n && n !== nav; n = n.parentElement) {
        var oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) {
          var atTop = n.scrollTop <= 0, atBot = n.scrollTop + n.clientHeight >= n.scrollHeight - 1;
          if ((dy < 0 && !atTop) || (dy > 0 && !atBot)) return true;
        }
      }
      return false;
    }
    nav.addEventListener('wheel', function (e) {
      if (canScrollIn(e.target, e.deltaY)) return;
      e.preventDefault();
    }, { passive: false });
  })();

  /* 侧栏常驻：按当前页切换专属筛选面板，KPI 行只属于 Overview */
  function showChrome(show) {
    closeSideDrawer();
    var kpis = $('#kpis');
    if (kpis) kpis.hidden = !show;
    $$('#sideFbar .side-pane').forEach(function (p) {
      p.hidden = (p.dataset.pane !== S.page);
    });
    /* 除 Framework 外，其余页面统一复用 Overview 的侧边切片器（状态各自独立） */
    var shared = $('#sideShared');
    var showShared = (S.page !== 'framework' && S.page !== 'geo');
    if (shared) shared.hidden = !showShared;
    var sp = $('#sidePgName'); if (sp) sp.textContent = (PAGES[S.page] || {}).label || '';
    var dl = $('#sideDateLabel'); if (dl) dl.textContent = (S.page === 'framework') ? 'Start Date' : 'Date Range';
    var sm = $('#sideDateSlicer'); if (sm) sm.hidden = (S.page === 'geo');
    var bf = $('#fyDropBtn'); if (bf) bf.hidden = (S.page === 'framework');
    renderFyMulti();
    syncDateSlicer();
    renderFilters();
    updateSideDropLabels();
  }
  function enterFramework() {
    $('#pgFramework').hidden = false;
    showChrome(false);
  }
  function leaveFramework() {
    $('#pgFramework').hidden = true;
    showChrome(true);
  }
  function enterDetail() {
    $('#pgDetail').hidden = false;
    showChrome(false);
    renderChips();
    syncDates('detail');
    if (!S.detail.loaded || S.detail.stale) loadDetail('detail');
    else if (S.detail.data) renderDetail(S.detail.data);
  }
  function leaveDetail() {
    closeDtPop();
    $('#pgDetail').hidden = true;
    showChrome(true);
  }
  /* By Supplier 独立页：自己的底表数据 / 药丸 / 日期 / 列筛选，与其它页互不联动 */
  function enterSup() {
    $('#pgSupplier').hidden = false;
    showChrome(false);
    renderChips();
    syncDates('sup');
    if (!S.sup.loaded || S.sup.stale) loadDetail('sup');
    else if (S.sup.data) {
      renderSupHead();
      renderSupDetail(S.sup.data, 'sup');
    }
  }
  function leaveSup() {
    closeDtPop();
    $('#pgSupplier').hidden = true;
    showChrome(true);
  }
  /* By Category 独立页：自己的底表数据 / 药丸 / 日期 / 列筛选 */
  function enterCat() {
    $('#pgCategory').hidden = false;
    showChrome(false);
    renderChips();
    syncDates('cat');
    if (!S.cat.loaded || S.cat.stale) loadDetail('cat');
    else if (S.cat.data) renderCatDetail(S.cat.data, 'cat');
  }
  function leaveCat() {
    closeDtPop();
    $('#pgCategory').hidden = true;
    showChrome(true);
  }

  window.addEventListener('hashchange', function () {
    var p = pageFromHash();
    if (p && p !== S.page) goPage(p, true);
  });

  /* 给后续页面模块用：register 之后页签自动出现，go 可程序化切页 */
  window.BoardPages = {
    go: goPage,
    register: function (key, def) { PAGES[key] = def || {}; renderTabs(); },
    current: function () { return S.page; },
    setExportFmt: function (fmt) { S.exportFmtApi.set(fmt); },
    exportFmt: function () { return S.exportFmtApi.get(); }
  };

  /* ================================================ Detail 大表格
     后端 /api/board/detail 分页取数，合计按筛选全集算；每列：
       · 点标题排序（数值默认降序、文本默认升序，再点反向）
       · 点漏斗开浮层：文本列 = 搜索 + 取值勾选，数值列 = 最小/最大区间
       · Clear filters 一次清掉所有列条件 */
  /* 列宽按实测内容定（1600 视口 ≈1472px 表宽）：
       2026-12-16 起去掉采购 Category / Sub-Category 两列，业务类别移到业务子类别前；
       短列只要放下表头 + 漏斗 + 一个分组行，余量全给 Supplier / Note；
       金额两列要容得下表头「PRPO Amount (RMB)」，否则表头被省略号截掉。 */
  /* 2026-12-28 用户要求：Company 表格去掉 Method / Reason 两列，
     其余列按比例补足至 100%（12 列），分组行 colspan 同步改为动态计算。 */
  var DT_COLS = [
    { k: 'region',   t: 'Region',              w: '5.0%' },
    /* 城市：dash_po.City_cn，区域的下级、公司的上级（五级树第二层）；
       列宽要容得下 + 按钮与 3 字城市名，否则被省略号截成「…」 */
    { k: 'city',     t: 'City',                w: '6.5%' },
    { k: 'company',  t: 'Company',             w: '8.5%' },
    /* 业务类别必须在业务子类别前面；2026-12-22 起去掉 Internal Purchase（cat3） */
    { k: 'deptcat',  t: 'Category',   w: '9.0%' },
    { k: 'cat1',     t: 'Sub-Cat.', w: '9.5%' },
    { k: 'cat2',     t: 'Insurance Cat.',  w: '7.5%' },
    /* 市场活动类型：紧跟保险类别，取值 dim_fc_category."市场活动类型" */
    { k: 'mtype',    t: 'Marketing Type', w: '9.0%' },
    { k: 'supplier', t: 'Supplier',            w: '9.0%' },
    /* 说明：一行显示 + 省略号（全文在悬停浮窗里） */
    { k: 'note',     t: 'Note',                w: '13.0%', long: 1 },
    /* 申请日期（ISO 文本）：只给搜索，不给取值勾选 */
    { k: 'date',     t: 'Date',                w: '4.5%', qonly: 1 },
    { k: 'amount',   t: 'PRPO Amount',         w: '12.5%', num: 1 },
    { k: 'paid',     t: 'PO Paid',             w: '6.0%', num: 1 }
  ];
  var DT_TEXT = DT_COLS.filter(function (c) { return !c.num; });

  function dtCol(key) {
    for (var i = 0; i < DT_COLS.length; i++) if (DT_COLS[i].k === key) return DT_COLS[i];
    return null;
  }
  function dtMoney(v) {
    if (v == null || isNaN(v)) return '—';
    return sym() + nf(v, 2);
  }
  function dtActive(k) {
    var d = S.detail;
    return !!(d.q[k] || (d.f[k] && d.f[k].length) || d.min[k] !== undefined || d.max[k] !== undefined);
  }
  /** 表头筛选三角上的激活条件数（多选值 + 搜索 + 上下限各计 1） */
  function stFilterCount(k, st) {
    var n = (st.f[k] || []).length;
    if (st.q[k]) n += 1;
    if (st.min[k] !== undefined && st.min[k] !== '') n += 1;
    if (st.max[k] !== undefined && st.max[k] !== '') n += 1;
    return n;
  }
  function fnBadgeHtml(n) {
    return n > 0 ? '<em class="fn-badge">' + n + '</em>' : '';
  }
  var FC_HF_KEY = { contract: 'q', supplier: 'sup', type: 'type', status: 'status' };
  function fcFilterCount(k) {
    var v = String(S.fc[FC_HF_KEY[k] || k] || '').trim();
    if (!v) return 0;
    return (k === 'type' || k === 'status') ? v.split(',').filter(Boolean).length : 1;
  }
  function dtParams(extra, scope) {
    /* 三张表格页彻底独立：参数只取本页的切片器 / 药丸 / 财年 / 日期 / 列筛选
       （与 Overview 同一套筛选功能，但状态各自独立，不继承 S.sel）。 */
    scope = scope || 'detail';
    var d = pg(scope), p = new URLSearchParams();
    p.set('cur', S.cur);
    BOOL_TOGGLES.forEach(function (f) {
      p.set(f.k, triMode(d.bool[f.k]));
    });
    var psel = pageSel(scope);
    Object.keys(psel).forEach(function (k) {
      if ((psel[k] || []).length) psel[k].forEach(function (v) { p.append(k, v); });
    });
    if (extra) Object.keys(extra).forEach(function (k) {
      if (extra[k] !== '' && extra[k] != null) p.set(k, extra[k]);
    });
    p.set('sort', d.sort); p.set('dir', d.dir);
    if (d.from) p.set('dateFrom', d.from);
    if (d.to) p.set('dateTo', d.to);
    /* 有日期范围时以日期为准（后端与快照同口径）；没有日期时才下发本页财年（可多选） */
    if (!d.from && !d.to) activeFyList(scope).forEach(function (f) { p.append('fy', f); });
    Object.keys(d.q).forEach(function (k) {
      if (d.q[k]) {
        p.set('q_' + k, d.q[k]);
        if (d.qop && d.qop[k]) p.set('qop_' + k, d.qop[k]);
      }
    });
    Object.keys(d.f).forEach(function (k) {
      if (d.f[k] && d.f[k].length) p.set('f_' + k, JSON.stringify(d.f[k]));
    });
    Object.keys(d.min).forEach(function (k) { if (d.min[k] !== '' && d.min[k] != null) p.set('min_' + k, d.min[k]); });
    Object.keys(d.max).forEach(function (k) { if (d.max[k] !== '' && d.max[k] != null) p.set('max_' + k, d.max[k]); });
    return p;
  }
  function loadDetail(scope) {
    scope = scope || 'detail';
    var st = pg(scope);
    /* 请求在飞时又来一次（连续改日期/筛选）：只记一个待办，等当前回来再补一次，
       不能直接丢弃，否则最后一次改动不生效。 */
    if (st.pending) { st.queued = true; return; }
    st.pending = true;
    /* 本页筛选/日期/排序变了：本页派生表重新折叠，回到顶部（不动其它页） */
    if (scope === 'detail') {
      st.expR = {}; st.expY = {}; st.expC = {}; st.expD = {}; st.expS = {}; st.expG = {};
    } else {
      st.exp = {}; st.expC = {}; st.expS = {}; st.expI = {};
    }
    var seq = ++st.seq;
    /* 与首页一致：本页刷新慢请求时显示“Refreshing data…”，数据落地转绿“Data updated”。 */
    fyBannerSwitch('Refreshing data…');
    api('/api/board/detail', dtParams(null, scope)).then(function (d) {
      if (seq !== st.seq) return;
      st.loaded = true; st.stale = false; st.data = d;
      if (scope === 'detail') renderDetail(d);
      else if (scope === 'sup') renderSupDetail(d);
      else renderCatDetail(d);
      fyBannerDone('Data updated');
    }).catch(function (e) {
      if (seq === st.seq) fyBannerDismiss();
      toast('Failed to load detail: ' + e.message, 4000);
    }).then(function () {
      st.pending = false;
      if (st.queued) { st.queued = false; loadDetail(scope); }
    });
  }
  function renderDtHead() {
    var d = S.detail;
    $('#dtTbl thead').innerHTML = '<tr>' + DT_COLS.map(function (c) {
      var label = c.t + (c.num ? ' (' + S.cur + ')' : '');
      var arrow = d.sort === c.k ? (d.dir === 'asc' ? '↑' : '↓') : '';
      var arrowHtml = arrow ? '<i class="dt-arrow">' + arrow + '</i>' : '';
      var on = dtActive(c.k);
      var badge = on ? fnBadgeHtml(Math.max(1, stFilterCount(c.k, d))) : '';
      return '<th style="width:' + c.w + '"><div class="dt-th">' +
        '<span class="dt-sort" data-sort="' + c.k + '" title="Sort by ' + esc(c.t) + '">' +
        esc(label) + arrowHtml + '</span>' +
        '<button type="button" class="dt-funnel' + (on ? ' on' : '') +
        '" data-col="' + c.k + '" title="Filter ' + esc(c.t) + ' — search or select values">' +
        '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor"' +
        ' stroke-width="2.4" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 5h18l-7.2 8.4V20l-3.6-2v-4.6z"/></svg>' + badge + '</button>' +
        '</div></th>';
    }).join('') + '</tr>';
    dtSyncFrozen();
  }
  /* 金额两列冻结在右：实测最后一列（PO Paid）宽度，供倒数第二列 right 定位。
     四张表格页统一沿用 Company 的冻结账本样式。 */
  function dtSyncFrozen() {
    ['dtTbl', 'supTbl', 'catTbl', 'fcTbl'].forEach(function (id) {
      var t = document.getElementById(id);
      if (!t) return;
      var th = t.querySelector('thead th:last-child');
      if (th) t.style.setProperty('--paid-w', Math.round(th.getBoundingClientRect().width) + 'px');
    });
  }
  /* 五级树键：区域 → 城市 → 公司 → 类目 → 明细。公司→城市 1:1，
     所以公司键仍用 region+company；城市键单独用 region+city。 */
  function dtCyKey(region, city) { return (region || '') + '\u0001' + (city || ''); }
  function dtCoKey(region, company) { return (region || '') + '\u0001' + (company || ''); }
  function dtCaKey(region, company, category) {
    return dtCoKey(region, company) + '\u0001' + (category || '');
  }
  function dtScKey(region, company, category, sub) {
    return dtCaKey(region, company, category) + '\u0001' + (sub || '');
  }
  /* -------- 单元格悬停浮窗 --------
     只对被裁掉的内容浮窗：说明列永远单行，一定有浮窗；其余列按 scrollWidth 判断。
     定位贴单元格下沿、越界翻到上方并夹在视口内；滚动 / 移出表格 / 重渲染都收起。 */
  var dtTipEl = null, dtTipTd = null, dtTipTimer = null;
  function hideDtTip() {
    clearTimeout(dtTipTimer); dtTipTimer = null; dtTipTd = null;
    if (dtTipEl) { dtTipEl.hidden = true; dtTipEl.textContent = ''; }
  }
  function placeDtTip(td) {
    var txt = td.getAttribute('data-tip') || '';
    if (!dtTipEl || !txt ||
        (!td.classList.contains('dt-note') && td.scrollWidth <= td.clientWidth + 1)) {
      hideDtTip(); return;
    }
    dtTipEl.textContent = txt;
    dtTipEl.hidden = false;
    var r = td.getBoundingClientRect(), pad = 8;
    var w = dtTipEl.offsetWidth, h = dtTipEl.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var x = Math.min(Math.max(pad, r.left), vw - w - pad);
    var y = r.bottom + 6;
    if (y + h > vh - pad) y = r.top - h - 6;
    dtTipEl.style.left = Math.round(x) + 'px';
    dtTipEl.style.top = Math.round(Math.max(pad, y)) + 'px';
  }
  /* Detail 树行渲染（全量重绘与局部展开/收起共用）：view 缓存 max 与分组对象 */
  function dtNumCellHtml(view, v, key) {
    var max = view.max;
    var w = max[key] > 0 && v > 0 ? Math.min(100, Math.max(3, Math.round(v / max[key] * 100))) : 0;
    return '<td class="num"><i class="dt-bar' + (key === 'paid' ? ' paid' : '') +
      '" style="width:' + w + '%"></i><span>' + dtMoney(v) + '</span></td>';
  }
  function dtRegionRowHtml(view, g) {
    var rk = g.region, rg = view.reg[rk] || { n: 0, amount: 0, paid: 0 };
    var rOpen = !!S.detail.expR[rk];
    return '<tr class="dt-group" data-region="' + esc(rk) + '">' +
      '<td data-tip="' + esc(rk) + '"><button type="button" class="dt-toggle" data-toggle-region="' + esc(rk) +
      '" title="' + (rOpen ? 'Collapse' : 'Expand') + ' ' + esc(rk) + '">' +
      (rOpen ? '−' : '+') + '</button>' + esc(rk || '(blank)') + '</td>' +
      '<td colspan="' + (DT_COLS.length - 3) + '" class="dt-gmeta">region subtotal · ' +
      nf(rg.n, 0) + ' orders</td>' +
      dtNumCellHtml(view, rg.amount, 'amount') + dtNumCellHtml(view, rg.paid, 'paid') + '</tr>';
  }
  function dtCityRowHtml(view, g, ykName) {
    var rk = g.region, ykey = dtCyKey(rk, ykName), yg = view.cy[ykey] || { n: 0, amount: 0, paid: 0 };
    var yOpen = !!S.detail.expY[ykey];
    return '<tr class="dt-city" data-region="' + esc(rk) + '" data-city="' + esc(ykName) + '">' +
      '<td class="dt-tree">└</td><td data-tip="' + esc(ykName) + '"><button type="button" class="dt-toggle" data-toggle-city="' +
      esc(ykey) + '" title="' + (yOpen ? 'Collapse' : 'Expand') + ' ' + esc(ykName) + '">' +
      (yOpen ? '−' : '+') + '</button>' + esc(ykName || '(blank)') + '</td>' +
      '<td colspan="' + (DT_COLS.length - 4) + '" class="dt-gmeta">city subtotal · ' +
      nf(yg.n, 0) + ' orders</td>' +
      dtNumCellHtml(view, yg.amount, 'amount') + dtNumCellHtml(view, yg.paid, 'paid') + '</tr>';
  }
  function dtCompanyRowHtml(view, g, ykName, ckName) {
    var rk = g.region, key = dtCoKey(rk, ckName), cg = view.co[key] || { n: 0, amount: 0, paid: 0 };
    var cOpen = !!S.detail.expC[key];
    return '<tr class="dt-company" data-region="' + esc(rk) + '" data-city="' + esc(ykName) +
      '" data-company="' + esc(ckName) + '">' +
      '<td class="dt-tree"></td><td class="dt-tree">└</td>' +
      '<td data-tip="' + esc(ckName) + '"><button type="button" class="dt-toggle" data-toggle-company="' +
      esc(key) + '" title="' + (cOpen ? 'Collapse' : 'Expand') + ' ' + esc(ckName) + '">' +
      (cOpen ? '−' : '+') + '</button>' + esc(ckName || '(blank)') + '</td>' +
      '<td colspan="' + (DT_COLS.length - 5) + '" class="dt-gmeta">company subtotal · ' +
      nf(cg.n, 0) + ' orders</td>' +
      dtNumCellHtml(view, cg.amount, 'amount') + dtNumCellHtml(view, cg.paid, 'paid') + '</tr>';
  }
  function dtAggRows(rows) {
    var n = rows.length, amount = 0, paid = 0;
    for (var i = 0; i < n; i++) { amount += rows[i].amount || 0; paid += rows[i].paid || 0; }
    return { n: n, amount: amount, paid: paid };
  }
  function dtSumAgg(list) {
    var n = 0, amount = 0, paid = 0;
    for (var i = 0; i < list.length; i++) {
      n += list[i].n; amount += list[i].amount; paid += list[i].paid;
    }
    return { n: n, amount: amount, paid: paid };
  }
  /* 明细行：region/city/company/业务类别/业务子类别 五列留空（由上方分组行给出） */
  function dtChildRowHtml(view, r) {
    return '<tr class="dt-child">' + DT_COLS.map(function (c, i) {
      var v = r[c.k];
      if (c.num) return dtNumCellHtml(view, v, c.k);
      if (i < 5) return '<td class="dt-tree"></td>';
      var tip = v == null ? '' : String(v);
      /* 文本列把原值放进 data-tip，悬停时由浮窗给全文（说明保留换行、
         供应商给中英文全称，宽度不够时不再靠浏览器原生 title） */
      if (c.long) {
        return '<td class="dt-note" data-tip="' + esc(tip) + '">' + esc(v || '—') + '</td>';
      }
      var disp = c.k === 'supplier' ? supEn(v) : (v || '—');
      return '<td data-tip="' + esc(tip) + '">' + esc(disp) + '</td>';
    }).join('') + '</tr>';
  }
  /* 业务类别行：+ 号落在 Category 列（第 4 列），展开后出业务子类别行 */
  function dtDeptRowHtml(view, g, ykName, ckName, dn) {
    var rk = g.region, key = dtCaKey(rk, ckName, dn);
    var a = g.cys[ykName].cos[ckName].cats[dn].agg, open = !!S.detail.expD[key];
    return '<tr class="dt-deptcat" data-region="' + esc(rk) + '" data-city="' + esc(ykName) +
      '" data-company="' + esc(ckName) + '" data-deptcat="' + esc(dn) + '">' +
      '<td class="dt-tree"></td><td class="dt-tree"></td><td class="dt-tree">└</td>' +
      '<td data-tip="' + esc(dn) + '"><button type="button" class="dt-toggle" data-toggle-deptcat="' +
      esc(key) + '" title="' + (open ? 'Collapse' : 'Expand') + ' ' + esc(dn) + '">' +
      (open ? '−' : '+') + '</button>' + esc(dn || '(blank)') +
      '<i class="dt-gn">' + nf(a.n, 0) + ' orders</i></td>' +
      '<td colspan="' + (DT_COLS.length - 6) + '" class="dt-gmeta">category subtotal</td>' +
      dtNumCellHtml(view, a.amount, 'amount') + dtNumCellHtml(view, a.paid, 'paid') + '</tr>';
  }
  /* 业务子类别行：+ 号落在 Sub-Cat. 列（第 5 列），展开后铺单据明细 */
  function dtSubRowHtml(view, g, ykName, ckName, dn, sn) {
    var rk = g.region, key = dtScKey(rk, ckName, dn, sn);
    var a = g.cys[ykName].cos[ckName].cats[dn].subs[sn].agg, open = !!S.detail.expS[key];
    return '<tr class="dt-subcat" data-region="' + esc(rk) + '" data-city="' + esc(ykName) +
      '" data-company="' + esc(ckName) + '" data-deptcat="' + esc(dn) + '" data-subcat="' + esc(sn) + '">' +
      '<td class="dt-tree"></td><td class="dt-tree"></td><td class="dt-tree"></td><td class="dt-tree">└</td>' +
      '<td data-tip="' + esc(sn) + '"><button type="button" class="dt-toggle" data-toggle-subcat="' +
      esc(key) + '" title="' + (open ? 'Collapse' : 'Expand') + ' ' + esc(sn) + '">' +
      (open ? '−' : '+') + '</button>' + esc(sn || '(blank)') +
      '<i class="dt-gn">' + nf(a.n, 0) + ' orders</i></td>' +
      '<td colspan="' + (DT_COLS.length - 7) + '" class="dt-gmeta">sub-category subtotal</td>' +
      dtNumCellHtml(view, a.amount, 'amount') + dtNumCellHtml(view, a.paid, 'paid') + '</tr>';
  }
  function dtSubBlockHtml(view, g, ykName, ckName, dn, sn) {
    var out = [dtSubRowHtml(view, g, ykName, ckName, dn, sn)];
    if (S.detail.expS[dtScKey(g.region, ckName, dn, sn)]) {
      var rows = g.cys[ykName].cos[ckName].cats[dn].subs[sn].rows;
      for (var i = 0; i < rows.length; i++) out.push(dtChildRowHtml(view, rows[i]));
    }
    return out.join('');
  }
  function dtDeptBlockHtml(view, g, ykName, ckName, dn) {
    var out = [dtDeptRowHtml(view, g, ykName, ckName, dn)];
    if (S.detail.expD[dtCaKey(g.region, ckName, dn)]) {
      var dc = g.cys[ykName].cos[ckName].cats[dn];
      for (var i = 0; i < dc.order.length; i++) {
        out.push(dtSubBlockHtml(view, g, ykName, ckName, dn, dc.order[i]));
      }
    }
    return out.join('');
  }
  function dtCompanyBlockHtml(view, g, ykName, ckName) {
    var key = dtCoKey(g.region, ckName);
    var out = [dtCompanyRowHtml(view, g, ykName, ckName)];
    if (S.detail.expC[key]) {
      var ch = g.cys[ykName].cos[ckName];
      for (var i = 0; i < ch.order.length; i++) out.push(dtDeptBlockHtml(view, g, ykName, ckName, ch.order[i]));
    }
    return out.join('');
  }
  function dtCityBlockHtml(view, g, ykName) {
    var out = [dtCityRowHtml(view, g, ykName)];
    if (S.detail.expY[dtCyKey(g.region, ykName)]) {
      var chCity = g.cys[ykName];
      for (var i = 0; i < chCity.order.length; i++) {
        out.push(dtCompanyBlockHtml(view, g, ykName, chCity.order[i]));
      }
    }
    return out.join('');
  }
  function renderDetail(d) {
    hideDtTip();
    renderDtHead();
    S.detail.data = d;
    /* 本页日期切片器回填 + 用数据整体范围限制可选区间 */
    var dF = $('#dtFrom'), dT = $('#dtTo'),
      rg = S.range || (S.data && S.data.range) || {};
    if (dF && dT) {
      dF.value = S.detail.from || '';
      dT.value = S.detail.to || '';
      if (rg.from) { dF.min = rg.from; dT.min = rg.from; }
      if (rg.to) { dF.max = rg.to; dT.max = rg.to; }
    }
    syncFy('detail');
    $('#dtMeta').textContent = nf(d.total, 0) + ' rows · ' +
      ((S.detail.from || S.detail.to)
        ? ((S.detail.from || '…') + ' ~ ' + (S.detail.to || '…'))
        : d.fy) + ' · ' + d.cur;
    var max = { amount: 0, paid: 0 }, reg = {}, cy = {}, co = {}, tree = [];
    (d.rows || []).forEach(function (r) {
      ['amount', 'paid'].forEach(function (k) {
        if (r[k] > max[k]) max[k] = r[k];
      });
    });
    /* 分组小计：后端按筛选全集算；老快照没带就按全集兜底 */
    (d.regionTotals || []).forEach(function (r) { reg[r.region || ''] = r; });
    (d.cityTotals || []).forEach(function (r) { cy[dtCyKey(r.region, r.city)] = r; });
    (d.companyTotals || []).forEach(function (r) {
      co[dtCoKey(r.region, r.company)] = r;
    });
    if (!(d.regionTotals || []).length || !(d.cityTotals || []).length ||
        !(d.companyTotals || []).length) {
      (d.rows || []).forEach(function (r) {
        var rk = r.region || '', yk = dtCyKey(rk, r.city), ck = dtCoKey(rk, r.company);
        var g = reg[rk] || (reg[rk] = { region: rk, n: 0, amount: 0, paid: 0 });
        var y = cy[yk] || (cy[yk] = { region: rk, city: r.city || '', n: 0, amount: 0, paid: 0 });
        var h = co[ck] || (co[ck] = { region: rk, city: r.city || '',
                                     company: r.company || '', n: 0, amount: 0, paid: 0 });
        [g, y, h].forEach(function (o) {
          o.n++; o.amount += r.amount || 0; o.paid += r.paid || 0;
        });
      });
    }
    /* 建 区域 → 城市 → 公司 → 业务类别 → 业务子类别 → 明细 五层树；
       上级按采购额降序（小计来自筛选全集），明细行在组内保持后端排序。 */
    var rmap = {};
    (d.rows || []).forEach(function (r) {
      var rk = r.region || '', yk = r.city || '', ck = r.company || '',
        dk = r.deptcat || '', sk = r.cat1 || '';
      var g = rmap[rk];
      if (!g) { g = rmap[rk] = { region: rk, cys: {}, order: [] }; }
      var y = g.cys[yk];
      if (!y) { y = g.cys[yk] = { city: yk, cos: {}, order: [] }; g.order.push(yk); }
      var h = y.cos[ck];
      if (!h) { h = y.cos[ck] = { company: ck, cats: {}, order: [] }; y.order.push(ck); }
      var dc = h.cats[dk];
      if (!dc) { dc = h.cats[dk] = { deptcat: dk, subs: {}, order: [] }; h.order.push(dk); }
      var sc = dc.subs[sk];
      if (!sc) { sc = dc.subs[sk] = { cat1: sk, rows: [] }; dc.order.push(sk); }
      sc.rows.push(r);
    });
    Object.keys(rmap).forEach(function (rk) { tree.push(rmap[rk]); });
    tree.sort(function (a, b) {
      return (reg[b.region] ? reg[b.region].amount : 0) - (reg[a.region] ? reg[a.region].amount : 0);
    });
    tree.forEach(function (g) {
      g.order.sort(function (x, y) {
        var cx = cy[dtCyKey(g.region, x)], cyy = cy[dtCyKey(g.region, y)];
        return (cyy ? cyy.amount : 0) - (cx ? cx.amount : 0);
      });
      g.order.forEach(function (yn) {
        g.cys[yn].order.sort(function (x, y) {
          var cx = co[dtCoKey(g.region, x)], cy2 = co[dtCoKey(g.region, y)];
          return (cy2 ? cy2.amount : 0) - (cx ? cx.amount : 0);
        });
        g.cys[yn].order.forEach(function (cn) {
          var h = g.cys[yn].cos[cn];
          h.order.forEach(function (dn) {
            var dc = h.cats[dn];
            dc.order.forEach(function (sn) { dc.subs[sn].agg = dtAggRows(dc.subs[sn].rows); });
            dc.order.sort(function (x, y) { return dc.subs[y].agg.amount - dc.subs[x].agg.amount; });
            dc.agg = dtSumAgg(dc.order.map(function (sn) { return dc.subs[sn].agg; }));
          });
          h.order.sort(function (x, y) { return h.cats[y].agg.amount - h.cats[x].agg.amount; });
        });
      });
    });
    /* 五级可展开键的全集：表头「展开全部 / 收起全部」据此判断当前是否全开 */
    var keys = { R: [], Y: [], C: [], D: [] };
    tree.forEach(function (g) {
      keys.R.push(g.region);
      g.order.forEach(function (yn) {
        keys.Y.push(dtCyKey(g.region, yn));
        g.cys[yn].order.forEach(function (cn) {
          keys.C.push(dtCoKey(g.region, cn));
          g.cys[yn].cos[cn].order.forEach(function (dn) {
            keys.D.push(dtCaKey(g.region, cn, dn));
          });
        });
      });
    });
    S.detail.keys = keys;
    /* 局部展开/收起要用的索引：区域 / 城市 / 公司 / 业务类别 / 业务子类别 */
    var view = S.detail.view = {
      max: max, reg: reg, cy: cy, co: co, tree: tree,
      gByR: {}, yByKey: {}, cByKey: {}, dByKey: {}, sByKey: {}
    };
    tree.forEach(function (g) {
      view.gByR[g.region] = g;
      g.order.forEach(function (yn) {
        view.yByKey[dtCyKey(g.region, yn)] = { g: g, yn: yn };
        g.cys[yn].order.forEach(function (cn) {
          view.cByKey[dtCoKey(g.region, cn)] = { g: g, yn: yn, cn: cn };
          g.cys[yn].cos[cn].order.forEach(function (dn) {
            var dc = g.cys[yn].cos[cn].cats[dn];
            view.dByKey[dtCaKey(g.region, cn, dn)] = { g: g, yn: yn, cn: cn, dn: dn };
            dc.order.forEach(function (sn) {
              view.sByKey[dtScKey(g.region, cn, dn, sn)] =
                { g: g, yn: yn, cn: cn, dn: dn, sn: sn };
            });
          });
        });
      });
    });
    dtRenderBody();
  }

  /* 只按当前展开态重建表体：Expand/Collapse all 复用已建好的 view 索引，
     不必每次重扫 6,200 行重建五层树（多一列后全量重绘会逼近 1s） */
  function dtRenderBody() {
    var view = S.detail.view, d = S.detail.data;
    if (!view || !d) return;
    var body = [];
    view.tree.forEach(function (g) {
      body.push(dtRegionRowHtml(view, g));
      if (!S.detail.expR[g.region]) return;
      g.order.forEach(function (yn) { body.push(dtCityBlockHtml(view, g, yn)); });
    });
    $('#dtTbl tbody').innerHTML = body.join('') || '<tr><td colspan="' + DT_COLS.length +
      '" class="dt-empty">No rows match the current filters</td></tr>';
    $('#dtTbl tfoot').innerHTML = '<tr>' + DT_COLS.map(function (c, i) {
      if (c.num) return '<td class="num">' + dtMoney(d.sums[c.k]) + '</td>';
      return '<td>' + (i === 0 ? 'Total' : '') + '</td>';
    }).join('') + '</tr>';
  }
  /* Detail 树局部展开/收起：只插入/移除受影响的后代行，不再整表 innerHTML 重绘
     （公司展开上百行时，整表重绘每次都要重排全部行，点击加号会明显卡顿） */
  function dtSetToggle(btn, open, name) {
    btn.textContent = open ? '−' : '+';
    btn.title = (open ? 'Collapse' : 'Expand') + ' ' + (name || '');
  }
  /* 收起时只移除到本级或更高一级的分组行为止，不动兄弟分组 */
  function dtRemoveUntil(tr, stopClasses) {
    var cur = tr.nextElementSibling;
    while (cur) {
      var stop = false;
      for (var i = 0; i < stopClasses.length; i++) {
        if (cur.classList.contains(stopClasses[i])) { stop = true; break; }
      }
      if (stop) break;
      var nx = cur.nextElementSibling;
      cur.parentNode.removeChild(cur);
      cur = nx;
    }
  }
  function dtToggleRegionDom(btn, open) {
    var tr = btn.closest('tr'), view = S.detail.view;
    if (!tr || !view) return false;
    var rk = tr.getAttribute('data-region'), g = view.gByR[rk];
    if (!g) return false;
    dtSetToggle(btn, open, rk);
    if (open) {
      var nx = tr.nextElementSibling;
      if (nx && nx.classList.contains('dt-city') && nx.getAttribute('data-region') === rk) return true;
      var out = [];
      g.order.forEach(function (yn) { out.push(dtCityBlockHtml(view, g, yn)); });
      tr.insertAdjacentHTML('afterend', out.join(''));
    } else dtRemoveUntil(tr, ['dt-group']);
    return true;
  }
  function dtToggleCityDom(btn, open, ykey) {
    var tr = btn.closest('tr'), view = S.detail.view;
    if (!tr || !view) return false;
    var ref = view.yByKey[ykey], g = ref && ref.g, yn = ref && ref.yn;
    if (!g) return false;
    dtSetToggle(btn, open, yn);
    if (open) {
      var nx = tr.nextElementSibling;
      if (nx && nx.classList.contains('dt-company') && nx.getAttribute('data-region') === g.region &&
          nx.getAttribute('data-city') === yn) return true;
      var out = [];
      g.cys[yn].order.forEach(function (cn) { out.push(dtCompanyBlockHtml(view, g, yn, cn)); });
      tr.insertAdjacentHTML('afterend', out.join(''));
    } else dtRemoveUntil(tr, ['dt-city', 'dt-group']);
    return true;
  }
  function dtToggleCompanyDom(btn, open, key) {
    var tr = btn.closest('tr'), view = S.detail.view;
    if (!tr || !view) return false;
    var ref = view.cByKey[key], g = ref && ref.g, yn = ref && ref.yn, cn = ref && ref.cn;
    if (!g) return false;
    dtSetToggle(btn, open, cn);
    if (open) {
      var nx = tr.nextElementSibling;
      if (nx && nx.classList.contains('dt-deptcat') && nx.getAttribute('data-region') === g.region &&
          nx.getAttribute('data-city') === yn && nx.getAttribute('data-company') === cn) return true;
      var ch = g.cys[yn].cos[cn], out = [];
      for (var i = 0; i < ch.order.length; i++) out.push(dtDeptBlockHtml(view, g, yn, cn, ch.order[i]));
      tr.insertAdjacentHTML('afterend', out.join(''));
    } else dtRemoveUntil(tr, ['dt-company', 'dt-city', 'dt-group']);
    return true;
  }
  function dtToggleDeptDom(btn, open, key) {
    var tr = btn.closest('tr'), view = S.detail.view;
    if (!tr || !view) return false;
    var ref = view.dByKey[key], g = ref && ref.g, yn = ref && ref.yn, cn = ref && ref.cn, dn = ref && ref.dn;
    if (!g) return false;
    dtSetToggle(btn, open, dn);
    if (open) {
      var nx = tr.nextElementSibling;
      if (nx && nx.classList.contains('dt-subcat') && nx.getAttribute('data-region') === g.region &&
          nx.getAttribute('data-city') === yn && nx.getAttribute('data-company') === cn &&
          nx.getAttribute('data-deptcat') === dn) return true;
      var dc = g.cys[yn].cos[cn].cats[dn], out = [];
      for (var i = 0; i < dc.order.length; i++) out.push(dtSubBlockHtml(view, g, yn, cn, dn, dc.order[i]));
      tr.insertAdjacentHTML('afterend', out.join(''));
    } else dtRemoveUntil(tr, ['dt-deptcat', 'dt-company', 'dt-city', 'dt-group']);
    return true;
  }
  function dtToggleSubDom(btn, open, key) {
    var tr = btn.closest('tr'), view = S.detail.view;
    if (!tr || !view) return false;
    var ref = view.sByKey[key], g = ref && ref.g, yn = ref && ref.yn, cn = ref && ref.cn,
      dn = ref && ref.dn, sn = ref && ref.sn;
    if (!g) return false;
    dtSetToggle(btn, open, sn);
    if (open) {
      var nx = tr.nextElementSibling;
      if (nx && nx.classList.contains('dt-child')) return true;
      var rows = g.cys[yn].cos[cn].cats[dn].subs[sn].rows, out = [];
      for (var i = 0; i < rows.length; i++) out.push(dtChildRowHtml(view, rows[i]));
      tr.insertAdjacentHTML('afterend', out.join(''));
    } else dtRemoveUntil(tr, ['dt-subcat', 'dt-deptcat', 'dt-company', 'dt-city', 'dt-group']);
    return true;
  }

  /* ================================================ By Supplier（Detail 表格下方）
     按供应商合计 PRPO Amount 降序展示全部供应商（不分页，表内滚动）；每组默认收起，
     点击供应商行展开该供应商的单据（明细行按需插入 DOM，避免一次性渲染几千行）。
     最左列 Supplier，其后：业务类别 / 业务子类别 / 保险类别 / 市场活动类型 / Note / Date / Amount / PO Paid。
     2026-12-21 起去掉 Internal Purchase / Manufacturer Purchase 两列；
     2026-12-22 起保险类别不再 + 展开，改为普通列展示；三级折叠：供应商 → 业务类别 → 业务子类别。 */
  var SUP_COLS = [
    { k: 'supplier', t: 'Supplier',              w: '14%' },
    { k: 'deptcat',  t: 'Category',     w: '11.5%' },
    { k: 'cat1',     t: 'Sub-Cat.', w: '12.5%' },
    { k: 'cat2',     t: 'Insurance Cat.',    w: '8.5%' },
    { k: 'mtype',    t: 'Marketing Type', w: '9.5%' },
    { k: 'note',     t: 'Note',                  w: '16%', long: 1 },
    { k: 'date',     t: 'Date',                  w: '7%', qonly: 1 },
    { k: 'amount',   t: 'PRPO Amount', num: 1,   w: '10.5%' },
    { k: 'paid',     t: 'PO Paid',     num: 1,   w: '10.5%' }
  ];
  /* By Category 与 Suppliers 同构，只是 Supplier 列挪到 Insurance Category 前面，
     三级折叠为「业务类别 → 业务子类别 → 供应商」，保险类别（cat2）作为普通列显示 */
  var CAT_COLS = [
    { k: 'deptcat',  t: 'Category',     w: '11.5%' },
    { k: 'cat1',     t: 'Sub-Cat.', w: '12.5%' },
    { k: 'supplier', t: 'Supplier',              w: '14%' },
    { k: 'cat2',     t: 'Insurance Cat.',    w: '8.5%' },
    { k: 'mtype',    t: 'Marketing Type', w: '9.5%' },
    { k: 'note',     t: 'Note',                  w: '16%', long: 1 },
    { k: 'date',     t: 'Date',                  w: '7%', qonly: 1 },
    { k: 'amount',   t: 'PRPO Amount', num: 1,   w: '10.5%' },
    { k: 'paid',     t: 'PO Paid',     num: 1,   w: '10.5%' }
  ];
  /* 三级折叠的层级样式类：0=一级分组 1=类别 2=子类别/供应商 */
  var SM_LVL_CLS = ['sup-group', 'sup-cat', 'sup-sub'];
  var SM_CELL_CLS = ['sup-gcell', 'sup-cname', 'sup-sname'];
  var SM_NAME_CLS = ['sup-name', 'sup-cat-name', 'sup-sub-name'];
  /* 两张派生表共用的配置：scope='sup' | 'cat' */
  function smCfg(scope) {
    return scope === 'cat'
      ? { scope: 'cat', st: S.cat, cols: CAT_COLS, chain: ['deptcat', 'cat1', 'supplier'], sel: '#cat', card: '#byCatCard', xbar: '#byCatXbar' }
      : { scope: 'sup', st: S.sup, cols: SUP_COLS, chain: ['supplier', 'deptcat', 'cat1'], sel: '#sup', card: '#supCard', xbar: '#supXbar' };
  }
  function smEl(cfg, suffix) { return $(cfg.sel + suffix); }
  function smCol(key, scope) {
    var cols = smCfg(scope).cols;
    for (var i = 0; i < cols.length; i++) if (cols[i].k === key) return cols[i];
    return null;
  }
  function supCol(key) { return smCol(key, 'sup'); }
  function supActive(k, scope) {
    var s = smCfg(scope).st;
    return !!(s.q[k] || (s.f[k] && s.f[k].length) ||
      (s.min[k] !== undefined && s.min[k] !== '') ||
      (s.max[k] !== undefined && s.max[k] !== ''));
  }
  /* 前端本地筛选：与 Detail 表同语义（搜索 contains / 取值多选 / 数值区间）；
     skip 用于取值列表：排除本列自身的筛选，候选值随其它列筛选联动 */
  function supRowPass(r, skip, scope) {
    var cfg = smCfg(scope), s = cfg.st, i, c, k;
    for (i = 0; i < cfg.cols.length; i++) {
      c = cfg.cols[i]; k = c.k;
      if (k === skip) continue;
      var q = s.q[k];
      if (q) {
        var rv = String(r[k] == null ? '' : r[k]).toLowerCase();
        var ql = String(q).toLowerCase();
        var qop = (s.qop && s.qop[k]) || 'contains';
        var hit = qop === 'notcontains' ? rv.indexOf(ql) < 0
          : qop === 'begins' ? rv.indexOf(ql) === 0
          : qop === 'ends' ? rv.slice(-ql.length) === ql
          : qop === 'eq' ? rv === ql
          : qop === 'neq' ? rv !== ql
          : rv.indexOf(ql) >= 0;
        if (!hit) return false;
      }
      var fv = s.f[k];
      if (fv && fv.length) {
        if (fv.indexOf(String(r[k] == null ? '' : r[k])) < 0) return false;
      }
      if (c.num) {
        var x = Number(r[k] || 0);
        if (s.min[k] !== undefined && s.min[k] !== '' && x < Number(s.min[k])) return false;
        if (s.max[k] !== undefined && s.max[k] !== '' && x > Number(s.max[k])) return false;
      }
    }
    return true;
  }
  function renderSmHead(scope) {
    var cfg = smCfg(scope), thead = $(cfg.sel + 'Tbl thead');
    if (!thead) return;
    thead.innerHTML = '<tr>' + cfg.cols.map(function (c) {
      var label = c.t + (c.num ? ' (' + S.cur + ')' : '');
      var arrow = cfg.st.sort === c.k ? '<i class="dt-arrow">' + (cfg.st.dir === 'asc' ? '↑' : '↓') + '</i>' : '';
      var on = supActive(c.k, scope);
      var badge = on ? fnBadgeHtml(Math.max(1, stFilterCount(c.k, cfg.st))) : '';
      return '<th style="width:' + c.w + '"' + (c.num ? ' class="num"' : '') + '>' +
        '<div class="dt-th">' +
        '<span class="sup-sort dt-sort" data-sort="' + c.k + '" title="Sort by ' + esc(c.t) + '">' +
        esc(label) + arrow + '</span>' +
        '<button type="button" class="dt-funnel' + (on ? ' on' : '') +
        '" data-col="' + c.k + '" title="Filter ' + esc(c.t) + ' — search or select values">' +
        '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" ' +
        'stroke-width="2.4" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 5h18l-7.2 8.4V20l-3.6-2v-4.6z"/></svg>' + badge + '</button></div></th>';
    }).join('') + '</tr>';
    dtSyncFrozen();
  }
  function renderSupHead() { renderSmHead('sup'); }
  function renderCatHead() { renderSmHead('cat'); }
  /* 派生表分组：第一级始终按采购金额（PRPO Amount 合计）降序，组内单据按当前列头排序；
     Suppliers = 供应商→业务类别→业务子类别，Category = 业务类别→业务子类别→供应商。
     渲染与导出共用同一份分组结果，避免两处口径漂移。 */
  function smGroupLevel(rows, chain, level) {
    var m = {}, list = [], key = chain[level];
    rows.forEach(function (r) {
      var k = r[key] || '';
      var g = m[k];
      if (!g) {
        g = m[k] = { key: k, orders: 0, amount: 0, paid: 0, rows: [] };
        list.push(g);
      }
      g.orders++; g.amount += r.amount || 0; g.paid += r.paid || 0; g.rows.push(r);
    });
    list.sort(function (a, b) {
      return b.amount - a.amount || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
    if (level < chain.length - 1) {
      list.forEach(function (g) {
        var kids = smGroupLevel(g.rows, chain, level + 1);
        if (level === 0) g.cats = kids; else g.subList = kids;
      });
    }
    return list;
  }
  function smGrouped(rows, scope) {
    var cfg = smCfg(scope), st = cfg.st;
    var sc = smCol(st.sort, scope) || smCol('amount', scope);
    var dirn = st.dir === 'asc' ? 1 : -1;
    var sorted = rows.slice().sort(function (a, b) {
      var va = a[sc.k], vb = b[sc.k];
      if (sc.num) {
        return ((Number(va) || 0) - (Number(vb) || 0)) * dirn ||
          String(b.date || '').localeCompare(String(a.date || ''));
      }
      return String(va == null ? '' : va).localeCompare(String(vb == null ? '' : vb)) * dirn;
    });
    return smGroupLevel(sorted, cfg.chain, 0);
  }
  function supGrouped(rows) { return smGrouped(rows, 'sup'); }
  function catGrouped(rows) { return smGrouped(rows, 'cat'); }
  function supByCat(rows) {
    var list = smGroupLevel(rows, ['deptcat', 'cat1'], 0);
    list.forEach(function (c) { c.subList = c.cats || []; delete c.cats; });
    return list;
  }
  /* 通用展开键：把 keys[0..level] 用 \u0001 拼起来；exp/expC/expS/expI 分别管 0/1/2/3 级 */
  function smExpKey(keys, level) {
    var s = String(keys[0] == null ? '' : keys[0]);
    for (var i = 1; i <= level; i++) s += '\u0001' + String(keys[i] == null ? '' : keys[i]);
    return s;
  }
  function smExpMap(st, level) {
    return level === 0 ? st.exp : level === 1 ? st.expC : level === 2 ? st.expS : st.expI;
  }
  function smRowLevel(tr) {
    if (tr.classList.contains('sup-child')) return 99;
    for (var i = 0; i < SM_LVL_CLS.length; i++) if (tr.classList.contains(SM_LVL_CLS[i])) return i;
    return 0;
  }
  function smKeysPrefix(a, b, n) {
    for (var i = 0; i <= n; i++) if (String(a[i] || '') !== String(b[i] || '')) return false;
    return true;
  }
  /* 从顶层分组列表里按 keys[0..level] 找到对应分组（含其 rows / 子分组） */
  function smFindGroup(list, keys, level) {
    var g = null, i, lv, kids, found;
    for (i = 0; i < list.length; i++) if (list[i].key === keys[0]) { g = list[i]; break; }
    if (!g) return null;
    for (lv = 1; lv <= level; lv++) {
      kids = lv === 1 ? (g.cats || []) : (g.subList || []);
      found = null;
      for (i = 0; i < kids.length; i++) if (kids[i].key === keys[lv]) { found = kids[i]; break; }
      if (!found) return null;
      g = found;
    }
    return g;
  }
  function supScrubKeys(obj, prefix) {
    Object.keys(obj).forEach(function (k) { if (k.indexOf(prefix) === 0) delete obj[k]; });
  }
  /* 金额格式化缓存：By Supplier 一次要渲染几千行×2 个金额，toLocaleString 每次新建
     options 很慢；复用一个 Intl.NumberFormat 把 Expand all 从秒级降到百毫秒级 */
  var _supFmt = null;
  function supMoney(v) {
    if (v == null || isNaN(v)) return '—';
    if (!_supFmt) _supFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return sym() + _supFmt.format(Number(v));
  }
  /* 转义结果缓存：几万格子里大量重复值（否 / — / 业务类别 / 供应商名），避免重复正则替换 */
  var _supEsc = Object.create(null);
  function supEsc(v) {
    var k = v == null ? '' : String(v);
    var c = _supEsc[k];
    if (c === undefined) c = _supEsc[k] = esc(k);
    return c;
  }
  /* 三级分组行的属性：保留 sup 页原有 data-sup/cat/sub 供测试与事件使用，
     同时给两张表统一的 data-g0/g1/g2（按当前页的折叠层级解释） */
  function smGroupAttrs(scope, keys) {
    var a = '', i;
    for (i = 0; i < keys.length; i++) a += ' data-g' + i + '="' + esc(keys[i] || '') + '"';
    if (scope === 'sup') {
      a += ' data-sup="' + esc(keys[0] || '') + '"';
      if (keys.length > 1) a += ' data-cat="' + esc(keys[1] || '') + '"';
      if (keys.length > 2) a += ' data-sub="' + esc(keys[2] || '') + '"';
      if (keys.length > 3) a += ' data-ins="' + esc(keys[3] || '') + '"';
    }
    return a;
  }
  function smRowKeys(tr) {
    var out = [], i;
    for (i = 0; i < 4; i++) {
      var v = tr.getAttribute('data-g' + i);
      if (v == null && i === 0) v = tr.getAttribute('data-sup');
      if (v == null && i === 1) v = tr.getAttribute('data-cat');
      if (v == null && i === 2) v = tr.getAttribute('data-sub');
      if (v == null && i === 3) v = tr.getAttribute('data-ins');
      out.push(v || '');
    }
    return out;
  }
  /* 明细行：三级分组列留空占位（信息由上方分组行给出），其余列照常显示 */
  function smChildHtml(r, gkey, scope, keys) {
    var cfg = smCfg(scope);
    return '<tr class="sup-child"' + smGroupAttrs(scope, keys || [gkey, '', '']) + '>' +
      cfg.cols.map(function (c) {
        var v = r[c.k];
        if (c.num) return '<td class="num">' + supMoney(v) + '</td>';
        if (cfg.chain.indexOf(c.k) >= 0) return '<td class="sup-ghost"></td>';
        if (c.k === 'note') {
          var t = String(v == null ? '' : v);
          return '<td class="dt-note" data-tip="' + supEsc(t) + '">' + supEsc(t || '—') + '</td>';
        }
        var txt = v == null || v === '' ? '—' : String(v);
        return '<td' + (txt === '—' ? '' : ' data-tip="' + supEsc(txt) + '"') + '>' + supEsc(txt) + '</td>';
      }).join('') + '</tr>';
  }
  /* 分组行：+ 号放在该分组对应的列上（Suppliers: 供应商/类别/子类别 在 1/2/3 列；
     Category: 业务类别/子类别/供应商 在 1/2/7 列），金额两列始终显示小计 */
  function smGroupRowHtml(g, scope, level, keys) {
    var cfg = smCfg(scope), idx = 0, colCls = SM_CELL_CLS[level], nameCls = SM_NAME_CLS[level];
    cfg.cols.forEach(function (c, i) { if (c.k === cfg.chain[level]) idx = i; });
    var span = level === 0 ? 2 : 1, cells = [], j;
    for (j = 0; j < idx; j++) {
      if (j === 0 && level > 0) cells.push('<td class="sup-tline' + (level >= 2 ? ' sup-tline2' : '') + '">└</td>');
      else if (j === 1 && level >= 2) cells.push('<td class="sup-cghost"></td>');
      else cells.push('<td class="sup-ghost"></td>');
    }
    var nm = cfg.chain[level] === 'supplier'
      ? (g.key ? supEn(g.key) : 'Unassigned')
      : (g.key || '—');
    cells.push('<td class="' + colCls + '"' + (span > 1 ? ' colspan="' + span + '"' : '') +
      '><button type="button" class="sup-toggle" title="Expand / collapse">' + (g.open ? '−' : '+') +
      '</button><span class="' + nameCls + '" title="' + supEsc(g.key) + '">' + supEsc(nm) +
      '</span><span class="sup-gn">' + nf(g.orders, 0) + ' orders</span></td>');
    var rest = (cfg.cols.length - 2) - (idx + span);
    if (rest > 0) cells.push('<td colspan="' + rest + '" class="' +
      (level === 0 ? 'sup-gspan' : 'sup-ghost') + '"></td>');
    cells.push('<td class="num">' + supMoney(g.amount) + '</td>');
    cells.push('<td class="num">' + supMoney(g.paid) + '</td>');
    return '<tr class="' + SM_LVL_CLS[level] + '"' + smGroupAttrs(scope, keys) + '>' +
      cells.join('') + '</tr>';
  }
  function smGroupInfo(g, open) {
    return { key: g.key, orders: g.orders, amount: g.amount, paid: g.paid, open: !!open };
  }
  /* 一个分组下的各级后代（按展开态递归渲染）：level 是当前分组层级，渲染其 level+1 级子分组 */
  function smExpandBlockHtml(g, scope, keys, level) {
    var cfg = smCfg(scope), st = cfg.st, out = [];
    var nextLevel = level + 1;
    var kids = level === 0 ? (g.cats || []) : (g.subList || []);
    kids.forEach(function (c) {
      var ck = keys.concat([c.key]);
      var open = !!smExpMap(st, nextLevel)[smExpKey(ck, nextLevel)];
      out.push(smGroupRowHtml(smGroupInfo(c, open), scope, nextLevel, ck));
      if (!open) return;
      if (nextLevel < cfg.chain.length - 1) out.push(smExpandBlockHtml(c, scope, ck, nextLevel));
      else c.rows.forEach(function (r) { out.push(smChildHtml(r, keys[0], scope, ck)); });
    });
    return out.join('');
  }
  /* 分组太多（约 1000 家/类）：首屏只渲染前一批，滚到底部或点提示再追加下一批。
     万级单元格不在 DOM 里，点击展开、打开列筛选和重画都快得多；导出仍按全部数据。 */
  var SUP_FIRST = 80, SUP_STEP = 80;
  function smMoreRefresh(scope) {
    var cfg = smCfg(scope), box = $(cfg.sel + 'More');
    if (!box) return;
    var total = (cfg.st._list || []).length;
    var shown = Math.min(total, cfg.st._limit || 0);
    if (shown < total) {
      box.hidden = false;
      box.textContent = 'Showing ' + nf(shown, 0) + ' of ' + nf(total, 0) +
        (scope === 'cat' ? ' categories' : ' suppliers') + ' · scroll down or click to load more';
    } else {
      box.hidden = true;
      box.textContent = '';
    }
  }
  function smGroupBlockHtml(list, from, to, scope) {
    var cfg = smCfg(scope), body = [];
    for (var i = from; i < to; i++) {
      var g = list[i], open = !!cfg.st.exp[g.key];
      body.push(smGroupRowHtml(smGroupInfo(g, open), scope, 0, [g.key]));
      if (open) body.push(smExpandBlockHtml(g, scope, [g.key], 0));
    }
    return body.join('');
  }
  function smAppendMore(scope) {
    var cfg = smCfg(scope), list = cfg.st._list || [], lim = cfg.st._limit || 0;
    if (lim >= list.length) { smMoreRefresh(scope); return; }
    var end = Math.min(list.length, lim + SUP_STEP);
    var tbody = $(cfg.sel + 'Tbl tbody');
    if (!tbody) return;
    tbody.insertAdjacentHTML('beforeend', smGroupBlockHtml(list, lim, end, scope));
    cfg.st._limit = end;
    smMoreRefresh(scope);
  }
  /* 回滚减量：裁掉视口下方多出的缓冲批，降低 DOM / 缓存压力（迟滞防抖避免反复重画） */
  function smTrimMore(scope) {
    var cfg = smCfg(scope), list = cfg.st._list || [], lim = cfg.st._limit || 0;
    if (lim <= SUP_FIRST || !list.length) return;
    var wrap = $(cfg.card + ' .sup-wrap'), tbody = $(cfg.sel + 'Tbl tbody');
    if (!wrap || !tbody) return;
    var rows = tbody.rows, baseTop = tbody.getBoundingClientRect().top;
    var cutoff = wrap.scrollTop + wrap.clientHeight * 2;
    var keep = 0, seen = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r.classList.contains('sup-group')) continue;
      seen++;
      if (r.getBoundingClientRect().top - baseTop <= cutoff) keep = seen;
      else break;
    }
    if (keep < SUP_FIRST) keep = SUP_FIRST;
    if (keep >= lim - Math.floor(SUP_STEP / 2)) return;
    /* 按最终保留组数重新定位裁切行，连同该组已展开的子行一起删除 */
    seen = 0; var cut = rows.length;
    for (var j = 0; j < rows.length; j++) {
      if (rows[j].classList.contains('sup-group')) {
        seen++;
        if (seen === keep + 1) { cut = j; break; }
      }
    }
    for (var k = rows.length - 1; k >= cut; k--) rows[k].remove();
    cfg.st._limit = Math.min(lim, keep);
    smMoreRefresh(scope);
  }
  function smRenderBody(keepScroll, scope) {
    var cfg = smCfg(scope);
    cfg.st._lazy = {};   // 整表重画：作废所有尚未追加的懒加载明细
    var tbody = $(cfg.sel + 'Tbl tbody'), wrap = $(cfg.card + ' .sup-wrap');
    if (!tbody) return;
    var list = cfg.st._list || [];
    if (!cfg.st._limit || cfg.st._limit < SUP_FIRST) cfg.st._limit = SUP_FIRST;
    var end = Math.min(list.length, cfg.st._limit);
    var prev = keepScroll && wrap ? wrap.scrollTop : 0;
    tbody.innerHTML = smGroupBlockHtml(list, 0, end, scope);
    cfg.st._limit = end;
    smMoreRefresh(scope);
    if (wrap) wrap.scrollTop = prev;
  }
  /* Expand all：一次性展开全部层级 + 全部明细，保持滚动位置 */
  function smExpandAll(scope) {
    var cfg = smCfg(scope), st = cfg.st, list = st._list || [];
    if (!list.length) return;
    st.exp = {}; st.expC = {}; st.expS = {}; st.expI = {};
    function walk(g, keys, level) {
      smExpMap(st, level)[smExpKey(keys, level)] = true;
      if (level >= cfg.chain.length - 1) return;
      var kids = level === 0 ? (g.cats || []) : (g.subList || []);
      kids.forEach(function (c) { walk(c, keys.concat([c.key]), level + 1); });
    }
    list.forEach(function (g) { walk(g, [g.key], 0); });
    st._limit = list.length;
    smRenderBody(true, scope);
  }
  /* 任意一级分组展开：只插入该分组的一级子行；末级（保险类别）则插入单据明细。
     收起：按 data-g0..g3 前缀删掉所有后代行，并清掉更深层的展开态。 */
  function smToggleGroup(tr, open, scope) {
    var cfg = smCfg(scope), st = cfg.st, keys = smRowKeys(tr);
    var level = smRowLevel(tr), map = smExpMap(st, level), ek = smExpKey(keys, level);
    var ownKeys = keys.slice(0, level + 1);   // 本行自己的键（去掉 smRowKeys 的补位空串）
    var btn = tr.querySelector('.sup-toggle');
    if (btn) btn.textContent = open ? '−' : '+';
    if (open) {
      map[ek] = true;
      var nx = tr.nextElementSibling;
      var childCls = SM_LVL_CLS[level + 1] || 'sup-child';
      var has = nx && nx.classList.contains(childCls) && smKeysPrefix(smRowKeys(nx), keys, level);
      if (!has) {
        var g = smFindGroup(st._list, keys, level);
        if (!g) return;
        if (level < cfg.chain.length - 1) {
          tr.insertAdjacentHTML('afterend', smExpandBlockHtml(g, scope, ownKeys, level));
        } else {
          smInsertChildren(tr, g.rows, keys[0], ek, scope, ownKeys);
        }
      }
    } else {
      delete map[ek];
      /* 末级收起：懒加载条目键就是 ek 本身；上级收起：清掉以 ek 为前缀的所有深层键 */
      if (st._lazy) delete st._lazy[ek];
      smLazyDrop(ek + '\u0001', scope);
      for (var d = level + 1; d < cfg.chain.length; d++) supScrubKeys(smExpMap(st, d), ek + '\u0001');
      var cur = tr.nextElementSibling;
      while (cur && smRowLevel(cur) > level && smKeysPrefix(smRowKeys(cur), keys, level)) {
        var nx2 = cur.nextElementSibling; cur.parentNode.removeChild(cur); cur = nx2;
      }
    }
  }
  /* 三级分组下明细可能上百行：先渲染首批，其余滚到接近底部再按批追加 */
  var SUP_CHILD_BATCH = 40;
  function smLazyDrop(prefix, scope) {
    var st = smCfg(scope).st;
    if (!st._lazy) return;
    Object.keys(st._lazy).forEach(function (k) { if (k.indexOf(prefix) === 0) delete st._lazy[k]; });
  }
  function smInsertChildren(tr, rows, gkey, sk, scope, keys) {
    if (!rows.length) return;
    var st = smCfg(scope).st;
    if (!st._lazy) st._lazy = {};
    delete st._lazy[sk];
    var part = rows.slice(0, SUP_CHILD_BATCH);
    tr.insertAdjacentHTML('afterend', part.map(function (r) {
      return smChildHtml(r, gkey, scope, keys);
    }).join(''));
    var last = tr;
    for (var k = 0; k < part.length; k++) last = last.nextElementSibling;
    if (rows.length > part.length) {
      st._lazy[sk] = { anchor: last, rows: rows, i: part.length, gkey: gkey, keys: keys, scope: scope };
    }
  }
  function smLoadMore(scope) {
    var cfg = smCfg(scope), wrap = $(cfg.card + ' .sup-wrap');
    if (!wrap || !cfg.st._lazy) return;
    if (wrap.scrollTop + wrap.clientHeight < wrap.scrollHeight - 200) return;
    var lastMap = smExpMap(cfg.st, cfg.chain.length - 1);
    Object.keys(cfg.st._lazy).forEach(function (sk) {
      var it = cfg.st._lazy[sk];
      if (!it) return;
      if (!lastMap[sk] || !it.anchor.isConnected) { delete cfg.st._lazy[sk]; return; }
      var part = it.rows.slice(it.i, it.i + SUP_CHILD_BATCH);
      if (!part.length) { delete cfg.st._lazy[sk]; return; }
      it.anchor.insertAdjacentHTML('afterend', part.map(function (r) {
        return smChildHtml(r, it.gkey, it.scope, it.keys);
      }).join(''));
      for (var n = 0; n < part.length; n++) it.anchor = it.anchor.nextElementSibling;
      it.i += part.length;
      if (it.i >= it.rows.length) delete cfg.st._lazy[sk];
    });
  }
  function renderSmDetail(d, scope) {
    var cfg = smCfg(scope), tbl = $(cfg.sel + 'Tbl'), meta = $(cfg.sel + 'Meta');
    if (!tbl) return;
    cfg.st.data = d;
    cfg.st._lazy = {};
    cfg.st._limit = SUP_FIRST;   // 新筛选/排序/重进页面：回到首批，DOM 轻量
    renderSmHead(scope);
    /* 本页日期框只回填本页状态，且用全库范围限制可选区间 */
    var f = $(cfg.sel + 'From'), t = $(cfg.sel + 'To'),
      rg = S.range || (S.data && S.data.range) || {};
    if (f && t) {
      f.value = cfg.st.from || '';
      t.value = cfg.st.to || '';
      if (rg.from) { f.min = rg.from; t.min = rg.from; }
      if (rg.to) { f.max = rg.to; t.max = rg.to; }
    }
    syncFy(scope);
    var tbody = $(cfg.sel + 'Tbl tbody');
    var rows = ((d && d.rows) || []).filter(function (r) { return supRowPass(r, null, scope); });
    var list = smGrouped(rows, scope);
    cfg.st._list = list;
    var map = {};
    list.forEach(function (g) { map[g.key] = g; });
    cfg.st._map = map;
    var rangeTxt = (cfg.st.from || cfg.st.to)
      ? ((cfg.st.from || '…') + ' ~ ' + (cfg.st.to || '…')) : (d.fy || '');
    if (meta) meta.textContent = nf(list.length, 0) + (scope === 'cat' ? ' categories · ' : ' suppliers · ') +
      nf(rows.length, 0) + ' orders · ' + rangeTxt + ' · ' + d.cur;
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="' + cfg.cols.length +
        '" class="dt-empty">No rows match the current filters</td></tr>';
      return;
    }
    smRenderBody(false, scope);
  }
  function renderSupDetail(d) { renderSmDetail(d, 'sup'); }
  function renderCatDetail(d) { renderSmDetail(d, 'cat'); }
  /* 派生表列头取值候选：本地按其它列筛选后的行聚合（排除本列自身筛选） */
  function fetchSmValues(key, search, scope) {
    var cfg = smCfg(scope), box = $(cfg.sel + 'Pop .dt-list');
    if (!box || cfg.st.pop !== key) return;
    var rows = (cfg.st.data && cfg.st.data.rows) || [];
    var q = String(search || '').toLowerCase(), counts = {};
    rows.forEach(function (r) {
      if (!supRowPass(r, key, scope)) return;
      var v = r[key] == null ? '' : String(r[key]);
      if (q && v.toLowerCase().indexOf(q) < 0) return;
      counts[v] = (counts[v] || 0) + 1;
    });
    var list = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || (a < b ? -1 : a > b ? 1 : 0);
    }).map(function (v) { return { v: v, n: counts[v] }; });
    xlRenderList($(cfg.sel + 'Pop'), list, cfg.st);
  }

  /* -------- Export View：导出当前筛选/排序下的视图（CSV，含 BOM） -------- */
  function detailFilterTag(d, scope) {
    scope = scope || 'detail';
    var st = pg(scope);
    if (st.from || st.to) {
      return (st.from || 'start') + '_to_' + (st.to || 'end');
    }
    return (d && d.fy) || 'all';
  }
  /** 仅导出当前表格可见行（含表头、分组行按显示文本留空补齐），所见即所得 */
  function exportVisibleTable(sel, fname) {
    return exportWithFeedback(function () {
      var tbl = $(sel); if (!tbl) throw new Error('table not found');
      var vis = function (el) {
        var s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
      };
      var txt = function (el) {
        return (el.innerText || '').replace(/[▲▼⇅↓↑]/g, '').trim().replace(/\s+/g, ' ');
      };
      var head = [].filter.call(tbl.querySelectorAll('thead th'), vis).map(txt);
      if (!head.length) {
        var first = tbl.querySelector('tr');
        if (first) head = [].filter.call(first.children, vis).map(txt);
      }
      var ci = head.indexOf('Company');
      var rows = [].filter.call(tbl.querySelectorAll('tbody tr'), vis).map(function (tr) {
        var arr = [].filter.call(tr.children, function (el) {
          return (el.tagName === 'TD' || el.tagName === 'TH') && vis(el);
        }).map(function (c) {
          /* 分组行首列取供应商全名（title），去掉 +/- 与订单数装饰 */
          var nm = c.querySelector('.sup-name[title]');
          return nm ? (nm.getAttribute('title') || txt(c)) : txt(c);
        });
        while (arr.length < head.length) arr.push('');
        /* 公司分组行导出纯英文简称（去掉 +/− 与订单数装饰），便于拆双列 */
        if (ci >= 0 && tr.classList.contains('dt-company')) {
          arr[ci] = tr.getAttribute('data-company') || arr[ci];
        }
        return arr;
      });
      if (!head.length || !rows.length) throw new Error('No visible rows to export');
      /* 导出口径：Company 拆成「公司中文名」+「英文简称」两列（页面显示仍为英文简称） */
      if (ci >= 0) {
        var cmap = S.companyMap || {};
        head = head.slice(0, ci).concat(['Company', 'Company Abbr.'], head.slice(ci + 1));
        rows = rows.map(function (arr) {
          var abbr = arr[ci] || '';
          return arr.slice(0, ci).concat([cmap[abbr] || abbr, abbr], arr.slice(ci + 1));
        });
      }
      if (S.exportFmt === 'csv') { saveCsvFile(toCsvText(head, rows), fname); return fname; }
      var xname = fname.replace(/\.csv$/i, '.xlsx');
      saveXlsxFile(head, rows, xname);
      return xname;
    }, 'current view');
  }
  function exportDetailView() {
    exportVisibleTable('#dtTbl', 'Company_visible_' + (S.cur || 'RMB') + '.csv');
  }
  function exportSupView() {
    exportVisibleTable('#supTbl', 'By_Supplier_visible_' + (S.cur || 'RMB') + '.csv');
  }
  function exportCatView() {
    exportVisibleTable('#catTbl', 'By_Category_visible_' + (S.cur || 'RMB') + '.csv');
  }

  /* -------- 表头浮层（Company / By Supplier / By Category 各用各的浮层） -------- */
  var popScope = 'detail';     // 'detail' | 'sup' | 'cat'：当前浮层改的是哪张表的筛选状态
  function popEl(scope) { return scope === 'cat' ? $('#catPop') : (scope === 'sup' ? $('#supPop') : $('#dtPop')); }
  function closeDtPop() {
    ['#dtPop', '#supPop', '#catPop'].forEach(function (sel) {
      var p = $(sel);
      if (!p) return;
      p.hidden = true; p.innerHTML = '';
    });
    S.detail.pop = null; S.detail.tmp = null;
    S.sup.pop = null; S.sup.tmp = null;
    S.cat.pop = null; S.cat.tmp = null;
  }
  /* Excel 式列筛选浮层：升序/降序、清除筛选器、文本筛选、搜索候选、
     (选择所有搜索结果)、将当前所选内容添加到筛选器、确定/取消 */
  var XL_QOPS = {
    contains: '包含', notcontains: '不包含', begins: '开头是',
    ends: '结尾是', eq: '等于', neq: '不等于'
  };
  function xlMatchVal(v, op, q) {
    var s = String(v == null ? '' : v).toLowerCase(), t = String(q == null ? '' : q).toLowerCase();
    if (op === 'eq') return s === t;
    if (op === 'neq') return s !== t;
    if (op === 'begins') return s.indexOf(t) === 0;
    if (op === 'ends') return s.slice(-t.length) === t;
    if (op === 'notcontains') return s.indexOf(t) < 0;
    return s.indexOf(t) >= 0;
  }
  function xlMenuTop(title, isNum, tfOn) {
    return '<div class="xl-menu-top">' +
      '<button type="button" class="xl-item" data-act="sortasc"><i>↑</i>升序(S)</button>' +
      '<button type="button" class="xl-item" data-act="sortdesc"><i>↓</i>降序(O)</button>' +
      '</div><div class="xl-sep"></div>' +
      '<button type="button" class="xl-item" data-act="clear">从"' + esc(title) + '"中清除筛选器(C)</button>' +
      '<div class="xl-sep"></div>' +
      (isNum ? '' : '<button type="button" class="xl-item xl-sub" data-act="tfmenu">' +
        (tfOn ? '<span class="xl-tf-chk">✓</span>' : '') + '文本筛选(E)<i>▸</i></button><div class="xl-sep"></div>');
  }
  function xlActs() {
    return '<div class="xl-acts">' +
      '<button type="button" class="btn primary" data-act="ok">确定</button>' +
      '<button type="button" class="btn ghost" data-act="cancel">取消</button></div>';
  }
  var XL_TF_ITEMS = [
    ['eq', '等于(E)...'], ['neq', '不等于(N)...'], ['begins', '开头是(I)...'],
    ['ends', '结尾是(T)...'], ['contains', '包含(A)...'], ['notcontains', '不包含(D)...']
  ];
  function xlTfHtml(curOp) {
    return '<div class="xl-tf-h">文本筛选</div><div class="xl-tf-ops">' +
      XL_TF_ITEMS.map(function (o) {
        return '<button type="button" data-op="' + o[0] + '"><i class="xl-tf-chk">' +
          (curOp === o[0] ? '✓' : '') + '</i>' + o[1] + '</button>';
      }).join('') +
      '<div class="xl-sep"></div>' +
      '<button type="button" data-op="custom"><i class="xl-tf-chk"></i>自定义筛选(F)...</button>' +
      '</div>';
  }
  function xlTfInputHtml(op) {
    return '<div class="xl-tf-h"><a data-act="tfback">‹ 文本筛选</a></div>' +
      '<div class="xl-tf-in"><div class="xl-tf-op">' + XL_QOPS[op] + '</div>' +
      '<input type="text" data-f="tfval" placeholder="输入文本…">' +
      '<div class="xl-acts">' +
      '<button type="button" class="btn primary" data-act="tfok">确定</button>' +
      '<button type="button" class="btn ghost" data-act="tfcancel">取消</button></div></div>';
  }
  function xlPlaceTf(pop, btn) {
    var tf = pop.querySelector('.xl-tf');
    if (!tf || !btn) return;
    tf.hidden = false;
    tf.classList.toggle('flip', pop.getBoundingClientRect().right + 196 > innerWidth - 8);
    tf.style.top = Math.max(0, btn.offsetTop - 4) + 'px';
    tf.style.minHeight = 'auto';
  }
  function xlSyncAll(pop) {
    var cb = pop.querySelector('.xl-all input');
    if (!cb) return;
    var boxes = $$('.dt-list input', pop), n = 0;
    boxes.forEach(function (i) { if (i.checked) n++; });
    cb.checked = boxes.length > 0 && n === boxes.length;
    cb.indeterminate = n > 0 && n < boxes.length;
  }
  function xlRenderList(pop, items, st, isFull) {
    var box = pop.querySelector('.dt-list');
    if (!box || !st || !st.tmp) return;
    if (isFull !== false) {
      st.tmp.items = items;
      /* 仅文本筛选生效时，首次加载候选即把命中值回显为已勾选（Excel 行为） */
      if (st.tmp.initSel && st.tmp.orig.q && !(st.tmp.orig.f || []).length) {
        st.tmp.sel = items.filter(function (o) {
          return xlMatchVal(o.v, st.tmp.orig.qop || 'contains', st.tmp.orig.q);
        }).map(function (o) { return String(o.v); });
        st.tmp.orig.sel = st.tmp.sel.slice();
      }
      st.tmp.initSel = false;
    }
    var sel = st.tmp.sel || [];
    var src = st.tmp.items || items;
    st.tmp.list = src.map(function (o) { return String(o.v); });
    st.tmp.shown = items.map(function (o) { return String(o.v); });
    box.innerHTML = items.length ? items.map(function (o) {
      var v = String(o.v);
      return '<label><input type="checkbox" value="' + esc(v) + '"' +
        (sel.indexOf(v) >= 0 ? ' checked' : '') + '><span>' + esc(v || '(blank)') +
        '</span><i>' + nf(o.n, 0) + '</i></label>';
    }).join('') : '<div class="dt-none">无匹配值</div>';
    xlSyncAll(pop);
  }
  /* Excel 行为：文本筛选点「确定」后，左侧候选勾选框立刻收敛到命中值并全选 */
  function xlTfSyncList(pop, st) {
    var box = pop.querySelector('.dt-list');
    if (!box || !st || !st.tmp || !st.tmp.items) return;
    var q = st.tmp.tfq || '', op = st.tmp.tfop || 'contains';
    var items = q ? st.tmp.items.filter(function (o) {
      return xlMatchVal(o.v, op, q);
    }) : st.tmp.items;
    st.tmp.sel = q ? items.map(function (o) { return String(o.v); }) : (st.tmp.orig.f || []).slice();
    xlRenderList(pop, items, st, false);
    var add = pop.querySelector('.xl-add'), cb = pop.querySelector('[data-f=add]');
    if (add) add.hidden = !q && !st.tmp.hasFilter;
    if (cb && (q || st.tmp.hasFilter) && !st.tmp.addTouched) { cb.checked = true; st.tmp.add = true; }
  }
  function openDtPop(key, btn, scope) {
    /* 先量按钮位置再改浮层 DOM：改完 hidden/innerHTML 再量会强制同步重排整张表 */
    var r = btn.getBoundingClientRect();
    closeDtPop();
    popScope = scope === 'cat' ? 'cat' : (scope === 'sup' ? 'sup' : 'detail');
    var c = popScope === 'detail' ? dtCol(key) : smCol(key, popScope);
    if (!c) return;
    var d = popScope === 'detail' ? S.detail : S[popScope], pop = popEl(popScope);
    d.pop = key;
    d.qop = d.qop || {};
    var hasF = !!(d.f[key] && d.f[key].length || d.q[key] ||
      (d.min[key] !== undefined && d.min[key] !== '') ||
      (d.max[key] !== undefined && d.max[key] !== ''));
    /* 候选值排除本列自身筛选，但保留已勾选状态；搜索框只在浮层内过滤候选 */
    d.tmp = {
      orig: { f: (d.f[key] || []).slice(), sel: (d.f[key] || []).slice(),
              q: d.q[key] || '', qop: d.qop[key] || 'contains',
              min: d.min[key], max: d.max[key] },
      search: '', sel: (d.f[key] || []).slice(), list: [], shown: [],
      hasFilter: hasF, add: hasF, initSel: true, tfSet: false,
      tfq: d.q[key] || '', tfop: d.qop[key] || 'contains'
    };
    var html = '<div class="xl-menu">' + xlMenuTop(c.t, !!c.num, !!d.q[key]);
    if (c.num) {
      html += '<div class="xl-range"><span>Min</span><input type="number" data-f="min" value="' +
        esc(d.tmp.orig.min == null ? '' : d.tmp.orig.min) + '">' +
        '<span>Max</span><input type="number" data-f="max" value="' +
        esc(d.tmp.orig.max == null ? '' : d.tmp.orig.max) + '"></div>';
    } else if (c.long || c.qonly) {
      var ph = c.qonly ? '如 2026-11 或 2026-11-02' : '搜索说明内容…';
      html += '<div class="xl-search"><input type="search" data-f="search" placeholder="' + ph +
        '" value="' + esc(d.tmp.orig.q) + '">' +
        '<button type="button" class="xl-clr" data-act="qclear" title="清除">×</button></div>';
    } else {
      html += '<div class="xl-search"><input type="search" data-f="search" placeholder="搜索候选值…" value="">' +
        '<button type="button" class="xl-clr" data-act="qclear" title="清除">×</button></div>' +
        '<div class="xl-checks">' +
        '<label class="xl-all" data-act="all"><input type="checkbox"> (选择所有搜索结果)</label>' +
        '<label class="xl-add"' + (hasF ? '' : ' hidden') + '><input type="checkbox" data-f="add"' +
        (hasF ? ' checked' : '') + '> 将当前所选内容添加到筛选器</label></div>' +
        '<div class="dt-list"><div class="dt-none">加载中…</div></div>';
    }
    if (!c.num) html += '<div class="xl-tf" hidden></div>';
    html += xlActs() + '</div>';
    pop.innerHTML = html;
    pop.dataset.tfop = d.tmp.tfop;
    pop.hidden = false;
    pop.style.left = Math.max(8, Math.min(r.left - 8, innerWidth - 308)) + 'px';
    pop.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - 430)) + 'px';
    if (popScope === 'detail') {
      if (!c.num && !c.long && !c.qonly) fetchDtValues(key, '');
    } else {
      if (!c.num && !c.long && !c.qonly) fetchSmValues(key, '', popScope);
    }
    var inp = pop.querySelector('input');
    /* 延到下一拍再聚焦：同步 focus() 在大表上会触发整页重排 */
    if (inp) setTimeout(function () { if (!pop.hidden) inp.focus(); }, 0);
  }
  function fetchDtValues(key, search) {
    var c0 = dtCol(key);
    if (!key || !c0 || c0.long || c0.qonly) return;
    var p = dtParams();
    p.delete('q_' + key); p.delete('f_' + key); p.delete('qop_' + key);
    p.delete('page'); p.delete('size'); p.delete('sort'); p.delete('dir');
    if (search) p.set('q', search);
    p.set('col', key);
    api('/api/board/detail/values', p).then(function (list) {
      if (S.detail.pop !== key) return;
      xlRenderList($('#dtPop'), list || [], S.detail);
    }).catch(function () {
      var box = $('#dtPop .dt-list');
      if (box) box.innerHTML = '<div class="dt-none">加载取值失败</div>';
    });
  }
  function applyDtPop() {
    var pop = popEl(popScope);
    if (!pop) return;
    var scope = popScope, st = popScope === 'detail' ? S.detail : S[popScope];
    var key = st.pop, c = popScope === 'detail' ? dtCol(key) : smCol(key, popScope);
    if (!key || !c) return;
    st.qop = st.qop || {};
    if (c.num) {
      var mn = pop.querySelector('[data-f=min]').value, mx = pop.querySelector('[data-f=max]').value;
      if (mn === '') delete st.min[key]; else st.min[key] = mn;
      if (mx === '') delete st.max[key]; else st.max[key] = mx;
    } else if (c.long || c.qonly) {
      var q = pop.querySelector('[data-f=search]').value.trim();
      var qop = (st.tmp && st.tmp.tfop) || 'contains';
      if (q) { st.q[key] = q; st.qop[key] = qop; }
      else { delete st.q[key]; delete st.qop[key]; }
      delete st.f[key];
    } else {
      var vals = [].slice.call(pop.querySelectorAll('.dt-list input:checked')).map(function (i) { return i.value; });
      var tfq = st.tmp && st.tmp.tfq, tfop = (st.tmp && st.tmp.tfop) || 'contains';
      var add = !!(st.tmp && st.tmp.hasFilter && st.tmp.add);
      if (add) {
        /* Excel「将当前所选内容添加到筛选器」：已有筛选值 ∪ 本次命中/勾选值，
           文本条件不写回，避免把原有已选值 AND 掉 */
        var base = (st.tmp.orig.f || []).slice();
        if (!base.length && st.tmp.orig.q) base = (st.tmp.orig.sel || []).slice();
        vals.forEach(function (v) { if (base.indexOf(v) < 0) base.push(v); });
        vals = base;
      }
      if (tfq && st.tmp.tfSet && !add) {
        /* 无「添加到筛选器」时：文本筛选替换本列原有筛选 */
        delete st.f[key];
        st.q[key] = tfq; st.qop[key] = tfop;
      } else {
        if (vals.length) st.f[key] = vals; else delete st.f[key];
        delete st.q[key]; delete st.qop[key];
      }
    }
    st.page = 1;
    closeDtPop();
    if (scope === 'detail') {
      renderDtHead(); renderChips(); loadDetail('detail');
    } else {
      renderSmHead(scope); renderSmDetail(st.data, scope); renderChips();
    }
  }
  function clearSmCol(scope, key) {
    var s = S[scope];
    delete s.q[key]; delete s.f[key]; delete s.min[key]; delete s.max[key];
    if (s.qop) delete s.qop[key];
    s.page = 1;
    closeDtPop();
    renderSmHead(scope);
    renderSmDetail(s.data, scope);
    renderChips();
  }
  function clearDtCol(key) {
    var d = S.detail;
    delete d.q[key]; delete d.f[key]; delete d.min[key]; delete d.max[key];
    if (d.qop) delete d.qop[key];
    d.page = 1; closeDtPop(); renderDtHead(); renderChips(); loadDetail('detail');
  }
  /** 明细树「全展开 / 全收起」：三层键的全集来自 renderDetail 落下的 S.detail.keys */
  /* 全展开只展到「公司」这一层：区域 + 城市 + 公司 = 几百行，瞬间完成。
     再往下一层是全量明细（FY2627 有 5,892 行 × 14 列），一次性铺进 DOM 会卡死
     主线程，所以明细行由各公司自己的 + 按需展开。 */
  function dtSetAll(open) {
    var k = S.detail.keys || { R: [], Y: [], C: [], D: [] };
    S.detail.expR = {}; S.detail.expY = {}; S.detail.expC = {};
    S.detail.expD = {}; S.detail.expS = {};
    if (open) {
      k.R.forEach(function (v) { S.detail.expR[v] = true; });
      k.Y.forEach(function (v) { S.detail.expY[v] = true; });
      k.C.forEach(function (v) { S.detail.expC[v] = true; });
      k.D.forEach(function (v) { S.detail.expD[v] = true; });
      /* 不展开业务子类别：那会直接铺全量明细（6200 行），卡死主线程。
         全展开到业务类别标题（约 330 行），再逐级点 + 看子类别和明细。 */
    }
    if (S.detail.view) dtRenderBody();
    else if (S.detail.data) renderDetail(S.detail.data);
    saveView();
    if (open) toast('Expanded to business category headers · click a + to expand sub-categories');
  }
  function bindDetail() {
    var tbl = $('#dtTbl'), pop = $('#dtPop');
    if (!tbl || !pop) return;
    var xb = $('#dtXbar');
    if (xb) {
      xb.addEventListener('click', function (e) {
        var b = e.target.closest('.xbtn');
        if (!b) return;
        dtSetAll(b.dataset.xall === '1');
      });
    }
    dtTipEl = $('#dtTip');
    /* By Supplier / By Category 两张派生表：悬浮浮窗 / 四级展开收起 / 排序 / 筛选 / 分批加载 */
    ['sup', 'cat'].forEach(function (scope) {
      var cfg = smCfg(scope), st = cfg.st, smTbl = $(cfg.sel + 'Tbl');
      if (smTbl) {
        smTbl.addEventListener('mouseover', function (e) {
          var td = e.target.closest('td[data-tip]');
          if (!td) { hideDtTip(); return; }
          if (td === dtTipTd) return;
          dtTipTd = td;
          clearTimeout(dtTipTimer);
          dtTipTimer = setTimeout(function () { placeDtTip(td); }, 80);
        });
        smTbl.addEventListener('mouseleave', hideDtTip);
        smTbl.addEventListener('click', function (e) {
          var b = e.target.closest('.sup-toggle');
          if (b) {
            var tr = b.closest('tr');
            if (!tr) return;
            var keys = smRowKeys(tr), level = smRowLevel(tr);
            var open = !smExpMap(st, level)[smExpKey(keys, level)];
            smToggleGroup(tr, open, scope);
            return;
          }
          var st2 = e.target.closest('.sup-sort');
          if (st2) {
            var k = st2.dataset.sort;
            if (st.sort === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc';
            else { st.sort = k; st.dir = smCol(k, scope) && smCol(k, scope).num ? 'desc' : 'asc'; }
            if (st.data) renderSmDetail(st.data, scope);
            saveView();
            return;
          }
          var fl = e.target.closest('.dt-funnel');
          if (fl) openDtPop(fl.dataset.col, fl, scope);
        });
      }
      var xb2 = $(cfg.xbar);
      if (xb2) {
        xb2.addEventListener('click', function (e) {
          var b = e.target.closest('.xbtn');
          if (!b) return;
          if (b.dataset.xall === '1') { smExpandAll(scope); return; }
          st.exp = {}; st.expC = {}; st.expS = {}; st.expI = {};
          st._limit = SUP_FIRST;
          smRenderBody(true, scope);
        });
      }
      var more = $(cfg.sel + 'More');
      if (more) more.addEventListener('click', function () { smAppendMore(scope); });
      var wrap = $(cfg.card + ' .sup-wrap'), raf = 0, lastTop = 0;
      if (wrap) {
        wrap.addEventListener('scroll', function () {
          if (raf) return;
          raf = requestAnimationFrame(function () {
            raf = 0;
            var top = wrap.scrollTop;
            if (top < lastTop - 120) smTrimMore(scope);
            lastTop = top;
            smLoadMore(scope);
            if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 320) smAppendMore(scope);
          });
        });
      }
      var reset = $(cfg.sel + 'Reset');
      if (reset) {
        reset.addEventListener('click', function () {
          st.q = {}; st.f = {}; st.min = {}; st.max = {}; st.qop = {};
          st.from = ''; st.to = ''; st.fy = S.latestFy || ''; st.bool = newBool();
          closeDtPop();
          renderDtToggles();
          renderSmHead(scope);
          syncPageDates(scope);
          renderChips();
          saveView();
          loadDetail(scope);
        });
      }
      var ex = $(cfg.sel + 'Export');
      if (ex) ex.addEventListener('click', scope === 'cat' ? exportCatView : exportSupView);
    });
    var dtEx = $('#dtExport');
    if (dtEx) dtEx.addEventListener('click', exportDetailView);
    var supEx = $('#supExport');
    if (supEx) supEx.addEventListener('click', exportSupView);
    /* 悬停浮窗：同一格只在首次进入时启动，移动鼠标不重复定位 */
    tbl.addEventListener('mouseover', function (e) {
      /* 折叠按钮自己有 title，别和浮窗打架 */
      if (e.target.closest('.dt-toggle')) { hideDtTip(); return; }
      var td = e.target.closest('td[data-tip]');
      if (!td) { hideDtTip(); return; }
      if (td === dtTipTd) return;
      dtTipTd = td;
      clearTimeout(dtTipTimer);
      dtTipTimer = setTimeout(function () { placeDtTip(td); }, 80);
    });
    tbl.addEventListener('mouseleave', hideDtTip);
    /* 表格横竖滚动、页面滚动都会让浮窗位置失效，直接收起 */
    document.addEventListener('scroll', hideDtTip, true);
    tbl.addEventListener('click', function (e) {
      var sb = e.target.closest('[data-toggle-subcat]');
      if (sb) {
        var skey = sb.dataset.toggleSubcat;
        var sopen = !S.detail.expS[skey];
        if (sopen) S.detail.expS[skey] = true; else delete S.detail.expS[skey];
        if (!dtToggleSubDom(sb, sopen, skey) && S.detail.data) renderDetail(S.detail.data);
        saveView();
        return;
      }
      var dp = e.target.closest('[data-toggle-deptcat]');
      if (dp) {
        var dkey = dp.dataset.toggleDeptcat;
        var dopen = !S.detail.expD[dkey];
        if (dopen) S.detail.expD[dkey] = true; else delete S.detail.expD[dkey];
        if (!dtToggleDeptDom(dp, dopen, dkey) && S.detail.data) renderDetail(S.detail.data);
        saveView();
        return;
      }
      var y = e.target.closest('[data-toggle-city]');
      if (y) {
        var ykey = y.dataset.toggleCity;
        var yopen = !S.detail.expY[ykey];
        if (yopen) S.detail.expY[ykey] = true; else delete S.detail.expY[ykey];
        if (!dtToggleCityDom(y, yopen, ykey) && S.detail.data) renderDetail(S.detail.data);
        saveView();
        return;
      }
      var c = e.target.closest('[data-toggle-company]');
      if (c) {
        var key = c.dataset.toggleCompany;
        var copen = !S.detail.expC[key];
        if (copen) S.detail.expC[key] = true; else delete S.detail.expC[key];
        if (!dtToggleCompanyDom(c, copen, key) && S.detail.data) renderDetail(S.detail.data);
        saveView();
        return;
      }
      var t = e.target.closest('[data-toggle-region]');
      if (t) {
        var rk = t.dataset.toggleRegion;
        var ropen = !S.detail.expR[rk];
        if (ropen) S.detail.expR[rk] = true; else delete S.detail.expR[rk];
        if (!dtToggleRegionDom(t, ropen) && S.detail.data) renderDetail(S.detail.data);
        saveView();
        return;
      }
      var s = e.target.closest('[data-sort]');
      if (s) {
        var k = s.dataset.sort, d = S.detail;
        if (d.sort === k) d.dir = d.dir === 'asc' ? 'desc' : 'asc';
        else { d.sort = k; d.dir = dtCol(k) && dtCol(k).num ? 'desc' : 'asc'; }
        d.page = 1; loadDetail('detail'); return;
      }
      var f = e.target.closest('.dt-funnel');
      if (f) openDtPop(f.dataset.col, f);
    });
    /* 每页日期框只改本页状态，绝不跨页同步 */
    [['dtFrom', 'dtTo', 'detail'], ['supFrom', 'supTo', 'sup'], ['catFrom', 'catTo', 'cat']].forEach(function (cfg) {
      [cfg[0], cfg[1]].forEach(function (id) {
        var el = $('#' + id);
        if (!el) return;
        el.addEventListener('change', function () {
          var scope = cfg[2], st = pg(scope);
          var fv = ($('#' + cfg[0]).value || '').trim();
          var tv = ($('#' + cfg[1]).value || '').trim();
          st.from = fv;
          st.to = tv;
          /* 与财年下拉交叉：一旦有日期范围就把本页财年置空（两者不叠加，
             日期可跨财年）；日期清空后回到默认最新财年 */
          if (fv || tv) st.fy = '';
          else {
            if (!st.fy) st.fy = S.latestFy || '';
            var rgD = fyUnionRange(activeFyList(scope));
            if (rgD) { st.from = rgD.from; st.to = rgD.to; }
          }
          syncPageDates(scope);
          saveView(); renderChips(); renderFyMulti(); updateSideDropLabels();
          loadDetail(scope);
        });
      });
    });
    /* 每页卡片头的财年选择：只填本页日期框，不动其它页 */
    [['#dtFy', 'detail'], ['#supFy', 'sup'], ['#catFy', 'cat']].forEach(function (cfg) {
      var el = $(cfg[0]);
      if (!el) return;
      el.addEventListener('change', function () {
        var scope = cfg[1], st = pg(scope);
        var v = el.value || '';
        st.fy = v;
        st.fyList = v ? [v] : [];
        var rg = v && S.fyRange && S.fyRange[v];
        st.from = rg ? (rg.from || '') : '';
        st.to = rg ? (rg.to || '') : '';
        syncPageDates(scope);
        saveView(); renderChips(); renderFyMulti(); updateSideDropLabels();
        loadDetail(scope);
      });
    });
    /* Company 页 Clear filters：只清本页列筛选 / 日期 / 财年 / 药丸 */
    $('#dtReset').addEventListener('click', function () {
      var d = S.detail;
      d.q = {}; d.f = {}; d.min = {}; d.max = {}; d.qop = {};
      d.fy = S.latestFy || '';
      d.fyList = d.fy ? [d.fy] : [];
      var rgR = fyUnionRange(activeFyList('detail'));
      d.from = rgR ? rgR.from : '';
      d.to = rgR ? rgR.to : '';
      d.bool = newBool();
      renderDtToggles();
      renderChips();
      syncPageDates('detail');
      saveView();
      closeDtPop(); renderDtHead();
      loadDetail('detail');
    });
    [$('#dtPop'), $('#supPop'), $('#catPop')].forEach(function (popEl) {
      if (!popEl) return;
      var fetchTimer = null;
      popEl.addEventListener('click', function (e) {
        /* 子菜单会重绘自身 DOM，阻止冒泡到 document 的「点外部关闭」判断（e.target 已脱离文档） */
        if (e.target.closest('.xl-tf') || e.target.closest('[data-act=tfmenu]')) e.stopPropagation();
        var a = e.target.closest('[data-act]');
        var st = popScope === 'detail' ? S.detail : S[popScope];
        var st0 = st;
        var c0 = popScope === 'detail' ? dtCol(st0.pop) : smCol(st0.pop, popScope);
        if (a && a.dataset.act === 'tfmenu') {
          var tf = popEl.querySelector('.xl-tf');
          if (tf) {
            tf.innerHTML = xlTfHtml((st0.tmp && st0.tmp.tfop) || 'contains');
            xlPlaceTf(popEl, a);
          }
          return;
        }
        if (a && a.dataset.act === 'tfback') {
          var tf2 = popEl.querySelector('.xl-tf');
          if (tf2) {
            tf2.innerHTML = xlTfHtml((st0.tmp && st0.tmp.tfop) || 'contains');
            xlPlaceTf(popEl, popEl.querySelector('[data-act=tfmenu]'));
          }
          return;
        }
        if (a && a.dataset.act === 'tfcancel') {
          var tf4 = popEl.querySelector('.xl-tf'); if (tf4) tf4.hidden = true;
          return;
        }
        if (a && a.dataset.act === 'tfok') {
          var val = popEl.querySelector('[data-f=tfval]').value.trim();
          if (st0.tmp) { st0.tmp.tfq = val; st0.tmp.tfop = popEl.dataset.tfop || 'contains'; st0.tmp.tfSet = true; }
          if (c0 && (c0.long || c0.qonly)) {
            var si = popEl.querySelector('[data-f=search]'); if (si) si.value = val;
          } else if (c0 && !c0.num) {
            xlTfSyncList(popEl, st0);
          }
          var m = popEl.querySelector('[data-act=tfmenu]');
          if (m) {
            var old = m.querySelector('.xl-tf-chk'); if (old) old.remove();
            if (val) m.insertAdjacentHTML('afterbegin', '<span class="xl-tf-chk">✓</span>');
          }
          var tf5 = popEl.querySelector('.xl-tf'); if (tf5) tf5.hidden = true;
          return;
        }
        var op = e.target.closest('.xl-tf-ops button[data-op]');
        if (op) {
          var opv = op.dataset.op === 'custom' ? 'contains' : op.dataset.op;
          popEl.dataset.tfop = opv;
          if (st0.tmp) st0.tmp.tfop = opv;
          var tf3 = popEl.querySelector('.xl-tf');
          if (tf3) {
            tf3.innerHTML = xlTfInputHtml(opv);
            xlPlaceTf(popEl, popEl.querySelector('[data-act=tfmenu]'));
            var iv = tf3.querySelector('[data-f=tfval]');
            if (iv) setTimeout(function () { if (!tf3.hidden) iv.focus(); }, 0);
          }
          return;
        }
        if (!a) {
          var tfx = popEl.querySelector('.xl-tf'); if (tfx) tfx.hidden = true;
          return;
        }
        if (a.dataset.act === 'ok') { applyDtPop(); return; }
        if (a.dataset.act === 'cancel') { closeDtPop(); return; }
        if (a.dataset.act === 'sortasc' || a.dataset.act === 'sortdesc') {
          st.sort = st.pop;
          st.dir = a.dataset.act === 'sortasc' ? 'asc' : 'desc';
          st.page = 1;
          closeDtPop();
          if (popScope === 'detail') { renderDtHead(); loadDetail('detail'); }
          else { renderSmHead(popScope); renderSmDetail(st.data, popScope); }
          saveView();
          return;
        }
        if (a.dataset.act === 'clear') {
          if (popScope === 'detail') clearDtCol(st.pop);
          else clearSmCol(popScope, st.pop);
          return;
        }
        if (a.dataset.act === 'qclear') {
          var inp = popEl.querySelector('[data-f=search]');
          if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.focus(); }
          return;
        }
        if (a.dataset.act === 'all') {
          e.preventDefault();
          var cb = a.querySelector('input');
          if (cb) cb.checked = true;
          $$('.dt-list input', popEl).forEach(function (i) { i.checked = true; });
          if (st.tmp) st.tmp.tfSet = false;
          xlSyncAll(popEl);
        }
      });
      popEl.addEventListener('input', function (e) {
        var f = e.target.dataset.f;
        if (f !== 'search') return;
        var st = popScope === 'detail' ? S.detail : S[popScope];
        var cur = st.pop, c2 = popScope === 'detail' ? dtCol(cur) : smCol(cur, popScope);
        /* 说明/日期列的搜索词就是文本筛选值，确定时生效；枚举列仅过滤候选列表 */
        if (!cur || !c2 || c2.long || c2.qonly) return;
        var sv = e.target.value;
        if (st.tmp) st.tmp.search = sv;
        clearTimeout(fetchTimer);
        fetchTimer = setTimeout(function () {
          if (st.pop !== cur) return;
          if (popScope === 'detail') fetchDtValues(cur, sv);
          else fetchSmValues(cur, sv, popScope);
        }, 180);
      });
      popEl.addEventListener('change', function (e) {
        if (e.target.matches('.xl-all input')) {
          var on = e.target.checked;
          $$('.dt-list input', popEl).forEach(function (i) { i.checked = on; });
          var stx = popScope === 'detail' ? S.detail : S[popScope];
          if (stx.tmp) stx.tmp.tfSet = false;
          xlSyncAll(popEl);
        } else if (e.target.matches('.dt-list input[type=checkbox]')) {
          var sty = popScope === 'detail' ? S.detail : S[popScope];
          if (sty.tmp) sty.tmp.tfSet = false;
          xlSyncAll(popEl);
        } else if (e.target.matches('[data-f=add]')) {
          var st = popScope === 'detail' ? S.detail : S[popScope];
          if (st.tmp) { st.tmp.add = e.target.checked; st.tmp.addTouched = true; }
        }
      });
    });
    document.addEventListener('click', function (e) {
      var catPop = $('#catPop');
      /* 老离线快照没有 Category 页节点，这里要能容缺失 */
      var anyOpen = !$('#dtPop').hidden || !$('#supPop').hidden || (catPop && !catPop.hidden);
      if (anyOpen && !e.target.closest('.dt-pop') && !e.target.closest('.dt-funnel')) closeDtPop();
    });
  }

  /* ================================================ 启动 */
  function init() {
    /* 离线版没有 Geo 页：<head> 里的防闪脚本仍可能因 #geo 加上 boot-other，
       这里立刻撤掉并改回 Overview，避免白屏 3 秒 */
    if (NO_GEO && (location.hash || '').replace(/^#\/?/, '') === 'geo') {
      document.documentElement.classList.remove('boot-other');
      try { history.replaceState(null, '', '#overview'); } catch (e) { /* 忽略 */ }
    }
    /* 服务端已给最新财年：先落一个默认值，首个 /data /top 就能带 fy（命中预热缓存）；
       随后 restoreView 若还原了具体财年会覆盖它 */
    if (!S.fy && window.__FY_DEFAULT) S.fy = window.__FY_DEFAULT;
    /* 先还原层级再发首个请求：筛选 / 下钻本来就要进 query，晚一步就是白跑一次全量 */
    restoreView(readView());
    renderTabs();
    bind();
    bindSideSlicers();
    bindSideDrawer();
    showChrome(S.page === 'overview');
    bindDetail();
    injectSpecButtons();
    if (!NO_GEO) bindGeo();
    /* 首帧就落在 hash 指定的页：旧逻辑要等 data 回来才切，刷新时会先闪一下 Overview。
       这里只切可见性与页签，加载仍由下面的 loadAll / enterDetail 负责。 */
    var bootPage = pageFromHash();
    if (bootPage && bootPage !== S.page) {
      S.page = bootPage;
      renderTabs();
      var bootEnter = PAGES[bootPage];
      if (bootEnter && bootEnter.enter) bootEnter.enter();
      $('#pgOverview').hidden = true;
      /* 交给 hidden 属性接管，撤掉 <head> 的首帧防闪标记 */
      document.documentElement.classList.remove('boot-other');
    }
    /* options 与 data 互不依赖：data 不带 fy 时后端取最新财年（与 options.latestFy
       同一个口径），所以两个请求可以并行发，首屏少一个 300ms 的往返。 */
    Promise.all([
      loadOptions().catch(function (e) { console.error(e); }),
      loadAll()
    ]).then(function () {
      syncControls();
      /* 首屏渲染完再切页：Overview 已经在可见状态下量过尺寸，切过去不会出现 0 宽度图表 */
      var p = pageFromHash();
      if (p && p !== S.page) goPage(p, true);
    }).catch(function (e) {
      toast('Initialization failed: ' + e.message, 5000);
      console.error(e);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
