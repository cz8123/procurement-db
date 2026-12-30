/**
 * By Category 页检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/category_table_check.js
 *
 * 盯住：与 Suppliers 页同构但 Supplier 列移到 Insurance Category 前、三级折叠（业务类别→子类别→供应商）、
 *       保险类别不再 + 展开（作普通列）、去掉 Internal / Manufacturer 两列、独立表头财年/日期、刷新保留、CSV 导出列序。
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
const money = s => Number(String(s).replace(/[^0-9.-]/g, '')) || 0;

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('response', r => { if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' + r.url()); });
  try {
    await page.setViewport({ width: 1600, height: 1000 });
    await page.goto(BASE + '/dash?t=' + Date.now() + '#category', { waitUntil: 'networkidle0' });
    await page.waitForSelector('#catTbl tr.sup-group', { timeout: 20000 });
    await sleep(600);

    console.log('=== 1. 页面与列顺序 ===');
    const s0 = await page.evaluate(() => ({
      page: window.BoardPages.current(),
      tabs: [...document.querySelectorAll('.pg-tab')].map(e => e.dataset.page),
      labels: [...document.querySelectorAll('.pg-tab .pg-tab-top')].map(e => e.textContent.trim()),
      heads: [...document.querySelectorAll('#catTbl thead th')].map(e => e.textContent.trim()),
      meta: document.getElementById('catMeta').textContent.trim(),
      groups: document.querySelectorAll('#catTbl tr.sup-group').length,
      topFyHidden: document.getElementById('fySel').closest('.sel').hidden,
      fy: document.getElementById('catFy').value,
      dtRows: document.querySelectorAll('#dtTbl tbody tr').length,
      supRows: document.querySelectorAll('#supTbl tbody tr').length
    }));
    s0.amounts = await page.evaluate(() => [...document.querySelectorAll('#catTbl tr.sup-group')]
      .map(tr => Number(tr.children[2].textContent.replace(/[^0-9.-]/g, '')) || 0));
    const nCat = Number(s0.meta.split(' ')[0].replace(/,/g, ''));
    chk('刷新 #category 直接落在 Category 页，Company 名称生效，顶部财年隐藏',
      s0.page === 'category' && s0.tabs.length === 5 && s0.labels[1] === 'Company' &&
      s0.labels[3] === 'Category' && s0.topFyHidden && s0.fy, s0);
    chk('By Category 9 列（去掉 Internal/Manufacturer，保险类别后加市场活动类型），Supplier 在 Insurance 前',
      s0.heads.length === 9 && s0.heads[0] === 'Category' &&
      s0.heads[1] === 'Sub-Cat.' && s0.heads[2] === 'Supplier' &&
      s0.heads[3] === 'Insurance Cat.' && s0.heads[4] === 'Marketing Type' &&
      s0.heads[5] === 'Note' && s0.heads[6] === 'Date' &&
      /^PRPO Amount/.test(s0.heads[7]) && /^PO Paid/.test(s0.heads[8]), s0.heads);
    chk('一级分组=业务类别，数量与 meta 一致、按金额降序；隐藏页不渲染',
      s0.groups === nCat && s0.groups > 5 &&
      s0.amounts.every((v, i) => i === 0 || s0.amounts[i - 1] >= v) &&
      s0.dtRows === 0 && s0.supRows === 0, [s0.groups, nCat, s0.amounts.slice(0, 3)]);

    console.log('=== 2. 三级折叠（业务类别→子类别→供应商，保险类别为普通列） ===');
    const click = async sel => page.evaluate(async (sel) => {
      const el = document.querySelector(sel);
      const t0 = performance.now(); el.click(); const t1 = performance.now();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t0).toFixed(1);
    }, sel);
    const gMs = await click('#catTbl tr.sup-group .sup-toggle');
    await page.waitForSelector('#catTbl tr.sup-cat .sup-toggle', { timeout: 8000 });
    const cMs = await click('#catTbl tr.sup-cat .sup-toggle');
    await page.waitForSelector('#catTbl tr.sup-sub .sup-toggle', { timeout: 8000 });
    const sMs = await click('#catTbl tr.sup-sub .sup-toggle');
    await waitFor(page, () => document.querySelectorAll('#catTbl tr.sup-child').length > 0, 8000, 'category children');
    const tree = await page.evaluate(() => {
      const cat = document.querySelector('#catTbl tr.sup-cat'),
        sub = document.querySelector('#catTbl tr.sup-sub'), kid = document.querySelector('#catTbl tr.sup-child');
      const cells = [...kid.children].map(td => td.textContent.trim());
      const money = t => Number(String(t).replace(/[^0-9.-]/g, '')) || 0;
      return {
        catCell: cat.children[1].textContent.replace(/\s+/g, ' ').trim(),
        subCell: sub.children[2].textContent.replace(/\s+/g, ' ').trim(),
        cells, kids: document.querySelectorAll('#catTbl tr.sup-child').length,
        ins: document.querySelectorAll('#catTbl tr.sup-ins').length,
        subOrders: Number((sub.querySelector('.sup-gn').textContent.match(/[\d,]+ orders/) || ['0'])[0].replace(/[^\d]/g, '')),
        sum: [...document.querySelectorAll('#catTbl tr.sup-child')].reduce((a, tr) => a + money(tr.children[7].textContent), 0),
        subAmount: money(sub.children[4].textContent)
      };
    });
    chk('Category → Sub-category → Supplier 三级展开，无保险类别展开层',
      gMs < 300 && cMs < 300 && sMs < 300 && tree.ins === 0 &&
      tree.catCell.startsWith('−') && tree.subCell.startsWith('−') &&
      tree.subCell.indexOf('orders') > 0,
      { gMs, cMs, sMs, cat: tree.catCell.slice(0, 40), sub: tree.subCell.slice(0, 60), ins: tree.ins });
    chk('明细行 9 列：类别/子类别/供应商三列留空，保险类别与市场活动类型为普通列，Date 在其后，金额属实',
      tree.kids > 0 && tree.cells.length === 9 && !tree.cells[0] && !tree.cells[1] &&
      !tree.cells[2] && tree.cells[6].indexOf('-') > 0 &&
      Math.abs(tree.sum - tree.subAmount) < 0.05 && tree.kids <= tree.subOrders,
      [tree.kids, tree.subOrders, tree.sum, tree.subAmount, tree.cells]);
    await click('#byCatXbar .xbtn[data-xall="1"]');
    const all = await page.evaluate(() => ({
      cats: document.querySelectorAll('#catTbl tr.sup-cat').length,
      subs: document.querySelectorAll('#catTbl tr.sup-sub').length,
      ins: document.querySelectorAll('#catTbl tr.sup-ins').length,
      kids: document.querySelectorAll('#catTbl tr.sup-child').length
    }));
    chk('Expand all 展开全部层级（无保险类别层），Collapse all 收回到一级分组',
      all.cats > 0 && all.subs > 0 && all.ins === 0 && all.kids > 5000, all);
    await click('#byCatXbar .xbtn[data-xall="0"]');
    const collapsed = await page.evaluate(() => ({
      groups: document.querySelectorAll('#catTbl tr.sup-group').length,
      others: document.querySelectorAll('#catTbl tr.sup-cat, #catTbl tr.sup-sub, #catTbl tr.sup-ins, #catTbl tr.sup-child').length
    }));
    chk('Collapse all 后 DOM 只保留一级分组', collapsed.groups === nCat && collapsed.others === 0, collapsed);

    console.log('=== 3. 筛选 / 财年 / 日期 ===');
    await click('#catTbl thead .dt-funnel');
    await waitFor(page, () => document.querySelectorAll('#catPop .dt-list input').length > 0, 8000, 'cat values');
    await page.evaluate(() => {
      const box = document.querySelector('#catPop .dt-list');
      box.querySelector('input').checked = true;
      document.querySelector('#catPop [data-act=ok]').click();
    });
    await sleep(400);
    const filt = await page.evaluate(() => ({
      chip: !!document.querySelector('#catChips button[data-k="catcol"]'),
      meta: document.getElementById('catMeta').textContent.trim(),
      funnel: document.querySelectorAll('#catTbl thead .dt-funnel.on').length,
      dtMeta: document.getElementById('dtMeta').textContent.trim()
    }));
    chk('Category 列头筛选生效且独立（本页 chip + 漏斗高亮，Company 表未加载不受影响）',
      filt.chip && filt.funnel === 1 && filt.meta !== s0.meta && filt.dtMeta === '', filt);
    await page.evaluate(() => document.querySelector('#catChips button[data-k="catcol"]').click());
    await sleep(400);
    const cleared = await page.evaluate(() => document.getElementById('catMeta').textContent.trim());
    chk('Category 筛选 chip 可单独清除', cleared === s0.meta, [cleared, s0.meta]);

    const fys = await page.$$eval('#catFy option', o => o.map(x => x.value).filter(Boolean));
    const otherFy = fys.find(v => v !== s0.fy);
    const ranges = await page.evaluate(async () => (await (await fetch('/api/board/options')).json()).fyRange);
    await page.select('#catFy', otherFy);
    await sleep(1800);
    const fyGot = await page.evaluate(() => ({
      fy: document.getElementById('catFy').value,
      dtFy: document.getElementById('dtFy').value,
      supFy: document.getElementById('supFy').value,
      from: document.getElementById('catFrom').value,
      to: document.getElementById('catTo').value,
      dtFrom: document.getElementById('dtFrom').value,
      supFrom: document.getElementById('supFrom').value
    }));
    chk('Category 表头选财年 → 只填本页日期框，其它页保持各自状态',
      fyGot.fy === otherFy &&
      fyGot.from === ranges[otherFy].from && fyGot.to === ranges[otherFy].to &&
      fyGot.dtFy !== otherFy && fyGot.supFy !== otherFy &&
      fyGot.dtFrom === '' && fyGot.supFrom === '', fyGot);
    await page.evaluate(() => {
      const f = document.getElementById('catFrom'), t = document.getElementById('catTo');
      f.value = '2026-08-01'; t.value = '2026-08-31';
      f.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(page, () => /2026-08-01 ~ 2026-08-31/.test(
      document.getElementById('catMeta').textContent), 10000, 'cat custom date applied');
    await sleep(250);
    const custom = await page.evaluate(() => ({
      fy: document.getElementById('catFy').value,
      dtFy: document.getElementById('dtFy').value,
      from: document.getElementById('catFrom').value,
      supFrom: document.getElementById('supFrom').value
    }));
    chk('Category 改日期 → 只清本页财年、其它页日期/财年不受影响',
      custom.fy === '' && custom.from === '2026-08-01' &&
      custom.dtFy !== '' && custom.supFrom === '', custom);

    console.log('=== 4. 导出与刷新 ===');
    chk('By Category Export View 点击默认 CSV',
      await page.evaluate(() => window.BoardPages.exportFmt() === 'csv'));
    await page.evaluate(() => {
      window.__csvs = []; window.__xlsx = null;
      URL.createObjectURL = function (blob) {
        blob.text().then(t => window.__csvs.push(t));
        blob.arrayBuffer().then(b => {
          window.__xlsx = { head: Array.from(new Uint8Array(b).slice(0, 4)),
                            txt: new TextDecoder().decode(b) };
        });
        return 'blob:test';
      };
      HTMLAnchorElement.prototype.click = function () {};
    });
    await page.click('#catExport + [data-exp-caret]');
    await page.click('#expFmtMenu button[data-fmt="xlsx"]');
    await page.evaluate(() => document.getElementById('catExport').click());
    await waitFor(page, () => !!window.__xlsx, 8000, 'category xlsx');
    const catXlsx = await page.evaluate(() => ({
      head: window.__xlsx.head,
      noWrap: window.__xlsx.txt.includes('wrapText="0"'),
      fixedRow: window.__xlsx.txt.includes('customHeight="1"')
    }));
    chk('By Category Export View 切 Excel 导出（不自动换行、固定行高）',
      catXlsx.head.join(',') === '80,75,3,4' && catXlsx.noWrap && catXlsx.fixedRow, catXlsx);
    await page.click('#catExport + [data-exp-caret]');
    await page.click('#expFmtMenu button[data-fmt="csv"]');
    await page.evaluate(() => { window.__csvs = []; document.getElementById('catExport').click(); });
    await waitFor(page, () => (window.__csvs || []).length > 0, 8000, 'category csv');
    const csv = await page.evaluate(() => {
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
      const vis = [...document.querySelectorAll('#catTbl tbody tr')]
        .filter(tr => tr.getClientRects().length > 0).length;
      return { header: rows[0], n: rows.length, vis,
               meta: document.getElementById('catMeta').textContent.trim() };
    });
    chk('By Category Export View 导出当前可见行 CSV（Supplier 在 Insurance 前，含市场活动类型，9 列）',
      csv.header.length === 9 && csv.header[0] === 'Category' &&
      csv.header[2] === 'Supplier' && csv.header[3] === 'Insurance Cat.' &&
      csv.header[4] === 'Marketing Type' && csv.header[5] === 'Note' &&
      csv.header[6] === 'Date' && csv.header[7] === 'PRPO Amount (RMB)' &&
      csv.n === csv.vis + 1 &&
      csv.vis < Number((csv.meta.match(/·\s*([\d,]+)\s*orders/) || [0, '0'])[1].replace(/,/g, '')), csv);

    await page.select('#catFy', otherFy);
    await sleep(1600);
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#catTbl tr.sup-group', { timeout: 20000 });
    await sleep(600);
    const kept = await page.evaluate(() => ({
      page: window.BoardPages.current(), hash: location.hash,
      fy: document.getElementById('catFy').value,
      from: document.getElementById('catFrom').value,
      chip: !!document.querySelector('#catChips button[data-k="dtrange"]')
    }));
    chk('刷新后仍停在 Category 页，表头财年与联动日期保留',
      kept.page === 'category' && kept.hash === '#category' && kept.fy === otherFy &&
      kept.from === ranges[otherFy].from && !kept.chip, kept);

    chk('全程无 JS 报错', errs.length === 0, errs.slice(0, 5));
    console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + pass);
  } catch (e) {
    fail++;
    console.log('  XX  ' + e.message);
  } finally {
    await browser.close();
    process.exit(fail ? 1 : 0);
  }
})();
