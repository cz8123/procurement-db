/**
 * 财年切换顶部提示检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/fy_banner_check.js
 *
 * 盯住：切换财年时顶部横幅常驻“正在切换…”（带 spinner）、数据落地后转绿“已切换…”
 *       并短暂驻留后淡出；普通筛选不误触发；连续切换竞态收敛到最后一次财年；
 *       全过程中只有一个横幅、无 JS 报错。
 *
 * 慢刷新用 fetch 节流模拟（把 /api/board/data 延迟 900ms），不依赖后端真实耗时。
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
    await sleep(90);
  }
  throw new Error('timeout: ' + label);
}
const banner = () => ({
  n: document.querySelectorAll('#fyBanner').length,
  on: document.getElementById('fyBanner').classList.contains('on'),
  done: document.getElementById('fyBanner').classList.contains('done'),
  text: document.getElementById('fyBanner').textContent.trim()
});
const throttle = (page, ms) => page.evaluate(function (delay) {
  window.__origFetch = window.__origFetch || window.fetch;
  window.fetch = function (url, opt) {
    if (String(url).indexOf('/api/board/data') >= 0)
      return new Promise(res => setTimeout(() => res(window.__origFetch(url, opt)), delay));
    return window.__origFetch(url, opt);
  };
}, ms);
const unthrottle = page => page.evaluate(() => { window.fetch = window.__origFetch; });

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-first-run'],
    userDataDir: 'C:/Users/CONG ZHU/AppData/Local/Temp/fyb_check_prof'
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(BASE + '/dash', { waitUntil: 'networkidle2', timeout: 60000 });
  await page.waitForSelector('.kpi[data-k=amount] .k-val', { timeout: 20000 });
  await sleep(900);

  const fys = await page.$$eval('#fySel option', o => o.map(x => x.value).filter(Boolean));
  const fy0 = await page.$eval('#fySel', e => e.value);
  const fyOther = fys.find(f => f !== fy0);
  chk('存在可切换的另一财年', !!fyOther);
  chk('页面只有一个横幅节点且初始隐藏',
    (await page.evaluate(banner)).n === 1 && !(await page.evaluate(banner)).on,
    await page.evaluate(banner));

  // 0) 热切换（缓存命中）：180ms 内不闪横幅
  await page.evaluate(list => Promise.all(list.map(x =>
    fetch('/api/board/data?cur=RMB&fy=' + x).then(r => r.json()))), [fyOther, fy0]); // 两个财年都预热
  await sleep(200);
  await page.select('#fySel', fyOther);
  await sleep(60); // <180ms：横幅延迟未到，数据已落地
  chk('热切换不闪横幅（延迟未触发）', !(await page.evaluate(banner)).on, await page.evaluate(banner));
  await page.select('#fySel', fy0);
  await sleep(300);

  // 1) 慢刷新：切换期间“正在切换”，落地转绿，驻留后消失
  await throttle(page, 900);
  await page.select('#fySel', fyOther);
  await sleep(220);
  const during = await page.evaluate(banner);
  chk('切换期间横幅出现且为“正在切换”', during.on && !during.done && /正在切换/.test(during.text), during);
  chk("“正在切换”文案含目标财年", during.text.indexOf(fyOther) >= 0, during.text);
  await waitFor(page, () => document.getElementById('fyBanner').classList.contains('done'), 15000, 'banner done');
  const doneState = await page.evaluate(banner);
  chk('数据落地后转绿且文案为“已切换”', doneState.on && doneState.done && /已切换/.test(doneState.text), doneState);
  chk('转绿文案含目标财年', doneState.text.indexOf(fyOther) >= 0, doneState.text);
  chk('转绿后仍只有一个横幅节点', doneState.n === 1, doneState.n);
  await sleep(1900);
  const after = await page.evaluate(banner);
  chk('短暂驻留后淡出隐藏', !after.on && !after.done, after);
  await unthrottle(page);

  // 2) 切片器筛选：慢刷新时也提示“正在刷新数据…”
  await throttle(page, 900);
  await page.evaluate(() => {
    const b = document.querySelector('#fbar .pill-toggle');
    if (b) b.click();
  });
  await sleep(260);
  const filtDuring = await page.evaluate(banner);
  chk('切片器慢刷新时横幅出现且为“正在刷新数据”',
    filtDuring.on && !filtDuring.done && /正在刷新数据/.test(filtDuring.text), filtDuring);
  await waitFor(page, () => document.getElementById('fyBanner').classList.contains('done'), 15000, 'filter done');
  const filtDone = await page.evaluate(banner);
  chk('切片器数据落地转“数据已更新”', filtDone.done && /数据已更新/.test(filtDone.text), filtDone);
  await sleep(1900);
  chk('切片器提示淡出', !(await page.evaluate(banner)).on);
  // 复位该开关
  await page.evaluate(() => {
    const b = document.querySelector('#fbar .pill-toggle');
    if (b) b.click();
  });
  await unthrottle(page);
  await sleep(300);

  // 3) 竞态：连续切两次，只有一个横幅、最终收敛到最后一次财年
  await throttle(page, 700);
  await page.select('#fySel', fy0);
  await sleep(120);
  await page.select('#fySel', fyOther);
  await sleep(240); // >FYB_DELAY(180ms)：第二次的“正在切换”应已显示
  const race = await page.evaluate(banner);
  chk('连续切换期间仍只有一个横幅在“正在切换”',
    race.n === 1 && race.on && !race.done && /正在切换/.test(race.text), race);
  await waitFor(page, () => document.getElementById('fyBanner').classList.contains('done'), 15000, 'race done');
  const raceDone = await page.evaluate(banner);
  chk('竞态收敛：最终转绿且为最后一次财年', raceDone.done && raceDone.text.indexOf(fyOther) >= 0, raceDone);
  await sleep(1900);
  chk('竞态后横幅最终消失', !(await page.evaluate(banner)).on, await page.evaluate(banner));

  // 复位财年
  await unthrottle(page);
  await page.select('#fySel', fy0);
  await waitFor(page, v => document.getElementById('fySel').value === v, 8000, 'reset fy', fy0);
  await sleep(1200);

  chk('无 JS 报错', errors.length === 0, errors);
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
