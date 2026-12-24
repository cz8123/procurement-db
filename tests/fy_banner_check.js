/**
 * 财年下拉切换检查（服务先起）
 *   2026-12-23：按需求去掉刷新提醒横幅，财年改下拉多选，本用例同步为下拉行为验证。
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/fy_banner_check.js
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
(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-first-run']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(BASE + '/dash', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.kpi[data-k=amount] .k-val', { timeout: 20000 });
  await sleep(400);
  chk('已恢复数据刷新提示横幅', await page.evaluate(() =>
    !!document.getElementById('fyBanner') &&
    /fy-banner/.test(document.getElementById('fyBanner').className)));
  chk('财年为下拉入口而非平铺复选框', await page.evaluate(() =>
    !!document.getElementById('fyDropBtn') && !document.getElementById('fyMulti').offsetParent));
  const before = await page.$eval('#kpis .k-val', e => e.textContent.trim());
  await page.click('#fyDropBtn');
  const fys = await page.$$eval('#fyMulti .fy-opt', a => a.map(x => x.dataset.fy));
  const fy0 = await page.$eval('#fyDropBtn', e => e.textContent.trim());
  const pick = fys.find(f => f !== fy0);
  chk('存在可切换的另一财年', !!pick, fys);
  await page.click('#fyMulti .fy-opt[data-fy="' + pick + '"] input');
  await page.waitForFunction(prev => {
    const el = document.querySelector('#kpis .k-val');
    return el && el.textContent.trim() !== prev;
  }, { timeout: 25000 }, before);
  const after = await page.$eval('#kpis .k-val', e => e.textContent.trim());
  chk('财年多选后金额更新', after !== before, { before, after });
  chk('财年按钮显示多选数量', /fiscal years/.test(await page.$eval('#fyDropBtn', e => e.textContent)),
    await page.$eval('#fyDropBtn', e => e.textContent));
  chk('无 JS 报错', errors.length === 0, errors);
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
