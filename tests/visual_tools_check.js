/**
 * 视觉对象头部工具 + 交互模式检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/visual_tools_check.js
 *
 * 盯住三组 Power BI 式能力：
 *   1) 上钻 / 转至下一级 / 展开所有下一级（v-back / v-down / v-exp）
 *   2) 影响此视觉对象的筛选器与切片器（v-flt → #vtPop）
 *   3) 突出显示开关（v-hl）：highlight 淡化其余 vs filter 只留当前
 * 期望值一律从 API 现场取，不写死行数与金额。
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
const count = (page, s) => page.evaluate(sel => document.querySelectorAll(sel).length, s);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('response', r => {
    if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' +
      decodeURIComponent(r.url().replace(BASE, '')));
  });
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 140)); });
  try {
    await page.setViewport({ width: 1600, height: 1000 });
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0, 15000, 'charts');
    /* 默认突出显示 = 开 */
    await page.evaluate(() => {
      const b = document.querySelector('.v-hl');
      if (b && b.classList.contains('off')) b.click();
    });
    await sleep(300);

    console.log('=== 1. 头部图标组按能力出现 ===');
    const icons = await page.evaluate(() => ({
      flt: [...document.querySelectorAll('.v-flt')].map(e => e.dataset.flt),
      af: document.querySelectorAll('.v-af').length,
      afBadges: [...document.querySelectorAll('.v-af .v-badge')].map(e => e.textContent),
      hl: document.querySelectorAll('.v-hl').length,
      back: document.querySelectorAll('.v-back').length,
      backVisible: [...document.querySelectorAll('.v-back')].filter(e => !e.hidden).length,
      down: [...document.querySelectorAll('.v-down')].map(e => ({
        name: (e.closest('.card').querySelector('.v-flt') || {}).dataset.flt,
        hidden: e.hidden
      })),
      exp: (() => {
        const e = document.querySelector('.v-exp');
        return e ? { hidden: e.hidden, disabled: e.disabled } : null;
      })(),
      drillSvg: document.querySelectorAll('.v-back svg').length
    }));
    chk('7 个视觉对象都有筛选浮层入口（已移除 Top10 图）',
      icons.flt.length === 7 && icons.flt.indexOf('contracts') >= 0 && icons.flt.indexOf('top') < 0, icons.flt);
    chk('可点选的 5 张概览图都有突出显示开关（热力图不参与点击）', icons.hl === 5, icons.hl);
    chk('筛选说明统一由漏斗承担，无重复双滑杆工具',
      icons.af === 0 && icons.afBadges.length === 0, [icons.af, icons.afBadges]);
    chk('无筛选时上钻按钮全部隐藏',
      icons.back >= 5 && icons.backVisible === 0, icons);
    chk('下钻按钮只出现在有层级的图（月度 / 方式饼图 / 帕累托）',
      icons.down.length === 3 &&
      icons.down.every(d => d.name === 'monthly' || d.name === 'methodDonut' || d.name === 'pareto') &&
      icons.down.every(d => d.hidden === false), icons.down);
    chk('类目明细有「展开所有下一级」且可用',
      !!icons.exp && icons.exp.hidden === false && icons.exp.disabled === false, icons.exp);
    chk('上钻是图标按钮（无文字，单个 svg）',
      icons.drillSvg === icons.back, { svg: icons.drillSvg, btns: icons.back });

    console.log('=== 2. 帕累托：点柱 → 高亮（淡化其余，不隐藏） ===');
    const pbase = await page.evaluate(() => {
      const r = document.querySelectorAll('#chPareto rect.pbar');
      return { n: r.length, first: r[0] ? r[0].dataset.cat : null };
    });
    chk('类别层有柱子', pbase.n > 1, pbase);
    await page.evaluate(() => document.querySelector('#chPareto rect.pbar')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 1 &&
      document.querySelectorAll('#chPareto rect.pbar.dv').length > 0, 10000, 'pareto chip + dim');
    const phl = await page.evaluate(() => ({
      bars: document.querySelectorAll('#chPareto rect.pbar').length,
      dim: document.querySelectorAll('#chPareto rect.pbar.dv').length,
      chips: [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim()),
      up: !!([...document.querySelectorAll('.v-back')]
        .find(e => e.dataset.clear === 'category' && !e.hidden))
    }));
    chk('高亮：柱子数量不变，其余全部淡化',
      phl.bars === pbase.n && phl.dim === pbase.n - 1, phl);
    chk('点柱生成 Category chip', /Category/.test(phl.chips.join('|')), phl.chips);
    chk('上钻按钮出现', phl.up === true, phl.up);

    console.log('=== 3. 影响此视觉对象的筛选器与切片器 ===');
    await page.evaluate(() => document.querySelector('.v-flt[data-flt="pareto"]').click());
    await waitFor(page, () => !document.getElementById('vtPop').hidden, 3000, 'vtpop open');
    const pop = await page.evaluate(() => {
      const p = document.getElementById('vtPop');
      return {
        head: p.querySelector('.vt-h').textContent.replace(/\s+/g, ' ').trim(),
        groups: [...p.querySelectorAll('.vt-g')].map(e => e.textContent.trim()),
        rows: [...p.querySelectorAll('.vt-row')].map(e =>
          e.querySelector('b').textContent + '=' + e.querySelector('span').textContent),
        mine: p.querySelectorAll('.vt-row.mine').length,
        box: (() => { const r = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()
      };
    });
    chk('浮层标题写明作用范围', /Filters affecting this visual/.test(pop.head), pop.head);
    chk('列出切片器（财年 / 币种）', pop.groups.indexOf('Slicers') >= 0 &&
      pop.rows.some(r => /^Fiscal year=FY/.test(r)) && pop.rows.some(r => /^Currency=/.test(r)), pop.rows);
    chk('列出页面筛选（Business Category，且标为本图造成）',
      pop.groups.indexOf('Filters') >= 0 &&
      pop.rows.some(r => /^Business Category=/.test(r)) && pop.mine === 1,
      { rows: pop.rows, mine: pop.mine });
    chk('浮层有实际尺寸（不是空壳）', pop.box.w > 200 && pop.box.h > 80, pop.box);
    await page.evaluate(() => document.body.click());
    await waitFor(page, () => document.getElementById('vtPop').hidden, 3000, 'vtpop close');
    chk('点外部关闭浮层', await page.evaluate(() => document.getElementById('vtPop').hidden));

    console.log('=== 4. 转至下一级 → 子类别 → 上钻回类别 ===');
    await page.evaluate(() => document.getElementById('chPareto')
      .closest('.card').querySelector('.v-down').click());
    await waitFor(page, () => /Sub-category/.test(document.getElementById('pTitle').textContent),
      6000, 'sub level');
    const sub = await page.evaluate(() => {
      const rows = document.querySelectorAll('#chPareto rect.pbar');
      return {
        title: document.getElementById('pTitle').textContent,
        bars: rows.length,
        cats: [...rows].map(e => e.dataset.cat),
        other: rows.length ? !!rows[rows.length - 1].dataset.other : false,
        downHidden: document.getElementById('chPareto').closest('.card').querySelector('.v-down').hidden
      };
    });
    chk('标题切到子类别层', /Sub-category Spend/.test(sub.title), sub.title);
    chk('子类别层柱数 ≤ 15（Top14 + Other）', sub.bars > 1 && sub.bars <= 15, sub.bars);
    chk('超出部分合并成 Other', sub.other === true || sub.bars < 15, sub);
    chk('子类别层隐藏「下一级」按钮', sub.downHidden === true);
    const subKeys = await page.evaluate(async () => {
      const d = await (await fetch('/api/board/data?cur=RMB')).json();
      return Object.values(d.pareto.subsMap || {}).reduce((a, b) => a.concat(b.map(x => x.k)), []);
    });
    chk('下钻轴标签为 FC 业务子类别（无采购子类别英文长串）',
      sub.cats.every(c => /^Other/.test(c) || subKeys.indexOf(c) >= 0) &&
      sub.cats.every(c => c.length <= 24),
      { cats: sub.cats.slice(0, 6), subKeys: subKeys.slice(0, 6) });

    await page.evaluate(() => document.getElementById('chPareto')
      .closest('.card').querySelector('.v-back').click());
    await waitFor(page, () => /Business Category Spend/.test(document.getElementById('pTitle').textContent),
      8000, 'back to category');
    chk('上钻回业务类别层', /Business Category Spend/.test(
      await page.evaluate(() => document.getElementById('pTitle').textContent)));

    /* 第 4 步留下的 category 筛选只命中 1 行，展开测试要先清掉 */
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 0, 8000, 'reset before expand');
    await sleep(600);

    console.log('=== 4b. 月度图下钻：Region → City → Company ===');
    {
      const pt = await page.evaluate(() => {
        const r = document.querySelector('#chMonthly svg').getBoundingClientRect();
        return { x: r.left + r.width * 0.12, y: r.top + r.height * 0.78 };
      });
      await page.mouse.click(pt.x, pt.y);
    }
    await waitFor(page, () => /Monthly Spend by City/.test(document.getElementById('mTitle').textContent),
      8000, 'monthly city');
    const cityLv = await page.evaluate(() => ({
      title: document.getElementById('mTitle').textContent,
      legend: document.getElementById('mLegend').textContent.trim(),
      chips: [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim())
    }));
    chk('点区域段下钻到城市层，并生成 Region chip',
      /Monthly Spend by City/.test(cityLv.title) &&
      /[\u4e00-\u9fa5]/.test(cityLv.legend) && cityLv.chips.some(c => /^Region/.test(c)), cityLv);
    {
      const pt = await page.evaluate(() => {
        const r = document.querySelector('#chMonthly svg').getBoundingClientRect();
        return { x: r.left + r.width * 0.12, y: r.top + r.height * 0.78 };
      });
      await page.mouse.click(pt.x, pt.y);
    }
    await waitFor(page, () => /Monthly Spend by Company/.test(document.getElementById('mTitle').textContent),
      8000, 'monthly company');
    const compLv = await page.evaluate(() => ({
      title: document.getElementById('mTitle').textContent,
      legend: document.getElementById('mLegend').textContent.trim(),
      chips: [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim()),
      down: document.getElementById('monthlyCard').querySelector('.v-down').hidden
    }));
    chk('点城市段下钻到公司层，并生成 City chip（公司显示英文简称）',
      /Monthly Spend by Company/.test(compLv.title) &&
      compLv.chips.some(c => /^City/.test(c)) && compLv.down === true &&
      /[A-Za-z0-9_]/.test(compLv.legend) && !/[\u4e00-\u9fa5]/.test(compLv.legend), compLv);
    await page.evaluate(() => document.getElementById('monthlyCard').querySelector('.v-back').click());
    await waitFor(page, () => /Monthly Spend by City/.test(document.getElementById('mTitle').textContent),
      8000, 'back to city');
    await page.evaluate(() => document.getElementById('monthlyCard').querySelector('.v-back').click());
    await waitFor(page, () => /Monthly Spend by Region/.test(document.getElementById('mTitle').textContent) &&
      document.querySelectorAll('#chips .chip').length === 0, 8000, 'back to region');
    chk('逐级上钻回到区域层且清空筛选',
      /Monthly Spend by Region/.test(await page.evaluate(() => document.getElementById('mTitle').textContent)));

    console.log('=== 5. 类目明细：业务类别 → 业务子类别 展开/上钻 ===');
    const cdN = await page.evaluate(async () => {
      const d = await (await fetch('/api/board/data?cur=RMB')).json();
      return { rows: (d.catdetail.rows || []).length, depts: (d.catdetail.deptTotals || []).length };
    });
    chk('默认折叠（没有业务子类别 行）', await count(page, '#chCat .cd-row') === 0 &&
      await count(page, '#chCat tr.cd-dept') === cdN.depts, await count(page, '#chCat .cd-row'));
    chk('类别明细是七列两层表', await page.evaluate(() => {
      const h = [...document.querySelectorAll('#chCat thead th')].map(e => e.textContent.trim());
      return h.length === 7 && h[0] === 'Business Category' && h[1] === 'Business Sub-category';
    }));
    await page.evaluate(() => document.querySelector('.v-exp').click());
    await waitFor(page, n => document.querySelectorAll('#chCat .cd-row').length === n,
      5000, 'expand all', cdN.rows);
    const expanded = await page.evaluate(() => ({
      rows: document.querySelectorAll('#chCat .cd-row').length,
      disabled: document.querySelector('.v-exp').disabled
    }));
    chk('一次展开所有部门', expanded.rows === cdN.rows, expanded);
    chk('全展开后按钮置灰（无可展开项）', expanded.disabled === true, expanded.disabled);
    const catSticky = await page.evaluate(() => {
      const box = document.getElementById('chCat'), th = box.querySelector('thead th');
      box.scrollTop = 120;
      const r = { stuck: Math.abs(th.getBoundingClientRect().top - box.getBoundingClientRect().top) <= 2,
                  pos: getComputedStyle(th).position, scroll: box.scrollTop };
      box.scrollTop = 0;
      return r;
    });
    chk('Category Details 展开滚动时表头固定',
      catSticky.stuck && catSticky.pos === 'sticky' && catSticky.scroll > 0, catSticky);

    /* 展开态必须有对应的上钻把它们收回去 */
    const upAfter = await page.evaluate(() => {
      const u = document.getElementById('chCat').closest('.card').querySelector('.v-back');
      return { hidden: u.hidden, title: u.title };
    });
    chk('展开后出现上钻按钮', upAfter.hidden === false && /collapse/i.test(upAfter.title), upAfter);
    await page.evaluate(() => document.getElementById('chCat')
      .closest('.card').querySelector('.v-back').click());
    await waitFor(page, () => document.querySelectorAll('#chCat .cd-row').length === 0,
      5000, 'collapse all');
    const collapsed = await page.evaluate(() => {
      const c = document.getElementById('chCat').closest('.card');
      return { rows: document.querySelectorAll('#chCat .cd-row').length,
        upHidden: c.querySelector('.v-back').hidden,
        expDisabled: c.querySelector('.v-exp').disabled };
    });
    chk('上钻一次收起全部部门', collapsed.rows === 0, collapsed);
    chk('收起后上钻隐藏、展开按钮恢复可用',
      collapsed.upHidden === true && collapsed.expDisabled === false, collapsed);

    console.log('=== 6. 突出显示开关：filter 模式只留当前 ===');
    await page.evaluate(() => document.querySelector('.v-hl').click());
    await waitFor(page, () => document.querySelector('.v-hl').classList.contains('off'),
      3000, 'hl off');
    const offState = await page.evaluate(() => ({
      store: localStorage.getItem('board-hl'),
      icon: document.querySelector('.v-hl').querySelectorAll('circle').length,
      title: document.querySelector('.v-hl').title
    }));
    chk('关掉后写 localStorage 且图标变「斜杠圈」',
      offState.store === '0' && offState.icon === 1, offState);
    chk('悬浮提示改成筛选语义', /Cross-filter/i.test(offState.title), offState.title);

    await page.evaluate(() => document.querySelector('#chPareto rect.pbar')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 1, 10000, 'filter chip');
    await waitFor(page, () => document.querySelectorAll('#chPareto rect.pbar').length === 1,
      8000, 'filter collapse');
    const filterMode = await page.evaluate(() => ({
      bars: document.querySelectorAll('#chPareto rect.pbar').length,
      dim: document.querySelectorAll('#chPareto rect.pbar.dv').length
    }));
    chk('filter 模式：只剩当前柱，没有淡化项',
      filterMode.bars === 1 && filterMode.dim === 0, filterMode);

    /* 收尾：恢复突出显示 + 清筛选 */
    await page.evaluate(() => document.querySelector('.v-hl').click());
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 0, 8000, 'reset');
    chk('重置后无残留 chip 与淡化',
      await page.evaluate(() => document.querySelectorAll('#chips .chip').length === 0 &&
        document.querySelectorAll('#chPareto rect.pbar.dv').length === 0));

    console.log('=== 7. 12-24 四项新口径 ===');
    await waitFor(page, () => document.querySelectorAll('#chCat tr.cd-dept').length >= 10,
      8000, 'cat details restored');
    const newUi = await page.evaluate(() => {
      const ym = [...document.querySelectorAll('#chMonthly text')]
        .map(e => e.textContent.trim()).filter(t => /^(0|\d+[KMB]?)$/.test(t));
      const d1 = document.getElementById('chDonut'), d2 = document.getElementById('chMethodDonut');
      const cat = document.getElementById('catCard'), par = cat.nextElementSibling;
      return {
        yAxis: ym,
        donut: [d1, d2].map(e => ({
          box: e.clientHeight,
          svg: e.querySelector('svg') ? +e.querySelector('svg').getAttribute('height') : null,
          r: e.querySelector('path.dseg') ? +e.querySelector('path.dseg').getAttribute('d')
            .match(/A([\d.]+),/)[1] : null
        })),
        cat: { cardH: cat.getBoundingClientRect().height,
               parH: par.getBoundingClientRect().height,
               scroll: document.getElementById('chCat').scrollHeight,
               client: document.getElementById('chCat').clientHeight,
               rows: document.querySelectorAll('#chCat tr.cd-dept').length },
        sideActive: [...document.querySelectorAll('#sideActiveList .chip')].map(e => e.textContent.trim()),
        sideCols: (function (cs) {
          return /^repeat\(2,/.test(cs) ? 2 : cs.split(' ').length;
        })(getComputedStyle(document.getElementById('sideActiveList')).gridTemplateColumns),
        sideH: document.getElementById('sideFbar').scrollHeight -
               document.getElementById('sideFbar').clientHeight
      };
    });
    chk('月度 Y 轴为动态整数刻度且顶部留白收窄',
      newUi.yAxis.length >= 4 && newUi.yAxis[0] === '0' &&
      newUi.yAxis.every(t => /^\d+[KMB]?$/.test(t)) &&
      !newUi.yAxis.includes('100M'), newUi.yAxis);
    chk('两个环形图 SVG 1:1 落像素且半径 ≥ 88（放大不留白）',
      newUi.donut.every(d => Math.abs(d.box - d.svg) <= 12 && d.r >= 88), newUi.donut);
    chk('Category Details 全展开不滚动、高度贴合内容',
      newUi.cat.rows >= 10 && newUi.cat.scroll <= newUi.cat.client + 1 &&
      newUi.cat.cardH >= 410 && newUi.cat.cardH <= 430, newUi.cat);
    chk('侧栏底部两列展示已激活筛选条件（不含三段开关）且无滚动条',
      newUi.sideCols === 2 && newUi.sideH <= 1 &&
      !newUi.sideActive.some(t => /^(Internal|Principal|Closed|PA Appointed|Vehicle|PA Marketing)/.test(t)),
      { cols: newUi.sideCols, pills: newUi.sideActive });

    /* 真实交互：打开三段开关 + 生成两个维度筛选，验证两列胶囊、无开关重复、× 可移除 */
    console.log('=== 7b. Active filters 交互（三段开关不显示 / 多条件两列 / × 移除）===');
    await page.evaluate(() => {
      var b = document.querySelector('#fbarCapsule .tri-item[data-tgl="internal"] .tri-btn[data-v="include"]');
      if (b) b.click();
    });
    await sleep(400);
    await page.evaluate(() => document.querySelector('#chPareto rect.pbar')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length >= 1,
      8000, 'pareto filter');
    await page.evaluate(() => document.querySelector('#chDonut path.dseg')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelectorAll('#sideActiveList .chip').length >= 2,
      8000, 'side active multi');
    const sa = await page.evaluate(() => ({
      pills: [...document.querySelectorAll('#sideActiveList .chip')].map(e => e.textContent.trim()),
      cols: (function (cs) {
        return /^repeat\(2,/.test(cs) ? 2 : cs.split(' ').length;
      })(getComputedStyle(document.getElementById('sideActiveList')).gridTemplateColumns),
      sideScroll: document.getElementById('sideFbar').scrollHeight -
        document.getElementById('sideFbar').clientHeight,
      badge: document.getElementById('sideActiveCnt').textContent
    }));
    chk('三段开关 Only/Include 不入 Active filters，多条件两列且侧栏无滚动',
      sa.pills.length >= 2 && sa.cols === 2 && sa.sideScroll <= 1 &&
      !sa.pills.some(t => /^(Internal|Principal|Closed|PA Appointed|Vehicle|PA Marketing)/.test(t)), sa);
    await page.click('#sideActiveList .chip button[data-k]');
    await waitFor(page, n => document.querySelectorAll('#sideActiveList .chip').length < n,
      8000, 'side active remove', sa.pills.length);
    chk('Active filters 的 × 直接移除对应维度筛选',
      await page.evaluate(() => document.querySelectorAll('#sideActiveList .chip').length === 1));
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#sideActiveList .chip').length === 0,
      8000, 'reset side active');
    const optCo = await page.evaluate(async () =>
      (await (await fetch('/api/board/options')).json()).options.company.map(o => o.v));
    const expCo = await page.evaluate(async () =>
      (await (await fetch('/api/board/export.csv?fields=auto&fy=FY2627')).text())
        .split('\n')[1].split(','));
    chk('Company 选项与导出均为英文简称（无中文公司名）',
      optCo.length > 10 && optCo.every(v => /^[A-Za-z0-9_]+$/.test(v)) &&
      /^[A-Za-z0-9_]+$/.test(expCo[3]), { opt: optCo.slice(0, 4), col: expCo[3] });

    console.log('=== 7c. 热力图粘性表头 + 第二行贴内容高度 ===');
    await page.select('#heatN', '20');
    await page.select('#heatDim', 'sub');
    await waitFor(page, () => document.querySelectorAll('#chHeat .hrow-label').length === 20 &&
      document.querySelectorAll('#chHeat .heat-head text[transform]').length > 10,
      10000, 'heat 20 sub');
    await page.evaluate(() => { document.getElementById('chHeat').scrollTop = 220; });
    await sleep(200);
    const sticky = await page.evaluate(() => {
      const h = document.getElementById('chHeat'), hd = h.querySelector('.heat-head');
      const hr = h.getBoundingClientRect(), hdr = hd.getBoundingClientRect();
      const labels = [...h.querySelectorAll('.hrow-label')]
        .map(t => Math.round(t.getBoundingClientRect().top))
        .filter(y => y >= hdr.bottom - 3);
      const hdCols = hd.querySelectorAll('text[transform]').length;
      const bodyCols = h.querySelectorAll('.hrow-label')[0]
        ? [...h.querySelectorAll('.hcell')].filter(c => c.dataset.sup ===
          h.querySelector('.hrow-label').dataset.sup).length : 0;
      return {
        stuck: Math.abs(hdr.top - hr.top) <= 2,
        scroll: h.scrollTop, hdCols, bodyCols, aligned: hdCols === bodyCols,
        firstVisible: labels.length ? labels[0] : null, headBottom: Math.round(hdr.bottom)
      };
    });
    chk('Top 20 × Sub-category 滚动时列头固定且与列位对齐',
      sticky.stuck && sticky.scroll > 0 && sticky.hdCols > 10 && sticky.aligned &&
      sticky.firstVisible >= sticky.headBottom - 3, sticky);
    const row2 = await page.evaluate(() => {
      const par = document.getElementById('chPareto').closest('.card');
      const mth = document.getElementById('chMethodDonut').closest('.card');
      const svg = document.querySelector('#chPareto svg');
      const sr = svg.getBoundingClientRect();
      const lastText = Math.max(...[...svg.querySelectorAll('text')]
        .map(t => t.getBoundingClientRect().bottom - sr.top));
      const ranks = [...mth.querySelectorAll('.legend-list .li.rank')];
      const lastRank = ranks.length ? ranks[ranks.length - 1].getBoundingClientRect().bottom : 0;
      const legend = mth.querySelector('.legend-list');
      return {
        cardH: [Math.round(par.getBoundingClientRect().height), Math.round(mth.getBoundingClientRect().height)],
        mthBlank: Math.round(legend.getBoundingClientRect().bottom - lastRank),
        paretoBlank: Math.round(+svg.getAttribute('height') - lastText)
      };
    });
    chk('Pareto 与 Spend by Method 同行等高且底部无明显空白',
      Math.abs(row2.cardH[0] - row2.cardH[1]) <= 1 && row2.cardH[0] <= 370 &&
      row2.mthBlank <= 24 && row2.paretoBlank <= 20, row2);
    await page.evaluate(() => { document.getElementById('chHeat').scrollTop = 0; });
    const lg0 = await page.evaluate(() => {
      const h = document.getElementById('chHeat'), lg = document.getElementById('heatLegend');
      return {
        top: Math.round(lg.getBoundingClientRect().top),
        h: Math.round(lg.getBoundingClientRect().height),
        barH: +lg.querySelector('rect').getAttribute('height'),
        txt: lg.textContent.trim(),
        words: /Higher spend|Lower spend/i.test(document.body.innerText)
      };
    });
    await page.evaluate(() => { document.getElementById('chHeat').scrollTop = 220; });
    await sleep(150);
    const lg1 = await page.evaluate(() => {
      const lg = document.getElementById('heatLegend');
      return { top: Math.round(lg.getBoundingClientRect().top),
               h: Math.round(lg.getBoundingClientRect().height) };
    });
    chk('热力图去掉 Higher/Lower 文字，图例随可视高度且不随滚动',
      !lg0.words && /^[0-9.KMB]+$/.test(lg0.txt) && lg0.barH > 180 &&
      lg0.top === lg1.top && lg0.h === lg1.h, { lg0, lg1 });
    await page.evaluate(() => { document.getElementById('chHeat').scrollTop = 0; });

    console.log('=== 7d. 表格筛选三角数字徽标 + Excel 式扩充筛选 ===');
    await page.evaluate(() => { location.hash = '#detail'; });
    await waitFor(page, () => document.querySelectorAll('#dtTbl thead .dt-funnel').length > 0,
      8000, 'detail head');
    await page.evaluate(() => document.querySelector('#dtTbl thead .dt-funnel[data-col="region"]').click());
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list input').length >= 2,
      8000, 'region options');
    const cand = await page.$$eval('#dtPop .dt-list input', a => a.map(i => i.value));
    await page.click('#dtPop .dt-list input[value="' + cand[0] + '"]');
    await page.click('#dtPop [data-act=ok]');
    await waitFor(page, () => (document.querySelector(
      '#dtTbl thead .dt-funnel[data-col="region"] .fn-badge') || {}).textContent === '1',
      8000, 'badge 1');
    /* 重开浮层：候选仍列全量、已勾保留、出现「将当前所选内容添加到筛选器」 */
    await page.evaluate(() => document.querySelector('#dtTbl thead .dt-funnel[data-col="region"]').click());
    await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list input').length >= 2,
      8000, 'region reopen');
    chk('已筛选下候选全量且保留已勾选、可继续追加',
      await page.evaluate(n => document.querySelectorAll('#dtPop .dt-list input').length === n &&
        document.querySelectorAll('#dtPop .dt-list input:checked').length === 1 &&
        !!document.querySelector('#dtPop .xl-add:not([hidden])'), cand.length));
    await page.click('#dtPop .dt-list input[value="' + cand[1] + '"]');
    await page.click('#dtPop [data-act=ok]');
    await waitFor(page, () => (document.querySelector(
      '#dtTbl thead .dt-funnel[data-col="region"] .fn-badge') || {}).textContent === '2',
      8000, 'badge 2');
    chk('追加勾选后徽标累加', true);
    /* 文本筛选向右侧弹子菜单 */
    await page.evaluate(() => document.querySelector('#dtTbl thead .dt-funnel[data-col="region"]').click());
    await page.waitForSelector('#dtPop [data-act=tfmenu]', { timeout: 5000 });
    await page.click('#dtPop [data-act=tfmenu]');
    await waitFor(page, () => !document.querySelector('#dtPop .xl-tf').hidden, 5000, 'tf submenu');
    const tfInfo = await page.evaluate(() => {
      const p = document.getElementById('dtPop').getBoundingClientRect();
      const t = document.querySelector('#dtPop .xl-tf').getBoundingClientRect();
      return {
        right: t.left >= p.right - 1,
        items: [...document.querySelectorAll('#dtPop .xl-tf-ops button')].map(b => b.textContent.trim())
      };
    });
    chk('文本筛选向右侧弹子菜单（等于/不等于/开头是/结尾是/包含/不包含/自定义）',
      tfInfo.right && tfInfo.items.length === 7 &&
      /等于/.test(tfInfo.items[0]) && /自定义筛选/.test(tfInfo.items[6]), tfInfo);
    /* 文本筛选点确定后：左侧候选勾选框立刻收敛到命中值并全选 */
    const allVals = await page.$$eval('#dtPop .dt-list input', a => a.map(i => i.value));
    let kw = null, expectMatch = [];
    for (const v of allVals) {
      for (let len = 1; len <= Math.min(4, v.length); len++) {
        const sub = v.slice(0, len);
        const hit = allVals.filter(x => x.toLowerCase().includes(sub.toLowerCase()));
        if (hit.length > 0 && hit.length < allVals.length) { kw = sub; expectMatch = hit; break; }
      }
      if (kw) break;
    }
    chk('找到可区分的文本筛选关键字', !!kw, { kw, allVals: allVals.length });
    if (kw) {
      await page.click('#dtPop .xl-tf-ops button[data-op=contains]');
      await page.waitForSelector('#dtPop [data-f=tfval]', { timeout: 5000 });
      await page.type('#dtPop [data-f=tfval]', kw);
      await page.click('#dtPop [data-act=tfok]');
      const tfSync = await page.evaluate(() => ({
        shown: [...document.querySelectorAll('#dtPop .dt-list input')].map(i => i.value),
        checked: [...document.querySelectorAll('#dtPop .dt-list input:checked')].map(i => i.value),
        tfChk: !!document.querySelector('#dtPop [data-act=tfmenu] .xl-tf-chk')
      }));
      chk('文本筛选确定后左侧选择框立刻收敛并全选命中值',
        tfSync.shown.length === expectMatch.length &&
        expectMatch.every(v => tfSync.shown.includes(v)) &&
        tfSync.checked.length === tfSync.shown.length && tfSync.tfChk,
        { kw, expect: expectMatch.length, shown: tfSync.shown, checked: tfSync.checked.length, tfChk: tfSync.tfChk });
      const union = [...new Set([cand[0], cand[1], ...expectMatch])];
      await page.click('#dtPop [data-act=ok]');
      await waitFor(page, n => (document.querySelector(
        '#dtTbl thead .dt-funnel[data-col="region"] .fn-badge') || {}).textContent === String(n),
        8000, 'tf add apply', union.length);
      chk('文本筛选 + 添加到当前筛选：不覆盖已有筛选，保留原值并追加命中值', true);
      await page.evaluate(() => document.querySelector('#dtTbl thead .dt-funnel[data-col="region"]').click());
      await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list input').length >= 2,
        8000, 'tf reopen');
      const tfReopen = await page.evaluate(() => ({
        all: document.querySelectorAll('#dtPop .dt-list input').length,
        checked: [...document.querySelectorAll('#dtPop .dt-list input:checked')].map(i => i.value)
      }));
      chk('重开浮层：候选全量、已有+追加值均回显',
        tfReopen.all === allVals.length && tfReopen.checked.length === union.length &&
        union.every(v => tfReopen.checked.includes(v)),
        { all: tfReopen.all, checked: tfReopen.checked, union });
      /* 取消「将当前所选内容添加到筛选器」→ 文本筛选替换已有筛选 */
      await page.evaluate(() => {
        const cb = document.querySelector('#dtPop [data-f=add]');
        if (cb) { cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); }
      });
      await page.click('#dtPop [data-act=tfmenu]');
      await page.click('#dtPop .xl-tf-ops button[data-op=contains]');
      await page.waitForSelector('#dtPop [data-f=tfval]', { timeout: 5000 });
      await page.type('#dtPop [data-f=tfval]', kw);
      await page.click('#dtPop [data-act=tfok]');
      await page.click('#dtPop [data-act=ok]');
      await waitFor(page, () => (document.querySelector(
        '#dtTbl thead .dt-funnel[data-col="region"] .fn-badge') || {}).textContent === '1',
        8000, 'tf replace');
      chk('取消「添加到筛选器」时文本筛选替换已有筛选（徽标 1）', true);
      await page.evaluate(() => document.querySelector('#dtTbl thead .dt-funnel[data-col="region"]').click());
      await waitFor(page, () => document.querySelectorAll('#dtPop .dt-list input').length >= 2,
        8000, 'tf replace reopen');
      const rep = await page.evaluate(() => ({
        checked: document.querySelectorAll('#dtPop .dt-list input:checked').length,
        tfChk: !!document.querySelector('#dtPop [data-act=tfmenu] .xl-tf-chk')
      }));
      chk('替换后重开：仅命中值回显且文本筛选打勾',
        rep.checked === expectMatch.length && rep.tfChk, { rep, expect: expectMatch.length });
    }
    await page.click('#dtPop [data-act=cancel]');
    await page.click('#dtReset');
    await waitFor(page, () => !document.querySelector('#dtTbl thead .dt-funnel .fn-badge'),
      8000, 'badge reset');
    chk('清除筛选后徽标消失', true);
    await page.evaluate(() => { location.hash = '#overview'; });
    await waitFor(page, () => document.querySelectorAll('#chHeat .hcell').length > 0,
      8000, 'back overview');

    console.log('=== 8. 无 JS / 请求错误 ===');
    chk('无 pageerror / 4xx / console.error', errs.length === 0, errs.slice(0, 4));
  } catch (e) {
    fail++;
    console.log('  XX  测试中断：' + e.message);
  } finally {
    await browser.close();
    console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
    process.exit(fail ? 1 : 0);
  }
})();
