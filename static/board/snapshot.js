/* ============================================================
   静态快照垫片（只在导出的单文件 HTML 里加载）
   - 把 /api/board/* 的请求就地算出来，不发网络请求
   - 导出按钮改由前端拼 CSV
   数据来自 window.__SNAP__（board_export.py 生成）
   ============================================================ */
(function () {
  'use strict';
  var S = window.__SNAP__;
  if (!S || !S.rows) return;
  S.companyMap = S.companyMap || (S.options && S.options.companyMap) || {};

  var r2 = function (x) { return x == null ? null : Math.round(x * 100) / 100; };
  var num = function (x) { return x == null ? null : (Math.round(x * 100) / 100); };

  /* ---------- 行数据还原 ---------- */
  var R = S.rows, COLS = R.cols, DICT = R.dict || {};
  var rows = R.data.map(function (a) {
    var o = {};
    for (var i = 0; i < COLS.length; i++) {
      var c = COLS[i], v = a[i], d = DICT[c];
      o[c] = d ? (v < 0 ? null : d[v]) : v;
    }
    return o;
  });

  var FILTER_KEYS = ['brand', 'category', 'sub', 'expense', 'level', 'region',
                     'company', 'method', 'supplier', 'cat1', 'internal', 'oemp',
                     'pa', 'closed', 'vehicle', 'mkt'];

  function readFilters(sp) {
    /* 六枚三段式开关默认（PA Appointed=include，其余 exclude），与在线 /api/board/* 同口径 */
    var o = { internal: ['exclude'], oemp: ['exclude'], pa: ['include'],
              closed: ['exclude'], vehicle: ['exclude'], mkt: ['exclude'] };
    FILTER_KEYS.forEach(function (k) {
      var v = sp.getAll(k).filter(function (x) { return x !== '' && x != null; });
      if (v.length) o[k] = v;
    });
    /* 单一来源理由：在线在后端用 fct_prpo 子查询，离线用行内 exc / ssr 两列 */
    [['exempt_reason', 'exc'], ['single_reason', 'ssr']].forEach(function (p) {
      var v = sp.getAll(p[0]).filter(function (x) { return x !== '' && x != null; });
      if (v.length) o[p[0]] = v;
    });
    return o;
  }
  /* 全局 Category 筛选的口径是业务类别，离线行里对应 deptcat（不是采购类别 category） */
  var FILTER_FIELD = { category: 'deptcat', sub: 'cat1',
                       exempt_reason: 'exc', single_reason: 'ssr' };
  /* 六枚三段式开关：only=仅含 / exclude=不含（默认） / include=包含；兼容旧 是/否 */
  var TRI_FIELD = { internal: 'cat3', oemp: 'oemp', pa: 'pa',
                    closed: 'closed', vehicle: 'cat1', mkt: 'mtype' };
  var TRI_HIT = { internal: '是', oemp: '是', pa: '是',
                  closed: '是', vehicle: '整车', mkt: '厂家联合' };
  function triPass(r, f, k) {
    var m = f[k][0] || 'exclude';
    if (m === 'include' || m === '是') return true;
    var hit = (r[TRI_FIELD[k]] || '') === TRI_HIT[k];
    return m === 'only' ? hit : !hit;
  }
  function pass(r, f) {
    for (var k in f) {
      if (f[k] && TRI_FIELD[k]) {
        if (!triPass(r, f, k)) return false;
        continue;
      }
      var v = r[FILTER_FIELD[k] || k];
      if (f[k].indexOf(v) < 0) return false;
    }
    return true;
  }
  function pick(fy, f) {
    return rows.filter(function (r) { return r.fy === fy && pass(r, f); });
  }
  /* 与在线 _scope 同口径：设了 dateFrom/dateTo 就以日期为准，不再叠加财年 */
  function pickScope(sp, fy, f) {
    var d1 = (sp.get('dateFrom') || '').trim(), d2 = (sp.get('dateTo') || '').trim();
    if (!d1 && !d2) return pick(fy, f);
    return rows.filter(function (r) {
      return (!d1 || r.date >= d1) && (!d2 || r.date <= d2) && pass(r, f);
    });
  }
  function prevOf(fy) {
    if (!fy || fy.length !== 6) return null;
    var a = parseInt(fy.slice(2, 4), 10) - 1, b = parseInt(fy.slice(4, 6), 10) - 1;
    if (isNaN(a) || isNaN(b)) return null;
    return 'FY' + ('0' + a).slice(-2) + ('0' + b).slice(-2);
  }
  var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var MON_LONG = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  function monthLabel(fm) { return MON[((fm - 1 + 6) % 12)]; }
  var CP = S.cpMethods || ['SS-Exempt', 'SS-Non Exempt', 'Tender'];

  function medianArr(v) {
    if (!v.length) return null;
    v.sort(function (a, b) { return a - b; });
    var n = v.length;
    return (v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2;
  }
  function rateOf(cur) { return cur === 'RM' ? 1.5 : 1; }

  /* ---------- 聚合 ---------- */
  function kpiOf(list) {
    /* 与服务端一致：SUM 在「没有可加的行」时返回 null，不是 0 */
    var amount = null, cp = null, poPaid = null, txn = 0;
    var sup = {}, store = {}, cat = {}, days = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.no != null) txn++;
      if (r.amount != null) amount = (amount || 0) + r.amount;
      if (r.amount != null && CP.indexOf(r.method) >= 0) cp = (cp || 0) + r.amount;
      if (r.poPaid != null) poPaid = (poPaid || 0) + r.poPaid;
      if (r.supplier != null) sup[r.supplier] = 1;
      if (r.company != null) store[r.company] = 1;
      if (r.deptcat != null) cat[r.deptcat] = 1;
      if (r.days != null) days.push(r.days);
    }
    return {
      amount: amount, cp: cp, poPaid: poPaid, txn: txn,
      suppliers: Object.keys(sup).length,
      stores: Object.keys(store).length,
      days: medianArr(days)
    };
  }

  function monthlyOf(list, level) {
    var lvl = level === 'city' || level === 'company' ? level : 'region';
    var field = lvl === 'city' ? 'city' : lvl === 'company' ? 'company' : 'region';
    var series = {}, total = new Array(12).fill(0);
    var frame = new Array(12).fill(0);
    list.forEach(function (r) {
      var fm = r.month;
      if (!fm || fm < 1 || fm > 12) return;
      var k = r[field] == null || r[field] === '' ? 'Unassigned' : r[field];
      if (!series[k]) series[k] = new Array(12).fill(0);
      var v = r.amount || 0;
      series[k][fm - 1] += v;
      total[fm - 1] += v;
      /* 与后端同口径：豁免理由原始值 'Ongoing Frame Contract'，不做映射 */
      if (r.exc === 'Ongoing Frame Contract') frame[fm - 1] += v;
    });
    var keys = Object.keys(series).sort(function (a, b) {
      return sum(b) - sum(a);
    });
    function sum(k) { return series[k].reduce(function (a, b) { return a + b; }, 0); }
    var tot = total.map(function (v) { return r2(v); });
    return {
      labels: Array.from({ length: 12 }, function (_, i) { return monthLabel(i + 1); }),
      labelsLong: Array.from({ length: 12 }, function (_, i) { return MON_LONG[(i + 6) % 12]; }),
      level: lvl,
      series: keys.map(function (k) {
        var en = lvl === 'region' ? ((S.regionEn || {})[k] || k) : k;
        return { k: k, l: en, vals: series[k].map(function (v) { return r2(v); }) };
      }),
      total: tot,
      frame: frame.map(function (v) { return r2(v); }),
      cur: tot
    };
  }

  function paretoOf(list) {
    var m = {}, total = 0, sups = {}, subs = {};
    list.forEach(function (r) {
      var k = r.deptcat == null || r.deptcat === '' ? 'Unassigned' : r.deptcat;
      if (!m[k]) { m[k] = { k: k, v: 0, n: 0, po_paid: 0 }; sups[k] = {}; subs[k] = {}; }
      m[k].v += (r.amount || 0);
      m[k].po_paid += (r.poPaid || 0);
      if (r.no != null) m[k].n++;
      if (r.supplier != null) sups[k][r.supplier] = 1;
      var sk = r.cat1 == null || r.cat1 === '' ? 'Unassigned' : r.cat1;
      var s = subs[k][sk] || (subs[k][sk] = { k: sk, v: 0, n: 0, po: 0 });
      s.v += (r.amount || 0); s.po += (r.poPaid || 0);
      if (r.no != null) s.n++;
      total += (r.amount || 0);
    });
    var out = Object.keys(m).map(function (k) { return m[k]; })
      .sort(function (a, b) { return b.v - a.v || (a.k < b.k ? -1 : 1); });
    var acc = 0, subMap = {}, subsMap = {};
    out.forEach(function (r) {
      acc += r.v;
      r.sup = Object.keys(sups[r.k] || {}).length;
      r.cum = total ? Math.round((acc / total) * 10000) / 10000 : null;
      r.share = total ? Math.round((r.v / total) * 10000) / 10000 : null;
      var sl = Object.keys(subs[r.k] || {}).map(function (s) { return subs[r.k][s]; })
        .sort(function (a, b) { return b.v - a.v || (a.k < b.k ? -1 : 1); })
        .map(function (s) { return { k: s.k, v: r2(s.v), n: s.n, po: r2(s.po) }; });
      subsMap[r.k] = sl;
      if (sl.length && sl[0].k !== 'Unassigned') subMap[r.k] = sl[0].k;
      r.v = r2(r.v);
      r.po_paid = r2(m[r.k].po_paid);
    });
    return { rows: out, total: r2(total), subMap: subMap, subsMap: subsMap };
  }

  /* Category Details：业务类别 → 业务子类别，与帕累托的采购类别口径分离 */
  function catdetailOf(list) {
    var m = {}, dm = {}, total = 0, sups = {}, dsups = {};
    list.forEach(function (r) {
      var dp = r.deptcat == null || r.deptcat === '' ? 'Unassigned' : r.deptcat;
      var k = r.cat1 == null || r.cat1 === '' ? 'Unassigned' : r.cat1;
      var key = dp + '\u0001' + k;
      if (!m[key]) { m[key] = { dept: dp, k: k, v: 0, n: 0, po_paid: 0 }; sups[key] = {}; }
      if (!dm[dp]) { dm[dp] = { dept: dp, v: 0, n: 0, po_paid: 0 }; dsups[dp] = {}; }
      var v = r.amount || 0, p = r.poPaid || 0;
      m[key].v += v; m[key].po_paid += p;
      dm[dp].v += v; dm[dp].po_paid += p;
      if (r.no != null) { m[key].n++; dm[dp].n++; }
      if (r.supplier != null) { sups[key][r.supplier] = 1; dsups[dp][r.supplier] = 1; }
      total += v;
    });
    var depts = Object.keys(dm).map(function (k) { return dm[k]; })
      .sort(function (a, b) { return b.v - a.v || (a.dept < b.dept ? -1 : 1); });
    depts.forEach(function (t) {
      t.sup = Object.keys(dsups[t.dept] || {}).length;
      t.v = r2(t.v); t.po_paid = r2(t.po_paid);
    });
    var out = Object.keys(m).map(function (k) { return m[k]; })
      .sort(function (a, b) {
        return (a.dept < b.dept ? -1 : a.dept > b.dept ? 1 : 0) ||
          b.v - a.v || (a.k < b.k ? -1 : 1);
      });
    var acc = 0;
    out.forEach(function (r) {
      acc += r.v;
      r.sup = Object.keys(sups[r.dept + '\u0001' + r.k] || {}).length;
      r.cum = total ? Math.round((acc / total) * 10000) / 10000 : null;
      r.share = total ? Math.round((r.v / total) * 10000) / 10000 : null;
      r.v = r2(r.v);
      r.po_paid = r2(r.po_paid);
    });
    return { rows: out, deptTotals: depts, total: r2(total) };
  }

  function donutOf(list, field, blank) {
    field = field || 'expense'; blank = blank || 'Unclassified';
    var m = {}, total = 0;
    list.forEach(function (r) {
      var k = r[field] == null || r[field] === '' ? blank : r[field];
      if (!m[k]) m[k] = { k: k, v: 0, n: 0 };
      m[k].v += (r.amount || 0);
      if (r.no != null) m[k].n++;
      total += (r.amount || 0);
    });
    return Object.keys(m).map(function (k) { return m[k]; })
      .sort(function (a, b) { return b.v - a.v || (a.k < b.k ? -1 : 1); })
      .map(function (r) {
        return {
          k: r.k, v: r2(r.v), n: r.n,
          share: total ? Math.round((r.v / total) * 10000) / 10000 : null
        };
      });
  }

  /* 采购方式第二层：单一来源两种理由的聚合（与在线 methodDrill 同口径） */
  function methodDrillOf(list) {
    var RM = S.reasonMap || { exempt: {}, single: {} };
    var defs = {
      'SS-Exempt': { map: RM.exempt || {}, col: 'exc', reason: '豁免单一来源的理由' },
      'SS-Non Exempt': { map: RM.single || {}, col: 'ssr', reason: '单一来源采购理由' }
    };
    var out = {};
    Object.keys(defs).forEach(function (mk) {
      var d = defs[mk], m = {}, rawByAgg = {}, total = 0;
      list.forEach(function (r) {
        if (r.method !== mk) return;
        var raw = r[d.col];
        var agg = (raw === null || raw === undefined || raw === '') ? 'Unassigned' : (d.map[raw] || raw);
        if (!m[agg]) m[agg] = { k: agg, v: 0, n: 0 };
        m[agg].v += (r.amount || 0);
        if (r.no != null) m[agg].n++;
        total += (r.amount || 0);
        var arr = rawByAgg[agg] || (rawByAgg[agg] = []);
        if (raw && arr.indexOf(raw) < 0) arr.push(raw);
      });
      var rs = Object.keys(m).map(function (k) { return m[k]; })
        .sort(function (a, b) { return b.v - a.v; })
        .map(function (x) {
          return { k: x.k, v: r2(x.v), n: x.n,
                   share: total ? Math.round((x.v / total) * 10000) / 10000 : null,
                   raws: rawByAgg[x.k] || [] };
        });
      out[mk] = { rows: rs, reason: d.reason, total: r2(total) };
    });
    return out;
  }

  function topOf(list, limit) {
    var m = {};
    list.forEach(function (r) {
      var k = r.supplier == null || r.supplier === '' ? 'Unassigned' : r.supplier;
      if (!m[k]) m[k] = { k: k, v: 0, n: 0, cats: {} };
      m[k].v += (r.amount || 0);
      if (r.no != null) m[k].n++;
      if (r.deptcat != null) m[k].cats[r.deptcat] = 1;
    });
    return Object.keys(m).map(function (k) {
      return { k: k, v: r2(m[k].v), n: m[k].n, cats: Object.keys(m[k].cats).length };
    }).sort(function (a, b) { return b.v - a.v || (a.k < b.k ? -1 : 1); })
      .slice(0, limit || 10);
  }

  /* sups（可选）= 只统计这些供应商的金额：热力图的列跟随所选供应商集合 */
  function catKeyOf(r, dim) {
    var k = dim === 'cat' ? r.deptcat : r.cat1;
    return k == null || k === '' ? 'Unassigned' : k;
  }
  function topCatsOf(list, limit, sups, dim) {
    var m = {};
    var only = sups && sups.length ? sups : null;
    list.forEach(function (r) {
      if (only) {
        var s = r.supplier == null || r.supplier === '' ? 'Unassigned' : r.supplier;
        if (only.indexOf(s) < 0) return;
      }
      var k = catKeyOf(r, dim);
      m[k] = (m[k] || 0) + (r.amount || 0);
    });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a] || (a < b ? -1 : 1); })
      .slice(0, limit || 10);
  }

  function heatOf(list, top, cats, dim) {
    dim = dim === 'sub' ? 'sub' : 'cat';
    var cell = {}, colTot = {};
    list.forEach(function (r) {
      var s = r.supplier == null || r.supplier === '' ? 'Unassigned' : r.supplier;
      var c = catKeyOf(r, dim);
      if (top.indexOf(s) < 0 || cats.indexOf(c) < 0) return;
      var v = (cell[s + '\u0001' + c] || 0) + (r.amount || 0);
      cell[s + '\u0001' + c] = v;
      colTot[c] = (colTot[c] || 0) + (r.amount || 0);
    });
    var mx = 0;
    Object.keys(cell).forEach(function (k) { if (cell[k] > mx) mx = cell[k]; });
    return {
      cols: cats.map(function (ct) { return { k: ct, total: r2(colTot[ct] || 0) }; }),
      rows: top.map(function (nm) {
        var vals = cats.map(function (ct) { return r2(cell[nm + '\u0001' + ct] || 0); });
        return {
          k: nm, vals: vals,
          total: r2(vals.reduce(function (a, b) { return a + b; }, 0))
        };
      }),
      n: top.length, dim: dim, max: r2(mx)
    };
  }

  function dateRange(list) {
    var mn = null, mx = null;
    list.forEach(function (r) {
      if (!r.date) return;
      if (mn == null || r.date < mn) mn = r.date;
      if (mx == null || r.date > mx) mx = r.date;
    });
    return { from: mn, to: mx };
  }

  /* ---------- /api/board/data ---------- */
  function dataResp(sp) {
    var fy = sp.get('fy') || S.options.latestFy;
    var prevFy = prevOf(fy);
    var cur = (sp.get('cur') || 'RMB').toUpperCase();
    if (cur !== 'RM') cur = 'RMB';
    var rate = rateOf(cur);
    var f = readFilters(sp);

    var list = pickScope(sp, fy, f);
    var k0 = kpiOf(list);
    var kp = prevFy ? kpiOf(pick(prevFy, f)) : {};
    var daysList = list.filter(function (r) { return r.days != null; }).map(function (r) { return r.days; });
    var pDays = prevFy ? medianArr(pick(prevFy, f)
      .filter(function (r) { return r.days != null; })
      .map(function (r) { return r.days; })) : null;

    function yoy(a, b) { return (b == null || a == null) ? null : (a - b) / b; }
    var defs = [
      ['amount', 'Total Spend', 'money', k0.amount, kp.amount, null],
      ['cp', 'Centralised Spend', 'money', k0.cp, kp.cp, 'SS / Tender'],
      ['poSpend', 'PO Paid', 'money', k0.poPaid, kp.poPaid, 'Actually paid'],
      ['txn', 'Orders', 'int', k0.txn, kp.txn, null],
      ['suppliers', 'Suppliers', 'int', k0.suppliers, kp.suppliers, 'unique'],
      ['stores', 'Stores Covered', 'int', k0.stores, kp.stores, null],
      ['days', 'Median Cycle Time', 'days', medianArr(daysList), pDays, 'submit → approve']
    ];
    var kpi = defs.map(function (d) {
      return {
        k: d[0], label: d[1], fmt: d[2],
        v: num(d[3]), pv: d[4] == null ? null : num(d[4]),
        yoy: yoy(num(d[3]), num(d[4])), sub: d[5] || undefined
      };
    });

    var monthly = monthlyOf(list, sp.get('mLevel'));
    var prevLine = new Array(12).fill(0);
    if (prevFy) {
      pick(prevFy, f).forEach(function (r) {
        if (r.month >= 1 && r.month <= 12) prevLine[r.month - 1] += (r.amount || 0);
      });
    }
    monthly.prev = prevLine.map(function (v) { return r2(v); });

    var pareto = paretoOf(list);
    var catdetail = catdetailOf(list);
    var donut = donutOf(list);
    var methodDonut = donutOf(list, 'method', 'Unassigned');
    var top = topOf(list, 10);
    var cats = topCatsOf(list, 12, top.map(function (r) { return r.k; }), 'cat');
    var heat = heatOf(list, top.map(function (r) { return r.k; }), cats, 'cat');
    heat.n = 10;
    var rg = dateRange(list);

    return {
      fy: fy, prevFy: prevFy, cur: cur, rate: rate,
      range: rg,
      status: { txn: k0.txn, suppliers: k0.suppliers, stores: k0.stores },
      kpi: kpi, monthly: monthly, pareto: pareto, catdetail: catdetail, donut: donut, methodDonut: methodDonut,
      top: top, heat: heat, palette: S.palette,
      params: { fy: fy, prevFy: prevFy, cur: cur, rate: rate, cpMethods: CP },
      spec: {}
    };
  }

  /* ---------- /api/board/heat（供应商数量可选，与在线接口同口径） ---------- */
  function heatResp(sp) {
    var fy = sp.get('fy') || S.options.latestFy;
    var f = readFilters(sp);
    var n = parseInt(sp.get('n') || '10', 10) || 10;
    n = Math.min(Math.max(n, 3), 50);
    var list = pickScope(sp, fy, f);
    var top = topOf(list, n);
    var dim = sp.get('dim') === 'sub' ? 'sub' : 'cat';
    var cats = topCatsOf(list, dim === 'cat' ? 12 : 24, top.map(function (r) { return r.k; }), dim);
    var heat = heatOf(list, top.map(function (r) { return r.k; }), cats, dim);
    heat.n = n;
    return heat;
  }

  /* ---------- /api/board/top ---------- */
  function topResp(sp) {
    var fy = sp.get('fy') || S.options.latestFy;
    var f = readFilters(sp);
    return { fy: fy, rows: topOf(pickScope(sp, fy, f), 10), spec: {} };
  }

  /* ---------- /api/board/rows ---------- */
  var SORT_COL = {
    date: 'date', amount: 'amount', days: 'days', supplier: 'supplier',
    company: 'company', category: 'category', no: 'no', expense: 'expense'
  };
  function rowsWhere(sp, fy, agg) {
    var f = readFilters(sp);
    var q = (sp.get('q') || '').trim().toLowerCase();
    var out = rows.filter(function (r) {
      if (r.fy !== fy) return false;
      if (!pass(r, f)) return false;
      if (!q) return true;
      /* 公司聚合时只按公司/区域搜，不能拿单号筛行 */
      var hay = agg ? [r.company, r.region]
        : [r.no, r.supplier, r.company, r.category, r.dept, r.brand];
      for (var i = 0; i < hay.length; i++) {
        if (hay[i] && String(hay[i]).toLowerCase().indexOf(q) >= 0) return true;
      }
      return false;
    });
    return out;
  }
  function rowsResp(sp) {
    var fy = sp.get('fy') || S.options.latestFy;
    var page = Math.max(parseInt(sp.get('page') || '1', 10) || 1, 1);
    var size = Math.min(Math.max(parseInt(sp.get('size') || '50', 10) || 50, 10), 200);
    var sk = SORT_COL[sp.get('sort') || 'date'] || 'date';
    var dir = sp.get('dir') === 'asc' ? 1 : -1;
    var byCompany = (sp.get('by') || '') === 'company';
    var list = rowsWhere(sp, fy, byCompany).slice();

    /* by=company：与后端 /api/board/rows 一致，按「公司 + 区域」聚合 */
    if (byCompany) {
      var m = {}, seqK = [], totA = 0, totP = 0;
      list.forEach(function (r) {
        var cn = r.company == null || r.company === '' ? '—' : r.company;
        var rg = r.region == null || r.region === '' ? '—' : r.region;
        var key = cn + '\u0001' + rg, g = m[key];
        if (!g) {
          g = m[key] = { company: cn, region: rg, n: 0, sup: {},
                         amount: 0, poPaid: 0, dsum: 0, dn: 0, docs: [] };
          seqK.push(key);
        }
        g.n++;
        if (r.supplier) g.sup[r.supplier] = 1;
        g.amount += r.amount || 0;
        g.poPaid += r.poPaid || 0;
        if (r.days != null) { g.dsum += r.days; g.dn++; }
        /* 抽屉 Description 列：与在线 /api/board/rows 一致，逐单带说明（按日期倒序） */
        g.docs.push({ no: r.no, date: r.date, note: (r.note || '').trim(),
                      cat: r.deptcat || '', sub: r.cat1 || '' });
        totA += r.amount || 0;
        totP += r.poPaid || 0;
      });
      var ag = seqK.map(function (k) {
        var g = m[k];
        return {
          company: g.company, region: g.region, n: g.n,
          sup: Object.keys(g.sup).length,
          amount: r2(g.amount), poPaid: r2(g.poPaid),
          days: g.dn ? Math.round((g.dsum / g.dn) * 10) / 10 : null,
          docs: g.docs.sort(function (a, b) {
            var x = a.date || '', y = b.date || '';
            if (x !== y) return x < y ? 1 : -1;
            var p = a.no || '', q = b.no || '';
            return p < q ? -1 : (p > q ? 1 : 0);
          })
        };
      }).sort(function (a, b) {
        return (b.amount - a.amount) || (a.company < b.company ? -1 : 1);
      });
      return {
        total: ag.length, page: page, size: size, by: 'company',
        amount: r2(totA), poPaid: r2(totP),
        rows: ag.slice((page - 1) * size, page * size)
      };
    }

    list.sort(function (a, b) {
      var x = a[sk], y = b[sk];
      if (x == null && y == null) return cmpNo(a, b);
      if (x == null) return 1;
      if (y == null) return -1;
      if (x === y) return cmpNo(a, b);
      return (x < y ? -1 : 1) * dir;
    });
    function cmpNo(a, b) {
      var p = a.no == null ? '' : String(a.no), q2 = b.no == null ? '' : String(b.no);
      return p < q2 ? -1 : (p > q2 ? 1 : 0);
    }
    var amount = 0;
    list.forEach(function (r) { amount += (r.amount || 0); });
    var slice = list.slice((page - 1) * size, page * size).map(function (r) {
      return {
        no: r.no, date: r.date, company: r.company, region: r.region,
        brand: r.brand, dept: r.dept, category: r.category, expense: r.expense,
        method: r.method, supplier: r.supplier, amount: r.amount,
        days: r.days, budget: r.budget, level: r.level, poPaid: r.poPaid
      };
    });
    return { total: list.length, page: page, size: size, amount: r2(amount),
             poPaid: r2(list.reduce(function (s, r) { return s + (r.poPaid || 0); }, 0)),
             rows: slice };
  }

  /* ---------- /api/board/contracts ---------- */
  var C = S.contracts || [];
  var C_SORT = {
    contract: 0, supplier: 1, cv: 2, pa: 4, usage: 5,
    start: 6, expiry: 7, remain: 8, type: 9
  };
  function xlTextHit(rv, q, qop) {
    return qop === 'notcontains' ? rv.indexOf(q) < 0
      : qop === 'begins' ? rv.indexOf(q) === 0
      : qop === 'ends' ? rv.slice(-q.length) === q
      : qop === 'eq' ? rv === q
      : qop === 'neq' ? rv !== q
      : rv.indexOf(q) >= 0;
  }
  function contractWhere(sp) {
    var types = (sp.get('type') || '').split(',').filter(Boolean);
    var df = sp.get('df') || '', dt = sp.get('dt') || '';
    var q = (sp.get('q') || '').trim().toLowerCase();
    var sup = (sp.get('sup') || '').trim().toLowerCase();
    var sts = (sp.get('status') || '').split(',').filter(Boolean);
    return C.filter(function (r) {
      if (types.length && types.indexOf(r[9]) < 0) return false;
      if (df && (!r[6] || r[6] < df)) return false;
      if (dt && (!r[6] || r[6] > dt)) return false;
      if (q && !xlTextHit(String(r[0] || '').toLowerCase(), q, sp.get('qop') || 'contains')) return false;
      if (sup && !xlTextHit(String(r[1] || '').toLowerCase(), sup, sp.get('supop') || 'contains')) return false;
      if (sts.length) {
        var hit = sts.some(function (st) {
          return (st === 'expired' && r[8] < 0) ||
                 (st === 'expiring' && r[8] >= 0 && r[8] <= 90) ||
                 (st === 'active' && r[8] > 90);
        });
        if (!hit) return false;
      }
      return true;
    });
  }
  function contractsResp(sp) {
    var page = Math.max(parseInt(sp.get('page') || '1', 10) || 1, 1);
    var size = Math.min(Math.max(parseInt(sp.get('size') || '50', 10) || 50, 10), 200);
    var sk = C_SORT[sp.get('sort') || 'start'];
    if (sk == null) sk = 6;
    var dir = sp.get('dir') === 'asc' ? 1 : -1;
    var list = contractWhere(sp).slice();
    list.sort(function (a, b) {
      var x = a[sk], y = b[sk];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      if (x === y) return 0;
      return (x < y ? -1 : 1) * dir;
    });
    var cv = 0, pa = 0, expired = 0, expiring = 0, overrun = 0;
    list.forEach(function (r) {
      cv += (r[3] || 0);
      pa += (r[4] || 0);
      if (r[8] < 0) expired++;
      else if (r[8] <= 90) expiring++;
      if (r[5] != null && r[5] > 1) overrun++;
    });
    var types = {}, boundsMn = null, boundsMx = null;
    C.forEach(function (r) {
      var t = r[9] == null ? '' : r[9];
      types[t] = (types[t] || 0) + 1;
      if (r[6]) {
        if (boundsMn == null || r[6] < boundsMn) boundsMn = r[6];
        if (boundsMx == null || r[6] > boundsMx) boundsMx = r[6];
      }
    });
    var typeArr = Object.keys(types).map(function (k) { return { k: k, n: types[k] }; })
      .sort(function (a, b) { return b.n - a.n || (a.k < b.k ? -1 : 1); });
    var rowsOut = list.slice((page - 1) * size, page * size).map(function (r) {
      return {
        contract: r[0], supplier: r[1], cv: r[2], pa: r[4], usage: r[5],
        start: r[6], expiry: r[7], remain: r[8], type: r[9],
        supplier_en: r[10] || null
      };
    });
    return {
      total: list.length, page: page, size: size,
      summary: {
        n: list.length, cv: r2(cv), pa: r2(pa),
        usage: cv ? Math.round((pa / cv) * 10000) / 10000 : null,
        expired: expired, expiring: expiring, overrun: overrun
      },
      types: typeArr, bounds: { mn: boundsMn, mx: boundsMx },
      rows: rowsOut, spec: {}
    };
  }

  /* ---------- CSV ---------- */
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(header, body) {
    var out = [header.map(csvCell).join(',')];
    body.forEach(function (r) { out.push(r.map(csvCell).join(',')); });
    return out.join('\r\n');
  }
  function saveCsv(text, name) {
    var blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  /* ---------- Overview 导出：当前页面字段，且受当前筛选结果影响 ---------- */
  var EXP_DIMS = [
    ['no', 'No.'], ['date', 'Date'], ['month', 'Fiscal Month'],
    ['company', 'Company'], ['companyAbbr', 'Company Abbr.'],
    ['region', 'Region'], ['city', 'City'],
    ['brand', 'Brand'],
    ['deptcat', 'Category'], ['cat1', 'Sub-Cat.'],
    ['cat2', 'Insurance Cat.'], ['mtype', 'Marketing Type'],
    ['tri_internal', 'Internal'], ['tri_oemp', 'Principal'], ['tri_closed', 'Closed'],
    ['tri_pa', 'PA Appointed'], ['tri_vehicle', 'Vehicle'], ['tri_mkt', 'PA Marketing'],
    ['supplier', 'Supplier'], ['expense', 'Expense Type'],
    ['method', 'Procurement Method'],
    ['exr', 'Exemption Reason'], ['ssrr', 'Single Source Reason'],
    ['amount', 'PRPO Amount', 1], ['poPaid', 'PO Paid', 1],
    ['days', 'Days'], ['budget', 'Budget Type'],
    ['level', 'Supplier Category'], ['note', 'Note']
  ];
  var EXP_LABELS = {};
  EXP_DIMS.forEach(function (d) { EXP_LABELS[d[0]] = d[1]; });
  function expVal(r, k) {
    /* Fiscal Month 导出按 F2425 / F2526 / F2627（业务财年口径，不带 Y） */
    if (k === 'month') return r.fy ? 'F' + String(r.fy).slice(2) : '';
    /* Company 拆两列：中文名 + 英文简称，与在线导出一致 */
    if (k === 'company') return r.companyCn || S.companyMap[r.company] || r.company || '';
    if (k === 'companyAbbr') return r.company == null ? '' : r.company;
    if (k === 'exr') return r.method === 'SS-Exempt' ? (r.reason || '') : '';
    if (k === 'ssrr') return r.method === 'SS-Non Exempt' ? (r.reason || '') : '';
    if (k === 'tri_internal') return r.cat3 === '是' ? 'Yes' : 'No';
    if (k === 'tri_oemp') return r.oemp === '是' ? 'Yes' : 'No';
    if (k === 'tri_closed') return r.closed === '是' ? 'Yes' : 'No';
    if (k === 'tri_pa') return r.pa === '是' ? 'Yes' : 'No';
    if (k === 'tri_vehicle') return r.cat1 === '整车' ? 'Yes' : 'No';
    if (k === 'tri_mkt') return r.mtype === '厂家联合' ? 'Yes' : 'No';
    return r[k] == null || r[k] === -1 ? '' : r[k];
  }
  function exportDimKeys(list) {
    return EXP_DIMS.filter(function (d) {
      var k = d[0];
      for (var i = 0; i < list.length; i++) {
        var v = expVal(list[i], k);
        if (v != null && String(v).trim() !== '') return true;
      }
      return false;
    }).map(function (d) { return d[0]; });
  }
  function rowsData(sp) {
    var fy = sp.get('fy') || S.options.latestFy;
    var cur = (sp.get('cur') || 'RMB').toUpperCase() === 'RM' ? 'RM' : 'RMB';
    var rate = rateOf(cur);
    var sk = SORT_COL[sp.get('sort') || 'date'] || 'date';
    var dir = sp.get('dir') === 'asc' ? 1 : -1;
    var list = rowsWhere(sp, fy).slice();
    list.sort(function (a, b) {
      var x = a[sk], y = b[sk];
      if (x == null) return 1;
      if (y == null) return -1;
      if (x === y) return 0;
      return (x < y ? -1 : 1) * dir;
    });
    var rawFields = (sp.get('fields') || '').trim();
    if (rawFields) {
      var keys = rawFields === 'auto' ? exportDimKeys(list)
        : rawFields.split(',').filter(function (k) { return EXP_LABELS[k]; });
      var map = {};
      EXP_DIMS.forEach(function (d) { map[d[0]] = d; });
      var head = keys.map(function (k) {
        return EXP_LABELS[k] + (map[k][2] ? ' (' + cur + ')' : '');
      });
      var bodyF = list.map(function (r) {
        return keys.map(function (k) {
          var v = expVal(r, k);
          if (v === '' || map[k][2]) {
            return v === '' ? '' : Math.round((v / rate) * 100) / 100;
          }
          return v;
        });
      });
      return { head: head, body: bodyF, name: 'Procurement_View_' + fy + '_' + cur };
    }
    var body = list.map(function (r) {
      return [r.no, r.date, expVal(r, 'company'), r.company, r.region, r.brand, r.dept,
        r.category, r.expense, r.method, r.supplier,
        r.amount == null ? '' : Math.round((r.amount / rate) * 100) / 100,
        r.days, r.budget, r.level];
    });
    return {
      head: ['No.', 'Date', 'Company', 'Company Abbr.', 'Region', 'Brand', 'Department',
        'Category', 'Expense Type', 'Procurement Method', 'Supplier',
        'Amount (' + cur + ')', 'Days', 'Budget Type', 'Supplier Category'],
      body: body,
      name: 'Procurement_Detail_' + fy + '_' + cur
    };
  }
  function rowsCsv(sp) {
    var d = rowsData(sp);
    return { text: toCsv(d.head, d.body), name: d.name + '.csv' };
  }
  function contractsCsv(sp) {
    var cur = (sp.get('cur') || 'RMB').toUpperCase() === 'RM' ? 'RM' : 'RMB';
    var rate = rateOf(cur);
    var sk = C_SORT[sp.get('sort') || 'start'];
    if (sk == null) sk = 6;
    var dir = sp.get('dir') === 'asc' ? 1 : -1;
    var list = contractWhere(sp).slice();
    list.sort(function (a, b) {
      var x = a[sk], y = b[sk];
      if (x == null) return 1;
      if (y == null) return -1;
      if (x === y) return 0;
      return (x < y ? -1 : 1) * dir;
    });
    var body = list.map(function (r) {
      return [r[0], r[1],
        r[2] == null ? '' : Math.round((r[2] / rate) * 100) / 100,
        r[4] == null ? '' : Math.round((r[4] / rate) * 100) / 100,
        r[5] == null ? '' : Math.round(r[5] * 10000) / 100,
        r[6], r[7], r[8], r[9]];
    });
    return {
      text: toCsv(['Contract', 'Supplier', 'CV (' + cur + ')',
        'PA (' + cur + ')', 'Usage', 'Start Date', 'Expiry Date',
        'Remain Days', 'Type'], body),
      name: 'Framework_Agreements_' + cur + '.csv'
    };
  }

  window.__SNAP_DOWNLOAD__ = function (url) {
    var i = url.indexOf('?');
    var path = i < 0 ? url : url.slice(0, i);
    var sp = new URLSearchParams(i < 0 ? '' : url.slice(i + 1));
    var out = path.indexOf('contracts.csv') >= 0 ? contractsCsv(sp) : rowsCsv(sp);
    saveCsv(out.text, out.name);
  };
  /* 离线单文件 Excel 导出：复用 board.js 的零依赖 XLSX 写出（wrapText=0、固定行高） */
  window.__SNAP_XLSX__ = function (url) {
    var i = url.indexOf('?');
    var sp = new URLSearchParams(i < 0 ? '' : url.slice(i + 1));
    var d = rowsData(sp);
    if (window.__BOARD_SAVE_XLSX__) window.__BOARD_SAVE_XLSX__(d.head, d.body, d.name + '.xlsx');
    else window.__SNAP_DOWNLOAD__(url.replace('export.xlsx', 'export.csv'));
  };

  /* ---------- /api/board/detail + detail/values（Detail 大表格） ----------
     与在线接口同口径：财年 + 全局筛选 + 每列搜索/取值/区间，三级树全量行 + 全集合计。
     离线已内嵌 46k 行（ROW_COLS 里有 region/city/company/category/sub/cat1/cat2/cat3/
     deptcat/supplier/method/amount/poPaid），所以这里只是本地复算，不需要额外数据。 */
  var DETAIL_KEYS = ['region', 'city', 'company', 'deptcat', 'cat1', 'cat2', 'cat3',
                     'mtype', 'supplier', 'method', 'reason', 'note', 'date'];

  function detailPass(r, sp, fy, f, skip) {
    if (fy && r.fy !== fy) return false;
    for (var k in f) {
      if (f[k] && TRI_FIELD[k]) {
        if (!triPass(r, f, k)) return false;
        continue;
      }
      var field = FILTER_FIELD[k] || k;
      if (f[k].indexOf(r[field]) < 0) return false;
    }
    for (var i = 0; i < DETAIL_KEYS.length; i++) {
      var key = DETAIL_KEYS[i];
      if (key === skip) continue;
      var q = (sp.get('q_' + key) || '').toLowerCase();
      if (q) {
        var rv = String(r[key] == null ? '' : r[key]).toLowerCase();
        var qop = sp.get('qop_' + key) || 'contains';
        var hit = qop === 'notcontains' ? rv.indexOf(q) < 0
          : qop === 'begins' ? rv.indexOf(q) === 0
          : qop === 'ends' ? rv.slice(-q.length) === q
          : qop === 'eq' ? rv === q
          : qop === 'neq' ? rv !== q
          : rv.indexOf(q) >= 0;
        if (!hit) return false;
      }
      var raw = sp.get('f_' + key);
      if (raw) {
        var arr = null;
        try { arr = JSON.parse(raw); } catch (e) { arr = null; }
        if (arr && arr.length && arr.indexOf(String(r[key] == null ? '' : r[key])) < 0) return false;
      }
    }
    var mn = sp.get('min_amount'), mx = sp.get('max_amount');
    if (mn && Number(r.amount || 0) < Number(mn)) return false;
    if (mx && Number(r.amount || 0) > Number(mx)) return false;
    mn = sp.get('min_paid'); mx = sp.get('max_paid');
    var paid = r.poPaid || 0;
    if (mn && Number(paid) < Number(mn)) return false;
    if (mx && Number(paid) > Number(mx)) return false;
    return true;
  }

  function detailResp(sp) {
    /* 与在线接口同口径：给了 dateFrom/dateTo 就以日期为准，不再叠加财年 */
    var d1 = (sp.get('dateFrom') || '').trim(), d2 = (sp.get('dateTo') || '').trim();
    var dateOn = !!(d1 || d2);
    var fy = dateOn ? null : (sp.get('fy') || S.options.latestFy);
    var f = readFilters(sp);
    var cur = (sp.get('cur') || 'RMB').toUpperCase();
    var rate = cur === 'RM' ? 1.5 : 1;
    var list = rows.filter(function (r) { return detailPass(r, sp, fy, f, null); });
    /* 日期范围切片器：ISO 字符串闭区间比较即可 */
    if (dateOn) {
      list = list.filter(function (r) {
        return (!d1 || r.date >= d1) && (!d2 || r.date <= d2);
      });
    }
    var sa = 0, sp_ = 0;
    list.forEach(function (r) { sa += r.amount || 0; sp_ += r.poPaid || 0; });
    var field = { region: 'region', company: 'company', city: 'city',
                  deptcat: 'deptcat', cat1: 'cat1', cat2: 'cat2', cat3: 'cat3',
                  mtype: 'mtype', supplier: 'supplier', method: 'method', note: 'note',
                  date: 'date', amount: 'amount', paid: 'poPaid' };
    var sk = field[sp.get('sort') || 'amount'] || 'date';
    var dir = sp.get('dir') === 'asc' ? 1 : -1;
    list.sort(function (a, b) {
      var x = a[sk], y = b[sk];
      if (x == null) x = ''; if (y == null) y = '';
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), 'zh') * dir;
    });
    var out = list.map(function (r) {
      return {
        region: r.region || '', city: r.city || '', company: r.company || '',
        deptcat: r.deptcat || '', cat1: r.cat1 || '', cat2: r.cat2 || '', cat3: r.cat3 || '',
        mtype: r.mtype || '', oemp: r.oemp || '',
        supplier: r.supplier || '', method: r.method || '',
        note: r.note || '', date: r.date || '',
        amount: r2((r.amount || 0) / rate), paid: r2((r.poPaid || 0) / rate)
      };
    });
    var rmap = {}, ymap = {}, cmap = {};
    list.forEach(function (r) {
      var rk = r.region || '', yk = r.city || '', k = r.company || '';
      var ykey = rk + '\u0001' + yk, ck = rk + '\u0001' + k;
      var g = rmap[rk], y = ymap[ykey], h = cmap[ck];
      if (!g) g = rmap[rk] = { region: rk, n: 0, amount: 0, paid: 0 };
      if (!y) y = ymap[ykey] = { region: rk, city: yk, n: 0, amount: 0, paid: 0 };
      if (!h) h = cmap[ck] = { region: rk, city: yk, company: k, n: 0, amount: 0, paid: 0 };
      g.n++; g.amount += r.amount || 0; g.paid += r.poPaid || 0;
      y.n++; y.amount += r.amount || 0; y.paid += r.poPaid || 0;
      h.n++; h.amount += r.amount || 0; h.paid += r.poPaid || 0;
    });
    var rt = Object.keys(rmap).map(function (k) {
      var g = rmap[k];
      return { region: g.region, n: g.n, amount: r2(g.amount / rate), paid: r2(g.paid / rate) };
    }).sort(function (a, b) { return b.n - a.n; });
    var yt = Object.keys(ymap).map(function (k) {
      var y = ymap[k];
      return { region: y.region, city: y.city, n: y.n,
               amount: r2(y.amount / rate), paid: r2(y.paid / rate) };
    }).sort(function (a, b) { return b.n - a.n; });
    var ct = Object.keys(cmap).map(function (k) {
      var h = cmap[k];
      return { region: h.region, company: h.company, city: h.city, n: h.n,
               amount: r2(h.amount / rate), paid: r2(h.paid / rate) };
    }).sort(function (a, b) { return b.n - a.n; });
    return { rows: out, total: list.length,
             sums: { amount: r2(sa / rate), paid: r2(sp_ / rate) },
             regionTotals: rt, cityTotals: yt, companyTotals: ct,
             fy: fy, cur: cur, rate: rate,
             columns: DETAIL_KEYS.concat(['amount', 'paid']) };
  }

  /* GET /api/board/method-drill?method=SS-Exempt（采购方式饼图第二层） */
  function methodDrillResp(sp) {
    var mk = sp.get('method') || '';
    var fy = sp.get('fy') || S.options.latestFy;
    var f = readFilters(sp);
    var cur = (sp.get('cur') || 'RMB').toUpperCase();
    var rate = cur === 'RM' ? 1.5 : 1;
    var list = rows.filter(function (r) { return r.fy === fy && pass(r, f); });
    var all = methodDrillOf(list);
    if (!all[mk]) return { error: 'unknown method' };
    var o = all[mk];
    return { method: mk, reason: o.reason, rows: o.rows, total: o.total,
             fy: fy, cur: cur, rate: rate };
  }

  function detailValuesResp(sp) {
    var col = sp.get('col');
    if (DETAIL_KEYS.indexOf(col) < 0 || col === 'date') return [];   // 日期列没有取值列表
    var d1 = (sp.get('dateFrom') || '').trim(), d2 = (sp.get('dateTo') || '').trim();
    var fy = (d1 || d2) ? null : (sp.get('fy') || S.options.latestFy);
    var f = readFilters(sp);
    var q = (sp.get('q') || '').toLowerCase();
    var cnt = {};
    rows.forEach(function (r) {
      if (!detailPass(r, sp, fy, f, col)) return;
      if (d1 && r.date < d1) return;
      if (d2 && r.date > d2) return;
      var v = r[col] == null ? '' : String(r[col]);
      if (q && v.toLowerCase().indexOf(q) < 0) return;
      cnt[v] = (cnt[v] || 0) + 1;
    });
    return Object.keys(cnt).map(function (v) { return { v: v, n: cnt[v] }; })
      .sort(function (a, b) { return b.n - a.n || a.v.localeCompare(b.v, 'zh'); })
      .slice(0, 200);
  }

  /* GET /api/board/geo：地图气泡 + Category 同比（离线按行复算） */
  var GEO_LABELS = { prpo: 'PRPO Spend', paid: 'PO Paid',
                     micro: 'Micro Purchase', inadequate: 'SS - Inadequate Competition' };
  function geoVal(r, metric) {
    if (metric === 'paid') return r.poPaid || 0;
    if (metric === 'micro') return r.method === 'Micro' ? (r.amount || 0) : 0;
    if (metric === 'inadequate') return r.ssr === 'Inadequate Competition' ? (r.amount || 0) : 0;
    return r.amount || 0;
  }
  function geoAgg(list, metric, keyName) {
    var m = {}, meta = {}, loc = S.geoLoc || {};
    list.forEach(function (r) {
      var k = r[keyName] || 'Others';
      m[k] = (m[k] || 0) + geoVal(r, metric);
      if (keyName === 'company' && !meta[k]) meta[k] = loc[k] || {};
    });
    return { sums: m, meta: meta };
  }
  function geoRows(a, b, key, meta) {
    var keys = Object.keys(a).concat(Object.keys(b).filter(function (k) { return !(k in a); }));
    keys.sort(function (x, y) { return (a[y] || 0) - (a[x] || 0); });
    return keys.map(function (k) {
      var v = a[k] || 0, pv = b[k] || 0, o = {};
      o[key] = k; o.v = r2(v); o.pv = r2(pv);
      o.yoy = pv ? r2((v - pv) / pv) : null;
      if (meta) {
        var m = meta[k] || {};
        o.lng = m.lng; o.lat = m.lat; o.color = m.color;
        o.region = m.region; o.city = m.city; o.abbr = m.abbr;
      }
      return o;
    });
  }
  function geoResp(sp) {
    var metric = sp.get('metric') || 'prpo';
    if (!GEO_LABELS[metric]) metric = 'prpo';
    var fy = sp.get('fy') || S.options.latestFy, pfy = prevOf(fy);
    var cur = (sp.get('cur') || 'RMB').toUpperCase(), f = readFilters(sp);
    var list = pick(fy, f), plist = pfy ? pick(pfy, f) : [];
    var ca = geoAgg(list, metric, 'category').sums,
        cp = geoAgg(plist, metric, 'category').sums;
    /* 与在线一致：公司列表不吃 company 自身筛选，否则勾一家后列表只剩一家 */
    var fCo = {}, fCat = {}, k;
    for (k in f) {
      if (k !== 'company') fCo[k] = f[k];
      if (k !== 'category') fCat[k] = f[k];
    }
    var co = geoAgg(pick(fy, fCo), metric, 'company'),
        po = geoAgg(pfy ? pick(pfy, fCo) : [], metric, 'company').sums;
    var caAll = geoAgg(pick(fy, fCat), metric, 'category').sums,
        cpAll = geoAgg(pfy ? pick(pfy, fCat) : [], metric, 'category').sums;
    var categories = geoRows(ca, cp, 'cat');
    var companies = geoRows(co.sums, po, 'company', co.meta);
    /* 一家公司一个气泡，坐标直接取公司经纬度表（同城不合并） */
    var bubbles = companies.filter(function (r) {
      return r.lat != null && r.lng != null;
    });
    var tv = 0, pv = 0;
    Object.keys(ca).forEach(function (k) { tv += ca[k]; });
    Object.keys(cp).forEach(function (k) { pv += cp[k]; });
    return { metric: metric, label: GEO_LABELS[metric], fy: fy, pyFy: pfy,
             cur: cur, rate: rateOf(cur), fys: S.options.fy || [],
             total: { v: r2(tv), pv: r2(pv), yoy: pv ? r2((tv - pv) / pv) : null },
             categories: categories, categoriesAll: geoRows(caAll, cpAll, 'cat'),
             companies: companies, bubbles: bubbles };
  }

  /* ---------- /api/board/matrix（横向双色系大表，与在线同口径） ---------- */
  function enOf(k) {
    var s = String(k == null ? '' : k), out = s, i = s.indexOf('-');
    if (i > 1 && i < s.length - 2) {
      var head = s.slice(0, i).trim(), tail = s.slice(i + 1).trim();
      var zhH = /[\u4e00-\u9fa5]/.test(head), enH = /[A-Za-z]/.test(head);
      var zhT = /[\u4e00-\u9fa5]/.test(tail), enT = /[A-Za-z]/.test(tail);
      if (zhH && enT && !zhT) out = tail;
      else if (enH && zhT && !zhH) out = head;
    }
    return (S.enFix && S.enFix[out]) || out;
  }
  function supOf(r) {
    return r.supplier == null || r.supplier === '' ? 'Unassigned' : r.supplier;
  }
  function sumObj(o) {
    var s = 0; for (var k in o) s += o[k]; return s;
  }
  function matrixResp(sp) {
    var fys = sp.getAll('fy').filter(function (x) { return x; });
    if (!fys.length) fys = [S.options.latestFy];
    var f = readFilters(sp);
    var n = parseInt(sp.get('n') || '10', 10) || 10;
    n = Math.min(Math.max(n, 3), 50);
    var list = rows.filter(function (r) { return fys.indexOf(r.fy) >= 0 && pass(r, f); });
    var supTot = {}, mx = 0;
    list.forEach(function (r) {
      var s = supOf(r);
      supTot[s] = (supTot[s] || 0) + (r.amount || 0);
    });
    var cols = Object.keys(supTot).sort(function (a, b) {
      return supTot[b] - supTot[a] || (a < b ? -1 : 1);
    }).slice(0, n).map(function (k) {
      return { k: k, en: enOf(k), total: r2(supTot[k]) };
    });
    var names = cols.map(function (c) { return c.k; });
    var out = { cols: cols, rows: [], n: n, max: 0 };
    if (!names.length) return out;
    var catOk = sp.getAll('cat').filter(Boolean), subOk = sp.getAll('sub').filter(Boolean);
    var rmap = {}, cell = {};
    list.forEach(function (r) {
      var s = supOf(r);
      if (names.indexOf(s) < 0) return;
      var cat = r.deptcat == null || r.deptcat === '' ? 'Unassigned' : r.deptcat;
      var sub = r.cat1 == null || r.cat1 === '' ? 'Unassigned' : r.cat1;
      if (catOk.length && catOk.indexOf(cat) < 0) return;
      if (subOk.length && subOk.indexOf(sub) < 0) return;
      var key = cat + '\u0001' + sub;
      if (!rmap[key]) rmap[key] = { cat: cat, k: sub, cell: {} };
      rmap[key].cell[s] = (rmap[key].cell[s] || 0) + (r.amount || 0);
      cell[s + '\u0001' + sub] = rmap[key].cell[s];
      if (cell[s + '\u0001' + sub] > mx) mx = cell[s + '\u0001' + sub];
    });
    var rowdefs = Object.keys(rmap).map(function (k) { return rmap[k]; })
      .sort(function (a, b) { return sumObj(b.cell) - sumObj(a.cell) || (a.k < b.k ? -1 : 1); })
      .slice(0, 60);
    out.rows = rowdefs.map(function (r) {
      return { cat: r.cat, k: r.k,
               vals: names.map(function (nm) { return r2(r.cell[nm] || 0); }),
               total: r2(sumObj(r.cell)) };
    });
    out.max = r2(mx);
    return out;
  }

  /* ---------- fetch 垫片 ---------- */
  var _fetch = window.fetch ? window.fetch.bind(window) : null;
  var PREFIX = '/api/board/';

  window.fetch = function (url, opt) {
    var u = String(url || '');
    var at = u.indexOf(PREFIX);
    if (at < 0) return _fetch ? _fetch(url, opt) : Promise.reject(new Error('offline'));
    var rest = u.slice(at + PREFIX.length);
    var qi = rest.indexOf('?');
    var path = qi < 0 ? rest : rest.slice(0, qi);
    var sp = new URLSearchParams(qi < 0 ? '' : rest.slice(qi + 1));
    var out;
    if (path === 'options') out = S.options;
    else if (path === 'data') out = dataResp(sp);
    else if (path === 'top') out = topResp(sp);
    else if (path === 'heat') out = heatResp(sp);
    else if (path === 'matrix') out = matrixResp(sp);
    else if (path === 'rows') out = rowsResp(sp);
    else if (path === 'contracts') out = contractsResp(sp);
    else if (path === 'detail') out = detailResp(sp);
    else if (path === 'detail/values') out = detailValuesResp(sp);
    else if (path === 'method-drill') out = methodDrillResp(sp);
    else if (path === 'geo') out = geoResp(sp);
    else out = {};
    return Promise.resolve(new Response(JSON.stringify(out), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    }));
  };
})();
