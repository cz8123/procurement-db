// 视觉风格切换器 D/E/F/G：验证四套切换、布局轨、图表与功能零回退。
// 用法：NODE_PATH=<puppeteer 目录> node tests/skin_switch_check.js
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
    await p.evaluate(() => localStorage.setItem('board-skin', 'd'));
    await p.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'networkidle0' });
    await p.waitForFunction(() => document.querySelectorAll('#chHeat .hcell').length > 0, { timeout: 20000 });

    const swBtns = await p.$$eval('#skinSw button[data-skin]', els => els.map(e => e.dataset.skin));
    chk('顶栏有四枚 D/E/F/G 切换按钮', swBtns.join('') === 'defg', swBtns);

    const looks = [];
    for (const s of ['d', 'e', 'f', 'g']) {
      if (s !== 'd') {
        await Promise.all([
          p.waitForNavigation({ waitUntil: 'networkidle0' }),
          p.click('#skinSw button[data-skin="' + s + '"]')
        ]);
      }
      await p.waitForFunction(() => document.querySelectorAll('#chHeat .hcell').length > 0, { timeout: 20000 });
      const info = await p.evaluate(() => {
        const fbar = document.getElementById('fbar');
        const hd = document.querySelector('.hd');
        const card = document.querySelector('.card');
        return {
          skin: document.documentElement.dataset.skin,
          active: (document.querySelector('#skinSw button.on') || {}).dataset?.skin,
          saved: localStorage.getItem('board-skin'),
          navW: Math.round(document.getElementById('pgTabs').getBoundingClientRect().width),
          rail: fbar.parentElement.closest('#pgTabs') ? 'pgTabs' : (fbar.parentElement.closest('.sticky-head') ? 'sticky-head' : 'other'),
          kpis: document.querySelectorAll('.kpi').length,
          cards: document.querySelectorAll('.card').length,
          tri: document.querySelectorAll('#fbarCapsule .tri-item').length,
          ch: document.querySelectorAll('#chHeat .hcell').length,
          hdBg: getComputedStyle(hd).backgroundImage + '|' + getComputedStyle(hd).backgroundColor,
          cardLook: getComputedStyle(card).boxShadow + '|' + getComputedStyle(card).borderColor,
          hdH: Math.round(hd.getBoundingClientRect().height),
        };
      });
      chk(s.toUpperCase() + ' 风格生效且持久化', info.skin === s && info.active === s && info.saved === s, info);
      chk(s.toUpperCase() + ' 侧栏宽度与筛选轨正确',
        info.navW === (s === 'd' ? 246 : 76) && info.rail === (s === 'd' ? 'pgTabs' : 'sticky-head'), info);
      chk(s.toUpperCase() + ' 图表/卡片/开关数量不变',
        info.kpis === 7 && info.cards === 12 && info.tri === 6 && info.ch > 0, info);
      chk(s.toUpperCase() + ' 顶栏维持 68px 不溢出', Math.abs(info.hdH - 68) <= 2, info);
      looks.push(info.hdBg + ' ## ' + info.cardLook);

      // 每套都下钻 Company 页，确认 14 列与冻结金额列仍在
      await p.click('.pg-tab[data-page="detail"]');
      await p.waitForFunction(() => document.querySelectorAll('#dtTbl tbody tr').length > 0, { timeout: 20000 });
      const dt = await p.evaluate(() => {
        const ths = [...document.querySelectorAll('#dtTbl thead th')];
        const num = [...document.querySelectorAll('#dtTbl tbody tr td.num')];
        return {
          cols: ths.length,
          last: ths[ths.length - 1]?.textContent.trim(),
          sticky: num.length > 0 && getComputedStyle(num[0]).position === 'sticky',
          paidW: getComputedStyle(document.querySelector('#dtTbl')).getPropertyValue('--paid-w').trim(),
        };
      });
      chk(s.toUpperCase() + ' Company 14 列与金额右冻结保留',
        dt.cols === 14 && dt.sticky && !!dt.paidW, dt);
      const tblLook = await p.evaluate(() => ({
        pulseHidden: document.getElementById('dtPulse').hidden,
        pulseMonths: document.querySelectorAll('.dt-pulse-c').length,
        bar: getComputedStyle(document.querySelector('.dt-bar')).backgroundColor,
        paidBar: getComputedStyle(document.querySelector('.dt-bar.paid')).backgroundColor,
        tfootBg: getComputedStyle(document.querySelector('#dtTbl tfoot td')).backgroundColor,
      }));
      chk(s.toUpperCase() + ' 表格形态与脉冲带符合模板',
        (s === 'd' ? (!tblLook.pulseHidden && tblLook.pulseMonths > 0) : tblLook.pulseHidden), tblLook);
      looks.push('TBL ' + tblLook.bar + '|' + tblLook.paidBar + '|' + tblLook.tfootBg);
      if (s === 'd') {
        await p.click('.dt-pulse-c:nth-child(2)');
        await p.waitForFunction(() => !!document.getElementById('dtFrom').value, { timeout: 20000 });
        const mo = await p.evaluate(() => ({
          from: document.getElementById('dtFrom').value,
          to: document.getElementById('dtTo').value,
        }));
        chk('D 脉冲带点击月份驱动本页日期筛选', /^\d{4}-\d{2}-01$/.test(mo.from) && /^\d{4}-\d{2}-\d{2}$/.test(mo.to), mo);
        await p.waitForFunction(() => !!document.querySelector('.dt-pulse-c.on'), { timeout: 20000 });
        await p.click('.dt-pulse-c.on');
        await p.waitForFunction(() => !document.getElementById('dtFrom').value, { timeout: 20000 });
        chk('D 脉冲带再点同月取消筛选', true);
      }
      await p.click('.pg-tab[data-page="overview"]');
      await p.waitForFunction(() => document.querySelectorAll('#chHeat .hcell').length > 0, { timeout: 20000 });
    }
    chk('四套视觉令牌互不相同', new Set(looks.filter(x => !x.startsWith('TBL '))).size === 4, looks);
    chk('四套表格形态互不相同', new Set(looks.filter(x => x.startsWith('TBL '))).size === 4, looks);
    chk('全程 0 JS 报错', errs.length === 0, errs);
  } finally {
    // 回归后恢复默认 D，不影响后续测试
    try {
      const p2 = await b.newPage();
      await p2.goto(BASE + '/dash', { waitUntil: 'domcontentloaded' });
      await p2.evaluate(() => localStorage.setItem('board-skin', 'd'));
      await p2.close();
    } catch (e) { /* 忽略清理异常 */ }
    await b.close();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
