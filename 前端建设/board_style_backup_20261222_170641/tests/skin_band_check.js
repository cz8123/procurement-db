// 模板专属真实数据视图 D/E/F/G：验证四套设计稿组件均套用真实数据且交互可用。
// 用法：NODE_PATH=<puppeteer 目录> node tests/skin_band_check.js
const puppeteer = require('puppeteer-core');

const BASE = process.env.BASE || 'http://127.0.0.1:5000';
let pass = 0, fail = 0;
const chk = (name, ok, extra) => {
  if (ok) { pass++; console.log('  [OK] ' + name); }
  else { fail++; console.log('  [XX] ' + name + '  ' + JSON.stringify(extra)); }
};

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox']
  });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.setViewport({ width: 1440, height: 900 });
  try {
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'domcontentloaded' });
    const api = await p.evaluate(async () => {
      const r = await fetch('/api/board/data?fy=FY2627');
      return r.json();
    });
    const amount = api.kpi.find(x => x.k === 'amount').v;
    const fmtM = v => '¥' + (v / 1e6).toFixed(1) + ' M';
    const fmtMoney = v => Math.abs(v) >= 1e6 ? fmtM(v) :
      (Math.abs(v) >= 1e3 ? '¥' + Math.round(v / 1e3) + ' K' : '¥' + Math.round(v));
    const seriesSum = api.monthly.series.map(s => s.vals.reduce((a, x) => a + x, 0));
    const topReg = (api.monthly.series[seriesSum.indexOf(Math.max(...seriesSum))] || {}).l;

    // 切到 D 并检查脉冲 + 异常提示 + 月份下钻
    await p.evaluate(() => localStorage.setItem('board-skin', 'd'));
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await p.waitForFunction(() => document.querySelectorAll('#chHeat .hcell').length > 0, { timeout: 20000 });
    await p.waitForFunction(() => document.querySelectorAll('#skinBand .sb-pulse-c').length === 12, { timeout: 20000 });
    await p.waitForFunction(() => !!document.querySelector('#skinBand .sb-d-alert'), { timeout: 20000 });
    const d = await p.evaluate(() => ({
      band: document.getElementById('skinBand').dataset.skinBand,
      pulses: document.querySelectorAll('.sb-pulse-c').length,
      vals: [...document.querySelectorAll('.sb-pulse-v')].map(e => e.textContent),
      sums: [...document.querySelectorAll('.sb-d-sum b')].map(e => e.textContent),
      alert: document.querySelector('.sb-d-alert').textContent
    }));
    chk('D 脉冲 12 个月为真实金额且首月与 API 一致',
      d.band === 'd' && d.pulses === 12 && d.vals[0] === fmtM(api.monthly.cur[0]), d);
    chk('D 4 项汇总使用真实 KPI', d.sums[0] === fmtM(amount), d.sums);
    chk('D 异常提示条使用真实框架协议超期/超额数',
      /超 100% 执行/.test(d.alert) && /已过期/.test(d.alert), d.alert);
    await p.click('.sb-pulse-c[data-sb-month="0"]');
    await p.waitForFunction(() => document.querySelectorAll('#dtTbl tbody tr').length > 0, { timeout: 20000 });
    const drill = await p.evaluate(() => ({
      page: document.querySelector('.pg-tab.on')?.dataset.page,
      from: document.getElementById('dtFrom').value,
      to: document.getElementById('dtTo').value
    }));
    chk('D 脉冲点击月份下钻 Company 并写入本页日期',
      drill.page === 'detail' && /^\d{4}-\d{2}-01$/.test(drill.from) && !!drill.to, drill);
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'domcontentloaded' });

    // E：区域排名 + 条件格式矩阵
    await p.evaluate(() => localStorage.setItem('board-skin', 'e'));
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await p.waitForFunction(() => document.querySelectorAll('#skinBand .sb-hot').length === 60, { timeout: 20000 });
    const e = await p.evaluate(() => ({
      band: document.getElementById('skinBand').dataset.skinBand,
      rank: [...document.querySelectorAll('.sb-e-rk > span')].map(x => x.textContent),
      rankVal: [...document.querySelectorAll('.sb-e-rk > b')].map(x => x.textContent),
      hot: document.querySelectorAll('.sb-hot').length,
      firstTip: document.querySelector('.sb-hot').dataset.t,
      total: document.querySelector('.sb-e-scroll tr.sb-sum td:last-child').textContent
    }));
    chk('E 区域排名与 API 区域一致、首名金额真实',
      e.band === 'e' && e.rank[0] === topReg && e.rankVal[0] === fmtM(Math.max(...seriesSum)), e);
    chk('E 条件格式矩阵 5×12 含句子式解读与真实总计',
      e.hot === 60 && /较本区有数据月均/.test(e.firstTip) && e.total === fmtM(amount), e);
    const mktApi = await p.evaluate(async () => (await fetch('/api/board/data?fy=FY2627&mkt=only')).json());
    await p.click('#fbarCapsule .tri-item[data-tgl="mkt"] .tri-btn[data-v="only"]');
    await p.waitForFunction(v => document.querySelector('.sb-e-scroll tr.sb-sum td:last-child')?.textContent !== v,
      { timeout: 20000 }, e.total);
    const mktBand = await p.evaluate(() => document.querySelector('.sb-e-scroll tr.sb-sum td:last-child').textContent);
    chk('E 矩阵随六开关实时联动并与 API 一致',
      mktBand === fmtMoney(mktApi.kpi.find(x => x.k === 'amount').v),
      { mktBand, expect: fmtMoney(mktApi.kpi.find(x => x.k === 'amount').v) });
    await p.click('#btnReset');
    await p.waitForFunction(v => document.querySelector('.sb-e-scroll tr.sb-sum td:last-child')?.textContent === v,
      { timeout: 20000 }, e.total);

    // F：彩色 KPI 轨 + 甜甜圈 + 双色横条 + 平滑折线末端直标
    await p.evaluate(() => localStorage.setItem('board-skin', 'f'));
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await p.waitForFunction(() => document.querySelectorAll('#skinBand .sb-f-b').length === 8, { timeout: 20000 });
    const f = await p.evaluate(() => ({
      band: document.getElementById('skinBand').dataset.skinBand,
      rail: [...document.querySelectorAll('.sb-f-kpi b')].map(x => x.textContent),
      arcs: document.querySelectorAll('.sb-f-donut circle[stroke-dasharray]').length,
      donutCenter: document.querySelector('.sb-f-donut text').textContent,
      bars: [...document.querySelectorAll('.sb-f-b > b')].map(x => x.textContent),
      lines: document.querySelectorAll('.sb-f-line path').length,
      endLabels: [...document.querySelectorAll('.sb-f-line text')].filter(x => /Total|Framework|Prev FY/.test(x.textContent))
        .map(x => ({ t: x.textContent, x: +x.getAttribute('x'), y: +x.getAttribute('y') }))
    }));
    const ys = f.endLabels.map(x => x.y);
    chk('F 彩色 KPI 轨首值、甜甜圈中心值与横条首值均真实',
      f.band === 'f' && f.rail[0] === fmtM(amount) && f.donutCenter === fmtM(amount) &&
      f.arcs === api.donut.length && f.bars[0] === fmtM(api.top[0].v), f);
    chk('F 三条平滑折线末端直标不重叠且不出界',
      f.lines === 3 && f.endLabels.length === 3 &&
      f.endLabels.every(x => x.x >= 1030 && x.y <= 206) &&
      ys.every((y, i) => i === 0 || y - ys[i - 1] >= 14), f.endLabels);

    // G：分解树 + 维度切换 + What-if
    await p.evaluate(() => localStorage.setItem('board-skin', 'g'));
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await p.waitForFunction(() => document.querySelectorAll('#skinBand .sb-g-node').length > 5, { timeout: 20000 });
    const g0 = await p.evaluate(() => ({
      band: document.getElementById('skinBand').dataset.skinBand,
      root: document.querySelector('.sb-g-node.root b').textContent,
      first: document.querySelector('.sb-g-node:not(.root) .sb-g-lbl').textContent,
      driver: [...document.querySelectorAll('.sb-g-kv b')].map(x => x.textContent),
      adjusted: document.getElementById('sbWio').textContent
    }));
    chk('G 分解树根节点与选中驱动项来自真实数据',
      g0.band === 'g' && g0.root === fmtM(amount) && g0.first === topReg && g0.driver[0] === 'Region', g0);
    await p.click('[data-sb-dim="cat"]');
    await p.waitForFunction(() => document.querySelector('.sb-g-kv b')?.textContent === 'Business Category', { timeout: 10000 });
    const g1 = await p.evaluate(() => ({
      first: document.querySelector('.sb-g-node:not(.root) .sb-g-lbl').textContent,
      driver: [...document.querySelectorAll('.sb-g-kv b')].map(x => x.textContent)
    }));
    chk('G 切换维度后节点与驱动摘要同步为真实业务类别',
      g1.first === api.pareto.rows[0].k && g1.driver[1] === api.pareto.rows[0].k, g1);
    await p.$eval('#sbWi', el => { el.value = '10'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const adj = await p.evaluate(() => ({
      v: document.getElementById('sbWiv').textContent,
      out: document.getElementById('sbWio').textContent
    }));
    chk('G What-if 按真实总额做敏感性测算', adj.v === '+10 %' && adj.out === fmtM(amount * 1.1), adj);

    chk('四套模板渲染均无 JS 报错', errs.length === 0, errs);
    console.log('\n===== 结果：' + pass + ' 通过 / ' + fail + ' 失败 =====');
    await b.close();
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('EXCEPTION:', e.message);
    await b.close();
    process.exit(1);
  }
})();
