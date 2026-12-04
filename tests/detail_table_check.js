/**
 * Detail 大表格检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/detail_table_check.js
 *
 * 盯住：8 列（含 PRPO 说明）与每列排序/搜索/筛选、合计与筛选全集一致、数值列区间、
 *       区域→城市→公司→明细 默认全折叠、无分页、币种换算、切页后全局筛选仍能刷新表格。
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
    chk('十六列：Category/Sub-Category 恢复，并保留业务子类别/2/3 + 业务类别',
      head.length === 16 &&
      ['Region', 'City', 'Company', 'Category', 'Sub-Category', 'Business Sub-category',
       'Insurance Category', 'Internal Purchase', 'Business Category', 'Supplier', 'Method',
       'Reason', 'Note', 'Date', 'PRPO Amount (RMB)', 'PO Paid (RMB)']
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
    /* Category/Sub-Category 恢复 + 业务子类别/2/3 + 业务类别：都可按取值筛选 */
    const catApi = await page.evaluate(async () => {
      const j = await (await fetch('/api/board/detail?sort=amount&dir=desc')).json();
      const keys = ['cat1', 'cat2', 'cat3', 'deptcat'];
      const out = {};
      for (const k of keys) {
        const vs = await (await fetch('/api/board/detail/values?col=' + k)).json();
        out[k] = {
          nonempty: j.rows.filter(r => !!r[k]).length,
          vals: [...new Set(j.rows.map(r => r[k] || ''))].filter(Boolean).sort(),
          opts: (Array.isArray(vs) ? vs : []).map(v => v.v).filter(Boolean).sort(),
          colIdx: j.columns.indexOf(k)
        };
      }
      out.old = {};
      for (const k of ['category', 'sub']) {
        const vs = await (await fetch('/api/board/detail/values?col=' + k)).json();
        out.old[k] = {
          nonempty: j.rows.filter(r => !!r[k]).length,
          opts: (Array.isArray(vs) ? vs : []).length,
          colIdx: j.columns.indexOf(k)
        };
      }
      out.noFy = j.columns.indexOf('fy') < 0;
      return out;
    });
    chk('Category/Sub-Category 恢复且有值；业务子类别/2/3 + 业务类别可筛选，FY 仍不显示',
      catApi.noFy &&
      catApi.old.category.nonempty > 0 && catApi.old.sub.nonempty > 0 &&
      catApi.old.category.opts > 0 && catApi.old.sub.opts > 0 &&
      catApi.old.category.colIdx === 3 && catApi.old.sub.colIdx === 4 &&
      catApi.cat1.nonempty > 0 && catApi.cat2.nonempty > 0 &&
      catApi.cat3.nonempty > 0 && catApi.deptcat.nonempty > 0 &&
      ['cat1', 'cat2', 'cat3', 'deptcat'].every((k, i) =>
        catApi[k].colIdx === 5 + i &&
        JSON.stringify(catApi[k].vals) === JSON.stringify(catApi[k].opts)), catApi);
    /* 表头短名后 1600 视口下全部完整显示，不再出现省略号截断 */
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll('#dtTbl thead .dt-sort')]
        .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()));
    chk('16 个表头在 1600 视口下全部完整（无省略号截断）', clipped.length === 0, clipped);
    chk('每个表头都有排序与筛选入口', head.every(h => h.sort && h.funnel), head);
    /* 11-26：筛选入口从一枚淡到看不见的 ▾ 字形换成 18px 描边方块 + 矢量漏斗 */
    chk('筛选入口是 18px 描边按钮 + 矢量漏斗图标', await page.evaluate(() => {
      const a = [...document.querySelectorAll('#dtTbl thead .dt-funnel')];
      return a.length === 16 && a.every(b => {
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
      Math.abs(num(shown.footCells[14]) - base.sums.amount) < 0.05 &&
      Math.abs(num(shown.footCells[15]) - base.sums.paid) < 0.05,
      { foot: shown.footCells, sums: base.sums });

    console.log('=== 1b. 四级树默认全折叠 ===');
    const grp = await page.evaluate(() => ({
      regions: document.querySelectorAll('#dtTbl tbody tr.dt-group').length,
      cities: document.querySelectorAll('#dtTbl tbody tr.dt-city').length,
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      glyph: document.querySelector('#dtTbl .dt-toggle').textContent.trim(),
      subTotal: document.querySelector('#dtTbl tr.dt-group td:nth-child(3)').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(grp));
    chk('区域行数 = API regionTotals 且默认 + 号全折叠',
      grp.regions === base.regionTotals.length && grp.glyph === '+' &&
      grp.cities === 0 && grp.companies === 0 && grp.children === 0 && /¥/.test(grp.subTotal), grp);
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
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-child').length > 0,
      8000, 'expand company');
    const lvl3 = await page.evaluate(() => ({
      glyph: document.querySelector('#dtTbl tr.dt-company .dt-toggle').textContent.trim(),
      cats: document.querySelectorAll('#dtTbl tbody tr.dt-catgroup').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      tdCount: document.querySelector('#dtTbl tr.dt-child').querySelectorAll('td').length,
      category: document.querySelector('#dtTbl tr.dt-child td:nth-child(4)').textContent.trim(),
      sub: document.querySelector('#dtTbl tr.dt-child td:nth-child(5)').textContent.trim(),
      cat1: document.querySelector('#dtTbl tr.dt-child td:nth-child(6)').textContent.trim()
    }));
    console.log('    ' + JSON.stringify(lvl3) + ' expect children=' + (coRow && coRow.n));
    chk('展开公司直接出明细行（无类目层），条数=公司单数，明细 16 列',
      lvl3.glyph === '−' && lvl3.cats === 0 &&
      lvl3.children === (coRow ? coRow.n : -1) && lvl3.tdCount === 16 &&
      lvl3.category.length > 0 && lvl3.sub.length > 0 && lvl3.cat1.length > 0, lvl3);
    await page.click('#dtTbl tr.dt-company .dt-toggle');
    await sleep(200);
    chk('再点公司 + 收起明细行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-child').length === 0));
    await page.click('#dtTbl tr.dt-city .dt-toggle');
    await sleep(200);
    chk('再点城市 + 收起公司行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-company').length === 0));
    await page.evaluate(r => document.querySelector('#dtTbl tr.dt-group[data-region="' +
      CSS.escape(r) + '"] .dt-toggle').click(), target);
    await sleep(200);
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
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-company').length > 0,
      10000, 'expand all');
    const allOn = await page.evaluate(() => ({
      regions: document.querySelectorAll('#dtTbl tbody tr.dt-group').length,
      cities: document.querySelectorAll('#dtTbl tbody tr.dt-city').length,
      companies: document.querySelectorAll('#dtTbl tbody tr.dt-company').length,
      cats: document.querySelectorAll('#dtTbl tbody tr.dt-catgroup').length,
      children: document.querySelectorAll('#dtTbl tbody tr.dt-child').length,
      rows: document.querySelectorAll('#dtTbl tbody tr').length,
      plus: [...document.querySelectorAll('#dtTbl .dt-toggle')].filter(b => b.textContent.trim() === '+').length
    }));
    console.log('    ' + JSON.stringify(allOn));
    /* 一次性铺 6,200 行明细会卡死主线程，Expand all 只展到公司层 */
    chk('Expand all 展开到公司层（区域/城市/公司全开，明细行不展开）',
      allOn.cities > 0 && allOn.companies > 0 && allOn.cats === 0 && allOn.children === 0 &&
      allOn.rows === allOn.regions + allOn.cities + allOn.companies &&
      allOn.rows < 800 &&
      /* 只剩公司行的 +（明细未展开），区域/城市层已经没有 + 了 */
      allOn.plus === allOn.companies, allOn);
    const tExpand = await page.evaluate(() => new Promise(res => {
      document.querySelectorAll('#dtXbar .xbtn')[1].click();
      const t0 = performance.now();
      document.querySelectorAll('#dtXbar .xbtn')[0].click();
      requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t0))));
    }));
    console.log('    expand all took ' + tExpand + 'ms');
    chk('Expand all 不阻塞（< 600ms，此前 5,892 行需数秒）', tExpand < 600, tExpand);
    await page.evaluate(() => document.querySelectorAll('#dtXbar .xbtn')[1].click());
    await sleep(400);
    chk('Collapse all：只剩区域行', await page.evaluate(() =>
      document.querySelectorAll('#dtTbl tbody tr.dt-group').length > 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-company').length === 0 &&
      document.querySelectorAll('#dtTbl tbody tr.dt-child').length === 0));

    console.log('=== 1c. 说明列（单行省略 + 悬停浮窗给全文 + 搜索） ===');
    /* 重新展开一个区域 + 一个公司，拿到明细行 */
    await page.evaluate(r => document.querySelector('#dtTbl tr.dt-group[data-region="' +
      CSS.escape(r) + '"] .dt-toggle').click(), target);
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-city').length > 0,
      8000, 're-expand region');
    await page.click('#dtTbl tr.dt-city .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-company').length > 0,
      8000, 're-expand city');
    await page.click('#dtTbl tr.dt-company .dt-toggle');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr.dt-child').length > 0,
      8000, 're-expand company');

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
    chk('明细行有说明列（第 13 列，Reason 与 Date 之间）', !!noteCell && noteCell.idx === 12, noteCell);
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
    await page.click('#dtPop [data-act=apply]');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent
      .split(' ')[0].replace(/,/g, '')) === t, 12000, 'note filtered', expectNote);
    chk('说明搜索后行数 = API 口径', await page.evaluate(t => Number(
      document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) === t, expectNote));
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent
      .split(' ')[0].replace(/,/g, '')) === t, 12000, 'note reset', base.total);
    /* 收起 1c 里手工展开的公司/城市/区域，恢复默认全折叠（后面要断言这一点） */
    await page.evaluate(() => {
      const c = document.querySelector('#dtTbl tr.dt-company .dt-toggle');
      if (c) c.click();
    });
    await sleep(150);
    await page.evaluate(() => {
      const y = document.querySelector('#dtTbl tr.dt-city .dt-toggle');
      if (y) y.click();
    });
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
      head: document.querySelector('#dtPop .dt-pt').textContent
    }));
    chk('业务类别列头有取值面板（可勾选，不是只搜索）',
      subPop.n > 0 && /Business Category · filter/.test(subPop.head), subPop);
    await page.click('#dtMeta');
    await sleep(200);
    await page.click('#dtTbl thead .dt-funnel[data-col="region"]');
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list label').length > 0, 8000, 'region values');
    const picked = await page.evaluate(() => {
      const l = document.querySelector('#dtPop .dt-list label');
      return { v: l.querySelector('input').value, n: Number(l.querySelector('i').textContent.replace(/,/g, '')) };
    });
    await page.click('#dtPop .dt-list label input');
    await page.click('#dtPop [data-act="apply"]');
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
    await page.type('#dtPop [data-f="search"]', '西区');
    await waitFor(page, () => {
      const ls = [...document.querySelectorAll('#dtPop .dt-list label')];
      return ls.length > 0 && ls.every(l => l.querySelector('input').value.indexOf('西区') >= 0);
    }, 8000, 'search 西区');
    const searchList = await page.evaluate(() => [...document.querySelectorAll('#dtPop .dt-list label')]
      .map(l => l.querySelector('input').value));
    chk('表头搜索缩小取值列表', searchList.length >= 1 && searchList.every(v => v.indexOf('西区') >= 0), searchList);
    await page.click('#dtPop .dt-list label input');
    await page.click('#dtPop [data-act="apply"]');
    await waitFor(page, () => {
      const rs = [...new Set([...document.querySelectorAll('#dtTbl tbody tr.dt-group [data-toggle-region]')]
        .map(e => e.dataset.toggleRegion))];
      return rs.length === 1 && rs[0] === '西区';
    }, 8000, 'filter 西区 applied');
    chk('搜索后筛选命中西区', true);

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
    await page.click('#dtChips button[data-k=dtcol][data-col=region]');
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
    chk('Detail 表头 All 全选当前取值', dtAll.btn && dtSel === dtAll.total, { dtAll, dtSel });
    await page.click('#dtPop [data-act="clear"]');
    await sleep(400);

    console.log('=== 4. 数值列区间筛选 ===');
    await page.click('#dtReset');
    await sleep(700);
    await page.click('#dtTbl thead .dt-funnel[data-col="amount"]');
    await page.type('#dtPop [data-f="min"]', '1000000');
    await page.click('#dtPop [data-act="apply"]');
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
    await waitFor(page, () => document.querySelectorAll('#dtTbl tr.dt-child').length > 0, 8000, 'range rows');
    chk('筛选后明细金额均 ≥ 下限', await page.evaluate(() =>
      [...document.querySelectorAll('#dtTbl tr.dt-child td:nth-child(15)')]
        .every(e => Number(String(e.textContent).replace(/[^\d.-]/g, '')) >= 1000000)));
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, '')) === t,
      8000, 'reset filters', base.total);
    chk('Clear filters 复原', metaNum(await page.evaluate(() =>
      document.getElementById('dtMeta').textContent)) === base.total);

    console.log('=== 4b. 日期范围切片器 ===');
    chk('Detail 有日期范围切片器', await page.evaluate(() =>
      !!document.getElementById('dtFrom') && !!document.getElementById('dtTo')));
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
    chk('设日期范围后财年自动置空', await page.evaluate(() =>
      document.getElementById('fySel').value === ''),
      await page.$eval('#fySel', e => e.value));

    /* 固定筛选信息栏：与表格卡片平级、不随表格滚动，显示当前全局筛选 + Detail 日期 */
    const fbar = await page.evaluate(() => {
      const b = document.getElementById('dtFbar'), c = document.getElementById('dtChips');
      const card = document.querySelector('#pgDetail .dt-card');
      return {
        exists: !!b, h: Math.round(b.getBoundingClientRect().height),
        aboveCard: b.getBoundingClientRect().bottom <= card.getBoundingClientRect().top + 1,
        chipText: c.textContent.replace(/\s+/g, ' ').trim(),
        dateChip: !!c.querySelector('button[data-k=dtrange]'),
        emptyHidden: document.getElementById('dtFbarEmpty').hidden
      };
    });
    chk('Detail 顶部有固定筛选栏，显示日期范围且位于卡片上方',
      fbar.exists && fbar.h >= 28 && fbar.aboveCard && fbar.dateChip &&
      /2026-11-01/.test(fbar.chipText) && /2026-11-15/.test(fbar.chipText) && fbar.emptyHidden,
      fbar);
    /* 点固定栏里的 × 清日期，不该动全局筛选 */
    await page.click('#dtChips button[data-k=dtrange]');
    await waitFor(page, () => !document.querySelector('#dtChips button[data-k=dtrange]') &&
      document.getElementById('dtFbarEmpty').hidden === true, 8000, 'dt date chip clear');
    chk('固定栏 × 清除日期但保留全局筛选', await page.evaluate(() =>
      !document.getElementById('dtFrom').value && !document.getElementById('dtTo').value &&
      document.getElementById('dtFbarEmpty').hidden));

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
      rows: Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''))
    }));
    chk('跨财年区间可以写入（值不被 min/max 挡回）',
      crossGot.from === '2025-03-01' && crossGot.to === '2026-09-30' &&
      crossGot.fy === '' && crossGot.rows === crossWant,
      { crossGot, crossWant });
    /* 双向联动：选财年 → 日期切片器填成该财年的实际区间 */
    const fys = await page.$$eval('#fySel option', o => o.map(x => x.value).filter(Boolean));
    const fy0 = await page.$eval('#fySel', e => e.value);
    const fyOther = fys.find(v => v !== fy0);
    if (fyOther) {
      const rgr = await page.evaluate(async () => (await (await fetch('/api/board/options')).json()).fyRange);
      await page.select('#fySel', fyOther);
      await sleep(1800);
      const got = await page.evaluate(() => ({
        fy: document.getElementById('fySel').value,
        from: document.getElementById('dtFrom').value,
        to: document.getElementById('dtTo').value
      }));
      const want = rgr[fyOther] || {};
      chk('选财年 → 日期切片器自动填该财年区间',
        got.fy === fyOther && got.from === want.from && got.to === want.to,
        { got, want });
      await page.select('#fySel', fy0);
      await sleep(1500);
    }
    await page.click('#dtReset');
    await waitFor(page, t => Number(document.getElementById('dtMeta')
      .textContent.split(' ')[0].replace(/,/g, '')) === t,
      8000, 'reset date', base.total).catch(() => {});
    const latestFy = await page.evaluate(async () =>
      (await (await fetch('/api/board/options')).json()).latestFy);
    chk('Clear filters 后财年回到最新',
      await page.$eval('#fySel', e => e.value) === latestFy,
      await page.$eval('#fySel', e => e.value));
    chk('Clear filters 同时清空日期', await page.evaluate(() =>
      !document.getElementById('dtFrom').value && !document.getElementById('dtTo').value) &&
      metaNum(await page.evaluate(() => document.getElementById('dtMeta').textContent)) === base.total);

    console.log('=== 5. 币种 ===');
    const rmbFirst = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?sort=region&dir=asc'); return (await r.json()).regionTotals[0].amount;
    });
    await page.click('#curSeg button[data-cur="RM"]');
    await waitFor(page, () => document.querySelector('#dtTbl thead th:nth-child(15)').textContent.indexOf('(RM)') >= 0,
      8000, 'currency RM');
    const rmFirst = await page.evaluate(async () => {
      const r = await fetch('/api/board/detail?sort=region&dir=asc&cur=RM'); return (await r.json()).regionTotals[0].amount;
    });
    console.log('    RMB ' + rmbFirst + ' -> RM ' + rmFirst);
    chk('币种切换同步刷新 Detail（RMB/1.5）', Math.abs(rmFirst - rmbFirst / 1.5) < 0.05, { rmbFirst, rmFirst });

    console.log('=== Detail 独立药丸：默认 No、不与 Overview 联动 ===');
    const ovPill = await page.evaluate(() => ({
      label: document.querySelector('#fbar .pill-toggle[data-tgl=internal] .pt-label').textContent,
      trackW: Math.round(document.querySelector('#dtToggles .pill-toggle .pt-track').getBoundingClientRect().width)
    }));
    const dtPills = await page.evaluate(() =>
      [...document.querySelectorAll('#dtToggles .pill-toggle')].map(b => ({
        k: b.dataset.dtgl, label: b.querySelector('.pt-label').textContent
      })));
    chk('Detail 有三枚独立药丸且默认 No',
      dtPills.length === 3 && dtPills[0].k === 'internal' &&
      dtPills[1].k === 'oemp' && dtPills[2].k === 'closed' &&
      dtPills.every(x => x.label === 'No'), dtPills);
    chk('药丸轨道加长到 48px', ovPill.trackW === 48, ovPill.trackW);
    const dtMeta0 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    await page.evaluate(() =>
      document.querySelector('#dtToggles .pill-toggle[data-dtgl=internal]').click());
    await waitFor(page, () =>
      document.querySelector('#dtToggles .pill-toggle[data-dtgl=internal] .pt-label').textContent === 'Yes',
      8000, 'dt internal yes');
    await sleep(1800);
    const dtMeta1 = await page.evaluate(() => document.getElementById('dtMeta').textContent.trim());
    chk('Detail 药丸切换后明细数据变化', dtMeta1 !== dtMeta0, [dtMeta0, dtMeta1]);
    const ovLabel = await page.evaluate(() =>
      document.querySelector('#fbar .pill-toggle[data-tgl=internal] .pt-label').textContent);
    chk('Overview 药丸不联动', ovLabel === 'No', ovLabel);
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=overview]').click());
    await sleep(600);
    chk('切回 Overview 后药丸仍 No', await page.evaluate(() =>
      document.querySelector('#fbar .pill-toggle[data-tgl=internal] .pt-label').textContent === 'No'));
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=detail]').click());
    await sleep(400);
    await page.evaluate(() =>
      document.querySelector('#dtToggles .pill-toggle[data-dtgl=internal]').click());
    await sleep(700);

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
