/* 侧边统一筛选 + 财年下拉多选 + 日期拖动条/手输 + 右侧抽屉 + 全宽标题栏 + 页签 + 表格统一 回归 */
const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:5000';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = (page, fn, ms, label, arg) =>
  page.waitForFunction(fn, { timeout: ms }, arg).catch(() => { throw new Error('timeout: ' + label); });
let pass = 0, fail = 0;
const chk = (name, ok, extra) => {
  if (ok) { pass++; console.log('  OK  ' + name); }
  else { fail++; console.log('  XX  ' + name, extra === undefined ? '' : JSON.stringify(extra)); }
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 140)); });
  try {
    await page.setViewport({ width: 1440, height: 1000 });
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0, 25000, 'overview');

    console.log('=== 1. 标题栏横贯整页 + 无小字说明 ===');
    const hd = await page.evaluate(() => {
      const r = document.querySelector('.hd').getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth,
               h: Math.round(r.height), noSub: !document.querySelector('.hd-sub'),
               noStrip: !document.querySelector('.tab-strip'),
               page: document.querySelector('#sidePgName').textContent.trim(),
               sideTop: Math.round(document.querySelector('.side-nav').getBoundingClientRect().top) };
    });
    chk('标题栏从 x=0 横贯到页面右缘', hd.left === 0 && hd.right >= hd.vw - 16, hd);
    chk('标题栏小字说明与白色连接带已移除，显示当前页名',
      hd.noSub && hd.noStrip && hd.page === 'Overview' && hd.sideTop === hd.h, hd);

    console.log('=== 2. 页签在右上角、激活页签直连背景 ===');
    const tab = await page.evaluate(() => {
      const on = document.querySelector('.pg-tab.on');
      const a = on.getBoundingClientRect(), h = document.querySelector('.hd').getBoundingClientRect();
      return { label: on.querySelector('.pg-tab-top').textContent.trim(),
               sub: !!document.querySelector('.pg-tab-sub'),
               bottom: Math.round(a.bottom), hdBottom: Math.round(h.bottom),
               strip: !!document.querySelector('.tab-strip'),
               onBg: getComputedStyle(on).backgroundColor,
               shadow: getComputedStyle(on).boxShadow,
               radius: getComputedStyle(on).borderRadius,
               n: document.querySelectorAll('.pg-tab').length,
               aria: on.getAttribute('aria-current') };
    });
    chk('激活页签与标题栏底边齐平、直角、品牌橙上带与连接带/无副标题',
      tab.bottom === tab.hdBottom && !tab.strip && !tab.sub &&
      tab.onBg === 'rgb(255, 255, 255)' && !/inset 0 3px/.test(tab.shadow) &&
      /rgb\(255, 107, 18\) 0px -3px 0px 0px inset/.test(tab.shadow) && tab.radius === '0px', tab);
    chk('激活页签唯一且为 Overview', tab.n === 5 && tab.label === 'Overview' && tab.aria === 'page', tab);

    console.log('=== 3. 财年下拉多选 + 日期拖动条/手输 ===');
    chk('侧栏无滚动条、财年收为下拉入口', await page.evaluate(() => {
      const f = document.getElementById('sideFbar');
      return f.scrollHeight <= f.clientHeight + 1 &&
        !!document.getElementById('fyDropBtn') && !document.getElementById('fyMulti').offsetParent;
    }));
    await page.click('#fyDropBtn');
    await waitFor(page, () => !document.getElementById('fyMulti').hidden &&
      document.querySelectorAll('#fyMulti .fy-opt').length > 0, 10000, 'fy drawer');
    const fy0 = await page.evaluate(() => [...document.querySelectorAll('#fyMulti input:checked')].map(x => x.value));
    chk('默认只选最新财年 FY2627', fy0.join() === 'FY2627', fy0);
    const expMultiTxn = await page.evaluate(async () => {
      const d = await (await fetch('/api/board/data?fy=FY2526&fy=FY2627&cur=RMB')).json();
      return d.kpi.find(x => x.k === 'txn').v.toLocaleString('en-US');
    });
    await page.click('#fyMulti .fy-opt[data-fy=FY2526] input');
    await waitFor(page, s => document.querySelectorAll('#kpis .k-val')[3].textContent.includes(s),
      25000, 'multi fy kpi', expMultiTxn);
    const fy2 = await page.evaluate(() => [...document.querySelectorAll('#fyMulti input:checked')].map(x => x.value));
    chk('财年多选生效（FY2526+FY2627 → ' + expMultiTxn + ' 单）', fy2.join() === 'FY2526,FY2627', fy2);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const e = document.querySelector('#drFrom'); e.value = '2025-10-01';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(page, () => document.querySelector('#sideDateSlicer').dataset.hasDate === '1', 15000, 'manual date');
    const md = await page.evaluate(() => ({
      from: document.querySelector('#drFrom').value,
      min: +document.querySelector('#drMin').value,
      max: +document.querySelector('#drMax').value,
      fill: document.querySelector('#drFill').style.left
    }));
    chk('手动输入日期同步双滑块手柄与高亮轨', md.from === '2025-10-01' && md.min > 0 && !!md.fill, md);
    const before = await page.evaluate(() => document.querySelectorAll('#kpis .k-val')[3].textContent.trim());
    await page.evaluate(() => {
      const e = document.querySelector('#drMax'); e.value = Number(e.max) - 150;
      e.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitFor(page, prev => document.querySelectorAll('#kpis .k-val')[3].textContent.trim() !== prev,
      25000, 'slider data', before);
    chk('拖动日期滑块实时重算数据', true,
      { before, after: await page.evaluate(() => document.querySelectorAll('#kpis .k-val')[3].textContent.trim()) });
    await page.click('#dateClearBtn');
    await waitFor(page, () => document.querySelector('#sideDateSlicer').dataset.hasDate === '0', 15000, 'clear date');
    chk('清除日期回到财年口径', true);

    console.log('=== 4. 所有页面筛选控制都在侧边、切片器右侧弹窗 ===');
    for (const [key, rowsSel] of [['detail', '#dtTbl tbody tr'], ['supplier', '#supTbl tbody tr'],
                                  ['category', '#catTbl tbody tr'], ['framework', '#fcTbl tbody tr']]) {
      await page.evaluate(k => document.querySelector('.pg-tab[data-page=' + k + ']').click(), key);
      await waitFor(page, s => document.querySelectorAll(s).length > 0, 25000, key + ' rows', rowsSel);
      const st = await page.evaluate(k => ({
        page: window.BoardPages.current(),
        pane: !document.querySelector('#sideFbar .side-pane[data-pane="' + k + '"]').hidden,
        shared: !document.querySelector('#sideShared').hidden,
        pgName: document.querySelector('#sidePgName').textContent.trim(),
        tabLabel: document.querySelector('.pg-tab.on .pg-tab-top').textContent.trim(),
        cardControls: !!document.querySelector('.page:not([hidden]) .card-h select, .page:not([hidden]) .card-h input[type=date], .page:not([hidden]) .card-h button.btn'),
        dateSlicer: !document.querySelector('#sideDateSlicer').hidden,
        fyShown: !document.querySelector('#fyDropBtn').hidden,
        fyHiddenOnFramework: k === 'framework' ? document.querySelector('#fyDropBtn').hidden : true,
        noScroll: document.getElementById('sideFbar').scrollHeight <= document.getElementById('sideFbar').clientHeight + 1
      }), key);
      chk(key + ' 页侧栏复用共享筛选、卡片头无筛选控件、无滚动条',
        st.page === key && st.pane && (key === 'framework' ? !st.shared : st.shared) &&
        !st.cardControls && st.dateSlicer &&
        (key === 'framework' ? st.fyHiddenOnFramework : st.fyShown) && st.noScroll &&
        st.tabLabel === st.pgName, st);
      if (key !== 'framework') {
        const ind = await page.evaluate(async () => {
          const opts = await (await fetch('/api/board/options')).json();
          const fy = document.querySelector('#fyDropBtn').textContent.trim();
          return {
            from: document.querySelector('#drFrom').value,
            to: document.querySelector('#drTo').value,
            fybtn: fy,
            fyFrom: (opts.fyRange[fy] || {}).from,
            fyTo: (opts.fyRange[fy] || {}).to
          };
        });
        chk(key + ' 页财年独立且日期轴跟随本页财年',
          ind.fybtn === 'FY2627' && ind.from === ind.fyFrom && ind.to === ind.fyTo, ind);
      }
    }
    /* 切片器取值向右侧抽屉弹出，不在侧栏格子内平铺 */
    await page.evaluate(() => document.querySelector('.pg-tab[data-page=overview]').click());
    await sleep(300);
    await page.click('#fbar .fd-btn');
    await waitFor(page, () => !document.getElementById('slicerPop').hidden &&
      document.querySelector('#slicerPopBody .fpop') !== null, 10000, 'slicer drawer');
    chk('品牌等切片器取值在右侧抽屉展示，不在侧栏格子内展开', await page.evaluate(() =>
      document.querySelector('#slicerPopBody .fpop').getBoundingClientRect().left >= 256 &&
      document.querySelector('#slicerPopBody .fpop-b label') !== null));
    await page.keyboard.press('Escape');

    console.log('=== 5. 所有表格样式参考 Company ===');
    const th = await page.evaluate(() => {
      const bg = s => getComputedStyle(document.querySelector(s)).backgroundColor;
      const bb = s => getComputedStyle(document.querySelector(s)).borderBottomColor;
      return {
        dt: [bg('#dtTbl thead th'), bb('#dtTbl thead th')],
        sup: [bg('#supTbl thead th'), bb('#supTbl thead th')],
        cat: [bg('#catTbl thead th'), bb('#catTbl thead th')],
        fc: [bg('#fcTbl thead th'), bb('#fcTbl thead th')]
      };
    });
    chk('四张表头底色与蓝色下边线完全一致',
      JSON.stringify(th.sup) === JSON.stringify(th.dt) &&
      JSON.stringify(th.cat) === JSON.stringify(th.dt) &&
      JSON.stringify(th.fc) === JSON.stringify(th.dt), th);

    chk('全程 0 JS 报错', errs.length === 0, errs);
    console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + pass);
  } catch (e) {
    fail++;
    console.log('  XX  ' + e.message);
    console.log('\nFAILED ' + fail + ' / ' + pass);
  } finally {
    await browser.close();
    process.exit(fail ? 1 : 0);
  }
})();
