/**
 * Detail 大表格检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/detail_table_check.js
 *
 * 盯住：13 列（含 PRPO 说明）与每列排序/搜索/筛选、合计与筛选全集一致、数值列区间、
 *       区域→城市→公司→业务类别→业务子类别→明细 默认全折叠、无分页、币种换算、切页后全局筛选仍能刷新表格。
 *       期望值一律从 API 现场取。
 */
const puppeteer = require('puppeteer-core');
const BASE = process.env.BOARD_BASE || 'http://127.0.0.1:5000';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
function chk(name, ok, detail) {
  if (ok) { pass++; console.log('  OK  ' + name); }
  else { fail++; console.log('  XX  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
async function waitFor(page, fn, timeout, label, arg) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await page.evaluate(fn, arg)) return true;
    await sleep(150);
  }
  throw new Error('timeout: ' + label);
}
const num = s => Number(String(s).replace(/[^\d.-]/g, ''));
const metaNum = s => Number(String(s).split(' ')[0].replace(/,/g, ''));
/* 逐级展开 Company 树到单据明细（区域→城市→公司→业务类别→业务子类别） */
async function expandDtLevels(page) {
  const seq = [
    ['#dtTbl tr.dt-group .dt-toggle', '#dtTbl tbody tr.dt-city'],
    ['#dtTbl tr.dt-city .dt-toggle', '#dtTbl tbody tr.dt-company'],
    ['#dtTbl tr.dt-company .dt-toggle', '#dtTbl tbody tr.dt-deptcat'],
    ['#dtTbl tr.dt-deptcat .dt-toggle', '#dtTbl tbody tr.dt-subcat'],
    ['#dtTbl tr.dt-subcat .dt-toggle', '#dtTbl tbody tr.dt-child']
  ];
  for (const [btn, row] of seq) {
    await page.evaluate(s => document.querySelector(s).click(), btn);
    await waitFor(page, s => document.querySelectorAll(s).length > 0, 10000, 'expand ' + btn, row);
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('response', r => { if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' +
    decodeURIComponent(r.url().replace(BASE, ''))); });
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 140)); });
  try {
    await page.setViewport({ width: 1920, height: 1100 });
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0, 15000, 'charts');
    await page.click('.pg-tab[data-page="detail"]');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr').length > 0, 12000, 'detail rows');

    console.log('=== 1. 表头与合计 ===');
    const base = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?sort=amount&dir=desc');
      return r.json();
    });
    const head = await page.evaluate(() => [...document.querySelectorAll('#dtTbl thead th')].map(th => ({
      text: th.textContent.trim(),
      sort: !!th.querySelector('.dt-sort'), funnel: !!th.querySelector('.dt-funnel'),
      width: Math.round(th.getBoundingClientRect().width)
    })));
    console.log('    ' + JSON.stringify(head.map(h => [h.text, h.width])));
    chk('十二列：去掉 Method/Reason（及旧 Category/Sub-Category 与 Internal Purchase），保险类别后加市场活动类型',
      head.length === 12 &&
      ['Region', 'City', 'Company', 'Category', 'Sub-Cat.',
       'Insurance Cat.', 'Marketing Type', 'Supplier',
       'Note', 'Date', 'PRPO Amount (RMB)', 'PO Paid (RMB)']
        .every((t, i) => head[i].text.indexOf(t) === 0), head);
    /* 日期列：ISO 文本（此刻表格默认全折叠，直接查 API 更干净） */
    const dCol = await page.evaluate(async () => {
      const j = await (await fetch('/api/board/detail?sort=date&dir=desc')).json();
      const ds = j.rows.map(r => r.date || '');
      return { all: ds.length, iso: ds.every(v => /^\d{4}-\d{2}-\d{2}$/.test(v)),
               first: ds[0], desc: ds[0] >= ds[ds.length - 1] };
    });
    chk('Date 列全为 ISO 日期且可按日期排序', dCol.iso && !!dCol.first && dCol.desc, dCol);
    /* City 列：dash_po.City_cn，公司→城市 1:1；公司分组行也带城市 */
    const cityApi = await page.evaluate(async () => {
      const j = await (await fetch('/api/board/detail?sort=amount&dir=desc')).json();
      const byCo = {};
      j.rows.forEach(r => { if (!byCo[r.company]) byCo[r.company] = r.city; });
      return { n: new Set(j.rows.map(r => r.city)).size,
               blank: j.rows.filter(r => !r.city).length,
               coCity: j.companyTotals.every(r => !!r.city && byCo[r.company] === r.city),
               columns: j.columns.indexOf('city'),
               cityTotals: (j.cityTotals || []).length };
    });
    chk('City 列有值、公司→城市 1:1、companyTotals 带城市、cityTotals 齐全、columns 顺序',
      cityApi.n > 5 && cityApi.blank === 0 && cityApi.coCity &&
      cityApi.columns === 1 && cityApi.cityTotals > 5, cityApi);
    /* 业务类别/业务子类别/2/3 都可按取值筛选；旧 Category/Sub-Category 已从 Detail 列移除 */
    const catApi = await page.evaluate(async () => {
      /* 市场活动类型「厂家联合」16 单均为内部采购，放开 internal 与 mkt 才能验到取值 */
      const sw = '&internal=include&mkt=include';
      const j = await (await fetch('/api/board/detail?sort=amount&dir=desc' + sw)).json();
      const keys = ['deptcat', 'cat1', 'cat2', 'mtype', 'cat3'];
      const out = {};
      for (const k of keys) {
        const vs = await (await fetch('/api/board/detail/values?col=' + k + sw)).json();
        out[k] = {
          nonempty: j.rows.filter(r => !!r[k]).length,
          vals: [...new Set(j.rows.map(r => r[k] || ''))].filter(Boolean).sort(),
          opts: (Array.isArray(vs) ? vs : []).map(v => v.v).filter(Boolean).sort(),
          colIdx: j.columns.indexOf(k)
        };
      }
      out.removed = {
        category: j.columns.indexOf('category'), sub: j.columns.indexOf('sub')
      };
      out.noFy = j.columns.indexOf('fy') < 0;
      return out;
    });
    chk('业务类别→子类别→保险类别→市场活动类型→Internal（columns 3-7）均可筛选；旧两列已移除、FY 仍不显示',
      catApi.noFy && catApi.removed.category < 0 && catApi.removed.sub < 0 &&
      catApi.deptcat.nonempty > 0 && catApi.cat1.nonempty > 0 &&
      catApi.cat2.nonempty > 0 && catApi.mtype.nonempty > 0 && catApi.cat3.nonempty > 0 &&
      ['deptcat', 'cat1', 'cat2', 'mtype', 'cat3'].every((k, i) =>
        catApi[k].colIdx === 3 + i &&
        JSON.stringify(catApi[k].vals) === JSON.stringify(catApi[k].opts)), catApi);
    /* 表头短名后 1600 视口下全部完整显示，不再出现省略号截断 */
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll('#dtTbl thead .dt-sort')]
        .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()));
    chk('12 个表头在视口下全部完整（无省略号截断）', clipped.length === 0, clipped);
    chk('每个表头都有排序与筛选入口', head.every(h => h.sort && h.funnel), head);
    /* 11-26：筛选入口从一枚淡到看不见的 ▾ 字形换成 18px 描边方块 + 矢量漏斗 */
    chk('筛选入口是 18px 描边按钮 + 矢量漏斗图标', await page.evaluate(() => {
      const a = [...document.querySelectorAll('#dtTbl thead .dt-funnel')];
      return a.length === 12 && a.every(b => {
        const r = b.getBoundingClientRect();
        return !!b.querySelector('svg') && Math.round(r.width) === 18 &&
          Math.round(r.height) === 18 && b.textContent.trim() === '';
      });
    }));
    chk('无分页条', await page.evaluate(() => !document.getElementById('dtPager')));
    const shown = await page.evaluate(() => ({
      meta: document.getElementById('dtMeta').textContent,
      footCells: [...document.querySelectorAll('#dtTbl tfoot td')].map(e => e.textContent.trim())
    }));
    console.log('    ' + JSON.stringify(shown) + ' api total=' + base.total);
    chk('行数与 API 一致', metaNum(shown.meta) === base.total, shown);
    chk('合计 = 筛选全集（不是当前页）',
      Math.abs(num(shown.footCells[10]) - base.sums.amount) < 0.05 &&
      Math.abs(num(shown.footCells[11]) - base.sums.paid) < 0.05,
      { foot: shown.footCells, sums: base.sums });

    console.log('=== 1b. 五级树默认全折叠 ===');
    const grp = await page.evaluate(() => ({
      regions: document.querySelectorAll('#dtTbl tbody tr.dt-group').length,
      cities: document.querySelectorAll('#dtTbl tbody tr.dt-city').length,
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      deptcats: document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length,
      subcats: document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      glyph: document.querySelector('#dtTbl .dt-toggle').textContent.trim(),
      subTotal: document.querySelector('#dtTbl tr.dt-group td:nth-child(3)').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(grp));
    chk('区域行数 = API regionTotals 且默认 + 号全折叠',
      grp.regions === base.regionTotals.length && grp.glyph === '+' &&
      grp.cities === 0 && grp.companies === 0 && grp.deptcats === 0 &&
      grp.subcats === 0 && grp.children === 0 && /¥/.test(grp.subTotal), grp);
    const dtRegions = await page.evaluate(() => [...document.querySelectorAll('#dtTbl tr.dt-group')]
      .map(e => e.dataset.region));
    const expectRegions = base.regionTotals.slice().sort((a, b) => b.amount - a.amount).map(r => r.region);
    chk('区域按采购额降序（大的在上）', JSON.stringify(dtRegions) === JSON.stringify(expectRegions),
      { actual: dtRegions, expect: expectRegions });

    /* 找一个有多个城市的小区域展开，避免渲染上千行 */
    const target = base.regionTotals.slice().sort((a, b) => a.n - b.n)[0].region;
    const cyCount = base.cityTotals.filter(r => r.region === target).length;
    await page.evaluate(r => document.querySelector('#dtTbl tr.dt-group[data-region="' +
      CSS.escape(r) + '"] .dt-toggle').click(), target);
    await waitFor(page, r => document.querySelectorAll('#dtTbl tbody tr.dt-city').length > 0,
      8000, 'expand region', target);
    await page.evaluate(r => window.__targetRegion = r, target);
    const lvl2 = await page.evaluate(() => ({
      glyph: document.querySelector('#dtTbl tr.dt-group[data-region="' + CSS.escape(window.__targetRegion) +
        '"] .dt-toggle').textContent.trim(),
      cities: document.querySelectorAll('#dtTbl tbody tr.dt-city').length,
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      subTotal: document.querySelector('#dtTbl tr.dt-city td:nth-child(4)').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(lvl2) + ' expect cities=' + cyCount);
    chk('展开区域后出现城市行（城市仍折叠）', lvl2.glyph === '−' &&
      lvl2.cities === cyCount && lvl2.companies === 0 && lvl2.children === 0 && /¥/.test(lvl2.subTotal), lvl2);
    const cityFit = await page.evaluate(() => {
      const tds = [...document.querySelectorAll('#dtTbl tr.dt-city')].map(tr => tr.children[1]);
      return { n: tds.length, clipped: tds.filter(td => td.scrollWidth > td.clientWidth + 1)
        .map(td => td.textContent.trim()) };
    });
    chk('City 列宽度足够，城市名完整显示（无省略号截断）',
      cityFit.n > 0 && cityFit.clipped.length === 0, cityFit);
    const dtCities = await page.evaluate(() => [...document.querySelectorAll('#dtTbl tr.dt-city')]
      .map(e => e.dataset.city));
    const expCities = base.cityTotals.filter(r => r.region === target)
      .sort((a, b) => b.amount - a.amount).map(r => r.city);
    chk('城市按采购额降序（大的在上）', JSON.stringify(dtCities) === JSON.stringify(expCities),
      { actual: dtCities, expect: expCities });

    /* 展开一个城市 → 公司行 */
    const cyTarget = await page.evaluate(() => document.querySelector('#dtTbl tr.dt-city').dataset.city);
    const coCount = base.companyTotals.filter(r => r.region === target && r.city === cyTarget).length;
    await page.click('#dtTbl tr.dt-city .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-company').length > 0,
      8000, 'expand city');
    const lvl2b = await page.evaluate(() => ({
      glyph: document.querySelector('#dtTbl tr.dt-city .dt-toggle').textContent.trim(),
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      subTotal: document.querySelector('#dtTbl tr.dt-company td:nth-child(5)').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(lvl2b) + ' expect companies=' + coCount);
    chk('展开城市后出现公司行（公司仍折叠）', lvl2b.glyph === '−' &&
      lvl2b.companies === coCount && lvl2b.children === 0 && /¥/.test(lvl2b.subTotal), lvl2b);

    const coKey = await page.evaluate(() => document.querySelector('#dtTbl tr.dt-company .dt-toggle').dataset.toggleCompany);
    const coRow = base.companyTotals.find(r => (r.region || '') + '\u0001' + (r.company || '') === coKey);
    await page.click('#dtTbl tr.dt-company .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length > 0,
      8000, 'expand company');
    const lvl4 = await page.evaluate(() => {
      const ths = [...document.querySelectorAll('#dtTbl thead th')];
      const co = document.querySelector('#dtTbl tr.dt-company');
      const dp = document.querySelector('#dtTbl tr.dt-deptcat');
      const r = ths[3].getBoundingClientRect(), b = dp.querySelector('.dt-toggle').getBoundingClientRect();
      return {
        glyph: co.querySelector('.dt-toggle').textContent.trim(),
        deptcats: document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length,
        subcats: document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length,
        children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
        sumOrders: [...document.querySelectorAll('#dtTbl tr.dt-deptcat .dt-gn')]
          .reduce((a, e) => a + Number(String(e.textContent).replace(/[^\d]/g, '')), 0),
        dpBtn: b.left, col: { left: r.left, right: r.right },
        subTotal: dp.children[5].textContent.trim()
      };
    });
    console.log('    ' + JSON.stringify(lvl4) + ' expect orders=' + (coRow && coRow.n));
    chk('展开公司出业务类别行（带 + 号、对齐 Business Category 列），合计=公司单数',
      lvl4.glyph === '−' && lvl4.deptcats > 0 && lvl4.subcats === 0 && lvl4.children === 0 &&
      lvl4.sumOrders === (coRow ? coRow.n : -1) &&
      lvl4.dpBtn >= lvl4.col.left - 1 && lvl4.dpBtn < lvl4.col.right && /¥/.test(lvl4.subTotal), lvl4);

    await page.click('#dtTbl tr.dt-deptcat .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length > 0,
      8000, 'expand deptcat');
    const lvl5 = await page.evaluate(() => {
      const ths = [...document.querySelectorAll('#dtTbl thead th')];
      const dp = document.querySelector('#dtTbl tr.dt-deptcat');
      const sb = document.querySelector('#dtTbl tr.dt-subcat');
      const r = ths[4].getBoundingClientRect(), b = sb.querySelector('.dt-toggle').getBoundingClientRect();
      return {
        glyph: dp.querySelector('.dt-toggle').textContent.trim(),
        subcats: document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length,
        children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
        sumOrders: [...document.querySelectorAll('#dtTbl tr.dt-subcat .dt-gn')]
          .reduce((a, e) => a + Number(String(e.textContent).replace(/[^\d]/g, '')), 0),
        dpOrders: Number((dp.querySelector('.dt-gn').textContent || '').replace(/[^\d]/g, '')),
        sbBtn: b.left, col: { left: r.left, right: r.right },
        subTotal: sb.children[6].textContent.trim()
      };
    });
    chk('展开业务类别出业务子类别行（带 + 号、对齐 Business Sub-category 列），合计=类别单数',
      lvl5.glyph === '−' && lvl5.subcats > 0 && lvl5.children === 0 &&
      lvl5.sumOrders === lvl5.dpOrders &&
      lvl5.sbBtn >= lvl5.col.left - 1 && lvl5.sbBtn < lvl5.col.right && /¥/.test(lvl5.subTotal), lvl5);

    await page.click('#dtTbl tr.dt-subcat .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-child').length > 0,
      8000, 'expand subcat');
    const lvl6 = await page.evaluate(() => {
      const parseMoney = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      const sb = document.querySelector('#dtTbl tr.dt-subcat');
      const kids = [...document.querySelectorAll('#dtTbl tbody tr.dt-child')];
      const c0 = [...kids[0].children].map(td => td.textContent.trim());
      return {
        glyph: sb.querySelector('.dt-toggle').textContent.trim(),
        children: kids.length,
        subOrders: Number((sb.querySelector('.dt-gn').textContent || '').replace(/[^\d]/g, '')),
        subAmount: parseMoney(sb.children[6].textContent),
        sum: kids.reduce((a, tr) => a + parseMoney(tr.children[10].textContent), 0),
        tdCount: c0.length,
        blankFirst5: kids.every(tr => [...tr.children].slice(0, 5).every(td => td.textContent.trim() === ''))
      };
    });
    chk('展开业务子类别出明细行，条数=子类别单数、金额合计=子类别行、12 列且前 5 列留空',
      lvl6.glyph === '−' && lvl6.children === lvl6.subOrders &&
      Math.abs(lvl6.sum - lvl6.subAmount) < 0.05 &&
      lvl6.tdCount === 12 && lvl6.blankFirst5, lvl6);

    await page.click('#dtTbl tr.dt-subcat .dt-toggle');
    await sleep(120);
    chk('再点业务子类别 + 收起明细行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-child').length === 0));
    await page.click('#dtTbl tr.dt-deptcat .dt-toggle');
    await sleep(120);
    chk('再点业务类别 + 收起子类别行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length === 0));
    await page.click('#dtTbl tr.dt-company .dt-toggle');
    await sleep(120);
    chk('再点公司 + 收起业务类别行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length === 0));
    await page.click('#dtTbl tr.dt-city .dt-toggle');
    await sleep(120);
    chk('再点城市 + 收起公司行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-company').length === 0));
    await page.evaluate(r => document.querySelector('#dtTbl tr.dt-group[data-region="' +
      CSS.escape(r) + '"] .dt-toggle').click(), target);
    await sleep(120);
    chk('再点区域 + 收起城市行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-city').length === 0));

    console.log('=== 1b2. 表头工具条：展开全部 / 收起全部 ===');
    const xb = await page.evaluate(() => {
      const bar = document.getElementById('dtXbar');
      if (!bar) return null;
      const r = bar.getBoundingClientRect();
      const head = document.querySelector('#dtTbl thead').getBoundingClientRect();
      return { btns: [...bar.querySelectorAll('.xbtn')].map(b => b.textContent.trim()),
               aboveTable: Math.round(r.bottom) <= Math.round(head.top) + 1,
               inScrollBox: !!bar.closest('.dt-wrap') };
    });
    chk('表格上方有 Expand all / Collapse all 两个按钮（在滚动容器外，不被吸顶表头盖住）',
      !!xb && xb.btns.join('|') === 'Expand all|Collapse all' && xb.aboveTable && !xb.inScrollBox, xb);
    await page.evaluate(() => document.querySelectorAll('#dtXbar .xbtn')[0].click());
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length > 0,
      10000, 'expand all');
    const allOn = await page.evaluate(() => ({
      regions: document.querySelectorAll('#dtTbl tbody tr.dt-group').length,
      cities: document.querySelectorAll('#dtTbl tbody tr.dt-city').length,
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      deptcats: document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length,
      subcats: document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      rows: document.querySelectorAll('#dtTbl tbody tr').length,
      plus: [...document.querySelectorAll('#dtTbl .dt-toggle')].filter(b => b.textContent.trim() === '+').length
    }));
    console.log('    ' + JSON.stringify(allOn));
    /* 一次性铺 6,200 行明细会卡死主线程，Expand all 只展到业务类别层 */
    chk('Expand all 展开到业务类别层（区域/城市/公司/业务类别/子类别标题全开，明细行不展开）',
      allOn.cities > 0 && allOn.companies > 0 && allOn.deptcats > 0 && allOn.subcats > 0 &&
      allOn.children === 0 &&
      allOn.rows === allOn.regions + allOn.cities + allOn.companies + allOn.deptcats + allOn.subcats &&
      allOn.rows < 2000 &&
      /* 只剩子类别行的 +（明细未展开） */
      allOn.plus === allOn.subcats, allOn);
    const tExpand = await page.evaluate(() => new Promise(res => {
      document.querySelectorAll('#dtXbar .xbtn')[1].click();
      const t0 = performance.now();
      document.querySelectorAll('#dtXbar .xbtn')[0].click();
      requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t0))));
    }));
    console.log('    expand all took ' + tExpand + 'ms');
    chk('Expand all 不阻塞（< 1200ms，1611 行分组标题一次展开，此前 5,892 行需数秒）',
      tExpand < 1200, tExpand);
    await page.evaluate(() => document.querySelectorAll('#dtXbar .xbtn')[1].click());
    await sleep(400);
    chk('Collapse all：只剩区域行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-group').length > 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-company').length === 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-deptcat').length === 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-subcat').length === 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-child').length === 0));

    console.log('=== 1c. 说明列（单行省略 + 悬停浮窗给全文 + 搜索） ===');
    /* 重新逐级展开到明细行 */
    await expandDtLevels(page);

    const noteCell = await page.evaluate(() => {
      const td = document.querySelector('#dtTbl tr.dt-child td.dt-note');
      if (!td) return null;
      const cs = getComputedStyle(td);
      return {
        text: td.textContent.trim(), tip: td.getAttribute('data-tip') || '',
        ellipsis: cs.textOverflow, nowrap: cs.whiteSpace,
        clipped: td.scrollWidth > td.clientWidth + 1,
        idx: [...td.parentElement.children].indexOf(td)
      };
    });
    console.log('    ' + JSON.stringify(noteCell));
    chk('明细行有说明列（第 9 列，Supplier 与 Date 之间）', !!noteCell && noteCell.idx === 8, noteCell);
    chk('说明单行 + 省略号（不会被长文本撑开）', !!noteCell &&
      noteCell.ellipsis === 'ellipsis' && noteCell.nowrap === 'nowrap', noteCell);
    chk('data-tip 给全文（长于可见文字）', !!noteCell &&
      noteCell.tip.length > 0 && noteCell.tip.length >= noteCell.text.replace(/…/g, '').length, noteCell);

    /* 悬停浮窗：说明格鼠标移入 → #dtTip 显示全文、落在视口内、移出即收起 */
    const tip1 = await page.evaluate(() => {
      const td = document.querySelector('#dtTbl tr.dt-child td.dt-note');
      td.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      return td.getAttribute('data-tip');
    });
    await sleep(260);
    const tipShown = await page.evaluate(() => {
      const el = document.querySelector('#dtTip');
      if (!el || el.hidden) return null;
      const r = el.getBoundingClientRect();
      return { text: el.textContent, w: Math.round(r.width), h: Math.round(r.height),
               inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
               panel: getComputedStyle(el).position };
    });
    chk('悬停说明格弹出浮窗（fixed，落在视口内）', !!tipShown &&
      tipShown.panel === 'fixed' && tipShown.w > 0 && tipShown.inView, tipShown);
    chk('浮窗给的是整段说明（与 data-tip 一致）', !!tipShown && tipShown.text === tip1,
      tipShown && { got: (tipShown.text || '').length, want: (tip1 || '').length });
    await page.evaluate(() => {
      document.querySelector('#dtTbl').dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    });
    await sleep(120);
    const tipHidden = await page.evaluate(() => {
      const el = document.querySelector('#dtTip');
      return !el || el.hidden;
    });
    chk('鼠标移出表格后浮窗收起', tipHidden);

    /* 搜索：关键词现场挑一个「确实能收窄」的（说明里「采购」几乎条条都有） */
    const probe = await page.evaluate(async (cands) => {
      const out = [];
      for (const c of cands) {
        const r = await fetch('/api/board/detail?q_note=' + encodeURIComponent(c));
        out.push({ k: c, n: (await r.json()).total });
      }
      return out;
    }, ['抖音', '报废', '续约', '保险', '脚垫', '展厅']);
    const hit = probe.find(x => x.n > 0 && x.n < base.total) || { k: '抖音', n: 0 };
    const kw = hit.k, expectNote = hit.n;
    console.log('    keyword probe=' + JSON.stringify(probe));
    chk('说明搜索在 API 上确实收窄', expectNote > 0 && expectNote < base.total,
      { kw, expectNote, total: base.total });
    await page.click('#dtTbl thead .dt-funnel[data-col="note"]');
    await waitFor(page, () => !!document.querySelector('#dtPop [data-f=search]'), 5000, 'note pop');
    chk('说明列浮层只有搜索框（不拉 4 万种取值）', await page.evaluate(() =>
      !!document.querySelector('#dtPop [data-f=search]') &&
      !document.querySelector('#dtPop .dt-list')));
    await page.type('#dtPop [data-f=search]', kw);
    await page.click('#dtPop [data-act=ok]');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent
      .split(' ')[0].replace(/,/g, '')) === t, 12000, 'note filtered', expectNote);
    chk('说明搜索后行数 = API 口径', await page.evaluate(t => Number(
      document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) === t, expectNote));
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent
      .split(' ')[0].replace(/,/g, '')) === t, 12000, 'note reset', base.total);
    /* 收起 1c 里手工展开的各级，恢复默认全折叠（后面要断言这一点） */
    for (const sel of ['#dtTbl tr.dt-subcat .dt-toggle', '#dtTbl tr.dt-deptcat .dt-toggle',
                       '#dtTbl tr.dt-company .dt-toggle', '#dtTbl tr.dt-city .dt-toggle']) {
      await page.evaluate(s => { const e = document.querySelector(s); if (e) e.click(); }, sel);
      await sleep(100);
    }
    await sleep(150);
    await page.evaluate(r => {
      const g = document.querySelector('#dtTbl tr.dt-group[data-region="' +
        CSS.escape(r) + '"] .dt-toggle');
      if (g && g.textContent.trim() === '−') g.click();
    }, target);
    await sleep(300);

    await sleep(350);
    console.log('=== 2. 排序 ===');
    await page.evaluate(() => document.querySelector('#dtTbl thead [data-sort="company"]').click());
    await waitFor(page, () => {
      const a = document.querySelector('[data-sort="company"] .dt-arrow');
      return !!a && a.textContent === '↑';
    }, 8000, 'sort asc');
    const sorted = await page.evaluate(() => ({
      arrow: (document.querySelector('[data-sort="company"] .dt-arrow') || {}).textContent || '',
      first: document.querySelector('#dtTbl tr.dt-group td').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(sorted));
    chk('点表头切换排序方向（组仍全折叠）', sorted.arrow === '↑' && await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-child').length === 0), sorted);

    console.log('=== 3. 文本列筛选（取值 + 搜索）===');
    /* 业务类别列：与 Region 同一套取值勾选面板 */
    await page.click('#dtTbl thead .dt-funnel[data-col="deptcat"]');
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list label').length > 0, 8000, 'deptcat values');
    const subPop = await page.evaluate(() => ({
      n: document.querySelectorAll('#dtPop .dt-list label').length,
      head: [...document.querySelectorAll('#dtPop .xl-item')].map(e => e.textContent.trim()).join(' | '),
      ok: !!document.querySelector('#dtPop [data-act=ok]')
    }));
    chk('业务类别列头有 Excel 取值面板（可勾选，不是只搜索）',
      subPop.n > 0 && /Category.*清除筛选器/.test(subPop.head) && subPop.ok, subPop);
    await page.click('#dtMeta');
    await sleep(200);
    await page.click('#dtTbl thead .dt-funnel[data-col="region"]');
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list label').length > 0, 8000, 'region values');
    const picked = await page.evaluate(() => {
      const l = document.querySelector('#dtPop .dt-list label');
      return { v: l.querySelector('input').value, n: Number(l.querySelector('i').textContent.replace(/,/g, '')) };
    });
    await page.click('#dtPop .dt-list label input');
    await page.click('#dtPop [data-act=ok]');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) < t,
      8000, 'filter applied', base.total);
    const filtered = await page.evaluate(() => ({
      meta: document.getElementById('dtMeta').textContent,
      regions: [...new Set([...document.querySelectorAll('#dtTbl tbody tr.dt-group [data-toggle-region]')].map(e => e.dataset.toggleRegion))],
      on: document.querySelectorAll('.dt-funnel.on').length
    }));
    console.log('    ' + JSON.stringify(picked) + ' -> ' + JSON.stringify(filtered));
    chk('取值筛选生效且列头高亮', filtered.regions.length === 1 &&
      filtered.regions[0] === picked.v && metaNum(filtered.meta) === picked.n && filtered.on === 1, filtered);

    await page.click('#dtTbl thead .dt-funnel[data-col="region"]');
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list label').length > 1, 8000, 'region reopen');
    chk('重开浮层候选全量且保留已勾选、显示「添加到筛选器」',
      await page.evaluate(() => document.querySelectorAll('#dtPop .dt-list label').length === 5 &&
        document.querySelectorAll('#dtPop .dt-list input:checked').length === 1 &&
        !!document.querySelector('#dtPop .xl-add:not([hidden])')));
    await page.type('#dtPop [data-f="search"]', '西区');
    await waitFor(page, () => {
      const ls = [...document.querySelectorAll('#dtPop .dt-list label')];
      return ls.length > 0 && ls.every(l => l.querySelector('input').value.indexOf('西区') >= 0);
    }, 8000, 'search 西区');
    const searchList = await page.evaluate(() => ({
      vals: [...document.querySelectorAll('#dtPop .dt-list label')].map(l => l.querySelector('input').value),
      meta: document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')
    }));
    chk('搜索框只过滤候选列表（不改变已生效筛选）',
      searchList.vals.length >= 1 && searchList.vals.every(v => v.indexOf('西区') >= 0) &&
      searchList.meta === String(picked.n), searchList);
    await page.click('#dtPop .xl-add input');   // 取消追加 → 替换原筛选
    await page.click('#dtPop [data-act=all]');
    await page.click('#dtPop [data-act=ok]');
    await waitFor(page, () => {
      const rs = [...new Set([...document.querySelectorAll('#dtTbl tbody tr.dt-group [data-toggle-region]')]
        .map(e => e.dataset.toggleRegion))];
      return rs.length === 1 && rs[0] === '西区';
    }, 8000, 'filter 西区 applied');
    chk('「选择所有搜索结果」+ 替换筛选命中西区', true);

    /* 表头列筛选要显示在顶部固定栏（用户 11-30：筛了供应商却没显示） */
    const colChip = await page.evaluate(() => {
      const c = document.getElementById('dtChips');
      return {
        text: c.textContent.replace(/\s+/g, ' ').trim(),
        has: !!c.querySelector('button[data-k=dtcol][data-col=region]'),
        hidden: document.getElementById('dtFbarEmpty').hidden,
        w: Math.round(c.querySelector('.chip-v').getBoundingClientRect().width)
      };
    });
    chk('表头筛选在固定栏显示为可移除 chip',
      colChip.has && /Region/.test(colChip.text) && /西区/.test(colChip.text) &&
      colChip.hidden && colChip.w <= 261, colChip);
    await page.evaluate(() => document.querySelector('#dtChips button[data-k=dtcol][data-col=region]').click());
    await waitFor(page, () => !document.querySelector('#dtChips button[data-k=dtcol]') &&
      !document.querySelector('.dt-funnel.on'), 8000, 'dtcol chip clear');
    chk('点固定栏 × 清除列筛选', true);

    console.log('=== 3b. 表头取值全选 ===');
    await page.click('#dtReset');
    await sleep(700);
    await page.click('#dtTbl thead .dt-funnel[data-col="region"]');
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list label').length > 0, 8000, 'dt values');
    const dtAll = await page.evaluate(() => ({
      btn: !!document.querySelector('#dtPop [data-act="all"]'),
      total: document.querySelectorAll('#dtPop .dt-list label').length
    }));
    await page.click('#dtPop [data-act="all"]');
    const dtSel = await page.evaluate(() => document.querySelectorAll('#dtPop .dt-list input:checked').length);
    console.log('    ' + JSON.stringify(dtAll) + ' checked=' + dtSel);
    chk('Detail 表头 (选择所有搜索结果) 全选当前取值', dtAll.btn && dtSel === dtAll.total, { dtAll, dtSel });
    await page.click('#dtPop [data-act="ok"]');
    await sleep(400);
    await page.click('#dtTbl thead .dt-funnel[data-col="region"]');
    await page.click('#dtPop [data-act="clear"]');
    await sleep(400);

    console.log('=== 4. 数值列区间筛选 ===');
    await page.click('#dtReset');
    await sleep(700);
    await page.click('#dtTbl thead .dt-funnel[data-col="amount"]');
    await page.type('#dtPop [data-f="min"]', '1000000');
    await page.click('#dtPop [data-act="ok"]');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) < t,
      8000, 'range applied', base.total);
    const rangedMeta = await page.evaluate(() => ({
      meta: document.getElementById('dtMeta').textContent,
      on: document.querySelectorAll('.dt-funnel.on').length
    }));
    console.log('    ' + JSON.stringify(rangedMeta));
    chk('金额下限生效', rangedMeta.on === 1 && metaNum(rangedMeta.meta) > 0, rangedMeta);
    /* 展开一个区域 + 公司验证筛选结果金额 */
    const rr = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?min_amount=1000000'); return (await r.json()).regionTotals;
    });
    const small = rr.slice().sort((a, b) => a.n - b.n)[0].region;
    await page.evaluate(v => document.querySelector('#dtTbl tr.dt-group[data-region="' + CSS.escape(v) +
      '"] .dt-toggle').click(), small);
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-city').length > 0, 8000, 'range city');
    await page.click('#dtTbl tr.dt-city .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-company').length > 0, 8000, 'range company');
    await page.click('#dtTbl tr.dt-company .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tr.dt-deptcat').length > 0, 8000, 'range deptcat');
    await page.click('#dtTbl tr.dt-deptcat .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tr.dt-subcat').length > 0, 8000, 'range subcat');
    await page.click('#dtTbl tr.dt-subcat .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tr.dt-child').length > 0, 8000, 'range rows');
    chk('筛选后明细金额均 ≥ 下限', await page.evaluate(() =>
      [...document.querySelectorAll('#dtTbl tr.dt-child td:nth-child(11)')]
        .every(e => Number(String(e.textContent).replace(/[^\d.-]/g, '')) >= 1000000)));
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) === t,
      8000, 'reset filters', base.total);
    chk('Clear filters 复原', metaNum(await page.evaluate(() =>
      document.getElementById('dtMeta').textContent)) === base.total);

    console.log('=== 4b. 日期范围切片器 ===');
    const latestFy0 = await page.evaluate(async () =>
      (await (await fetch('/api/board/options')).json()).latestFy);
    chk('Detail 有日期范围切片器', await page.evaluate(() =>
      !!document.getElementById('dtFrom') && !!document.getElementById('dtTo')));
    /* 所有筛选控制都在侧栏：财年多选 + 日期拖动条/手输，各页独立、默认最新财年 */
    const fyUi0 = await page.evaluate((lf) => ({
      inSidebar: ['#fySel', '#dtFy', '#supFy', '#catFy', '#dtFrom', '#dtTo', '#supFrom', '#catFrom']
        .every(s => !!document.querySelector('#sideFbar ' + s)),
      inCard: !!document.querySelector('#pgDetail .card-h #dtFy') ||
              !!document.querySelector('#pgSupplier .card-h #supFy') ||
              !!document.querySelector('#pgCategory .card-h #catFy'),
      dtFy: document.getElementById('dtFy').value,
      supFy: document.getElementById('supFy').value,
      catFy: document.getElementById('catFy').value,
      topFy: document.getElementById('fySel').value,
      checked: [...document.querySelectorAll('#fyMulti input:checked')].map(x => x.value)
    }), latestFy0);
    chk('Company / Suppliers / Category 财年选择统一在侧栏且各页独立，默认最新财年',
      fyUi0.inSidebar && !fyUi0.inCard && fyUi0.dtFy === latestFy0 &&
      fyUi0.supFy === latestFy0 && fyUi0.catFy === latestFy0 &&
      fyUi0.topFy === latestFy0 && fyUi0.checked.join() === latestFy0, fyUi0);
    const expect = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?dateFrom=2026-11-01&dateTo=2026-11-15');
      return (await r.json()).total;
    });
    await page.evaluate(() => {
      const f = document.getElementById('dtFrom'), t = document.getElementById('dtTo');
      f.value = '2026-11-01'; f.dispatchEvent(new Event('change', { bubbles: true }));
      t.value = '2026-11-15'; t.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(page, n => Number(document.getElementById('dtMeta')
      .textContent.split(' ')[0].replace(/,/g, '')) === n,
      12000, 'date range', expect).catch(() => {});
    const dateMeta = metaNum(await page.evaluate(() =>
      document.getElementById('dtMeta').textContent));
    chk('日期范围生效（行数=接口同区间）', dateMeta === expect && dateMeta < base.total,
      { dateMeta, expect, all: base.total });
    const fyOnDate = await page.evaluate(() => ({
      dtFy: document.getElementById('dtFy').value,
      supFy: document.getElementById('supFy').value
    }));
    chk('设日期范围后只清本页表头财年（日期优先、不叠加；Suppliers 页不受影响）',
      fyOnDate.dtFy === '' && fyOnDate.supFy !== '', fyOnDate);
    chk('Detail 改日期不影响 Overview 的顶部财年（Detail 页隐藏财年选择器，值保持最新财年）',
      await page.evaluate((lf) => {
        const s = document.getElementById('fySel');
        return s.value === lf && s.closest('.sel').hidden;
      }, latestFy0), await page.$eval('#fySel', e => e.value));

    /* 侧栏 chips 显示日期范围；点 × 清日期，不改其它筛选 */
    const fbar = await page.evaluate(() => {
      const c = document.getElementById('dtChips');
      return {
        inSidebar: !!document.querySelector('#sideFbar #dtChips'),
        chipText: c.textContent.replace(/\s+/g, ' ').trim(),
        dateChip: !!c.querySelector('button[data-k=dtrange]'),
        drFrom: document.getElementById('drFrom').value,
        drTo: document.getElementById('drTo').value
      };
    });
    chk('侧栏显示本页日期范围 chip 并同步日期切片器',
      fbar.inSidebar && fbar.dateChip && /2026-11-01/.test(fbar.chipText) &&
      /2026-11-15/.test(fbar.chipText) && fbar.drFrom === '2026-11-01' && fbar.drTo === '2026-11-15',
      fbar);
    await page.evaluate(() => document.querySelector('#dtChips button[data-k=dtrange]').click());
    await waitFor(page, () => !document.querySelector('#dtChips button[data-k=dtrange]'), 8000, 'dt date chip clear');
    const dtDateCleared = await page.evaluate(async () => {
      const fyRange = (await (await fetch('/api/board/options')).json()).fyRange || {};
      const rg = fyRange.FY2627 || {};
      return {
        from: document.getElementById('dtFrom').value,
        to: document.getElementById('dtTo').value,
        expFrom: rg.from, expTo: rg.to,
        hasDate: document.getElementById('sideDateSlicer').dataset.hasDate
      };
    });
    chk('侧栏 × 清除日期回到默认财年、日期跟随财年且保留本页其它筛选',
      dtDateCleared.from === dtDateCleared.expFrom &&
      dtDateCleared.to === dtDateCleared.expTo &&
      dtDateCleared.hasDate === '0', dtDateCleared);

    const xyr = await page.evaluate(async () => {
      const a = await (await fetch('/api/board/detail?dateFrom=2026-03-01&dateTo=2026-09-30')).json();
      const b = await (await fetch('/api/board/detail?fy=FY2627&dateFrom=2026-07-01&dateTo=2026-09-30')).json();
      return { all: a.total, inFy: b.total };
    });
    chk('日期范围可跨财年（指定日期时不再叠加财年）', xyr.all > xyr.inFy * 1.5, xyr);

    /* 日期框的 min/max 必须是**全库**范围：取当前财年范围会让浏览器直接拒绝跨财年输入 */
    const bounds = await page.evaluate(async () => {
      const o = await (await fetch('/api/board/options')).json();
      return { min: document.getElementById('dtFrom').min,
               max: document.getElementById('dtFrom').max,
               gFrom: o.range.from, gTo: o.range.to };
    });
    chk('日期框可选范围是全库（不受财年限制）',
      bounds.min === bounds.gFrom && bounds.max === bounds.gTo, bounds);

    /* 两次 change 之间留一拍：连发会被 loadDetail 的 pending/queued 合并成一次请求 */
    await page.evaluate(() => {
      const f = document.getElementById('dtFrom');
      f.value = '2025-03-01'; f.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(350);
    await page.evaluate(() => {
      const t = document.getElementById('dtTo');
      t.value = '2026-09-30'; t.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const crossWant = await page.evaluate(async () =>
      (await (await fetch('/api/board/detail?dateFrom=2025-03-01&dateTo=2026-09-30')).json()).total);
    await waitFor(page, n => Number(document.getElementById('dtMeta')
      .textContent.split(' ')[0].replace(/,/g, '')) === n,
      12000, 'cross fy range', crossWant).catch(() => {});
    const crossGot = await page.evaluate(() => ({
      from: document.getElementById('dtFrom').value,
      to: document.getElementById('dtTo').value,
      fy: document.getElementById('fySel').value,
      dtFy: document.getElementById('dtFy').value,
      rows: Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''))
    }));
    chk('跨财年区间可以写入（值不被 min/max 挡回，表头财年保持空）',
      crossGot.from === '2025-03-01' && crossGot.to === '2026-09-30' &&
      crossGot.fy === latestFy0 && crossGot.dtFy === '' && crossGot.rows === crossWant,
      { crossGot, crossWant });
    /* 顶部财年只属 Overview：Detail 清日期回到自己的默认最新财年，不改顶部财年 */
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta')
      .textContent.split(' ')[0].replace(/,/g, '')) === t,
      8000, 'reset date', base.total).catch(() => {});
    const fyRangeAll = await page.evaluate(async () =>
      (await (await fetch('/api/board/options')).json()).fyRange);
    const latestRg = fyRangeAll[latestFy0] || {};
    const dtClear = await page.evaluate((lf) => {
      const s = document.getElementById('fySel');
      return {
        from: document.getElementById('dtFrom').value,
        to: document.getElementById('dtTo').value,
        fy: s.value, hidden: s.closest('.sel').hidden,
        dtFy: document.getElementById('dtFy').value,
        rows: Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''))
      };
    }, latestFy0);
    chk('Detail Clear filters 清空日期后回到最新财年且日期跟随财年、不改顶部财年',
      dtClear.from === latestRg.from && dtClear.to === latestRg.to &&
      dtClear.fy === latestFy0 && dtClear.hidden &&
      dtClear.dtFy === latestFy0 && dtClear.rows === base.total, dtClear);
    /* 表头财年选择 → 只填本页日期框；与 Suppliers 页、顶部财年互不影响 */
    const fys = await page.$$eval('#dtFy option', o => o.map(x => x.value).filter(Boolean));
    const fyOther = fys.find(v => v !== latestFy0);
    if (fyOther) {
      const wantRg = fyRangeAll[fyOther] || {};
      const wantFyRows = await page.evaluate(async (fy) =>
        (await (await fetch('/api/board/detail?fy=' + encodeURIComponent(fy))).json()).total, fyOther);
      await page.select('#dtFy', fyOther);
      await waitFor(page, n => Number(document.getElementById('dtMeta')
        .textContent.split(' ')[0].replace(/,/g, '')) === n,
        15000, 'detail fy switch', wantFyRows).catch(() => {});
      const fyPicked = await page.evaluate(() => ({
        dtFy: document.getElementById('dtFy').value,
        supFy: document.getElementById('supFy').value,
        from: document.getElementById('dtFrom').value,
        to: document.getElementById('dtTo').value,
        supFrom: document.getElementById('supFrom').value,
        supTo: document.getElementById('supTo').value,
        chip: document.getElementById('dtChips').textContent.replace(/\s+/g, ' ').trim(),
        topFy: document.getElementById('fySel').value,
        rows: Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''))
      }));
      chk('Detail 表头选财年 → 只填本页日期框（跟随财年、不生成日期 chip），Suppliers 页与顶部财年不变',
        fyPicked.dtFy === fyOther &&
        fyPicked.from === wantRg.from && fyPicked.to === wantRg.to &&
        fyPicked.supFy !== fyOther && fyPicked.supFrom === '' && fyPicked.supTo === '' &&
        fyPicked.chip === '' &&
        fyPicked.topFy === latestFy0 && fyPicked.rows === wantFyRows, { fyPicked, wantRg, wantFyRows });
      await page.click('#dtReset');
      await waitFor(page, t => Number(document.getElementById('dtMeta')
        .textContent.split(' ')[0].replace(/,/g, '')) === t,
        8000, 'reset after fy', base.total).catch(() => {});
    }
    /* 选顶部财年 → 只改 Overview；进 Detail 仍是默认最新财年范围、日期框不被改写 */
    const fysTop = await page.$$eval('#fySel option', o => o.map(x => x.value).filter(Boolean));
    if (fyOther) {
      await page.click('.pg-tab[data-page="overview"]');
      await sleep(400);
      await page.select('#fySel', fyOther);
      await sleep(1800);
      await page.click('.pg-tab[data-page="detail"]');
      await sleep(900);
      const dec = await page.evaluate(() => {
        const s = document.getElementById('fySel');
        return {
          fyTop: s.value, hidden: s.closest('.sel').hidden,
          from: document.getElementById('dtFrom').value,
          to: document.getElementById('dtTo').value,
          rows: Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')),
          meta: document.getElementById('dtMeta').textContent.trim()
        };
      });
      chk('顶部财年只影响 Overview：选 FY 后 Detail 仍按最新财年默认范围（日期跟随本页财年）',
        dec.hidden && dec.fyTop === fyOther && dec.from === latestRg.from && dec.to === latestRg.to &&
        dec.rows === base.total && dec.meta.indexOf(latestRg.from) >= 0, dec);
      await page.click('.pg-tab[data-page="overview"]');
      await sleep(400);
      await page.select('#fySel', latestFy0);
      await sleep(1600);
      await page.click('.pg-tab[data-page="detail"]');
      await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr').length > 0, 12000, 'back to detail');
      await sleep(600);
    }

    console.log('=== 5. 币种 ===');
    const rmbFirst = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?sort=region&dir=asc'); return (await r.json()).regionTotals[0].amount;
    });
    await page.click('#curSeg button[data-cur="RM"]');
    await waitFor(page, () => document.querySelector('#dtTbl thead th:nth-child(11)').textContent.indexOf('(RM)') >= 0,
      8000, 'currency RM');
    const rmFirst = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?sort=region&dir=asc&cur=RM'); return (await r.json()).regionTotals[0].amount;
    });
    console.log('    RMB ' + rmbFirst + ' -> RM ' + rmFirst);
    chk('币种切换同步刷新 Detail（RMB/1.5）', Math.abs(rmFirst - rmbFirst / 1.5) < 0.05, { rmbFirst, rmFirst });

    console.log('=== Detail 独立三段式开关：PA Appointed 默认 Include、其余 Exclude、不与 Overview 联动 ===');
    const dtCap = await page.evaluate(() => {
      const cap = document.querySelector('#dtToggles .tri-capsule'), b = cap.getBoundingClientRect();
      return { n: cap.querySelectorAll('.tri-item').length, w: Math.round(b.width),
        clip: [...cap.querySelectorAll('.tri-btn,.tri-name')]
          .filter(e => e.scrollWidth > e.clientWidth + 1).length };
    });
    const dtPills = await page.evaluate(() =>
      [...document.querySelectorAll('#dtToggles .tri-item')].map(b => ({
        k: b.dataset.dtgl, mode: b.dataset.mode,
        on: b.querySelector('.tri-btn.on').textContent.trim()
      })));
    chk('Detail 有六枚独立三段式开关（PA Appointed 默认 Include，其余 Exclude）',
      dtPills.length === 6 &&
      dtPills.map(x => x.k).join(',') === 'internal,oemp,closed,pa,vehicle,mkt' &&
      dtPills.every(x => (x.k === 'pa' ? x.mode === 'include' && x.on === 'Include'
        : x.mode === 'exclude' && x.on === 'Exclude')), dtPills);
    chk('Detail 六枚开关同处一个大胶囊且无裁切',
      dtCap.n === 6 && dtCap.w >= 180 && dtCap.clip === 0, dtCap);
    const dtMeta0 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    const dtSet = (k, v) => page.evaluate(({ kk, vv }) =>
      document.querySelector('#dtToggles .tri-item[data-dtgl=' + kk + '] [data-v=' + vv + ']').click(),
    { kk: k, vv: v });
    await dtSet('internal', 'include');
    await waitFor(page, () =>
      document.querySelector('#dtToggles .tri-item[data-dtgl=internal]').dataset.mode === 'include',
      8000, 'dt internal include');
    await waitFor(page, a => document.getElementById('dtMeta').textContent.trim() !== a,
      10000, 'dt internal refresh', dtMeta0);
    const dtMeta1 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    chk('Detail 开关切换后明细数据变化', dtMeta1 !== dtMeta0, [dtMeta0, dtMeta1]);
    const ovMode = await page.evaluate(() =>
      document.querySelector('#fbarCapsule .tri-item[data-tgl=internal]').dataset.mode);
    chk('Overview 开关不联动', ovMode === 'exclude', ovMode);
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=overview]').click());
    await sleep(600);
    chk('切回 Overview 后仍 Exclude', await page.evaluate(() =>
      document.querySelector('#fbarCapsule .tri-item[data-tgl=internal]').dataset.mode === 'exclude'));
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=detail]').click());
    await sleep(400);
    await dtSet('internal', 'exclude');
    await sleep(700);
    /* PA Appointed 在 Detail 页独立生效：默认 Include，拨到 Exclude 才剔除命中项，不动 Overview */
    const paMeta0 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    await dtSet('pa', 'exclude');
    await waitFor(page, () =>
      document.querySelector('#dtToggles .tri-item[data-dtgl=pa]').dataset.mode === 'exclude',
      8000, 'dt pa exclude');
    await waitFor(page, a => document.getElementById('dtMeta').textContent.trim() !== a,
      10000, 'dt pa refresh', paMeta0);
    const paMeta1 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    chk('Detail PA Appointed 独立生效（Exclude，Overview 仍 Include）',
      paMeta1 !== paMeta0 && await page.evaluate(() =>
        document.querySelector('#fbarCapsule .tri-item[data-tgl=pa]').dataset.mode === 'include'),
      { paMeta0, paMeta1 });
    await dtSet('pa', 'include');
    await sleep(500);

    /* ---- 独立页签：By Supplier（结构与 Detail 页一致） ---- */
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=supplier]').click());
    await page.waitForSelector('#supTbl tr.sup-group', { timeout: 12000 });
    /* 前面药丸切换触发的 Detail 重取可能还在路上：等到 By Supplier 与 Detail 主表同源同数再断言 */
    await waitFor(page, () => {
      const dm = document.getElementById('dtMeta').textContent.trim();
      const n = Number(dm.split(' ')[0].replace(/,/g, ''));
      const sm = document.getElementById('supMeta').textContent.trim();
      const o = Number((sm.split('·')[1] || '').replace(/[^0-9]/g, ''));
      return n > 0 && o === n;
    }, 12000, 'sup synced with detail').catch(() => {});
    await sleep(150);
    const supInfo = await page.evaluate(() => {
      const card = document.getElementById('supCard');
      const page = document.getElementById('pgSupplier');
      const fbar = document.querySelector('#sideFbar .side-pane[data-pane=supplier]');
      const parseMoney = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      const groups = [...document.querySelectorAll('#supTbl tr.sup-group')].map(tr => {
        const cells = [...tr.children];
        return {
          key: tr.getAttribute('data-sup'),
          name: tr.querySelector('.sup-name').textContent.trim(),
          title: tr.querySelector('.sup-name').title,
          orders: tr.querySelector('.sup-gn').textContent.trim(),
          colspan0: cells[0].colSpan,
          cells: cells.length,
          amount: parseMoney(cells[2].textContent),
          paid: parseMoney(cells[3].textContent)
        };
      });
      const wrap = document.querySelector('#supCard .sup-wrap');
      const dtFbar = document.querySelector('#sideFbar .side-pane[data-pane=detail]');
      const dtCard = document.querySelector('#pgDetail > .dt-card:not(.sup-card)');
      const ds = el => el ? getComputedStyle(el) : null;
      return {
        onPage: !page.hidden && document.getElementById('pgDetail').hidden &&
          window.BoardPages.current() === 'supplier',
        /* 结构与 Detail 页一致：固定筛选栏 + 卡片头（日期/元信息/Export/Clear）+ xbar + 滚动表区 */
        fbarBefore: !!fbar && !!card && !fbar.hidden &&
          fbar.getBoundingClientRect().right <= card.getBoundingClientRect().left + 1,
        fbarLikeDetail: !!fbar && !!dtFbar && fbar.className === dtFbar.className &&
          !!document.querySelector('#sideFbar #supToggles .tri-item[data-dtgl]') &&
          !!document.getElementById('supChips') &&
          !!document.getElementById('supFrom') && !!document.getElementById('supTo') &&
          !!document.querySelector('#supCard .card-h #supMeta') &&
          !!document.querySelector('#supCard #supXbar') &&
          !!document.querySelector('#supCard .sup-wrap #supPop') &&
          ds(fbar).display === 'flex' && ds(dtFbar).display === 'none' &&
          ds(card).flexDirection === ds(dtCard).flexDirection,
        panelH: Math.round(card.getBoundingClientRect().height),
        vh: window.innerHeight,
        heads: [...document.querySelectorAll('#supTbl thead th')].map(e => e.textContent.trim()),
        groups,
        childCount: document.querySelectorAll('#supTbl tr.sup-child').length,
        hasPager: !!document.getElementById('supPager'),
        meta: document.getElementById('supMeta').textContent.trim(),
        scrollable: wrap.scrollHeight > wrap.clientHeight + 1,
        overflowX: wrap.scrollWidth - wrap.clientWidth
      };
    });
    const ordersOf = t => Number((String(t).split('·')[1] || '').replace(/[^0-9]/g, ''));
    const supMetaSuppliers = Number(supInfo.meta.split(' ')[0].replace(/,/g, ''));
    chk('By Supplier 独立页签（#pgSupplier，Detail 页不再包含它），结构与 Detail 页一致',
      supInfo.onPage && supInfo.fbarBefore && supInfo.fbarLikeDetail &&
      supInfo.panelH > supInfo.vh - 260, [supInfo.onPage, supInfo.fbarBefore, supInfo.fbarLikeDetail,
        supInfo.panelH, supInfo.vh]);
    chk('By Supplier 9 列（去掉 Internal/Manufacturer，保险类别后加市场活动类型），Supplier 在最左',
      supInfo.heads.length === 9 &&
      supInfo.heads[0] === 'Supplier' &&
      supInfo.heads[1] === 'Category' &&
      supInfo.heads[2] === 'Sub-Cat.' &&
      supInfo.heads[3] === 'Insurance Cat.' &&
      supInfo.heads[4] === 'Marketing Type' &&
      supInfo.heads[5] === 'Note' && supInfo.heads[6] === 'Date' &&
      /^PRPO Amount/.test(supInfo.heads[7]) && /^PO Paid/.test(supInfo.heads[8]),
      supInfo.heads);
    chk('By Supplier 无分页、按采购金额降序：首屏只渲染前 80 家（轻 DOM），底部提示可继续加载',
      !supInfo.hasPager && supInfo.groups.length === 80 &&
      supMetaSuppliers > 80 &&
      supInfo.groups.every((g, i) => i === 0 || supInfo.groups[i - 1].amount >= g.amount) &&
      supInfo.groups.every(g => g.cells === 4 && g.colspan0 === 2 && /^\d[\d,]* orders$/.test(g.orders)) &&
      supInfo.childCount === 0 && supInfo.scrollable && supInfo.overflowX <= 0 &&
      await page.evaluate((total) => {
        const m = document.getElementById('supMore');
        return !m.hidden &&
          m.textContent.indexOf('Showing 80 of') >= 0 &&
          m.textContent.indexOf(total.replace(/\B(?=(\d{3})+(?!\d))/g, ',')) >= 0;
      }, String(supMetaSuppliers)), [supInfo.groups.length, supMetaSuppliers, supInfo.childCount]);
    await page.evaluate(() => document.getElementById('supMore').click());
    await sleep(200);
    const supMoreNext = await page.evaluate(() => {
      const gs = [...document.querySelectorAll('#supTbl tr.sup-group')];
      const amt = tr => Number(tr.children[2].textContent.replace(/[^0-9.-]/g, ''));
      return {
        n: gs.length,
        sorted: gs.every((g, i) => i === 0 || amt(gs[i - 1]) >= amt(g)),
        more: document.getElementById('supMore').textContent
      };
    });
    chk('点击底部提示再追加下一批 80 家（仍按金额降序，不换页）',
      supMoreNext.n === 160 && supMoreNext.sorted &&
      supMoreNext.more.indexOf('Showing 160 of') >= 0, supMoreNext);
    chk('By Supplier 默认不展开（明细行懒加载不进 DOM）、有 Expand all / Collapse all',
      await page.evaluate(() => {
        const gs = [...document.querySelectorAll('#supTbl tr.sup-group')];
        return gs.length > 0 && gs.every(x => x.querySelector('.sup-toggle').textContent === '+') &&
          !document.getElementById('supPager') &&
          !!document.getElementById('supXbar') &&
          [...document.querySelectorAll('#supXbar .xbtn')].map(b => b.textContent.trim()).join('|') ===
            'Expand all|Collapse all';
      }));

    /* 三级折叠：供应商 → 业务类别 → 业务子类别，每级都有 +/− 号 */
    const firstGroupKey = supInfo.groups[0].key;
    const firstGroupTitle = supInfo.groups[0].title;
    await page.evaluate(() => document.querySelector('#supTbl tr.sup-group .sup-toggle').click());
    await sleep(180);
    const supOpen1 = await page.evaluate((key) => {
      const parseMoney = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      const g = document.querySelector('#supTbl tr.sup-group');
      const cats = [...document.querySelectorAll('#supTbl tr.sup-cat')];
      return {
        cats: cats.length,
        sameGroup: cats.length > 0 && cats.every(tr => tr.getAttribute('data-sup') === key),
        kids: document.querySelectorAll('#supTbl tr.sup-child').length,
        subs: document.querySelectorAll('#supTbl tr.sup-sub').length,
        groupOrders: Number((g.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, '')),
        groupAmt: parseMoney(g.children[2].textContent),
        groupPaid: parseMoney(g.children[3].textContent),
        sumOrders: cats.reduce((a, tr) => a + Number((tr.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, '')), 0),
        sum: cats.reduce((a, tr) => a + parseMoney(tr.children[3].textContent), 0),
        sumPaid: cats.reduce((a, tr) => a + parseMoney(tr.children[4].textContent), 0),
        btns: cats.every(tr => tr.querySelector('.sup-toggle').textContent === '+'),
        firstCat: cats[0] ? cats[0].querySelector('.sup-cat-name').textContent.trim() : '',
        groupBtn: g.querySelector('.sup-toggle').textContent
      };
    }, firstGroupKey);
    chk('By Supplier 点供应商加号 → 展开业务类别行（每类一行、带 + 号、默认折叠），合计=供应商组',
      supOpen1.cats > 0 && supOpen1.sameGroup && supOpen1.subs === 0 && supOpen1.kids === 0 &&
      supOpen1.sumOrders === supOpen1.groupOrders &&
      Math.abs(supOpen1.sum - supOpen1.groupAmt) < 0.05 &&
      Math.abs(supOpen1.sumPaid - supOpen1.groupPaid) < 0.05 &&
      supOpen1.btns && supOpen1.groupBtn === '−' &&
      supOpen1.firstCat.length > 0 && supOpen1.firstCat !== '—', supOpen1);
    chk('By Supplier 组行显示供应商名称（title=全称）',
      firstGroupKey === firstGroupTitle && firstGroupTitle.length > 0, [firstGroupKey, firstGroupTitle]);

    await page.evaluate(() => document.querySelector('#supTbl tr.sup-cat .sup-toggle').click());
    await sleep(180);
    const supCatOpen = await page.evaluate(() => {
      const parseMoney = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      const c0 = document.querySelector('#supTbl tr.sup-cat');
      const cat = c0.getAttribute('data-cat');
      const subs = [...document.querySelectorAll('#supTbl tr.sup-sub')];
      return {
        n: subs.length,
        sameCat: subs.length > 0 && subs.every(tr => tr.getAttribute('data-cat') === cat &&
          tr.getAttribute('data-sup') === c0.getAttribute('data-sup')),
        kids: document.querySelectorAll('#supTbl tr.sup-child').length,
        btns: subs.every(tr => tr.querySelector('.sup-toggle').textContent === '+'),
        catBtn: c0.querySelector('.sup-toggle').textContent,
        catOrders: Number((c0.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, '')),
        catAmt: parseMoney(c0.children[3].textContent),
        sumOrders: subs.reduce((a, tr) => a + Number((tr.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, '')), 0),
        sum: subs.reduce((a, tr) => a + parseMoney(tr.children[4].textContent), 0),
        firstSub: subs[0] ? subs[0].querySelector('.sup-sub-name').textContent.trim() : ''
      };
    });
    chk('By Supplier 点业务类别加号 → 展开业务子类别行（带 + 号、仍不显示明细），合计=类别行',
      supCatOpen.n > 0 && supCatOpen.sameCat && supCatOpen.kids === 0 &&
      supCatOpen.btns && supCatOpen.catBtn === '−' &&
      supCatOpen.sumOrders === supCatOpen.catOrders &&
      Math.abs(supCatOpen.sum - supCatOpen.catAmt) < 0.05 &&
      supCatOpen.firstSub.length > 0 && supCatOpen.firstSub !== '—', supCatOpen);

    await page.evaluate(() => document.querySelector('#supTbl tr.sup-sub .sup-toggle').click());
    await sleep(120);
    const supSubFirst = await page.evaluate(() => {
      const s0 = document.querySelector('#supTbl tr.sup-sub');
      const n = Number((s0.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, ''));
      return { n, kids: document.querySelectorAll('#supTbl tr.sup-child').length,
               ins: document.querySelectorAll('#supTbl tr.sup-ins').length };
    });
    chk('By Supplier 三级折叠：点业务子类别加号直接出明细首批（约 40 行，无保险类别展开层）',
      supSubFirst.n > 40 && supSubFirst.kids > 0 && supSubFirst.kids < supSubFirst.n &&
      supSubFirst.kids <= 60 && supSubFirst.ins === 0, supSubFirst);
    /* 滚到表内底部，触发懒加载补齐该子类别全部明细 */
    for (let i = 0; i < 40; i++) {
      const kids = await page.evaluate((target) => {
        const wrap = document.querySelector('#supCard .sup-wrap');
        wrap.scrollTop = wrap.scrollHeight;
        wrap.dispatchEvent(new Event('scroll'));
        return document.querySelectorAll('#supTbl tr.sup-child').length >= target;
      }, supSubFirst.n);
      if (kids) break;
      await sleep(80);
    }
    await sleep(80);
    await page.evaluate(() => { document.querySelector('#supCard .sup-wrap').scrollTop = 0; });
    const supSubOpen = await page.evaluate((key) => {
      const parseMoney = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      const s0 = document.querySelector('#supTbl tr.sup-sub');
      const cat = s0.getAttribute('data-cat'), sub = s0.getAttribute('data-sub');
      const kids = [...document.querySelectorAll('#supTbl tr.sup-child')];
      const c0 = kids[0] ? [...kids[0].children].map(td => td.textContent.trim()) : [];
      return {
        n: kids.length,
        sameSub: kids.length > 0 && kids.every(tr => tr.getAttribute('data-sup') === key &&
          tr.getAttribute('data-cat') === cat && tr.getAttribute('data-sub') === sub),
        subOrders: Number((s0.querySelector('.sup-gn').textContent || '').replace(/[^0-9]/g, '')),
        subAmt: parseMoney(s0.children[4].textContent),
        sum: kids.reduce((a, tr) => a + parseMoney(tr.children[7].textContent), 0),
        subBtn: s0.querySelector('.sup-toggle').textContent,
        c0, nCols: c0.length,
        blankFirst3: kids.every(tr => tr.children[0].textContent.trim() === '' &&
          tr.children[1].textContent.trim() === '' && tr.children[2].textContent.trim() === ''),
        catVal: cat, subVal: sub
      };
    }, firstGroupKey);
    chk('By Supplier 点子类别加号 → 展开单据明细（行数=子类别单数、金额合计=子类别行）',
      supSubOpen.n > 0 && supSubOpen.n === supSubOpen.subOrders && supSubOpen.sameSub &&
      Math.abs(supSubOpen.sum - supSubOpen.subAmt) < 0.05 &&
      supSubOpen.subBtn === '−', [supSubOpen.n, supSubOpen.subOrders, supSubOpen.sum, supSubOpen.subAmt]);
    chk('By Supplier 明细行 9 列：供应商/类别/子类别三列留空，保险类别与市场活动类型为普通列',
      supSubOpen.nCols === 9 && supSubOpen.blankFirst3 &&
      /^\d{4}-\d{2}-\d{2}$/.test(supSubOpen.c0[6]) &&
      /^(¥|RM)/.test(supSubOpen.c0[7]) && /^(¥|RM)/.test(supSubOpen.c0[8]),
      supSubOpen.c0);

    const supAlign = await page.evaluate(() => {
      const ths = [...document.querySelectorAll('#supTbl thead th')];
      const cat = document.querySelector('#supTbl tr.sup-cat');
      const sub = document.querySelector('#supTbl tr.sup-sub');
      const cellIdx = (tr, cls) => [...tr.children].findIndex(td => td.classList.contains(cls));
      const btnL = tr => tr.querySelector('.sup-toggle').getBoundingClientRect().left;
      const box = i => { const r = ths[i].getBoundingClientRect(); return { left: r.left, right: r.right }; };
      return {
        catIdx: cellIdx(cat, 'sup-cname'), subIdx: cellIdx(sub, 'sup-sname'),
        catCol: box(1), subCol: box(2),
        catBtnL: btnL(cat), subBtnL: btnL(sub)
      };
    });
    chk('展开位置对齐列：类别/子类别 + 分别在 Category/Sub-Cat. 列内',
      supAlign.catIdx === 1 && supAlign.subIdx === 2 &&
      supAlign.catBtnL >= supAlign.catCol.left - 1 && supAlign.catBtnL < supAlign.catCol.right &&
      supAlign.subBtnL >= supAlign.subCol.left - 1 && supAlign.subBtnL < supAlign.subCol.right,
      supAlign);

    /* Expand all / Collapse all（全部供应商 + 全部类别/子类别层级） */
    await page.evaluate(() => document.querySelector('#supXbar .xbtn[data-xall="1"]').click());
    await sleep(300);
    const supAllOpen = await page.evaluate(() => {
      const wrap = document.querySelector('#supCard .sup-wrap');
      const kids = document.querySelectorAll('#supTbl tr.sup-child');
      const orders = Number((document.getElementById('supMeta').textContent.split('·')[1] || '').replace(/[^0-9]/g, ''));
      return {
        total: kids.length, orders,
        cats: document.querySelectorAll('#supTbl tr.sup-cat').length,
        subs: document.querySelectorAll('#supTbl tr.sup-sub').length,
        ins: document.querySelectorAll('#supTbl tr.sup-ins').length,
        scrollable: wrap.scrollHeight > wrap.clientHeight + 1,
        overflowX: wrap.scrollWidth - wrap.clientWidth,
        btns: [...document.querySelectorAll('#supTbl .sup-toggle')].every(b => b.textContent === '−')
      };
    });
    chk('By Supplier Expand all 展开全部层级（类别/子类别/明细，明细按下滚懒加载、无保险类别层）、表内可滚动无横向溢出',
      supAllOpen.total > 2000 && supAllOpen.total <= supAllOpen.orders &&
      supAllOpen.cats > 50 && supAllOpen.subs > 50 && supAllOpen.ins === 0 &&
      supAllOpen.scrollable && supAllOpen.overflowX <= 0 && supAllOpen.btns,
      [supAllOpen.total, supAllOpen.orders, supAllOpen.cats, supAllOpen.subs, supAllOpen.ins]);
    await page.evaluate(() => document.querySelector('#supXbar .xbtn[data-xall="0"]').click());
    await sleep(150);
    const supAllShut = await page.evaluate(() => ({
      kids: document.querySelectorAll('#supTbl tr.sup-child').length,
      cats: document.querySelectorAll('#supTbl tr.sup-cat').length,
      subs: document.querySelectorAll('#supTbl tr.sup-sub').length,
      ins: document.querySelectorAll('#supTbl tr.sup-ins').length,
      groups: document.querySelectorAll('#supTbl tr.sup-group').length,
      btns: [...document.querySelectorAll('#supTbl .sup-toggle')].every(b => b.textContent === '+')
    }));
    chk('By Supplier Collapse all 收起到供应商行（类别/子类别/明细行全部移出 DOM）',
      supAllShut.kids === 0 && supAllShut.cats === 0 && supAllShut.subs === 0 && supAllShut.ins === 0 &&
      supAllShut.groups > 10 && supAllShut.btns, supAllShut);

    /* 表头排序（与 Detail 表一样）：展开到明细后点列头，子类别内单据按该列排序 */
    await page.evaluate(() => {
      document.querySelector('#supTbl tr.sup-group .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-cat .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-sub .sup-toggle').click();
    });
    await sleep(180);
    await page.evaluate(() => document.querySelector('#supTbl .sup-sort[data-sort="amount"]').click());
    await sleep(250);
    const supSortAsc = await page.evaluate(() => {
      const kids = [...document.querySelectorAll('#supTbl tr.sup-child')].map(tr => Number(tr.children[7].textContent.replace(/[^0-9.-]/g, '')) || 0);
      const sorted = kids.slice().sort((a, b) => a - b);
      const ar = document.querySelector('#supTbl .sup-sort[data-sort="amount"] .dt-arrow');
      return { n: kids.length, ok: kids.every((v, i) => v === sorted[i]),
               arrow: ar ? ar.textContent : '', sample: kids.slice(0, 3) };
    });
    chk('By Supplier 点 PRPO Amount 列头 → 子类别内单据金额升序、表头出现 ↑',
      supSortAsc.n > 0 && supSortAsc.ok && supSortAsc.arrow === '↑', supSortAsc);
    await page.evaluate(() => document.querySelector('#supTbl .sup-sort[data-sort="amount"]').click());
    await sleep(250);
    const supSortDesc = await page.evaluate(() => {
      const kids = [...document.querySelectorAll('#supTbl tr.sup-child')].map(tr => Number(tr.children[7].textContent.replace(/[^0-9.-]/g, '')) || 0);
      const sorted = kids.slice().sort((a, b) => b - a);
      const ar = document.querySelector('#supTbl .sup-sort[data-sort="amount"] .dt-arrow');
      return { ok: kids.every((v, i) => v === sorted[i]), arrow: ar ? ar.textContent : '' };
    });
    chk('By Supplier 再点同一列头 → 降序、表头 ↓', supSortDesc.ok && supSortDesc.arrow === '↓', supSortDesc);

    /* 列头筛选（与 Detail 表一样）：业务类别多选 + Apply，只影响 By Supplier 表 */
    const supBeforeFilter = await page.evaluate(() => ({
      meta: document.getElementById('supMeta').textContent.trim(),
      detailMeta: document.getElementById('dtMeta').textContent.trim(),
      dtOn: document.querySelectorAll('#dtTbl thead .dt-funnel.on').length
    }));
    await page.evaluate(() => document.querySelector('#supTbl thead .dt-funnel[data-col="deptcat"]').click());
    await sleep(250);
    const supPopInfo = await page.evaluate(() => {
      const pop = document.getElementById('supPop');
      const items = [...pop.querySelectorAll('.dt-list label')];
      return { open: !pop.hidden, head: [...pop.querySelectorAll('.xl-item')].map(e => e.textContent.trim()).join(' | '),
               n: items.length,
               firstVal: items.length ? items[0].querySelector('input').value : '',
               firstTxt: items.length ? items[0].querySelector('span').textContent.trim() : '' };
    });
    chk('By Supplier 表头漏斗打开 Excel 取值面板（业务类别候选值来自当前明细）',
      supPopInfo.open && /Category.*清除筛选器/.test(supPopInfo.head) && supPopInfo.n > 1 && supPopInfo.firstVal, supPopInfo);

    await page.evaluate(() => {
      const pop = document.getElementById('supPop');
      pop.querySelector('.dt-list input').checked = true;
      pop.querySelector('[data-act=ok]').click();
    });
    await sleep(350);
    const supFiltered = await page.evaluate((picked) => {
      document.querySelector('#supXbar .xbtn[data-xall="0"]').click();
      document.querySelector('#supTbl tr.sup-group .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-cat .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-sub .sup-toggle').click();
      const kids = [...document.querySelectorAll('#supTbl tr.sup-child')];
      const groups = [...document.querySelectorAll('#supTbl tr.sup-group')];
      return {
        picked,
        meta: document.getElementById('supMeta').textContent.trim(),
        detailMeta: document.getElementById('dtMeta').textContent.trim(),
        dtOn: document.querySelectorAll('#dtTbl thead .dt-funnel.on').length,
        funnelOn: document.querySelectorAll('#supTbl thead .dt-funnel.on').length,
        supChip: !!document.querySelector('#supChips button[data-k="supcol"][data-col="deptcat"]'),
        kids: kids.length,
        allMatch: kids.length > 0 && kids.every(tr => tr.getAttribute('data-cat') === picked),
        amountsDesc: groups.map(g => Number(g.children[2].textContent.replace(/[^0-9.-]/g, '')))
          .every((v, i, a) => i === 0 || a[i - 1] >= v)
      };
    }, supPopInfo.firstVal);
    chk('By Supplier 业务类别筛选生效（仅该类别单据、重算分组合计与排序、漏斗高亮 + 固定栏 chip），Detail 主表不变',
      supFiltered.funnelOn === 1 && supFiltered.kids > 0 && supFiltered.allMatch &&
      supFiltered.amountsDesc && supFiltered.supChip &&
      ordersOf(supFiltered.meta) < ordersOf(supBeforeFilter.meta) &&
      supFiltered.detailMeta === supBeforeFilter.detailMeta &&
      supFiltered.dtOn === supBeforeFilter.dtOn,
      { meta: supFiltered.meta, before: supBeforeFilter.meta, picked: supFiltered.picked,
        detailSame: supFiltered.detailMeta === supBeforeFilter.detailMeta });

    await page.evaluate(() => document.getElementById('supReset').click());
    await sleep(350);
    const supReset1 = await page.evaluate(() => ({
      meta: document.getElementById('supMeta').textContent.trim(),
      funnelOn: document.querySelectorAll('#supTbl thead .dt-funnel.on').length
    }));
    chk('By Supplier Clear filters 清除自身筛选、恢复全量',
      supReset1.funnelOn === 0 && supReset1.meta === supBeforeFilter.meta, supReset1);

    /* 数值列区间筛选 */
    await page.evaluate(() => document.querySelector('#supTbl thead .dt-funnel[data-col="amount"]').click());
    await sleep(200);
    await page.evaluate(() => {
      const pop = document.getElementById('supPop');
      pop.querySelector('[data-f=min]').value = '100000';
      pop.querySelector('[data-act=ok]').click();
    });
    await sleep(350);
    const supNumFilter = await page.evaluate(() => {
      document.querySelector('#supXbar .xbtn[data-xall="0"]').click();
      document.querySelector('#supTbl tr.sup-group .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-cat .sup-toggle').click();
      document.querySelector('#supTbl tr.sup-sub .sup-toggle').click();
      const kids = [...document.querySelectorAll('#supTbl tr.sup-child')];
      const amts = kids.map(tr => Number(tr.children[7].textContent.replace(/[^0-9.-]/g, '')));
      return {
        n: kids.length, min: amts.length ? Math.min(...amts) : null,
        funnelOn: document.querySelectorAll('#supTbl thead .dt-funnel.on').length,
        meta: document.getElementById('supMeta').textContent.trim()
      };
    });
    chk('By Supplier 金额列区间筛选生效（>= 100,000、漏斗高亮）',
      supNumFilter.n > 0 && supNumFilter.min >= 100000 && supNumFilter.funnelOn === 1, supNumFilter);
    await page.evaluate(() => document.getElementById('supReset').click());
    await sleep(300);
    const supReset2 = await page.evaluate(() => ({
      meta: document.getElementById('supMeta').textContent.trim(),
      on: document.querySelectorAll('#supTbl thead .dt-funnel.on').length
    }));
    chk('By Supplier Clear filters 再次恢复全量',
      supReset2.on === 0 && supReset2.meta === supBeforeFilter.meta, supReset2);

    /* ---- Export View：Detail 主表与 By Supplier 表各导出当前视图 CSV ---- */
    const exBtns = await page.evaluate(() => ({
      dt: (document.querySelector('#dtExport') || {}).textContent || '',
      sup: (document.querySelector('#supExport') || {}).textContent || '',
      dtInCard: !!document.querySelector('#sideFbar .side-pane[data-pane=detail] #dtExport'),
      supInCard: !!document.querySelector('#sideFbar .side-pane[data-pane=supplier] #supExport')
    }));
    chk('Detail 主表与 By Supplier 表都有 Export View 按钮',
      exBtns.dt.trim() === 'Export View' && exBtns.sup.trim() === 'Export View' &&
      exBtns.dtInCard && exBtns.supInCard, exBtns);

    await page.evaluate(() => {
      window.__csvs = []; window.__xlsx = null;
      URL.createObjectURL = function (blob) {
        blob.text().then(function (t) { window.__csvs.push(t); });
        blob.arrayBuffer().then(function (b) {
          window.__xlsx = { head: Array.from(new Uint8Array(b).slice(0, 4)),
                            txt: new TextDecoder().decode(b) };
        });
        return 'blob:test';
      };
      HTMLAnchorElement.prototype.click = function () {};
    });
    await page.evaluate(() => window.BoardPages.go('detail'));
    await sleep(300);
    /* 展开首个区域与城市，让公司分组行可见，导出时校验 Company 中文名 + 英文简称 */
    await page.evaluate(() => {
      const r = document.querySelector('#dtTbl tbody tr.dt-group .dt-toggle');
      if (r) r.click();
    });
    await sleep(150);
    await page.evaluate(() => {
      const c = document.querySelector('#dtTbl tbody tr.dt-city .dt-toggle');
      if (c) c.click();
    });
    await sleep(150);
    /* 点击默认导出 CSV；下拉切 Excel 校验显式 wrapText="0" + 锁定行高 */
    chk('Detail Export View 点击默认 CSV',
      await page.evaluate(() => window.BoardPages.exportFmt() === 'csv'));
    await page.click('#dtExport + [data-exp-caret]');
    await page.click('#expFmtMenu button[data-fmt="xlsx"]');
    await page.evaluate(() => document.getElementById('dtExport').click());
    await waitFor(page, () => !!window.__xlsx, 8000, 'detail xlsx');
    const dtXlsx = await page.evaluate(() => ({
      head: window.__xlsx.head,
      noWrap: window.__xlsx.txt.includes('wrapText="0"'),
      fixedRow: window.__xlsx.txt.includes('customHeight="1"')
    }));
    chk('Detail Export View 切 Excel 导出（ZIP 头、wrapText=0、固定行高）',
      dtXlsx.head.join(',') === '80,75,3,4' && dtXlsx.noWrap && dtXlsx.fixedRow, dtXlsx);
    /* 通过格式下拉切到 CSV，保留原 CSV 口径 */
    await page.click('#dtExport + [data-exp-caret]');
    await page.click('#expFmtMenu button[data-fmt="csv"]');
    await page.evaluate(() => { window.__csvs = []; document.getElementById('dtExport').click(); });
    await waitFor(page, () => (window.__csvs || []).length >= 1, 8000, 'detail csv');
    const dtCsv = await page.evaluate(() => {
      const parseCsv = t => {
        const rows = []; let row = [], cur = '', q = false;
        for (let i = 0; i < t.length; i++) {
          const ch = t[i];
          if (q) {
            if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; }
            else cur += ch;
          } else if (ch === '"') q = true;
          else if (ch === ',') { row.push(cur); cur = ''; }
          else if (ch === '\r') { /* skip */ }
          else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
          else cur += ch;
        }
        if (cur || row.length) { row.push(cur); rows.push(row); }
        if (rows.length && rows[0][0].charCodeAt(0) === 0xFEFF) rows[0][0] = rows[0][0].slice(1);
        return rows;
      };
      const rows = parseCsv(window.__csvs[0]);
      const metaN = Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''));
      const vis = [...document.querySelectorAll('#dtTbl tbody tr')]
        .filter(tr => tr.getClientRects().length > 0).length;
      const ci = rows[0].indexOf('Company'), ai = rows[0].indexOf('Company Abbr.');
      const pairs = rows.slice(1).filter(r => /^[A-Z0-9]+$/.test(r[ai] || ''))
        .slice(0, 3).map(r => [r[ci], r[ai]]);
      return { header: rows[0], n: rows.length, metaN, vis, pairs,
               first: rows[1] ? rows[1].slice(0, 4) : [] };
    });
    chk('Detail 表 Export View 导出当前可见行 CSV（13 列、行数=可见行、Company 拆中文名+英文简称、无 Method/Reason）',
      dtCsv.header.length === 13 && dtCsv.header[0] === 'Region' &&
      dtCsv.header[1] === 'City' && dtCsv.header[2] === 'Company' &&
      dtCsv.header[3] === 'Company Abbr.' && dtCsv.header[7] === 'Marketing Type' &&
      dtCsv.header[8] === 'Supplier' && dtCsv.header[9] === 'Note' &&
      /^PRPO Amount/.test(dtCsv.header[11]) && /^PO Paid/.test(dtCsv.header[12]) &&
      dtCsv.n === dtCsv.vis + 1 && dtCsv.vis < dtCsv.metaN &&
      dtCsv.first[0].length > 0 && dtCsv.pairs.length > 0 &&
      dtCsv.pairs.every(p => /[\u4e00-\u9fa5]/.test(p[0])), dtCsv);

    await page.evaluate(() => window.BoardPages.go('supplier'));
    await sleep(300);
    chk('By Supplier 表 Supplier 列字体与 Company 表 Supplier 列一致',
      await page.evaluate(() => {
        const s = getComputedStyle(document.querySelector('#supTbl tr.sup-group .sup-name'));
        return s.fontSize === '12.5px' && s.fontWeight === '400' && s.color === 'rgb(36, 36, 36)';
      }));
    await page.evaluate(() => document.getElementById('supExport').click());
    await waitFor(page, () => (window.__csvs || []).length >= 2, 8000, 'sup csv');
    const supCsv = await page.evaluate(() => {
      const parseCsv = t => {
        const rows = []; let row = [], cur = '', q = false;
        for (let i = 0; i < t.length; i++) {
          const ch = t[i];
          if (q) {
            if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; }
            else cur += ch;
          } else if (ch === '"') q = true;
          else if (ch === ',') { row.push(cur); cur = ''; }
          else if (ch === '\r') { /* skip */ }
          else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
          else cur += ch;
        }
        if (cur || row.length) { row.push(cur); rows.push(row); }
        if (rows.length && rows[0][0].charCodeAt(0) === 0xFEFF) rows[0][0] = rows[0][0].slice(1);
        return rows;
      };
      const rows = parseCsv(window.__csvs[1]);
      const meta = document.getElementById('supMeta').textContent.trim();
      const orders = Number((meta.split('·')[1] || '').replace(/[^0-9]/g, ''));
      const g = document.querySelector('#supTbl tr.sup-group .sup-name');
      const vis = [...document.querySelectorAll('#supTbl tbody tr')]
        .filter(tr => tr.getClientRects().length > 0).length;
      return { header: rows[0], n: rows.length, orders, vis,
               firstSup: rows[1] ? rows[1][0] : '', topSup: g ? g.title : '',
               cols: rows[1] ? rows[1].length : 0 };
    });
    chk('By Supplier Export View 导出当前可见行 CSV（9 列、行数=可见行、按供应商金额降序）',
      supCsv.header.length === 9 && supCsv.header[0] === 'Supplier' &&
      supCsv.header[1] === 'Category' && supCsv.header[2] === 'Sub-Cat.' &&
      supCsv.header[3] === 'Insurance Cat.' && supCsv.header[4] === 'Marketing Type' &&
      supCsv.header[5] === 'Note' &&
      /^PRPO Amount/.test(supCsv.header[7]) && supCsv.n === supCsv.vis + 1 &&
      supCsv.vis < supCsv.orders &&
      supCsv.firstSup === supCsv.topSup && supCsv.cols === 9, supCsv);

    /* ---- 刷新保留当前筛选：页面、表头财年、联动出的日期范围、列筛选 ---- */
    const curPage = await page.evaluate(() => window.BoardPages.current());
    const fyPick = await page.evaluate((pg) => {
      const s = document.getElementById(pg === 'detail' ? 'dtFy' : 'supFy');
      const opt = [...s.options].map(o => o.value).filter(Boolean);
      return opt.length ? opt[0] : '';
    }, curPage);
    if (curPage && fyPick) {
      const fyRangeP = await page.evaluate(async () =>
        (await (await fetch('/api/board/options')).json()).fyRange);
      const rgP = fyRangeP[fyPick] || {};
      await page.select(curPage === 'detail' ? '#dtFy' : '#supFy', fyPick);
      await sleep(1800);
      await page.reload({ waitUntil: 'networkidle0' });
      await waitFor(page, () => {
        const el = document.getElementById('supTbl') || document.getElementById('dtTbl');
        return el && el.querySelectorAll('tbody tr').length > 0;
      }, 15000, 'reload after fy').catch(() => {});
      await sleep(700);
      const kept = await page.evaluate(() => ({
        page: window.BoardPages.current(),
        hash: location.hash,
        dtFy: document.getElementById('dtFy').value,
        supFy: document.getElementById('supFy').value,
        from: document.getElementById('dtFrom').value,
        to: document.getElementById('dtTo').value,
        supFrom: document.getElementById('supFrom').value,
        supTo: document.getElementById('supTo').value,
        chip: (document.getElementById('dtChips').textContent + document.getElementById('supChips').textContent).replace(/\s+/g, ' ')
      }));
      /* 各页独立：只验证当前页的财年/日期保留，另一页保持自己的默认值 */
      const fyKey = curPage === 'detail' ? 'dtFy' : 'supFy';
      const fromKey = curPage === 'detail' ? 'from' : 'supFrom';
      const toKey = curPage === 'detail' ? 'to' : 'supTo';
      const otherKey = curPage === 'detail' ? 'supFy' : 'dtFy';
      chk('刷新后仍停在原页，本页表头财年与联动日期范围原样保留、另一页不受影响',
        kept.page === curPage && kept.hash === '#' + curPage &&
        kept[fyKey] === fyPick && kept[fromKey] === rgP.from && kept[toKey] === rgP.to &&
        kept[otherKey] !== fyPick &&
        kept.chip === '', { curPage, fyPick, rgP, kept });
    }

    chk('全程无 JS 报错', errs.length === 0, errs);
    console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + pass);
  } catch (e) {
    fail++;
    console.log('  XX  ' + e.message);
  } finally {
    await browser.close();
    process.exit(fail ? 1 : 0);
  }
})();
