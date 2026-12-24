/**
 * 标题栏页签（多页面切换基础）检查，服务先起
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/page_tabs_check.js
 *
 * 盯住：右上角两段式页签（无副标题 / 无白色连接带，直接连接背景）、
 *       页签切换时其他控件零位移、未实现页不能伪装成当前页、
 *       BoardPages.register/go 的接口可用、三档宽度不溢出。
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
async function waitFor(page, fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await page.evaluate(fn)) return true;
    await sleep(150);
  }
  throw new Error('timeout: ' + label);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 140)); });
  try {
    await page.setViewport({ width: 1920, height: 1050 });
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0, 15000, 'charts');
    await sleep(400);

    console.log('=== 1. 两段式文件夹页签 + 全宽标题栏（无连接带） ===');
    const tabs = await page.evaluate(() => [...document.querySelectorAll('.pg-tab')].map(e => {
      const b = e.getBoundingClientRect();
      return {
        page: e.dataset.page, label: e.querySelector('.pg-tab-top').textContent.trim(),
        sub: (e.querySelector('.pg-tab-sub') || {}).textContent || '',
        on: e.classList.contains('on'), current: e.getAttribute('aria-current'),
        bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color,
        hasIcon: !!e.querySelector('svg.pg-tab-ico'),
        x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
        bottom: Math.round(b.bottom)
      };
    }));
    const chrome = await page.evaluate(() => {
      const hd = document.querySelector('.hd').getBoundingClientRect();
      const nv = document.querySelector('.side-nav').getBoundingClientRect();
      const on = document.querySelector('.pg-tab.on').getBoundingClientRect();
      return { hdLeft: Math.round(hd.left), hdRight: Math.round(hd.right),
               hdH: Math.round(hd.height), hdBottom: Math.round(hd.bottom), vw: innerWidth,
               onBottom: Math.round(on.bottom),
               navTop: Math.round(nv.top), navH: Math.round(nv.height),
               navFixed: getComputedStyle(document.querySelector('.side-nav')).position,
               vh: innerHeight, halfW: innerWidth / 2,
               noStrip: !document.querySelector('.tab-strip'),
               noSub: !document.querySelector('.hd-sub'),
               pgName: document.querySelector('#sidePgName').textContent.trim() };
    });
    console.log('    ' + JSON.stringify(tabs.map(t => [t.page, t.label, t.sub, t.on])));
    chk('五个页签且首签为 Overview（Geo 页暂时下线）',
      tabs.length === 5 && tabs[0].page === 'overview' && tabs[0].label === 'Overview', tabs);
    chk('每页单行标签 + 图标（无副标题）',
      tabs.every(t => t.hasIcon && t.label && !t.sub) &&
      tabs[1].label === 'Company' && tabs[2].label === 'Suppliers' &&
      tabs[3].label === 'Category' && tabs[4].label === 'Framework', tabs);
    chk('标题栏横贯整页、无小字说明、侧栏显示当前页名',
      chrome.hdLeft === 0 && chrome.hdRight >= chrome.vw - 16 &&
      chrome.hdH === 56 && chrome.noSub && chrome.noStrip && chrome.pgName === 'Overview', chrome);
    chk('左侧控制轨固定左侧，起于标题栏下方',
      chrome.navFixed === 'fixed' && chrome.navTop === chrome.hdH &&
      chrome.navH === chrome.vh - chrome.hdH, chrome);
    chk('五个页签横向排列在顶栏右上角',
      tabs.every(t => t.y >= 0) && tabs[0].x < tabs[1].x && tabs[1].x < tabs[2].x &&
      tabs[2].x < tabs[3].x && tabs[3].x < tabs[4].x &&
      tabs.every(t => t.y === tabs[0].y) && tabs[0].x > chrome.halfW,
      tabs.map(t => [t.x, t.y]));
    chk('激活页签底边直接齐平标题栏底边（无白色连接带）',
      chrome.onBottom === chrome.hdBottom && chrome.noStrip, chrome);
    chk('选中页白底深蓝字、未选中浅灰底（集团色系）',
      tabs[0].bg === 'rgb(255, 255, 255)' && tabs[0].color === 'rgb(14, 56, 94)' &&
      tabs[1].bg === 'rgb(228, 232, 237)', tabs);
    chk('选中页有 aria-current', tabs[0].current === 'page' && !tabs[1].current, tabs);
    chk('页签在顶栏右上角、侧栏无页签', await page.evaluate(() =>
      !!document.querySelector('.hd #pgTabList') && !document.querySelector('.side-nav .pg-tab')));

    console.log('=== 2. 页签都能真正切换 ===');
    const before = await page.evaluate(() => {
      const p = s => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; };
      return { hd: Math.round(document.querySelector('.hd').getBoundingClientRect().height),
               fy: p('#fyDropBtn'), cur: p('#curSeg'),
               kpiHidden: document.querySelector('.kpis').hidden };
    });
    await page.click('.pg-tab[data-page="detail"]');
    await waitFor(page, () => document.querySelectorAll('#dtTbl tbody tr').length > 0, 12000, 'detail rows');
    const after = await page.evaluate(() => {
      const p = s => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; };
      return { hd: Math.round(document.querySelector('.hd').getBoundingClientRect().height),
               fy: p('#fyDropBtn'), cur: p('#curSeg'),
               kpiHidden: document.querySelector('.kpis').hidden,
               on: [...document.querySelectorAll('.pg-tab.on')].map(e => e.dataset.page),
               detailVisible: !document.getElementById('pgDetail').hidden,
               overviewHidden: document.getElementById('pgOverview').hidden,
               fyHidden: document.querySelector('#fyDropBtn').hidden,
               sharedShown: !document.querySelector('#sideShared').hidden,
               current: window.BoardPages.current() };
    });
    console.log('    ' + JSON.stringify(after));
    chk('Detail 页签切换到第二页', after.on.length === 1 && after.on[0] === 'detail' &&
      after.current === 'detail' && after.detailVisible && after.overviewHidden, after);
    chk('切页顶栏高度不变、侧栏币种仍居左侧（Detail 页共享筛选生效）',
      before.hd === after.hd && before.cur[0] === after.cur[0] &&
      !before.kpiHidden && after.kpiHidden && !after.fyHidden && after.sharedShown,
      [before, after]);
    chk('Detail 页隐藏 KPI 与 Overview 专属面板', after.kpiHidden &&
      await page.evaluate(() => document.querySelector('.side-pane[data-pane=overview]').hidden), after);
    await page.click('.pg-tab[data-page="framework"]');
    await sleep(400);
    chk('Framework 页签切到独立协议页，Overview 不再有协议表', await page.evaluate(() =>
      window.BoardPages.current() === 'framework' &&
      !!document.querySelector('#pgFramework #fcCard') &&
      !document.querySelector('#pgOverview #fcCard') &&
      document.querySelector('.side-pane[data-pane=overview]').hidden &&
      document.querySelector('.kpis').hidden &&
      document.querySelector('#fyDropBtn').hidden &&
      document.getElementById('pgDetail').hidden));
    await page.click('.pg-tab[data-page="overview"]');
    await sleep(400);
    chk('返回 Overview：协议卡留在 Framework，共享筛选恢复', await page.evaluate(() =>
      window.BoardPages.current() === 'overview' &&
      !!document.querySelector('#pgFramework #fcCard') &&
      document.getElementById('pgOverview').hidden === false &&
      document.querySelector('.side-pane[data-pane=overview]').hidden === false &&
      document.querySelector('#sideShared').hidden === false &&
      document.querySelector('.kpis').hidden === false &&
      !document.querySelector('#fyDropBtn').hidden));

    console.log('=== 3. 注册新页后可真正切换 ===');
    const reg = await page.evaluate(async () => {
      let hits = 0;
      window.BoardPages.register('demo', { label: 'Demo Page', enter: () => { hits++; } });
      const added = [...document.querySelectorAll('.pg-tab')].map(e => e.dataset.page);
      window.BoardPages.go('demo');
      const on = [...document.querySelectorAll('.pg-tab.on')].map(e => e.dataset.page);
      const label = document.querySelector('.pg-tab.on .pg-tab-top').textContent.trim();
      window.BoardPages.go('overview');
      return { added, on, label, hits, back: window.BoardPages.current() };
    });
    console.log('    ' + JSON.stringify(reg));
    chk('register 后自动多一个页签', reg.added.length === 6 && reg.added[5] === 'demo', reg.added);
    chk('go 切换选中态并调用 enter', reg.on.length === 1 && reg.on[0] === 'demo' && reg.label === 'Demo Page' && reg.hits === 1, reg);
    chk('可切回 Overview', reg.back === 'overview', reg.back);

    console.log('=== 4. 多宽度不溢出、顶栏高度稳定 ===');
    /* 上面注册了一个测试页（6 个页签），重载回到正式的五个页签再量版式 */
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0, 15000, 'reload');
    for (const w of [1440, 1280]) {
      await page.setViewport({ width: w, height: 1050 });
      await sleep(350);
      const g = await page.evaluate(() => {
        const hd = document.querySelector('.hd');
        const right = s => document.querySelector(s).getBoundingClientRect().right;
        const left = s => document.querySelector(s).getBoundingClientRect().left;
        const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pad'));
        const navW = parseFloat(getComputedStyle(document.documentElement)
          .getPropertyValue('--nav-w'));
        return { h: Math.round(hd.getBoundingClientRect().height),
                 overflow: hd.scrollWidth > hd.clientWidth + 1,
                 cut: [...document.querySelectorAll('.pg-tab-top')]
                   .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent),
                 navLeft: Math.round(left('.side-nav')),
                 navW: navW,
                 kpiLeft: Math.round(left('.kpis')),
                 titleRight: Math.round(right('.hd-l')),
                 hdRight: Math.round(right('.hd')),
                 tabRight: Math.round(right('#pgTabList')),
                 tabGap: Math.round(innerWidth - 15 - right('#pgTabList')), // 15px 为滚动条
                 expRight: Math.round(right('#btnExport')),
                 expGap: Math.round(innerWidth - 15 - right('#btnExport')),
                 pad: pad,
                 expInHd: !!document.querySelector('.hd #btnExport'),
                 expInFbar: !!document.querySelector('.fbar #btnExport') };
      });
      console.log('    ' + w + ' ' + JSON.stringify(g));
      chk(w + 'px 顶栏仍 56px 且无溢出/截断',
        g.h === 56 && !g.overflow && g.cut.length === 0, g);
      chk(w + 'px 侧边控制轨固定且内容区右移', g.navLeft === 0 &&
        g.navW >= 60 && Math.abs(g.kpiLeft - g.navW) <= 1, g);
      chk(w + 'px 页签胶囊贴页面右上角（顶栏控件已移入侧边栏）',
        !g.expInHd && Math.abs(g.tabGap - g.pad) <= 2, g);
      chk(w + 'px Export View 在左侧筛选控制轨内',
        g.expInFbar && g.expRight > 0 && g.expRight <= g.navW, g);
    }

    console.log('\n=== 6b. 切回概览时 Top10 不被放大 ===');
    await page.setViewport({ width: 1600, height: 1000 });
    await sleep(350);
    const fy0 = await page.$eval('#fyDropBtn', s => s.textContent.trim());
    const fyList = await page.$$eval('#fyMulti .fy-opt', o => o.map(x => x.dataset.fy));
    const fy1 = fyList.find(f => f !== fy0);
    if (fy1) {
      await page.click('#fyDropBtn');
      await page.click('#fyMulti .fy-opt[data-fy=' + fy1 + '] input');
      await sleep(1600);
      await page.keyboard.press('Escape');
    }
    await page.click('.pg-tab[data-page="detail"]');
    await sleep(600);
    if (fy1) {
      const dec = await page.evaluate(async () => {
        const opts = await (await fetch('/api/board/options')).json();
        const d = await (await fetch('/api/board/detail')).json();
        const rows = Number(document.getElementById('dtMeta').textContent.split(' ')[0].replace(/,/g, ''));
        return { latestFy: opts.latestFy,
                 fyBtn: document.getElementById('fyDropBtn').textContent.trim(),
                 rows, total: d.total, meta: document.getElementById('dtMeta').textContent.trim(),
                 dates: document.getElementById('drFrom').value === (opts.fyRange[opts.latestFy] || {}).from &&
                        document.getElementById('drTo').value === (opts.fyRange[opts.latestFy] || {}).to,
                 hidden: document.querySelector('#fyDropBtn').hidden };
      });
      chk('侧栏财年选择只作用 Overview：进 Detail 仍是默认最新财年、日期轴跟随该财年',
        dec.fyBtn === dec.latestFy && !dec.hidden && dec.rows === dec.total && dec.dates &&
        dec.meta.indexOf(dec.latestFy) >= 0, dec);
    }
    await page.click('.pg-tab[data-page="overview"]');
    await sleep(1600);
    const top = await page.evaluate(() => {
      const svg = document.querySelector('#chMonthly svg');
      if (!svg) return null;
      const box = document.getElementById('chMonthly');
      const cs = getComputedStyle(box);
      const inner = box.clientWidth -
        parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return { w: +svg.getAttribute('width'), box: Math.round(inner),
               rendered: +svg.getBoundingClientRect().width.toFixed(2) };
    });
    chk('月度图 SVG 宽度=容器内宽（1:1 不缩放）',
      !!top && Math.abs(top.w - top.box) <= 1 &&
      Math.abs(top.rendered - top.w) <= 1, top);
    if (fy1) {
      await page.click('#fyDropBtn');
      await page.click('#fyMulti .fy-opt[data-fy=' + fy0 + '] input');
      await sleep(1200);
      await page.keyboard.press('Escape');
    }

    console.log('\n=== 7. 刷新首帧不闪回 Overview ===');
    for (const hash of ['detail', 'framework']) {
      const p = await browser.newPage();
      p.on('pageerror', e => errs.push('PAGEERROR ' + hash + ' ' + e.message));
      p.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + hash + ' ' + m.text().slice(0, 140)); });
      await p.setViewport({ width: 1440, height: 900 });
      await p.evaluateOnNewDocument((h) => {
        window.__vis = [];
        const t0 = Date.now();
        function snap() {
          const ov = document.getElementById('pgOverview');
          const target = document.getElementById(h === 'detail' ? 'pgDetail' : 'pgFramework');
          if (ov) window.__vis.push({
            t: Date.now() - t0,
            ov: getComputedStyle(ov).display !== 'none',
            target: !!target && getComputedStyle(target).display !== 'none'
          });
          if (Date.now() - t0 < 5000) setTimeout(snap, 16);
        }
        document.addEventListener('DOMContentLoaded', snap);
      }, hash);
      await p.goto(BASE + '/dash?t=' + Date.now() + '#' + hash,
        { waitUntil: 'networkidle0', timeout: 30000 });
      await sleep(250);
      const samples = await p.evaluate(() => window.__vis || []);
      await p.close();
      const flashes = samples.filter(s => s.ov);
      chk(hash + ' 刷新全程未见 Overview', flashes.length === 0,
        { samples: samples.length, flashes: flashes.slice(0, 4) });
      chk(hash + ' 最终停在目标页',
        samples.length > 0 && samples[samples.length - 1].target,
        samples[samples.length - 1]);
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
