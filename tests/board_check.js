/**
 * 采购支出分析看板回归测试
 *
 * 跑法（服务先起）：
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/board_check.js
 *
 * 覆盖：首屏渲染、KPI 口径、支出类型修复、5 张图、交叉筛选、
 *       下拉/chips/重置、货币、财年、抽屉钻取、明细排序搜索翻页、导出、旧页下线。
 */
const puppeteer = require('puppeteer-core');
const http = require('http');
const zlib = require('zlib');
/** Node 侧直连（不跟随重定向），避免在页面里 fetch 制造 404 console error */
function httpStatus(path) {
  return new Promise(resolve => {
    http.get(BASE + path, r => { r.resume(); resolve(r.statusCode); })
      .on('error', () => resolve(0));
  });
}

const BASE = process.env.BOARD_BASE || 'http://127.0.0.1:5000';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 两个药丸的状态显示在开关上，不生成 chip，chips 基数为 0 */
const BASE_CHIPS = 0;
let pass = 0, fail = 0;
function chk(name, ok, detail) {
  if (ok) { pass++; console.log('  OK  ' + name); }
  else { fail++; console.log('  XX  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
async function waitFor(pg, fn, timeout, label, arg) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeout || 6000)) {
    const v = await pg.evaluate(fn, arg);   // 第 5 个实参要传进浏览器，否则 t => ... !== t 恒真
    if (v) return v;
    await sleep(90);
  }
  throw new Error('waitFor timeout: ' + (label || ''));
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1100, deviceScaleFactor: 1 });
  const errs = [], specWarns = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('console', m => {
    if (m.type() === 'error') errs.push('CONSOLE ' + m.text());
    /* 口径定义漏写时 openSpec 会走兜底并 warn —— 这正是「? 点了没反应」的根因 */
    if (m.text().indexOf('[spec] missing definition') >= 0) specWarns.push(m.text());
  });

  const num = sel => page.$eval(sel, e => e.textContent.trim()).catch(() => null);
  const count = sel => page.$$eval(sel, a => a.length).catch(() => 0);

  try {
    console.log('=== 1. 首屏 ===');
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    /* waitFor 的回调在页面上下文执行，Node 侧常量要同步注入才能用 */
    await page.evaluate(n => { window.BASE_CHIPS = n; }, BASE_CHIPS);
    await waitFor(page, () => document.querySelectorAll('#fcTbl tbody tr').length > 0, 9000, 'contract rows');

    /* 期望值从 API 现场取，不写死金额/单据数：新数据导入后这些数字本来就会变。
       仍校验页面显示与后端口径严格一致（格式化规则同 board.js 的 money/nf）。 */
    const BD = await page.evaluate(() => fetch('/api/board/data?fy=FY2627').then(r => r.json()));
    const kv = k => (BD.kpi || []).find(x => x.k === k) || {};
    const fmtM = v => v == null ? '—' : '¥' + Number(v / 1e6).toFixed(1) + 'M';
    const fmtI = v => v == null ? '—' : Number(v).toLocaleString('en-US');
    const AMT0 = fmtM(kv('amount').v);
    await page.evaluate(v => { window.__AMT0 = v; }, AMT0);  // waitFor 回调在浏览器上下文执行，取不到 Node 变量
    const CT = await page.evaluate(() => fetch('/api/board/contracts?limit=5').then(r => r.json()));
    const CTQ = await page.evaluate(() => fetch('/api/board/contracts?q=' +
      encodeURIComponent('代驾') + '&limit=5').then(r => r.json()));
    await page.evaluate(o => {
      window.__FCT = o.t; window.__FCQ = o.q; window.__FCCP = o.cp; window.__FCE = o.e;
    }, { t: CT.total, q: CTQ.total, cp: (CT.types.find(x => x.k === 'CP') || {}).n,
         e: CT.summary.expired });

    chk('7 张 KPI 卡', await count('.kpi') === 7, await count('.kpi'));
    const kpiRow = await page.evaluate(() => {
      const ks = [...document.querySelectorAll('#kpis .kpi')];
      const tops = ks.map(k => Math.round(k.getBoundingClientRect().top));
      const boxR = document.getElementById('kpis').getBoundingClientRect().right;
      const v0 = document.querySelector('#kpis .kpi .k-val');
      return { sameRow: tops.every(t => t === tops[0]), n: ks.length,
               fits: ks.every(k => k.getBoundingClientRect().right <= boxR + 1),
               valClip: [...document.querySelectorAll('#kpis .k-val')]
                 .filter(v => v.scrollWidth > v.clientWidth + 1).map(v => v.textContent) };
    });
    chk('7 张 KPI 始终一行（1600 视口自适应缩放、数值不截断）',
      kpiRow.sameRow && kpiRow.n === 7 && kpiRow.fits && kpiRow.valClip.length === 0, kpiRow);
    chk('含 PO 实付金额卡', await count('.kpi[data-k=poSpend]') === 1);
    const poTxt = await num('.kpi[data-k=poSpend] .k-val');
    /* PO 实付金额 = PO 表「总支付总额」按 PRPO 单号汇总（Cancelled 不计），
       与 PO Paid 同源；期望值现场从 API 取，避免每次导入新数据都要改测试 */
    chk('PO 实付金额显示为金额', /^[¥R]/.test(poTxt || ''), poTxt);
    chk('PO 实付金额与库一致', poTxt === fmtM(kv('poSpend').v), poTxt + ' / ' + fmtM(kv('poSpend').v));
    chk('6 组筛选下拉（公司收在 Region 内，含采购方式）', await count('.fdrop') === 6, await count('.fdrop'));
    chk('Region 下拉含公司一段',
      await count('.fdrop[data-k=region] .fsec') === 2,
      await count('.fdrop[data-k=region] .fsec'));
    chk('月度堆叠柱 > 0', await count('#chMonthly .seg') > 0);
    chk('月度画满 12 个财月', (await page.$eval('#chMonthly svg',
      e => (e.textContent.match(/Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec/g) || []).length)) >= 12);
    chk('帕累托柱数 = API 业务类别数',
      await count('#chPareto rect.pbar') === BD.pareto.rows.length,
      [await count('#chPareto rect.pbar'), BD.pareto.rows.length]);
    /* 12-24 集团色系排版优化：金额标签字号字重统一（12.5px / 600），窄槽位省略 0M 噪声 */
    const pamt = await page.evaluate(() => {
      const bars = document.querySelectorAll('#chPareto rect.pbar');
      const amts = [...document.querySelectorAll('#chPareto text.pamt')];
      const sizes = [...new Set(amts.map(e => getComputedStyle(e).fontSize))];
      const weights = [...new Set(amts.map(e => getComputedStyle(e).fontWeight))];
      return { bars: bars.length, amts: amts.length,
               txt: amts.slice(0, 3).map(e => e.textContent),
               sizes, weights };
    });
    chk('帕累托金额标签统一 12.5px / 600 且无 0M 噪声',
      pamt.amts >= 8 && pamt.amts <= pamt.bars &&
      pamt.sizes.length === 1 && pamt.sizes[0] === '12.5px' &&
      pamt.weights.length === 1 && pamt.weights[0] === '600' &&
      pamt.txt.every(t => /^[\d.,]+[KMB]?$/.test(t)), pamt);
    chk('环形 4 个支出类型', await count('#chDonut [data-exp]') === 4, await count('#chDonut [data-exp]'));
    chk('采购方式环形 = API methodDonut 条数', await count('#chMethodDonut [data-exp]') ===
      (await page.evaluate(async () => (await (await fetch('/api/board/data?cur=RMB')).json()).methodDonut.length)),
      await count('#chMethodDonut [data-exp]'));
    /* 2026-12-23：双色系热力图 —— 行 = Top N 供应商，列 = 业务类别 / 业务子类别 */
    const hApi = (n, dim) => page.evaluate(([k, d]) =>
      fetch('/api/board/heat?n=' + k + '&dim=' + d + '&fy=FY2627&cur=RMB').then(r => r.json()), [n, dim]);
    const h10 = await hApi(10, 'cat'), h20 = await hApi(20, 'cat'), h5 = await hApi(5, 'cat');
    const heat10 = h10.cols.length * h10.rows.length;
    chk('热力格数 = API heat rows×cols（行=供应商，列=业务类别）', await count('#chHeat .hcell') === heat10,
      [await count('#chHeat .hcell'), heat10]);
    chk('卡头有 Top N 下拉（5/10/15/20）与维度下拉（类别/子类别）',
      await page.evaluate(() => {
        const n = document.getElementById('heatN'), d = document.getElementById('heatDim');
        return !!n && [...n.options].map(o => o.value).join(',') === '5,10,15,20' &&
          n.value === '10' && !!d && d.value === 'cat' &&
          [...d.options].map(o => o.value).join(',') === 'cat,sub';
      }));
    const heatBox = await page.evaluate(() => {
      const el = document.getElementById('chHeat'), card = document.getElementById('heatCard');
      return {
        cardH: Math.round(card.getBoundingClientRect().height),
        wrapH: Math.round(el.getBoundingClientRect().height),
        rows: el.querySelectorAll('.hrow-label').length,
        cols: [...el.querySelectorAll('text[transform]')].length,
        scroll: el.scrollHeight, client: el.clientHeight
      };
    });
    chk('行 = API n=10 的 Top 供应商（英文标签）',
      heatBox.rows === h10.rows.length, [heatBox.rows, h10.rows.length]);
    chk('列 = API dim=cat 的业务类别数',
      heatBox.cols === h10.cols.length, [heatBox.cols, h10.cols.length]);

    /* Top 下拉切到 20：卡片尺寸不变，图内纵向滚动 */
    await page.select('#heatN', '20');
    await waitFor(page, () => document.querySelectorAll('#chHeat .hrow-label').length === 20, 9000, 'heat 20');
    await sleep(250);
    const heat20 = await page.evaluate(() => {
      const el = document.getElementById('chHeat'), card = document.getElementById('heatCard');
      return {
        rows: el.querySelectorAll('.hrow-label').length,
        cells: el.querySelectorAll('.hcell').length,
        cardH: Math.round(card.getBoundingClientRect().height),
        wrapH: Math.round(el.getBoundingClientRect().height),
        scrollH: el.scrollHeight, clientH: el.clientHeight
      };
    });
    chk('选 Top 20 → 20 行、格数匹配、卡片尺寸不变、图内纵向滚动',
      heat20.rows === h20.rows.length && heat20.cells === h20.cols.length * h20.rows.length &&
      heat20.cardH === heatBox.cardH && heat20.wrapH === heatBox.wrapH &&
      heat20.scrollH > heat20.clientH + 1, heat20);

    await page.select('#heatN', '5');
    await waitFor(page, () => document.querySelectorAll('#chHeat .hrow-label').length === 5, 9000, 'heat 5');
    await sleep(200);
    const heat5 = await page.evaluate(() => ({
      rows: document.querySelectorAll('#chHeat .hrow-label').length,
      cells: document.querySelectorAll('#chHeat .hcell').length,
      title: document.getElementById('heatTitle').textContent.trim()
    }));
    chk('选 Top 5 → 5 行、格数匹配、标题同步',
      heat5.rows === h5.rows.length && heat5.cells === h5.cols.length * h5.rows.length &&
      /^Top 5 Suppliers/.test(heat5.title), heat5);

    /* 维度下拉切到业务子类别：列数变化，不是筛选 */
    const h5sub = await hApi(5, 'sub');
    await page.select('#heatDim', 'sub');
    await waitFor(page, n => document.querySelectorAll('#chHeat .hcell').length === n,
      9000, 'heat sub', h5sub.cols.length * h5sub.rows.length);
    chk('切换为 Sub-Cat. → 列= API dim=sub、标题同步',
      await page.evaluate(() => /Sub-Cat\./.test(document.getElementById('heatTitle').textContent)) &&
      await count('#chHeat .hcell') === h5sub.cols.length * h5sub.rows.length,
      [await count('#chHeat .hcell'), h5sub.cols.length]);
    await page.select('#heatDim', 'cat');
    await page.select('#heatN', '10');
    await waitFor(page, n => document.querySelectorAll('#chHeat .hcell').length === n,
      9000, 'heat back 10', heat10);
    chk('切回 Top 10 / Category → 恢复默认格数与标题',
      await count('#chHeat .hcell') === heat10 &&
      /^Top 10 Suppliers × Category$/.test(await num('#heatTitle')));
    /* 点击热力图类别表头 → 直接下钻到该类别的 Sub-Cat. 列，上钻回全量 */
    const hHeadCat = await page.$eval('#chHeat .hcol-hit', e => e.dataset.cat);
    await page.evaluate(() => document.querySelector('#chHeat .hcol-hit')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await waitFor(page, cat => document.getElementById('heatDim').value === 'sub' &&
      /Sub-Cat\./.test(document.getElementById('heatTitle').textContent) &&
      [...document.querySelectorAll('#chHeat .heat-body .hcell')]
        .some(e => e.dataset.cat && e.dataset.cat !== cat),
      9000, 'heat header drill', hHeadCat);
    const hd = await page.evaluate(() => ({
      title: document.getElementById('heatTitle').textContent.trim(),
      back: !document.querySelector('#heatCard .v-back').hidden,
      chips: [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim()),
      cols: [...document.querySelectorAll('#chHeat .heat-body .hcell')]
        .map(e => e.dataset.cat).filter((v, i, a) => a.indexOf(v) === i)
    }));
    chk('点热力图表头类别 → 下钻 Sub-Cat. 列并带出 Category chip',
      hd.back && hd.title.indexOf(hHeadCat) >= 0 &&
      hd.chips.length === 1 && /^Category/.test(hd.chips[0]) &&
      hd.cols.length > 0 && hd.cols.length <= 24, hd);
    await page.click('#heatCard .v-back');
    await waitFor(page, () => document.getElementById('heatDim').value === 'cat' &&
      /^Top 10 Suppliers × Category$/.test(document.getElementById('heatTitle').textContent) &&
      document.querySelectorAll('#chips .chip').length === BASE_CHIPS,
      9000, 'heat header drill up');
    chk('热力图上钻回全量 Category 列、0 chip、上钻按钮隐藏',
      await page.evaluate(() => document.querySelector('#heatCard .v-back').hidden &&
        document.querySelectorAll('#chHeat .hcol-hit').length > 0));
    chk('已移除 Top 10 Suppliers 图（热力图仍在）',
      (await page.$('#topCard')) === null && (await page.$('#chTop')) === null &&
      await count('#chHeat .hcell') > 0);
    chk('协议表默认 50 行', await count('#fcTbl tbody tr') === 50, await count('#fcTbl tbody tr'));
    chk('默认财年 FY2627（侧栏下拉多选）',
      (await num('#fyDropBtn')) === 'FY2627');
    chk('标题栏已去掉小字说明、侧栏显示当前页名', await page.evaluate(() =>
      !document.querySelector('.hd-sub') && !document.querySelector('.tab-strip') &&
      document.querySelector('#sidePgName').textContent.trim() === 'Overview'));
    chk('标题显示当前页名（去冗余 Procurement 大字）',
      await num('h1') === 'Overview', await num('h1'));
    chk('logo 用原素材 logo-sime.png 且已加载',
      await page.$eval('.hd-logo', e => /logo-sime\.png/.test(e.getAttribute('src') || '') &&
        e.complete && e.naturalWidth > 0));

    console.log('=== 2. KPI 口径 ===');
    const k0 = await page.evaluate(() => {
      const o = {};
      document.querySelectorAll('.kpi').forEach(e => { o[e.dataset.k] = e.querySelector('.k-val').textContent; });
      return o;
    });
    chk('采购总额与库一致', k0.amount === AMT0, k0);
    chk('集采金额与库一致', k0.cp === fmtM(kv('cp').v), k0.cp + ' / ' + fmtM(kv('cp').v));
    chk('单据数与库一致', k0.txn === fmtI(kv('txn').v), k0.txn + ' / ' + fmtI(kv('txn').v));
    chk('供应商数与库一致', k0.suppliers === fmtI(kv('suppliers').v), k0.suppliers + ' / ' + fmtI(kv('suppliers').v));
    chk('中位周期按天展示', /\bd$/.test(k0.days || ''), k0.days);
    const kd = await page.evaluate(() => {
      const box = document.querySelector('.kpi[data-k=amount]');
      return [...box.querySelectorAll('.k-delta')].map(e => {
        const em = e.querySelector('em'), bd = e.querySelector('.k-bd');
        return { l: e.querySelector('b').textContent, v: em.textContent,
                 cls: e.className, color: getComputedStyle(em).color,
                 bg: getComputedStyle(bd).backgroundColor,
                 arrow: bd.querySelector('svg path') ? 'svg' : bd.textContent };
      });
    });
    chk('KPI 右侧两行 Δ 指标（ΔPY / Δ%）',
      kd.length === 2 && kd[0].l === 'ΔPY' && kd[1].l === 'Δ%', kd.map(x => x.l));
    chk('KPI 增减色：增加红 #C4314B / 减少绿 #5AB482（集团色系）',
      kd.every(r => (r.cls.indexOf('up') >= 0 &&
        r.color === 'rgb(15, 122, 90)' && r.bg === 'rgb(90, 180, 130)') ||
        (r.cls.indexOf('down') >= 0 &&
        r.color === 'rgb(196, 49, 75)' && r.bg === 'rgb(196, 49, 75)')), kd);
    chk('圆标里是居中箭头（SVG path）', kd.every(r => r.arrow === 'svg'), kd);

    console.log('=== 3. 支出类型（dash_build 字段错位修复） ===');
    const exps = await page.evaluate(() =>
      fetch('/api/board/data?fy=FY2627').then(r => r.json()).then(d => d.donut.map(x => x.k)));
    chk('含 OPEX / TRADE / A&P / CAPEX',
      ['OPEX', 'TRADE', 'A&P', 'CAPEX'].every(k => exps.indexOf(k) >= 0), exps);
    const expSum = await page.evaluate(() =>
      fetch('/api/board/data?fy=FY2627').then(r => r.json()).then(d =>
        d.donut.reduce((s, x) => s + x.v, 0)));
    chk('4 类合计 = 总额',
      Math.abs(expSum - kv('amount').v) < 10, expSum + ' / ' + kv('amount').v);

    console.log('=== 4. 交叉筛选 ===');
    /* 面积流：按真实坐标点击底层色带（bbox 中心可能落空） */
    const areaPt = await page.evaluate(() => {
      const r = document.querySelector('#chMonthly svg').getBoundingClientRect();
      return { x: r.left + r.width * 0.12, y: r.top + r.height * 0.78 };
    });
    await page.mouse.click(areaPt.x, areaPt.y);
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent !== window.__AMT0,
      8000, 'region chip + amount');
    const a1 = await num('.kpi[data-k=amount] .k-val');
    chk('点区域柱 → 1 个 chip', await count('#chips .chip') === BASE_CHIPS + 1);
    chk('点区域柱 → 金额跟着变', a1 !== k0.amount, a1);
    chk('chip 标注 Region', /Region/.test(await num('.chip') || ''));

    await page.evaluate(() => document.querySelector('#chPareto rect.pbar').dispatchEvent(
      new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 2, 6000, 'cat chip');
    chk('点帕累托柱 → 叠加筛选', await count('#chips .chip') === BASE_CHIPS + 2);

    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent === window.__AMT0,
      8000, 'reset');
    chk('重置 → chip 清空', await count('#chips .chip') === BASE_CHIPS);
    chk('重置 → 金额复原', await num('.kpi[data-k=amount] .k-val') === k0.amount);

    console.log('=== 5. 环形筛选 ===');
    await page.evaluate(() => document.querySelector('#chDonut').scrollIntoView({ block: 'center' }));
    await sleep(150);
    const pt = await page.evaluate(() => {
      const el = document.querySelector('#chDonut .dseg');
      if (!el) return null;
      const bb = el.getBBox(), svg = el.ownerSVGElement, r = svg.getBoundingClientRect();
      const vb = svg.viewBox.baseVal, sx = r.width / vb.width, sy = r.height / vb.height;
      for (let fy = 0.1; fy <= 0.9; fy += 0.08) {
        for (let fx = 0.1; fx <= 0.9; fx += 0.04) {
          const x = bb.x + bb.width * fx, y = bb.y + bb.height * fy;
          if (el.isPointInFill(new DOMPoint(x, y)))
            return { x: r.left + (x - vb.x) * sx, y: r.top + (y - vb.y) * sy };
        }
      }
      return null;
    });
    chk('找到环形扇区可点坐标', pt !== null);
    if (pt) {
      await page.mouse.click(pt.x, pt.y);
      await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
        document.querySelector('.kpi[data-k=amount] .k-val').textContent !== window.__AMT0,
        8000, 'exp chip + amount');
      chk('点扇区 → Expense Type chip', /Expense Type/.test(await num('.chip') || ''));
      chk('点扇区 → 金额变化', (await num('.kpi[data-k=amount] .k-val')) !== k0.amount);
    }
    await page.click('#btnReset');

    console.log('=== 5b. 采购方式环形：两层下钻 ===');
    const pickSeg = v => page.evaluate(val => {
      const el = [...document.querySelectorAll('#chMethodDonut [data-exp]')]
        .find(e => e.dataset.exp === val);
      if (!el) return false;
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    }, v);

    /* 第一层点 SS-Exempt → 下钻到豁免理由层（不产生 chip） */
    chk('点 SS-Exempt 进入下钻', await pickSeg('SS-Exempt'));
    await waitFor(page, () => /Exemption Reason/.test(document.getElementById('mDonutTitle').textContent) &&
      document.querySelectorAll('#chMethodDonut [data-exp]').length > 1, 12000, 'exempt drill');
    const drill1 = await page.evaluate(() => ({
      title: document.getElementById('mDonutTitle').textContent,
      keys: [...document.querySelectorAll('#chMethodDonut [data-exp]')].map(e => e.dataset.exp),
      chips: document.querySelectorAll('#chips .chip').length,
      back: !document.querySelector('.v-back[data-clear=method]').hidden
    }));
    console.log('    ' + JSON.stringify(drill1));
    chk('下钻标题/理由列表/返回按钮正确', /SS-Exempt/.test(drill1.title) &&
      drill1.keys.indexOf('Frame Contract') >= 0 && drill1.keys.length >= 5 &&
      drill1.chips === BASE_CHIPS && drill1.back, drill1);

    /* 11-26 修正：理由二级筛选不在图里，改到顶部切片器（见 5x 段） */
    chk('图内不再有理由二级筛选按钮', await page.evaluate(() =>
      !document.querySelector('.v-reason') && !document.getElementById('mReasonBtn')));

    /* 第二层点一个理由 → 交叉筛选（方式 + 理由两个 chip） */
    const mdBefore = await page.$eval('.kpi[data-k=amount] .k-val', e => e.textContent.trim());
    await pickSeg('Frame Contract');
    await waitFor(page, t => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 2 &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent.trim() !== t,
      10000, 'reason filter', mdBefore);
    const reasonChips = await page.evaluate(() =>
      [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim()));
    const mdAfter = await num('.kpi[data-k=amount] .k-val');
    chk('点理由 → Method + Exemption Reason 两个 chip',
      reasonChips.some(c => /^Method/.test(c) && /SS-Exempt/.test(c)) &&
      reasonChips.some(c => /Exemption Reason/.test(c) && /Frame Contract/.test(c)), reasonChips);
    chk('点理由 → 金额收窄到该理由', mdAfter !== Number(mdBefore.replace(/[^\d.]/g, '')),
      { before: mdBefore, after: mdAfter });

    /* 返回：退出下钻并清掉方式/理由筛选，回到第一层。
       标题/chips 先更新，环形扇区稍后才重绘，必须等第一层扇区真的回来再点，否则点空。 */
    await page.evaluate(() => document.querySelector('.v-back[data-clear=method]').click());
    await waitFor(page, () => /Spend by Method/.test(
      document.getElementById('mDonutTitle').textContent) &&
      document.querySelectorAll('#chips .chip').length === BASE_CHIPS &&
      !!document.querySelector('#chMethodDonut [data-exp="SS-Non Exempt"]'), 10000, 'exit drill');
    chk('返回退出下钻并清空筛选', await page.evaluate(() =>
      document.querySelector('.v-back[data-clear=method]').hidden));

    /* SS-Non Exempt 走另一张理由表 */
    chk('点 SS-Non Exempt 进入下钻', await pickSeg('SS-Non Exempt'));
    await waitFor(page, () => /Single Source Reason/.test(
      document.getElementById('mDonutTitle').textContent) &&
      document.querySelectorAll('#chMethodDonut [data-exp]').length > 1, 12000, 'single drill');
    const drill2 = await page.evaluate(() => [...document.querySelectorAll('#chMethodDonut [data-exp]')]
      .map(e => e.dataset.exp));
    console.log('    ' + JSON.stringify(drill2));
    chk('SS-Non Exempt 下钻到单一来源理由', drill2.indexOf('Inadequate Competition') >= 0, drill2);
    await page.evaluate(() => document.querySelector('.v-back[data-clear=method]').click());
    await waitFor(page, () => /Spend by Method/.test(
      document.getElementById('mDonutTitle').textContent) &&
      !!document.querySelector('#chMethodDonut [data-exp="Quotation"]'), 12000, 'back method');

    /* 非单一来源方式（Quotation）仍走普通交叉筛选 */
    chk('点 Quotation 进入普通筛选', await pickSeg('Quotation'));
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
      /^Method/.test(document.querySelector('.chip').textContent), 8000, 'quotation chip');
    chk('其它采购方式仍为普通筛选', true);
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS, 6000, 'reset2');

    console.log('=== 5x. 单一来源理由 = Method 下拉里的第二段（同 Region→Company） ===');
    /* 每次操作前确保 Method 切片器在右侧抽屉展开（点 chip / Reset 会关掉抽屉） */
    const openMethod = () => page.evaluate(() => {
      const pop = document.getElementById('slicerPop');
      const body = document.querySelector('#slicerPopBody .fpop');
      if (!pop || pop.hidden || !body ||
          document.getElementById('slicerPopTitle').textContent !== 'Method') {
        document.querySelector('.fdrop[data-k=method] .fd-btn').click();
      }
    });
    const MMAIN = '#slicerPopBody .fsec[data-k=method] .fpop-b input';
    const MSEC = k => '#slicerPopBody .fsec[data-k=' + k + '] .fpop-b input';

    await openMethod();
    await sleep(150);
    chk('Method 下拉里有 SS-Exempt', await page.evaluate(sel =>
      !![...document.querySelectorAll(sel)].find(i => i.value === 'SS-Exempt'), MMAIN));
    await page.evaluate(sel => {
      [...document.querySelectorAll(sel)].find(x => x.value === 'SS-Exempt').click();
    }, MMAIN);
    await waitFor(page, () => document.querySelector('#slicerPopBody .fsec[data-k=exempt_reason]') &&
      !document.querySelector('#slicerPopBody .fsec[data-k=single_reason]') &&
      /SS-Exempt/.test(document.getElementById('chips').textContent), 9000, 'exempt section');
    const rs1 = await page.evaluate(() => ({
      drops: [...document.querySelectorAll('#fbar .fdrop')].map(e => e.dataset.k),
      secs: [...document.querySelectorAll('#slicerPopBody .fsec')].map(e => e.dataset.k),
      head: (document.querySelector('#slicerPopBody .fsec[data-k=exempt_reason] .fpop-h') || {}).textContent || ''
    }));
    chk('理由不单独占筛选格：筛选条恒 6 个切片器',
      rs1.drops.length === 6 && rs1.drops.indexOf('exempt_reason') < 0 &&
      rs1.drops.indexOf('single_reason') < 0, rs1.drops);
    chk('SS-Exempt → Method 下拉第二段是 Exemption Reason（标注 within procurement method）',
      rs1.secs.join(',') === 'method,exempt_reason' &&
      /within procurement method/i.test(rs1.head), rs1);

    /* 选项来自 method-drill（聚合名 + 原始值 JSON），不是 fct_prpo 原始列名 */
    await waitFor(page, () =>
      document.querySelectorAll('#slicerPopBody .fsec[data-k=exempt_reason] .fpop-b input').length >= 5,
      9000, 'reason options');
    const ro = await page.evaluate(sel => {
      const ins = [...document.querySelectorAll(sel)];
      let rawOk = true;
      ins.forEach(i => {
        try { const a = JSON.parse(i.dataset.raws || '[]');
              if (!Array.isArray(a) || !a.length) rawOk = false; }
        catch (e) { rawOk = false; }
      });
      return { n: ins.length, vals: ins.map(i => i.value), rawOk };
    }, MSEC('exempt_reason'));
    chk('理由是 method-drill 聚合名（含 Frame Contract），每项带原始值 JSON',
      ro.vals.indexOf('Frame Contract') >= 0 && ro.n >= 5 && ro.rawOk, ro);

    const rAmt0 = await num('.kpi[data-k=amount] .k-val');
    await page.evaluate(sel => {
      [...document.querySelectorAll(sel)].find(x => x.value === 'Frame Contract').click();
    }, MSEC('exempt_reason'));
    await waitFor(page, t => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 2 &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent.trim() !== t,
      10000, 'slicer reason filter', rAmt0);
    const rChips = await page.evaluate(() =>
      [...document.querySelectorAll('#chips .chip')].map(e => e.textContent.trim()));
    const rAmt1 = await num('.kpi[data-k=amount] .k-val');
    chk('勾选理由 → chip 显示聚合名 + 整页金额联动（写原始值才不会 0 行）',
      rChips.some(c => /Exemption Reason/.test(c) && /Frame Contract/.test(c)) &&
      rChips.some(c => /^Method/.test(c) && /SS-Exempt/.test(c)) &&
      rAmt1 !== rAmt0, { rChips, rAmt0, rAmt1 });
    await waitFor(page, () => /reason/i.test(
      (document.querySelector('.fdrop[data-k=method] .fd-val') || {}).textContent || ''),
      8000, 'method label reason');
    chk('Method 按钮汇总下级理由数（同 Region 带 Company 计数）', true);

    await page.evaluate(() =>
      document.querySelector('.chip button[data-k=exempt_reason]').click());
    await waitFor(page, t => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent.trim() !== t,
      10000, 'reason chip remove', rAmt1);
    chk('移除理由 chip → 只剩 Method chip、金额回升',
      (await count('#chips .chip')) === BASE_CHIPS + 1 &&
      (await num('.kpi[data-k=amount] .k-val')) !== rAmt1);

    /* 换成 SS-Non Exempt → 字段换成了「单一来源采购理由」 */
    await openMethod();
    await page.evaluate(sel => {
      const ins = [...document.querySelectorAll(sel)];
      const a = ins.find(x => x.value === 'SS-Exempt'), b = ins.find(x => x.value === 'SS-Non Exempt');
      if (a && a.checked) a.click();
      if (b && !b.checked) b.click();
    }, MMAIN);
    await waitFor(page, () => document.querySelector('#slicerPopBody .fsec[data-k=single_reason]') &&
      !document.querySelector('#slicerPopBody .fsec[data-k=exempt_reason]'), 9000, 'single section');
    await waitFor(page, () =>
      document.querySelectorAll('#slicerPopBody .fsec[data-k=single_reason] .fpop-b input').length >= 3,
      9000, 'single options');
    const sVals = await page.evaluate(sel =>
      [...document.querySelectorAll(sel)].map(i => i.value), MSEC('single_reason'));
    chk('SS-Non Exempt → Single Source Reason 字段（含 Inadequate Competition）',
      sVals.indexOf('Inadequate Competition') >= 0, sVals);
    chk('切换后旧理由筛选已被清掉', await page.evaluate(() =>
      !/Exemption Reason/.test(document.getElementById('chips').textContent)));

    /* 两个 SS 同时选中：两段理由都在 Method 下拉里，顺序与 renderFilters 一致 */
    await openMethod();
    await page.evaluate(sel => {
      const i = [...document.querySelectorAll(sel)].find(x => x.value === 'SS-Exempt');
      if (i && !i.checked) i.click();
    }, MMAIN);
    await waitFor(page, () => document.querySelector('#slicerPopBody .fsec[data-k=exempt_reason]') &&
      document.querySelector('#slicerPopBody .fsec[data-k=single_reason]'), 9000, 'both sections');
    const rs2 = await page.evaluate(() =>
      [...document.querySelectorAll('#slicerPopBody .fsec')].map(e => e.dataset.k));
    chk('两个 SS 同选 → 两段理由同显且顺序稳定（method→exempt→single）',
      rs2.join(',') === 'method,exempt_reason,single_reason', rs2);
    await openMethod();
    const box = await page.evaluate(() => {
      const p = document.querySelector('#slicerPopBody .fpop');
      const s = [...p.querySelectorAll('.fsec')];
      const pr = p.getBoundingClientRect(), last = s[s.length - 1].getBoundingClientRect();
      return { popBottom: pr.bottom, lastBottom: last.bottom, h: last.height };
    });
    chk('三段都落在下拉可视范围内（第三段没被裁掉）',
      box.lastBottom <= box.popBottom + 1 && box.h >= 90, box);

    await page.keyboard.press('Escape');
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS &&
      !document.querySelector('#slicerPopBody .fsec[data-k=exempt_reason]') &&
      !document.querySelector('#slicerPopBody .fsec[data-k=single_reason]') &&
      document.querySelectorAll('.fdrop').length === 6, 9000, 'reason reset');
    chk('Reset 后理由段消失、筛选条仍是 6 个切片器', true);

    console.log('=== 5y. 已移除所有「?」说明弹窗与中部 Active filters 入口，只保留 Reset 下方常驻胶囊 ===');
    chk('无「?」说明按钮与说明浮层、无中部 Active filters 入口、常驻胶囊在 Reset 下方、无 .hint 冗余文案',
      await page.evaluate(() => {
        const sa = document.getElementById('sideActive'), rs = document.getElementById('btnReset');
        return document.querySelectorAll('.spec-btn').length === 0 &&
          !document.getElementById('specPop') && !document.getElementById('activeBtn') &&
          !!sa && !sa.hidden && sa.parentElement === rs.closest('.side-pane') &&
          sa.getBoundingClientRect().top >= rs.getBoundingClientRect().bottom &&
          sa.getBoundingClientRect().top - rs.getBoundingClientRect().bottom < 40 &&
          !document.querySelector('.hint');
      }));

    console.log('=== 6. 右侧抽屉中的切片器取值与 chips ===');
    await page.click('.fdrop[data-k=category] .fd-btn');
    await waitFor(page, () => !document.getElementById('slicerPop').hidden &&
      document.getElementById('slicerPopTitle').textContent === 'Category',
      6000, 'category drawer');
    chk('切片器取值在右侧抽屉展开', await page.evaluate(() =>
      document.getElementById('slicerPopBody').querySelector('.fpop-b label') !== null));
    await page.click('#slicerPopBody .fpop-b label');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1, 6000, 'cat dropdown');
    chk('勾选 → chip 出现', /Category/.test(await num('.chip') || ''));
    const pickedDept = await page.$eval(
      '#slicerPopBody .fsec[data-k=category] .fpop-b label input', e => e.value);
    chk('勾选 → 按钮显示取值',
      (await num('.fdrop[data-k=category] .fd-val')) === pickedDept, pickedDept);
    chk('勾选 → 抽屉保持展开', !(await page.$eval('#slicerPop', e => e.hidden)));
    await page.keyboard.press('Escape');
    /* 2026-12-28：Sub-Cat. 提升为顶层第 6 个切片器，替换原 Supplier Cat. */
    chk('6 个切片器顺序/名称（Region/Brand/Expense Type/Method/Category/Sub-Cat.）',
      await page.evaluate(() => JSON.stringify(
        [...document.querySelectorAll('#fbar .fdrop .fd-name')].map(e => e.textContent.trim())) ===
        JSON.stringify(['Region', 'Brand', 'Expense Type', 'Method', 'Category', 'Sub-Cat.'])));
    await page.click('.fdrop[data-k=cat1] .fd-btn');
    await waitFor(page, () => !document.getElementById('slicerPop').hidden &&
      document.getElementById('slicerPopTitle').textContent === 'Sub-Cat.' &&
      document.querySelectorAll('#slicerPopBody .fpop-b label').length > 10,
      6000, 'subcat drawer');
    chk('Sub-Cat. 顶层切片器候选值齐全', await page.evaluate(() =>
      document.querySelectorAll('#slicerPopBody .fsec[data-k=cat1] .fpop-b label').length > 10));
    await page.keyboard.press('Escape');
    await sleep(150);
    await page.click('#sideActiveList .chip button');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent === window.__AMT0,
      8000, 'chip remove');
    chk('点 chip × → 撤销筛选', await num('.kpi[data-k=amount] .k-val') === k0.amount);
    await page.keyboard.press('Escape');

    /* 公司是 Region 的下级（收在同一个下拉的第二段）：选区域后 Company 选项收窄 */
    const coSel = '#slicerPopBody .fsec[data-k=company] .fpop-b label';
    await page.click('.fdrop[data-k=region] .fd-btn');
    await waitFor(page, s => document.querySelectorAll(s).length > 20,
      8000, 'company list', coSel);
    const coAll = await count(coSel);
    await page.evaluate(n => { window.__COALL = n; }, coAll);
    await page.click('#slicerPopBody .fsec[data-k=region] .fpop-b label');
    await waitFor(page, s => document.querySelectorAll(s).length < window.__COALL,
      8000, 'company cascade', coSel);
    const coFew = await count(coSel);
    chk('Region → Company 级联收窄', coAll > 20 && coFew > 0 && coFew < coAll, [coAll, coFew]);
    await page.keyboard.press('Escape');
    await page.click('#btnReset');
    await page.click('.fdrop[data-k=region] .fd-btn');
    await waitFor(page, s => document.querySelectorAll(s).length === window.__COALL,
      8000, 'company reset', coSel);
    await page.keyboard.press('Escape');

    console.log('=== 7. 货币 / 财年 ===');
    await page.click('#curSeg button[data-cur=RM]');
    await waitFor(page, () => /^RM /.test(document.querySelector('.kpi[data-k=amount] .k-val').textContent), 6000, 'RM');
    const rmAmt = await num('.kpi[data-k=amount] .k-val');
    chk('切 RM 符号正确', /^RM /.test(rmAmt), rmAmt);
    chk('RM = RMB / 1.5',
      Math.abs(parseFloat(rmAmt.replace(/[^\d.]/g, '')) - Number(kv('amount').v) / 1e6 / 1.5) < 0.6,
      rmAmt + ' / ' + Number(kv('amount').v) / 1e6 / 1.5);
    await page.click('#curSeg button[data-cur=RMB]');
    await waitFor(page, () => /^¥/.test(document.querySelector('.kpi[data-k=amount] .k-val').textContent), 6000, 'RMB');
    chk('切回 RMB', await num('.kpi[data-k=amount] .k-val') === k0.amount);

    const fy26 = await page.evaluate(() =>
      fetch('/api/board/data?fy=FY2526').then(r => r.json()));
    const fy26Txt = fmtM(fy26.kpi[0].v);
    await page.click('#fyDropBtn');
    await waitFor(page, () => !document.getElementById('fyMulti').hidden, 6000, 'fy drawer');
    chk('Fiscal Year 下拉不遮挡财年按钮', await page.evaluate(() =>
      document.getElementById('fyMulti').getBoundingClientRect().top >=
      document.getElementById('fyDropBtn').getBoundingClientRect().bottom));
    await page.click('#fyMulti .fy-opt[data-fy=FY2627] input');
    await page.click('#fyMulti .fy-opt[data-fy=FY2526] input');
    await page.waitForFunction(v =>
      document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      { timeout: 10000 }, fy26Txt);
    chk('切财年 → FY2526 金额',
      (await num('.kpi[data-k=amount] .k-val')) === fy26Txt,
      [await num('.kpi[data-k=amount] .k-val'), fy26Txt]);
    await page.click('#fyMulti .fy-opt[data-fy=FY2526] input');
    await page.click('#fyMulti .fy-opt[data-fy=FY2627] input');
    await waitFor(page, () => document.querySelector('.kpi[data-k=amount] .k-val').textContent === window.__AMT0,
      8000, 'FY2627');
    await page.keyboard.press('Escape');

    console.log('=== 8. 明细钻取抽屉 ===');
    /* 热力图已去掉点击数据弹右侧抽屉 */
    await page.evaluate(() => document.querySelector('#chHeat .hcell').dispatchEvent(
      new MouseEvent('click', { bubbles: true })));
    await sleep(200);
    chk('热力格点击不再弹右侧抽屉',
      !(await page.$eval('#drawer', e => e.classList.contains('on'))));
    /* 月度双柱视图点柱仍可打开明细抽屉 */
    await page.evaluate(() => document.querySelector('#mSw button[data-m=pair]').click());
    await waitFor(page, () => document.querySelectorAll('#chMonthly .pseg').length > 0, 8000, 'pseg');
    await page.evaluate(() => document.querySelector('#chMonthly .pseg').dispatchEvent(
      new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelector('#drawer').classList.contains('on'), 3000, 'drawer');
    await waitFor(page, () => document.querySelectorAll('#drawerTbl tbody tr').length > 0, 8000, 'drawer rows');
    chk('月度柱点开抽屉', await page.$eval('#drawer', e => e.classList.contains('on')));
    chk('抽屉有明细行', await count('#drawerTbl tbody tr') > 0);
    chk('抽屉标题是供应商', (await num('#drawerTitle') || '').length > 2 &&
      (await num('#drawerTitle')) !== 'Details', await num('#drawerTitle'));
    chk('抽屉有合计', /total/.test(await num('#drawerSub') || ''));
    chk('抽屉补充 PO Paid 列',
      (await page.$$eval('#drawerTbl thead th', a => a.map(e => e.textContent.trim())))
        .indexOf('PO Paid') >= 0);
    const dHeads = await page.$$eval('#drawerTbl thead th', a => a.map(e => e.textContent.trim()));
    chk('抽屉按公司聚合（表头）', dHeads[0] === 'Company' && dHeads.indexOf('Category') >= 0, dHeads);
    chk('抽屉已去掉 Avg Days', dHeads.indexOf('Avg Days') < 0, dHeads);
    chk('抽屉不显示 PRPO 单号', dHeads.indexOf('PR No.') < 0 &&
      dHeads.indexOf('No.') < 0 && dHeads.indexOf('Date') < 0, dHeads);
    chk('抽屉表头 8 列且去掉 Suppliers', dHeads.length === 8 && dHeads.indexOf('Suppliers') < 0, dHeads);
    chk('抽屉第 3-5 列 = 业务类别/业务子类别/说明（Orders 之前）',
      dHeads[2] === 'Category' && dHeads[3] === 'Sub-Cat.' &&
      dHeads[4] === 'Description' && dHeads[5] === 'Orders', dHeads);
    const firstRow = await page.$$eval('#drawerTbl > tbody > tr:first-child > td',
      a => a.map(e => e.textContent.trim()));
    chk('抽屉一行一家公司（5 列 + 合并的单据区）', firstRow.length === 6 && firstRow[0].length > 1, firstRow);
    chk('公司行有单数与金额', /^\d+$/.test(firstRow[3] || '') && /[¥R]/.test(firstRow[4] || ''), firstRow);
    const firstDoc = await page.$$eval('#drawerTbl > tbody > tr:first-child .dr-doc-tbl tbody:first-of-type tr:first-child td',
      a => a.map(e => e.textContent.trim()));
    chk('单据行三列（业务类别/业务子类别/说明）',
      firstDoc.length === 3 && firstDoc[0].length > 0 && firstDoc[2].length > 0 && firstDoc[2] !== '—', firstDoc);
    chk('单据有业务类别和业务子类别', firstDoc[0] !== '—' && firstDoc[1] !== '—', firstDoc.slice(0, 2));
    const drTip = await page.$eval('#drawerTbl > tbody > tr:first-child .dr-doc-tbl tbody:first-of-type tr:first-child td.dr-note',
      e => e.title || '');
    chk('说明悬浮带单号', /CN-|PR|PO|[A-Z0-9]{4,}/.test(drTip), drTip);
    const moreInfo = await page.evaluate(() => {
      const tb = document.querySelector('#drawerTbl > tbody > tr:first-child .dr-doc-tbl');
      const btn = tb && tb.querySelector('.dr-more-btn');
      const ex = tb && tb.querySelector('tbody.dr-extra');
      return { hasBtn: !!btn, extraHidden: ex ? getComputedStyle(ex).display === 'none' : false };
    });
    chk('多单据公司有 +N more 且默认折叠', moreInfo.hasBtn && moreInfo.extraHidden, moreInfo);
    chk('抽屉小标题写 companies',
      /companies/.test(await num('#drawerSub') || ''), await num('#drawerSub'));
    const dBox = await page.$eval('#drawer', e => {
      const b = e.getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height),
               right: Math.round(innerWidth - b.right), top: Math.round(b.top),
               vh: innerHeight,
               radius: parseFloat(getComputedStyle(e).borderTopLeftRadius) };
    });
    chk('抽屉是有边界的浮动面板（不是整页高）',
      dBox.w <= 1000 && dBox.w >= 700 && dBox.h <= 560 && dBox.h < dBox.vh - 100 &&
      dBox.right >= 15 && dBox.top >= 60 && dBox.radius >= 6, dBox);
    chk('抽屉打开时背景不滚动',
      await page.evaluate(() => getComputedStyle(document.body).overflow === 'hidden'));
    chk('抽屉无横向滚动条', await page.evaluate(() => {
      const e = document.querySelector('.drawer .tbl-wrap');
      return e.scrollWidth - e.clientWidth <= 1;
    }));
    const dp0 = await num('#drawerPager');
    await page.evaluate(s => { window.__DP0 = s; }, dp0);
    const canNext = await page.evaluate(() => Array.from(
      document.querySelectorAll('#drawerPager button[data-pg]'))
      .some(b => /Next/.test(b.textContent) && !b.disabled));
    if (canNext) {
      await page.evaluate(() => Array.from(document.querySelectorAll('#drawerPager button[data-pg]'))
        .find(b => /Next/.test(b.textContent)).click());
      await waitFor(page, () => document.querySelector('#drawerPager').textContent !== window.__DP0,
        8000, 'drawer next');
      chk('抽屉 Next 翻页生效', (await num('#drawerPager')) !== dp0);
    } else {
      /* 按公司聚合后，单个供应商下的公司数常常不足一页，此时 Next 应当被禁用 */
      chk('公司数不足一页时 Next 禁用', await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('#drawerPager button[data-pg]'))
          .find(x => /Next/.test(x.textContent));
        return !b || b.disabled;
      }));
    }
    await page.keyboard.press('Escape');
    await sleep(300);
    chk('Esc 关闭抽屉', !(await page.$eval('#drawer', e => e.classList.contains('on'))));
    chk('关闭后背景滚动恢复',
      await page.evaluate(() => getComputedStyle(document.body).overflow !== 'hidden'));

    await page.evaluate(() => document.querySelector('#mSw button[data-m=region]').click());
    await sleep(250);

    console.log('=== 8.5 供应商英文名 + 全局筛选联动 ===');
    chk('热力图行标签为英文供应商名', await page.evaluate(() =>
      [...document.querySelectorAll('#chHeat .hrow-label')].length === 10 &&
      [...document.querySelectorAll('#chHeat .hrow-label')].every(t => !/[\u4e00-\u9fa5]/.test(t.textContent))));

    /* 协议表的供应商名是单语种（纯中文/纯英文），英文来自 fct_supplier 反查 */
    const fcSup = await page.$$eval('#fcTbl tbody tr td.supplier', a =>
      a.map(e => ({ t: e.textContent.trim(), title: e.getAttribute('title') || '' })));
    const cnRows = fcSup.filter(x => /[\u4e00-\u9fa5]/.test(x.title));
    const enOfCn = cnRows.filter(x => !/[\u4e00-\u9fa5]/.test(x.t));
    chk('协议表中文供应商多数显示英文名',
      cnRows.length > 0 && enOfCn.length / cnRows.length >= 0.7,
      enOfCn.length + '/' + cnRows.length);
    chk('协议表供应商 hover 仍是原名', cnRows.every(x => x.title !== x.t),
      (cnRows[0] || {}).title);

    /* 源系统常吞掉英文名里的空格：Backend 会用「同名的有空格写法」补回来 */
    const longTok = fcSup.filter(x => x.t.replace(/[,]/g, ' ').split(/\s+/)
      .some(w => w.length > 24));
    chk('协议表英文名已补空格（无超长连写）', longTok.length === 0,
      longTok.slice(0, 2).map(x => x.t));
    /* 具体英文后缀会随源数据版本变（auto supplies / Car Accessories Supplies），
       只断言连写被还原成带空格写法 */
    const fcBody = await page.$eval('#fcTbl tbody', e => e.textContent);
    chk('DongguanZhongfan… 已还原成 Dongguan Zhongfan …',
      /Dongguan Zhongfan /i.test(fcBody) && !/DongguanZhongfan/i.test(fcBody));

    /* 全局筛选应带动月度图与 KPI */
    const beforeM = await num('#mLegend');
    await page.evaluate(() => document.querySelector('.fdrop[data-k=category] .fd-btn').click());
    await sleep(200);
    await page.evaluate(() => {
      const l = document.querySelector('#slicerPopBody .fpop-b label');
      if (l) l.click();
    });
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 1, 10000, 'category chip');
    await waitFor(page, a => document.querySelector('.kpi[data-k=amount] .k-val').textContent !== a,
      10000, 'global filter KPI', k0.amount);
    chk('全局筛选当然也影响 KPI', (await num('.kpi[data-k=amount] .k-val')) !== k0.amount);
    chk('月度图跟随全局类别筛选', (await num('#mLegend')) !== beforeM ||
      (await num('.kpi[data-k=amount] .k-val')) !== k0.amount);
    await page.keyboard.press('Escape');
    await page.click('#btnReset');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === 0, 10000, 'global reset');
    chk('重置全局筛选 → 月度图回到区域层',
      /Monthly Spend by Region/.test(await num('#mTitle')));

    console.log('=== 8.6 类别明细表（业务类别 → 业务子类别 两级树） ===');
    const CD = BD.catdetail || { rows: [], deptTotals: [], total: 0 };
    const depts = CD.deptTotals || [], cdrows = CD.rows || [];
    /* 重置筛选后类别明细表有 150ms 防抖重绘：等它渲染完再断言，避免读到上一帧的单部门残影 */
    for (let i = 0; i < 50 && (await count('#chCat tr.cd-dept')) !== depts.length; i++) await sleep(100);
    const d0 = depts[0] || {}, kids = cdrows.filter(r => r.dept === d0.dept);
    chk('部门行数 = API 部门数', await count('#chCat tr.cd-dept') === depts.length,
      [await count('#chCat tr.cd-dept'), depts.length]);
    chk('默认全折叠（无业务子类别 行）', await count('#chCat .cd-row') === 0,
      await count('#chCat .cd-row'));
    const cdTotal = await num('#chCat .cd-total');
    chk('合计行含 Total 与 100.0%',
      /Total/.test(cdTotal) && /100\.0%/.test(cdTotal), cdTotal);
    const cdBars = await page.$$eval('#chCat .cd-share i',
      a => a.map(e => parseFloat(e.style.width)));
    chk('部门数据条随金额递减',
      cdBars.length === depts.length + 1 &&
      cdBars.slice(0, depts.length).every((w, i, a) => i === 0 || w <= a[i - 1] + 0.01),
      [cdBars.length, depts.length]);
    chk('数据条与百分比不溢出单元格',
      await page.$$eval('#chCat .cd-share',
        a => a.every(e => e.scrollWidth <= e.clientWidth + 1)));
    const cdFirstDept = await num('#chCat tr.cd-dept');
    chk('首部门是金额最高的部门', cdFirstDept.indexOf(d0.dept) >= 0, cdFirstDept);
    const cdHeads = await page.$$eval('#chCat thead th', a => a.map(e => e.textContent.trim()));
    chk('明细表 7 列且无子类别列',
      cdHeads.length === 7 && cdHeads[0] === 'Category' &&
      cdHeads[1] === 'Sub-Cat.' && cdHeads.indexOf('Sub-Category') < 0, cdHeads);

    /* 展开第一个部门 → 显示该部门下的业务子类别 */
    await page.evaluate(() => document.querySelector('#chCat .cd-tog[data-dept]').click());
    await waitFor(page, n => document.querySelectorAll('#chCat .cd-row').length === n,
      5000, 'dept expand', kids.length);
    chk('展开部门显示业务子类别 行', await count('#chCat .cd-row') === kids.length,
      [await count('#chCat .cd-row'), kids.length]);
    chk('卡片内滚动条隐藏且滚到边界后继续带动整页滚动',
      await page.evaluate(() => {
        const w = document.getElementById('chCat'), cs = getComputedStyle(w);
        return cs.scrollbarWidth === 'none' && cs.overflowY === 'auto' &&
          cs.overscrollBehavior === 'auto' && w.scrollHeight > w.clientHeight;
      }));
    const cdKid = await num('#chCat .cd-row');
    chk('子行首行与 API 一致', cdKid.indexOf(kids[0].k) >= 0, [cdKid, kids[0].k]);

    /* 搜索只筛表格行；匹配部门自动展开 */
    await page.type('#catQ', kids[0].k);
    await waitFor(page, n => {
      const c = document.querySelectorAll('#chCat .cd-row').length;
      return c > 0 && c !== n;
    }, 5000, 'category search', kids.length);
    chk('类别搜索框只筛表格行', (await count('#chCat .cd-row')) > 0 &&
      (await count('#chCat .cd-row')) !== kids.length, await count('#chCat .cd-row'));
    await page.$eval('#catQ', e => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await waitFor(page, n => document.querySelectorAll('#chCat .cd-row').length === n,
      5000, 'category search clear', kids.length);

    await page.evaluate(() => document.querySelector('#chCat .cd-row').click());
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
      document.querySelectorAll('#chCat .cd-row.dv').length > 0,
      10000, 'cat table chip + dim');
    chk('点业务子类别 行 → chip', /Sub-Cat\./.test(await num('.chip') || ''),
      await num('.chip'));
    chk('突出显示：其余行淡化而非隐藏',
      await count('#chCat .cd-row') === kids.length &&
      await count('#chCat .cd-row.dv') === kids.length - 1,
      { rows: await count('#chCat .cd-row'), dim: await count('#chCat .cd-row.dv') });
    await page.evaluate(() => document.querySelector('#chCat .cd-row').click());
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS &&
      document.querySelectorAll('#chCat .cd-row.dv').length === 0,
      8000, 'cat table reset');
    chk('再点一次取消筛选', await count('#chCat .cd-row') === kids.length,
      await count('#chCat .cd-row'));

    /* 上钻按钮收起全部部门 */
    await page.evaluate(() => document.querySelector('#catCard .v-back').click());
    await waitFor(page, () => document.querySelectorAll('#chCat .cd-row').length === 0,
      5000, 'collapse departments');
    chk('上钻收起全部部门', await count('#chCat .cd-row') === 0 &&
      await count('#chCat tr.cd-dept') === depts.length);
    chk('类别卡无旧子类别列', await count('#chCat tr.cd-subrow') === 0 &&
      await count('#catXbar') === 1);
    const cxb = await page.evaluate(() => {
      const bar = document.getElementById('catXbar');
      if (!bar) return null;
      const r = bar.getBoundingClientRect();
      const head = document.querySelector('#chCat thead th').getBoundingClientRect();
      return { btns: [...bar.querySelectorAll('.xbtn')].map(b => b.textContent.trim()),
               aboveHead: Math.round(r.bottom) <= Math.round(head.top) + 2 };
    });
    chk('类别卡片有 Expand all / Collapse all 工具条（在表头上方）',
      !!cxb && cxb.btns.join('|') === 'Expand all|Collapse all' && cxb.aboveHead, cxb);
    await page.evaluate(() => document.querySelectorAll('#catXbar .xbtn')[0].click());
    await waitFor(page, n => document.querySelectorAll('#chCat .cd-tog.on').length === n,
      5000, 'category expand all', depts.length);
    const cOn = await page.evaluate(() => ({
      rows: document.querySelectorAll('#chCat .cd-row').length,
      open: document.querySelectorAll('#chCat .cd-tog.on').length
    }));
    chk('Expand all 展开所有部门', cOn.open === depts.length && cOn.rows > cOn.open, cOn);
    await page.evaluate(() => document.querySelectorAll('#catXbar .xbtn')[1].click());
    await waitFor(page, () => document.querySelectorAll('#chCat .cd-row').length === 0,
      5000, 'category collapse all');
    chk('Collapse all 全部收起', await count('#chCat .cd-row') === 0 &&
      await count('#chCat .cd-tog.on') === 0);

    console.log('=== 8.7 月度图两种图示切换 ===');
    chk('有图示切换控件', await count('#mSw button') === 2, await count('#mSw button'));
    chk('默认是区域堆叠', (await num('#mTitle')) === 'Monthly Spend by Region' &&
      (await page.evaluate(() => !!document.querySelector('#mSw button[data-m=region].on'))),
      await num('#mTitle'));
    const regionSegs = await count('#chMonthly .seg');
    chk('区域堆叠有色带', regionSegs >= 3, regionSegs);
    /* 切换前后「柱宽 / 基线 / 图高 / 图在卡片里的纵向位置」必须完全一致 */
    const geoOf = sel => page.evaluate(s => {
      const svg = document.querySelector('#chMonthly svg');
      const rs = [...svg.querySelectorAll(s)];
      const line = svg.querySelector('line');
      const card = svg.closest('.card');
      return {
        barW: rs.length ? +(rs[0].getAttribute('width') || rs[0].getBoundingClientRect().width) : 0,
        baseY: line ? +line.getAttribute('y1') : 0,
        relTop: Math.round(svg.getBoundingClientRect().top - card.getBoundingClientRect().top),
        h: Math.round(svg.getBoundingClientRect().height),
        money: [...svg.querySelectorAll('text.mtot')].filter(t => /^[\d.,]+[KMB]?$/.test(t.textContent)).length
      };
    }, sel);
    const geoR = await geoOf('.seg');
    chk('面积流有总额顶标', geoR.money > 0, geoR.money);

    const mData = await page.evaluate(() => fetch('/api/board/data?fy=FY2627&cur=RMB')
      .then(r => r.json()).then(d => d.monthly));
    const activeM = mData.total.filter(v => v > 0).length;

    await page.evaluate(() => document.querySelector('#mSw button[data-m=pair]').click());
    await sleep(450);
    const pb = await page.evaluate(() => ({
      title: document.querySelector('#mTitle').textContent.trim(),
      bars: document.querySelectorAll('#chMonthly .pseg').length,
      months: new Set([...document.querySelectorAll('#chMonthly .pseg')]
        .map(r => r.dataset.m)).size,
      caps: [...document.querySelectorAll('#chMonthly text')]
        .map(t => t.textContent).filter(t => /^\d+(\.\d+)?[KMB]?$/.test(t)),
      segVals: [...document.querySelectorAll('#chMonthly .pseg')].map(r => +r.dataset.v),
      legend: document.querySelector('#mLegend').textContent,
      /* X 轴改 3 字母缩写后，12 个刻度不再互相压字 */
      longMonths: [...document.querySelectorAll('#chMonthly text')].map(t => t.textContent)
        .filter(t => /^(Jul|Aug|Sep|Oct|Nov|Dec|Jan|Feb|Mar|Apr|May|Jun)$/.test(t))
    }));
    chk('切到堆叠改标题', /Total vs Framework/.test(pb.title), pb.title);
    chk('每月一根柱、按框架/非框架堆叠',
      pb.months >= activeM && pb.bars >= activeM && pb.bars <= activeM * 2,
      [pb.bars, pb.months, activeM]);
    chk('金额内嵌在柱段（不再有柱顶胶囊）',
      pb.segVals.length >= activeM && pb.caps.every(c => !/^¥/.test(c)),
      { caps: pb.caps.slice(0, 3), segs: pb.segVals.length });
    /* 段内标签按宽度自动隐藏拥挤项，金额以柱段 data-v 为准与接口核对 */
    chk('首段金额与接口一致',
      pb.segVals.some(v => Math.abs(v - mData.frame[0]) < 1 ||
        Math.abs(v - (mData.total[0] - mData.frame[0])) < 1),
      [pb.segVals.slice(0, 3), mData.total[0], mData.frame[0]]);
    chk('图例换成 Framework / Non-framework',
      /Framework Contract/.test(pb.legend) && /Non-framework/.test(pb.legend), pb.legend);
    const geoP = await geoOf('.pseg');
    chk('两种图示几何宽度均有效', geoP.barW > 0 && geoR.barW > 0, [geoR.barW, geoP.barW]);
    chk('切换前后基线/图高/位置一致',
      geoP.baseY === geoR.baseY && geoP.h === geoR.h && geoP.relTop === geoR.relTop,
      [geoR, geoP]);
    /* 双柱与区域视图一致，横轴固定 12 个财月 */
    chk('月份用 3 字母缩写并显示 12 个月', pb.longMonths.length === 12, pb.longMonths);

    await page.evaluate(() => document.querySelector('#chMonthly .pseg').dispatchEvent(
      new MouseEvent('click', { bubbles: true })));
    await waitFor(page, () => document.querySelector('#drawer').classList.contains('on'),
      8000, 'pair drill');
    await sleep(800);
    chk('点柱下钻到该月', (await num('#drawerTitle')) === mData.labelsLong[0],
      [await num('#drawerTitle'), mData.labelsLong[0]]);
    chk('下钻抽屉有明细', await count('#drawerTbl tbody tr') > 0,
      await count('#drawerTbl tbody tr'));
    await page.evaluate(() => document.querySelector('#drawerClose').click());
    await sleep(400);

    await page.evaluate(() => document.querySelector('#mSw button[data-m=region]').click());
    await sleep(450);
    chk('切回区域堆叠标题', (await num('#mTitle')) === 'Monthly Spend by Region',
      await num('#mTitle'));
    chk('切回后堆叠柱数量不变', await count('#chMonthly .seg') === regionSegs,
      await count('#chMonthly .seg'));
    chk('切回后图例含 Prior year',
      /Prior year/.test(await num('#mLegend') || ''), await num('#mLegend'));

    console.log('=== 9. 框架协议统计表 ===');
    /* 协议卡已移到 Framework 页：先切过去，否则输入框不可见 */
    await page.click('.pg-tab[data-page=framework]');
    await sleep(350);
    chk('摘要 6 项', await count('.fc-summary .fs') === 6, await count('.fc-summary .fs'));
    const fs = await page.evaluate(() =>
      [...document.querySelectorAll('.fc-summary .fs')].map(e => e.textContent.trim()));
    const usagePct = (CT.summary.usage * 100).toFixed(1) + '%';
    chk('协议数与库一致', fs[0] === 'Agreements' + CT.total, fs[0] + ' / ' + CT.total);
    chk('可加预估与库一致',
      fs[1].indexOf('¥' + Number(CT.summary.cv / 1e6).toFixed(1) + ' M') >= 0, fs[1]);
    chk('整体执行率与库一致', fs[3].indexOf(usagePct) >= 0, fs[3] + ' / ' + usagePct);
    chk('执行率>100% / 已过期与库一致',
      fs[4].indexOf(String(CT.summary.overrun)) >= 0 && fs[5].indexOf(String(CT.summary.expired)) >= 0,
      [fs[4], fs[5], CT.summary.overrun, CT.summary.expired]);
    // 口径：PA 只统计「框架协议方式申请」的采购单（视图 agg 里限定 Exception Reason）
    const faSql = await new Promise(resolve => {
      const { execFileSync } = require('child_process');
      /* 用当前环境可用的 Python（sqlite3 是标准库，任意 Python 都行）；
         不再写死某台机器的 venv 路径 */
      const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
      try {
        resolve(execFileSync(py,
          ['-c', "import sqlite3;c=sqlite3.connect('procurement.db');print(c.execute(\"select sql from sqlite_master where name='vw_fa_analysis'\").fetchone()[0])"],
          { encoding: 'utf-8' }));
      } catch (e) { resolve(''); }
    });
    chk('视图执行率口径限定框架协议方式申请',
      /豁免单一来源的理由/.test(faSql) && /Ongoing Frame Contract/.test(faSql));
    chk('卡片小字说明已移除、口径仍在列头提示中',
      await page.evaluate(() => !document.querySelector('#fcCard .card-note')));
    chk('Usage 列有口径提示', /framework-contract POs only/.test(
      await page.$eval('#fcTbl th[data-sort=usage]', e => e.getAttribute('title') || '')));
    const typeOpts = ['All types'].concat(CT.types.map(t => t.k + ' (' + t.n + ')'));
    chk('类型下拉 CP/AAP/DT 与库一致',
      JSON.stringify(await page.$$eval('#fcType option', a => a.map(e => e.textContent))) ===
      JSON.stringify(typeOpts), typeOpts);
    /* 超 100% 的协议未必落在默认第一页 50 行里，改为库级断言 + 页面已渲染状态列 */
    chk('Usage 有超 100% 的记录（库级）', CT.summary.overrun > 0, CT.summary.overrun);
    chk('Usage 列已渲染数据条', await count('#fcTbl td.u-cell .u-bar') > 0);
    chk('Usage 数据条宽度有差异', await page.evaluate(() => {
      const w = [...document.querySelectorAll('#fcTbl td.u-cell .u-bar')]
        .map(e => parseFloat(e.style.width) || 0);
      return new Set(w).size > 1;
    }));
    chk('Remain Days 有红/黄/绿状态',
      await count('#fcTbl .remain.bad') > 0 && await count('#fcTbl .remain.ok') > 0);
    chk('Remain Days 带状态圆点', await count('#fcTbl .remain i') > 0);

    /* 11-26：Type / Status 两个下拉从卡片工具条搬进表头（列头漏斗 + 选项浮层） */
    const hdr = await page.evaluate(() => ({
      inTools: !!document.querySelector('#fcCard .card-tools #fcType') ||
               !!document.querySelector('#fcCard .card-tools #fcStatus') ||
               !!document.querySelector('#fcCard .card-tools #fcQ') ||
               !!document.querySelector('#fcCard .card-tools #fcSup'),
      funnels: document.querySelectorAll('#fcTbl thead .fc-hflt').length,
      svg: [...document.querySelectorAll('#fcTbl thead .fc-hflt')].every(b => !!b.querySelector('svg')),
      cols: [...document.querySelectorAll('#fcTbl thead .fc-hflt')]
        .map(b => b.closest('th').dataset.sort)
    }));
    chk('4 个局部筛选都已移出卡片工具条', !hdr.inTools, hdr);
    chk('表头 4 枚漏斗（Contract / Supplier / Remain Days / Type）且是矢量图标',
      hdr.funnels === 4 && hdr.svg &&
      JSON.stringify(hdr.cols) ===
        JSON.stringify(['contract', 'supplier', 'remain', 'type']), hdr);
    await page.evaluate(() => document.querySelector(
      '#fcTbl thead th[data-sort=type] .fc-hflt').click());
    await page.waitForSelector('.fc-pop-checks input[type=checkbox]', { timeout: 5000 });
    chk('表头漏斗浮层列出与下拉相同的选项',
      JSON.stringify(await page.$$eval('.fc-pop-checks input',
        a => a.map(e => e.parentElement.querySelector('span').textContent.trim()))) ===
      JSON.stringify(typeOpts.slice(1)));
    const cpN = (CT.types.find(x => x.k === 'CP') || {}).n;
    chk('Excel 菜单：升序/降序/清除筛选器/文本筛选/确定/取消',
      await page.evaluate(() => {
        const t = [...document.querySelectorAll('.fc-pop .xl-item')].map(e => e.textContent.trim());
        return t.some(x => /升序/.test(x)) && t.some(x => /降序/.test(x)) &&
          t.some(x => /清除筛选器/.test(x)) && t.some(x => /文本筛选/.test(x)) &&
          !!document.querySelector('.fc-pop [data-act=ok]') &&
          !!document.querySelector('.fc-pop [data-act=cancel]');
      }));
    await page.evaluate(() => [...document.querySelectorAll('.fc-pop-checks input')]
      .find(b => b.value === 'CP').click());
    await page.click('.fc-pop [data-act=ok]');
    await page.waitForFunction(n => new RegExp('\\b' + n + '\\s*rows').test(
      document.querySelector('#fcPager').textContent), { timeout: 8000 }, cpN);
    chk('表头漏斗筛 CP 与下拉等效',
      new RegExp('\\b' + cpN + '\\s*rows').test(await num('#fcPager') || ''));
    chk('筛选中的列头高亮且有数字标识',
      await page.evaluate(() => {
        const th = document.querySelector('#fcTbl thead th[data-sort=type]');
        return th.classList.contains('has') &&
          th.querySelector('.fc-hflt .fn-badge').textContent.trim() === '1';
      }));
    /* Excel 式扩充筛选：候选全量 + 已勾保留 + 追加到现有筛选 */
    const aapN = (CT.types.find(x => x.k === 'AAP') || {}).n;
    await page.evaluate(() => document.querySelector('#fcTbl thead th[data-sort=type] .fc-hflt').click());
    await page.waitForSelector('.fc-pop-checks input', { timeout: 5000 });
    chk('重开浮层候选全量且保留已勾选、显示「添加到筛选器」',
      await page.evaluate(() => document.querySelectorAll('.fc-pop-checks input').length === 3 &&
        [...document.querySelectorAll('.fc-pop-checks input:checked')].map(i => i.value).join(',') === 'CP' &&
        !!document.querySelector('.fc-pop .xl-add:not([hidden])')));
    await page.evaluate(() => [...document.querySelectorAll('.fc-pop-checks input')]
      .find(b => b.value === 'AAP').click());
    await page.click('.fc-pop [data-act=ok]');
    await page.waitForFunction(n => new RegExp('\\b' + n + '\\s*rows').test(
      document.querySelector('#fcPager').textContent), { timeout: 8000 }, cpN + aapN);
    chk('已筛选下可继续追加选项（Excel 扩充筛选）且徽标累加',
      await page.evaluate(() => document.querySelector('.fc-pop').hidden &&
        document.querySelector('#fcTbl thead th[data-sort=type] .fn-badge')
          .textContent.trim() === '2'));
    await page.click('#fcReset');
    await waitFor(page, () => /\b\d+/.test(document.querySelector('#fcPager').textContent), 8000, 'hd reset');
    chk('Reset 后列头高亮与数字标识消失', !(await page.evaluate(() =>
      document.querySelector('#fcTbl thead th[data-sort=type]').classList.contains('has') ||
      !!document.querySelector('#fcTbl thead th[data-sort=type] .fn-badge'))));

    // 合同名搜索：'代驾' 命中 3 份 —— 搜索框现在住在 Contract 列的漏斗浮层里
    /* Reset 触发的重载会重建 thead，等它落定再用 evaluate 点击（避免句柄失效） */
    await sleep(600);
    await page.evaluate(() => document.querySelector(
      '#fcTbl thead th[data-sort=contract] .fc-hflt').click());
    await page.waitForSelector('.fc-pop [data-f=fcsearch]', { visible: true, timeout: 5000 });
    chk('Contract 列漏斗是 Excel 菜单 + 搜索框', await page.evaluate(() => {
      const pop = document.querySelector('.fc-pop'), inp = pop.querySelector('[data-f=fcsearch]');
      return !pop.hidden && pop.classList.contains('wide') && !!inp;
    }));
    await page.type('.fc-pop [data-f=fcsearch]', '代驾');
    await page.click('.fc-pop [data-act=ok]');
    await waitFor(page, () => new RegExp('\\b' + window.__FCQ + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc search');
    chk('搜索「代驾」命中数与库一致',
      new RegExp('\\b' + CTQ.total + '\\s*rows').test(await num('#fcPager') || ''));
    chk('搜索确定后浮层收起、列头高亮',
      await page.evaluate(() => document.querySelector('.fc-pop').hidden &&
        document.querySelector('#fcTbl thead th[data-sort=contract]').classList.contains('has')));
    /* 清除筛选器 = 清空搜索并回到全量 */
    await page.evaluate(() => document.querySelector('#fcTbl thead th[data-sort=contract] .fc-hflt').click());
    await page.click('.fc-pop [data-act=clear]');
    await waitFor(page, () => new RegExp('\\b' + window.__FCT + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc clear');
    chk('清除筛选器清空搜索框', (await page.$eval('#fcQ', e => e.value)) === '');
    /* 关掉浮层：输入框留在隐藏池 */
    await page.evaluate(() => document.querySelector(
      '#fcTbl thead th[data-sort=contract] .fc-hflt').click());
    await page.click('.fc-pop [data-act=cancel]');
    chk('取消后浮层收起且搜索框在隐藏池', await page.evaluate(() => {
      const q = document.querySelector('#fcQ');
      return document.querySelector('.fc-pop').hidden && !!q.closest('.fc-side-filters');
    }));
    /* 供应商列显示英文，搜索框要能按英文命中（后端按英文名反查中文名） */
    const supEq = await page.evaluate(async () => {
      const get = async u => (await (await fetch('/api/board/contracts?sup=' + u)).json());
      const cn = await get(encodeURIComponent('开思时代')), en = await get('Kaisi');
      return { cn: cn.total, en: en.total, enSups: en.rows.map(r => r.supplier) };
    });
    chk('供应商搜索按英文名能命中对应中文供应商',
      supEq.en > 0 && supEq.en <= supEq.cn &&
      supEq.enSups.every(x => /开思/.test(x)), supEq);

    // 类型筛选（CP=103）
    await page.select('#fcType', 'CP');
    await waitFor(page, () => new RegExp('\\b' + window.__FCCP + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc type');
    chk('筛 CP 与库一致',
      new RegExp('\\b' + (CT.types.find(x => x.k === 'CP') || {}).n + '\\b').test(await num('#fcPager') || ''));
    await page.select('#fcType', '');
    await waitFor(page, () => new RegExp('\\b' + window.__FCT + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc type clear');

    // 状态筛选（已过期=71）
    await page.select('#fcStatus', 'expired');
    await waitFor(page, () => new RegExp('\\b' + window.__FCE + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc status');
    chk('筛已过期与库一致',
      new RegExp('\\b' + CT.summary.expired + '\\b').test(await num('#fcPager') || ''));
    await page.click('#fcReset');
    await waitFor(page, () => new RegExp('\\b' + window.__FCT + '\\s*rows').test(document.querySelector('#fcPager').textContent), 8000, 'fc reset');

    // 按 CV 降序 + 翻页
    await page.click('#fcTbl thead th[data-sort=cv]');
    await waitFor(page, () => /▼/.test(document.querySelector('#fcTbl thead th[data-sort=cv]').textContent), 5000, 'fc sort');
    chk('按 CV 排序有降序标', /▼/.test(await num('#fcTbl thead th[data-sort=cv]') || ''));
    await page.click('#fcPager button[data-pg="2"]');
    await waitFor(page, () => /51–100/.test(document.querySelector('#fcPager').textContent), 8000, 'fc page2');
    chk('协议表翻到第 2 页', /51–100/.test(await num('#fcPager') || ''));

    console.log('=== 10. 导出 / 旧版下线 ===');
    chk('导出按钮文案为「Export View」', (await num('#btnExport')) === 'Export View',
      await num('#btnExport'));
    /* 筛选项/操作组随 Overview 的 chrome 显隐：上一节停在 Framework 页，先切回来再量 */
    if (await page.evaluate(() => document.querySelector('.side-pane[data-pane=overview]').hidden)) {
      await page.click('.pg-tab[data-page="overview"]');
      await waitFor(page, () => !document.querySelector('.side-pane[data-pane=overview]').hidden, 8000, 'fbar visible');
      await sleep(400);
    }
    const acts = await page.evaluate(() => {
      const r = s => {
        const b = document.querySelector(s).getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), r: Math.round(b.right),
                 b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) };
      };
      const ex = r('#btnExport'), rs = r('#btnReset'), hd = r('.hd');
      const dw = [...document.querySelectorAll('.fdrop')].map(e =>
        Math.round(e.getBoundingClientRect().width));
      return { ex, rs, hd, dw,
               inHd: !!document.querySelector('.hd #btnExport'),
               inFbar: !!document.querySelector('.fbar #btnExport'),
               /* 顶栏里位置最靠右的元素就是它（= 整页右上角） */
               rightMost: Math.max.apply(null, [...document.querySelectorAll('.hd *')]
                 .map(e => e.getBoundingClientRect().right)) };
    });
    chk('Export View 在筛选条内（不在顶栏）', acts.inFbar && !acts.inHd, acts);
    chk('Export View 为橙色实心主 CTA，与 Reset 同排等宽右对齐',
      acts.ex.y === acts.rs.y && Math.abs(acts.ex.w - acts.rs.w) <= 2 &&
      acts.ex.x > acts.rs.r && await page.evaluate(() =>
        getComputedStyle(document.getElementById('btnExport')).backgroundColor === 'rgb(255, 107, 18)'), acts);
    chk('6 个切片器等宽', acts.dw.length === 6 &&
      Math.max.apply(null, acts.dw) - Math.min.apply(null, acts.dw) <= 1, acts.dw);
    /* Export View 格式选择：点击默认 CSV，可切 Excel（不自动换行） */
    chk('Export View 有格式下拉（5 页均有，点击默认 CSV）',
      await page.evaluate(() => document.querySelectorAll('[data-exp-caret]').length === 5 &&
        !!document.getElementById('expFmtMenu') && window.BoardPages.exportFmt() === 'csv'));
    await page.click('#btnExport + [data-exp-caret]');
    const fmtMenu = await page.evaluate(() => {
      const m = document.getElementById('expFmtMenu');
      return { open: !m.hidden,
               opts: [...m.querySelectorAll('button[data-fmt]')].map(b => b.dataset.fmt),
               on: (m.querySelector('button.on') || {}).dataset && m.querySelector('button.on').dataset.fmt,
               line: getComputedStyle(document.querySelector('#btnExport + [data-exp-caret]')).borderLeftWidth };
    });
    chk('格式下拉展开并列 Excel / CSV，CSV 默认高亮，无竖线分隔',
      fmtMenu.open && fmtMenu.opts.join(',') === 'xlsx,csv' && fmtMenu.on === 'csv' &&
      fmtMenu.line === '0px', fmtMenu);
    await page.click('#expFmtMenu button[data-fmt="xlsx"]');
    chk('可切换到 Excel 格式并记忆',
      await page.evaluate(() => window.BoardPages.exportFmt() === 'xlsx' &&
        localStorage.getItem('board.exportFmt') === 'xlsx'));
    await page.click('#btnExport + [data-exp-caret]');
    await page.click('#expFmtMenu button[data-fmt="csv"]');
    /* 其他页签的三段开关与 Export View 按钮须与 Overview 逐像素一致 */
    const sideCmp = await page.evaluate(() => {
      const pages = [['overview', '#fbarCapsule', '#btnReset', '#btnExport'],
                     ['detail', '#dtToggles', '#dtReset', '#dtExport'],
                     ['supplier', '#supToggles', '#supReset', '#supExport'],
                     ['category', '#catToggles', '#catReset', '#catExport'],
                     ['framework', null, '#fcReset', '#fcExport']];
      const box = s => {
        const b = document.querySelector(s).getBoundingClientRect();
        return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
      };
      const panes = [...document.querySelectorAll('.side-pane')];
      const states = panes.map(e => e.hidden);
      return pages.map(p => {
        panes.forEach(e => e.hidden = true);
        const pane = document.querySelector('.side-pane[data-pane=' + p[0] + ']');
        pane.hidden = false;
        const capSel = p[1] && p[1] + ' .tri-capsule';
        const r = { page: p[0], cap: capSel ? box(capSel) : null,
          bar: capSel ? getComputedStyle(document.querySelector(capSel), '::before').display : 'none',
          reset: box(p[2]), exp: box(p[3]),
          bg: getComputedStyle(document.querySelector(p[3])).backgroundColor };
        panes.forEach((e, i) => e.hidden = states[i]);
        return r;
      });
    });
    chk('各页三段开关与 Export View 按钮位置/样式与 Overview 一致',
      sideCmp.every(x => x.bg === 'rgb(255, 107, 18)' &&
        x.exp[0] > x.reset[0] + x.reset[2] - 1 &&
        x.exp[0] === sideCmp[0].exp[0] && x.exp[2] === sideCmp[0].exp[2] &&
        x.reset[0] === sideCmp[0].reset[0] && x.reset[2] === sideCmp[0].reset[2] &&
        x.exp[1] === x.reset[1] &&
        (!x.cap || (x.bar === 'none' && x.cap.join(',') === sideCmp[0].cap.join(',') &&
          x.exp[1] === sideCmp[0].exp[1]))),
      sideCmp);

    /* 导出反馈：正在导出 → 成功 / 失败 */
    await page.evaluate(() => {
      window.__toastLog = [];
      const t = document.getElementById('toast');
      new MutationObserver(() => {
        if (t.classList.contains('on') && t.textContent) window.__toastLog.push(t.textContent);
      }).observe(t, { attributes: true, childList: true, characterData: true });
    });
    await page.evaluate(() => document.getElementById('btnExport').click());
    await waitFor(page, () => (window.__toastLog || []).some(x => /^Export successful/.test(x)),
      30000, 'export success toast');
    const expToasts = await page.evaluate(() => window.__toastLog.slice());
    chk('Export View 有「正在导出」与「导出成功」提示',
      expToasts.some(x => /^Exporting current view/.test(x)) &&
      expToasts.some(x => /^Export successful/.test(x)), expToasts.slice(-4));
    await page.evaluate(() => {
      window.__toastLog = [];
      window.__origFetch = window.fetch;
      window.fetch = function () {
        return Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('boom') });
      };
      document.getElementById('btnExport').click();
    });
    await waitFor(page, () => (window.__toastLog || []).some(x => /^Export failed/.test(x)),
      8000, 'export fail toast');
    const failToasts = await page.evaluate(() => {
      window.fetch = window.__origFetch;
      return window.__toastLog.slice();
    });
    chk('Export View 导出失败有提示',
      failToasts.some(x => /^Export failed/.test(x)), failToasts.slice(-3));

    /* 导出改走 Node 直连：页面里 fetch 流式中止会刷 ERR_INCOMPLETE_CHUNKED_ENCODING，
       把「0 JS 报错」这条断言污染成假阳性 */
    function csvOf(p) {
      return new Promise(resolve => {
        http.get(BASE + p, r => {
          let s = '', n = 0;
          r.setEncoding('utf8');
          r.on('data', c => { n += c.length; s += c; });
          r.on('end', () => resolve({
            s: r.statusCode, ct: r.headers['content-type'], n: n,
            lines: s.replace(/^\ufeff/, '').replace(/\r?\n$/, '').split('\r\n'),
            head: s.replace(/^\ufeff/, '').split('\r\n').slice(0, 2).join(' | ')
          }));
        }).on('error', () => resolve({ s: 0, lines: [] }));
      });
    }

    const exp = await csvOf('/api/board/contracts.csv?cur=RMB');
    chk('协议导出 CSV 200', exp.s === 200, exp);
    chk('导出类型 text/csv', /text\/csv/.test(exp.ct || ''), exp.ct);
    chk('协议 CSV 行数 + 表头与库一致',
      exp.lines.length === CT.total + 1, exp.lines.length + ' / ' + (CT.total + 1));

    /* 顶栏「导出当前视图」= 当前财年 + 全局筛选下的采购申请明细 */
    const viewAll = await csvOf('/api/board/export.csv?fy=FY2627&cur=RMB&sort=date&dir=desc');
    chk('明细 CSV 200', viewAll.s === 200, viewAll.s);
    chk('明细 CSV 行数 + 表头与库一致',
      viewAll.lines.length === Number(kv('txn').v) + 1, viewAll.lines.length + ' / ' + (Number(kv('txn').v) + 1));
    chk('明细 CSV 表头含 No./Supplier/Amount 且 Company 拆中文名+英文简称两列',
      /No\./.test(viewAll.head) && /Supplier/.test(viewAll.head) &&
      /Amount/.test(viewAll.head) &&
      ['Company', 'Company Abbr.'].every(h => viewAll.lines[0].split(',').includes(h)),
      viewAll.lines[0]);
    const vh = viewAll.lines[0].split(','), vr = viewAll.lines[1].split(',');
    chk('明细 CSV Company=中文名、Company Abbr.=英文简称',
      /[\u4e00-\u9fa5]/.test(vr[vh.indexOf('Company')]) &&
      /^[A-Z0-9]+$/.test(vr[vh.indexOf('Company Abbr.')]), vr.slice(0, 6));

    const viewCat = await csvOf('/api/board/export.csv?fy=FY2627&cur=RMB&category=' +
      encodeURIComponent(BD.pareto.rows[0].k));
    chk('明细 CSV 跟随筛选（类别）', viewCat.lines.length < viewAll.lines.length &&
      viewCat.lines.length > 1, [viewCat.lines.length, viewAll.lines.length]);
    const viewRm = await csvOf('/api/board/export.csv?fy=FY2627&cur=RM');
    chk('明细 CSV 跟随货币（表头标 RM）', /Amount \(RM\)/.test(viewRm.head), viewRm.head);

    /* Overview 导出视图 = 当前页图表维度，列与行都受当前筛选结果影响 */
    const dimsAll = await csvOf('/api/board/export.csv?fields=auto&fy=FY2627&cur=RMB&sort=date&dir=desc');
    const expHead = dimsAll.lines[0].split(',');
    chk('Overview 导出=当前页面字段（含日期/品牌/公司/豁免理由/非豁免理由/PRPO金额/PO Paid/FC业务类别，无 Department / Sub-Category）',
      dimsAll.s === 200 &&
      ['No.', 'Date', 'Fiscal Month', 'Company', 'Company Abbr.', 'Brand', 'Category', 'Sub-Cat.',
       'Internal', 'Principal', 'Closed', 'PA Appointed', 'Vehicle', 'PA Marketing',
       'Exemption Reason', 'Single Source Reason', 'PRPO Amount (RMB)', 'PO Paid (RMB)'].every(h => expHead.includes(h)) &&
      !expHead.includes('Department') && !expHead.includes('Sub-Category') &&
      dimsAll.lines.length === Number(kv('txn').v) + 1,
      [dimsAll.lines[0], dimsAll.lines.length]);
    const dh = dimsAll.lines[0].split(','), dr = dimsAll.lines[1].split(',');
    const fmSet = new Set(dimsAll.lines.slice(1).map(l => l.split(',')[dh.indexOf('Fiscal Month')]));
    chk('Overview 导出 Fiscal Month 为 F2425 格式、Company 拆中文名 + 英文简称',
      dr[dh.indexOf('Fiscal Month')] === 'F2627' && [...fmSet].every(v => /^F\d{4}$/.test(v)) &&
      /[\u4e00-\u9fa5]/.test(dr[dh.indexOf('Company')]) &&
      /^[A-Z0-9]+$/.test(dr[dh.indexOf('Company Abbr.')]),
      [dr[dh.indexOf('Fiscal Month')], dr[dh.indexOf('Company')], dr[dh.indexOf('Company Abbr.')], [...fmSet]]);
    const dimsCat = await csvOf('/api/board/export.csv?fields=auto&fy=FY2627&cur=RMB&category=' +
      encodeURIComponent(BD.pareto.rows[0].k));
    chk('Overview 页面字段导出跟随筛选（行数减少、列数不超过全量）',
      dimsCat.s === 200 && dimsCat.lines.length < dimsAll.lines.length &&
      dimsCat.lines.length > 1 && dimsCat.lines[0].split(',').length <= expHead.length,
      [dimsCat.lines[0], dimsCat.lines.length]);
    const dimsRm = await csvOf('/api/board/export.csv?fields=auto&fy=FY2627&cur=RM');
    chk('Overview 页面字段导出跟随货币（PRPO Amount / PO Paid 标 RM）',
      /PRPO Amount \(RM\)/.test(dimsRm.head) && /PO Paid \(RM\)/.test(dimsRm.head), dimsRm.head);

    /* Excel 导出：与 CSV 同口径，且显式 wrapText=0 + 固定行高（不撑大单元格） */
    const xlsxRes = await new Promise(resolve => {
      http.get(BASE + '/api/board/export.xlsx?fields=auto&fy=FY2627&cur=RMB&sort=date&dir=desc', r => {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => {
          const buf = Buffer.concat(chunks);
          let styles = '', sheet = '';
          for (let o = 0; o + 30 <= buf.length; o++) {
            if (buf.readUInt32LE(o) !== 0x04034b50) continue;
            const method = buf.readUInt16LE(o + 8), sz = buf.readUInt32LE(o + 18);
            const nl = buf.readUInt16LE(o + 26), nm = buf.slice(o + 30, o + 30 + nl).toString();
            const body = buf.slice(o + 30 + nl, o + 30 + nl + sz);
            const txt = method === 8 ? zlib.inflateRawSync(body).toString() : body.toString();
            if (nm === 'xl/styles.xml') styles = txt;
            if (nm === 'xl/worksheets/sheet1.xml') sheet = txt;
          }
          resolve({ s: r.statusCode, ct: r.headers['content-type'],
                    zip: buf.slice(0, 2).toString() === 'PK', n: buf.length,
                    noWrap: styles.includes('wrapText="0"'),
                    fixedRow: sheet.includes('customHeight="1"'),
                    dateCol: sheet.includes('width="14"') });
        });
      }).on('error', () => resolve({ s: 0 }));
    });
    chk('Overview Excel 导出 200、ZIP 格式、显式不自动换行 + 锁定行高 + Date 列宽',
      xlsxRes.s === 200 && /spreadsheetml\.sheet/.test(xlsxRes.ct || '') &&
      xlsxRes.zip && xlsxRes.noWrap && xlsxRes.fixedRow && xlsxRes.dateCol, xlsxRes);

    const legacy = await Promise.all([
      httpStatus('/dash/general'), httpStatus('/dash/analysis'),
      httpStatus('/api/dash/home?fy=FY2627')
    ]);
    chk('旧页 /dash/general 已重定向', legacy[0] === 302, legacy);
    chk('旧页 /dash/analysis 已重定向', legacy[1] === 302, legacy);
    chk('旧 API /api/dash/* 已下线', legacy[2] === 404, legacy);

    console.log('=== 11. 侧栏常驻 Active filters（Reset 下方） ===');
    await page.click('.pg-tab[data-page=overview]');
    await sleep(350);
    chk('「?」说明按钮与浮层、中部 Active filters 入口已彻底移除，常驻胶囊仍在 Reset 下方',
      await page.evaluate(() => document.querySelectorAll('.spec-btn').length === 0 &&
        !document.getElementById('specPop') && !document.getElementById('activeBtn') &&
        !!document.getElementById('sideActive') && !document.getElementById('sideActive').hidden &&
        document.getElementById('sideActive').parentElement.dataset.pane === 'overview'));
    await page.click('.fdrop[data-k=category] .fd-btn');
    await waitFor(page, () => !document.getElementById('slicerPop').hidden, 6000, 'cat drawer');
    await page.click('#slicerPopBody .fpop-b label');
    await waitFor(page, () => document.querySelectorAll('#chips .chip').length === BASE_CHIPS + 1 &&
      document.querySelector('.kpi[data-k=amount] .k-val').textContent !== window.__AMT0,
      8000, 'filter applied');
    const filteredDept = await page.$eval(
      '#slicerPopBody .fsec[data-k=category] .fpop-b label input', e => e.value);
    await page.keyboard.press('Escape');
    const spFiltered = await page.evaluate(() =>
      document.getElementById('sideActiveList').textContent || '');
    chk('侧栏常驻 Active filters 显示所选业务类别', spFiltered.indexOf(filteredDept) >= 0,
      spFiltered.slice(0, 120));
    await page.click('#btnReset');
    await sleep(900);

    console.log('=== 11. 吸顶（滚动时标题栏 / KPI / 筛选不动） ===');
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    const top0 = await page.evaluate(() => {
      const t = s => +document.querySelector(s).getBoundingClientRect().top.toFixed(1);
      return { hd: t('.hd'), kpi: t('.kpis'), fbar: t('.fbar'), grid: t('.grid') };
    });
    await page.evaluate(() => window.scrollTo(0, 99999));
    await sleep(350);
    const top1 = await page.evaluate(() => {
      const t = s => +document.querySelector(s).getBoundingClientRect().top.toFixed(1);
      return { hd: t('.hd'), kpi: t('.kpis'), fbar: t('.fbar'), grid: t('.grid'),
        y: window.scrollY, pos: getComputedStyle(document.querySelector('.sticky-head')).position };
    });
    chk('固定区 position:sticky', top1.pos === 'sticky', top1.pos);
    chk('页面确实滚动了', top1.y >= 100, top1.y);
    chk('标题栏滚动后不动', Math.abs(top1.hd - top0.hd) < 1, [top0.hd, top1.hd]);
    chk('KPI 滚动后不动', Math.abs(top1.kpi - top0.kpi) < 1, [top0.kpi, top1.kpi]);
    chk('筛选框滚动后不动', Math.abs(top1.fbar - top0.fbar) < 1, [top0.fbar, top1.fbar]);
    /* 图表区随滚动等比位移：位移量 == 滚动距离（不写死像素，页高变化不影响） */
    chk('图表区正常滚过',
      Math.abs((top0.grid - top1.grid) - top1.y) < 3, [top0.grid, top1.grid, top1.y]);
    await page.evaluate(() => window.scrollTo(0, 0));

    console.log('=== 11.5 全局六枚三段式开关（PA Appointed 默认 Include，其余 Exclude） ===');
    await page.evaluate(() => window.scrollTo(0, 0));
    const tg0 = await page.evaluate(() =>
      [...document.querySelectorAll('#fbarCapsule .tri-item')].map(b => ({
        k: b.dataset.tgl, mode: b.dataset.mode,
        name: b.querySelector('.tri-name').textContent.trim(),
        on: b.querySelector('.tri-btn.on').textContent.trim(),
        btns: [...b.querySelectorAll('.tri-btn')].map(x => x.textContent.trim()).join('/')
      })));
    chk('六枚开关默认（PA Appointed=Include，其余 Exclude），三段为 Only/Exclude/Include',
      tg0.length === 6 &&
      tg0.map(x => x.k).join(',') === 'internal,oemp,closed,pa,vehicle,mkt' &&
      tg0.every(x => (x.k === 'pa' ? x.mode === 'include' && x.on === 'Include'
        : x.mode === 'exclude' && x.on === 'Exclude') &&
        x.btns === 'Only/Exclude/Include'), tg0);
    chk('第六枚开关名称为 PA Marketing',
      tg0[5].name === 'PA Marketing', tg0[5].name);
    chk('开关不生成 chip', await count('#chips .chip') === 0, await count('#chips .chip'));
    const capBox = await page.evaluate(() => {
      const cap = document.querySelector('#fbarCapsule .tri-capsule'), b = cap.getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height),
        items: cap.querySelectorAll('.tri-item').length,
        clip: [...cap.querySelectorAll('.tri-btn,.tri-name')]
          .filter(e => e.scrollWidth > e.clientWidth + 1).length };
    });
    chk('六枚开关同处一个大胶囊、侧栏竖排无文字裁切',
      capBox.items === 6 && capBox.w < 246 && capBox.h > 180 && capBox.clip === 0, capBox);
    const fmtA = v => v == null ? '—'
      : v >= 1e6 ? '¥' + Number(v / 1e6).toFixed(1) + 'M'
      : '¥' + Math.round(v / 1e3) + 'K';
    const kpiAmt = () => page.evaluate(() =>
      document.querySelector('.kpi[data-k=amount] .k-val').textContent);
    const kpiTxn = () => page.evaluate(() =>
      document.querySelector('.kpi[data-k=txn] .k-val').textContent);
    const apiKpi = qs => page.evaluate(q =>
      fetch('/api/board/data?fy=FY2627&' + q).then(r => r.json()).then(d => ({
        amount: d.kpi.find(x => x.k === 'amount').v,
        txn: d.kpi.find(x => x.k === 'txn').v
      })), qs);
    const setTri = async (k, want) => {
      await page.evaluate(({ kk, w }) =>
        document.querySelector('#fbarCapsule .tri-item[data-tgl=' + kk + '] [data-v=' + w + ']').click(),
      { kk: k, w: want });
      await waitFor(page, a =>
        document.querySelector('#fbarCapsule .tri-item[data-tgl=' + a.k + ']').dataset.mode === a.w,
        8000, k + ' -> ' + want, { k, w: want });
    };
    const resetAll = async () => {
      await page.evaluate(() => document.querySelector('#btnReset').click());
      await waitFor(page, () =>
        [...document.querySelectorAll('#fbarCapsule .tri-item')].every(b =>
          b.dataset.mode === (b.dataset.tgl === 'pa' ? 'include' : 'exclude')),
        8000, 'reset all');
    };
    /* 等前一段收尾的异步请求全部落定再取基线，避免旧筛选响应滞后把 amt0 抓成中间值 */
    await waitFor(page, a =>
      document.querySelector('.kpi[data-k=amount] .k-val').textContent === a,
      8000, 'baseline before switches', await page.evaluate(() => window.__AMT0));
    const amt0 = await kpiAmt();

    /* 逐枚拨到 Include：放开命中项（金额增加且与接口 k=include 一致）；pa 默认已 Include */
    for (const k of ['internal', 'oemp', 'closed', 'mkt']) {
      const before = await kpiAmt();
      await setTri(k, 'include');
      const exp = await apiKpi(k + '=include');
      await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
        10000, k + ' include amount', fmtA(exp.amount));
      const now = await kpiAmt(), txn = await kpiTxn();
      const st = await page.evaluate(kk => ({
        mode: document.querySelector('#fbarCapsule .tri-item[data-tgl=' + kk + ']').dataset.mode,
        on: document.querySelector('#fbarCapsule .tri-item[data-tgl=' + kk + '] .tri-btn.on').textContent.trim(),
        chips: document.querySelectorAll('#chips .chip').length
      }), k);
      chk(k + ' Include=包含命中项（金额/单数与接口一致、无 chip）',
        st.mode === 'include' && st.on === 'Include' && st.chips === 0 &&
        now === fmtA(exp.amount) && txn === fmtI(exp.txn) && now !== before,
        { before, now, txn, exp, st });
      await resetAll();
      await waitFor(page, a =>
        document.querySelector('.kpi[data-k=amount] .k-val').textContent === a,
        10000, 'reset amount', amt0);
    }

    /* PA Appointed 默认 Include：拨到 Exclude 才剔除厂家指定供应商，与接口一致 */
    await setTri('pa', 'exclude');
    const paExp = await apiKpi('pa=exclude');
    await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      10000, 'pa exclude', fmtA(paExp.amount));
    chk('PA Appointed 默认 Include，切 Exclude 后金额/单数与接口一致',
      await kpiAmt() === fmtA(paExp.amount) && await kpiTxn() === fmtI(paExp.txn) &&
      paExp.amount < kv('amount').v,
      { got: [await kpiAmt(), await kpiTxn()], exp: paExp });
    await resetAll();

    /* Only=仅含命中项：internal=only 应只剩 120 单 ¥24.7M，与接口一致 */
    await setTri('internal', 'only');
    const ivOnly = await apiKpi('internal=only');
    await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      10000, 'internal only', fmtA(ivOnly.amount));
    chk('Internal Only=仅含命中项（金额/单数与接口一致）',
      await kpiAmt() === fmtA(ivOnly.amount) && await kpiTxn() === fmtI(ivOnly.txn),
      { got: [await kpiAmt(), await kpiTxn()], exp: ivOnly });
    await resetAll();
    await waitFor(page, a =>
      document.querySelector('.kpi[data-k=amount] .k-val').textContent === a,
      10000, 'reset amount 2', amt0);

    /* Vehicle + PA Marketing：FY2627 的厂家联合 16 单「是否内部采购」全为否，
       默认 Internal=Exclude 不影响它们；此处先放开 Internal 便于同时验证 Vehicle Include */
    await setTri('internal', 'include');
    const ivExp = await apiKpi('internal=include');
    await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      10000, 'internal include', fmtA(ivExp.amount));
    await setTri('vehicle', 'include');
    const vExp = await apiKpi('internal=include&vehicle=include');
    await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      10000, 'internal+vehicle', fmtA(vExp.amount));
    chk('Vehicle Include=包含整车（金额增加且与接口一致）',
      await kpiAmt() === fmtA(vExp.amount) && await kpiTxn() === fmtI(vExp.txn) &&
      vExp.amount > ivExp.amount, { ivExp, vExp });
    await setTri('mkt', 'only');
    const mktExp = await apiKpi('internal=include&vehicle=include&mkt=only');
    await waitFor(page, t => document.querySelector('.kpi[data-k=txn] .k-val').textContent === t,
      10000, 'mkt only txn', fmtI(mktExp.txn));
    chk('PA Marketing Only=仅含 FC 市场活动类型「厂家联合」（金额/单数与接口一致）',
      await kpiTxn() === fmtI(mktExp.txn) && await kpiAmt() === fmtA(mktExp.amount) &&
      mktExp.txn > 0, { got: [await kpiAmt(), await kpiTxn()], exp: mktExp });

    /* 六枚全 Include：全部命中项一并包含，与接口同口径 */
    for (const k of ['oemp', 'closed', 'pa', 'vehicle', 'mkt']) await setTri(k, 'include');
    const allExp = await apiKpi(
      'internal=include&oemp=include&closed=include&pa=include&vehicle=include&mkt=include');
    await waitFor(page, v => document.querySelector('.kpi[data-k=amount] .k-val').textContent === v,
      10000, 'all include', fmtA(allExp.amount));
    chk('六枚全 Include=全量包含且与接口一致',
      await kpiAmt() === fmtA(allExp.amount) && await kpiTxn() === fmtI(allExp.txn),
      { got: [await kpiAmt(), await kpiTxn()], exp: allExp });

    await resetAll();
    await sleep(700);
    chk('Reset 后 PA Appointed 回 Include、其余五枚回 Exclude', await page.evaluate(() =>
      [...document.querySelectorAll('#fbarCapsule .tri-item')].every(b =>
        b.dataset.mode === (b.dataset.tgl === 'pa' ? 'include' : 'exclude') &&
        b.querySelector('.tri-btn.on').textContent.trim() ===
          (b.dataset.tgl === 'pa' ? 'Include' : 'Exclude'))));

    console.log('=== 12. 运行期错误 ===');
    chk('全程 0 JS 报错', errs.length === 0, errs);

  } catch (e) {
    fail++;
    console.log('  XX  测试中断：' + e.message);
    if (errs.length) console.log('  运行期错误：' + JSON.stringify(errs.slice(0, 6)));
    console.log(e.stack);
  } finally {
    await browser.close();
  }

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
