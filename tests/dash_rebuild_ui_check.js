// 一键重建看板底表：管理台顶栏 + 看板顶栏两个入口。
// 用法：NODE_PATH=<puppeteer 目录> node tests/dash_rebuild_ui_check.js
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
  try {
    for (const item of [
      { url: '/?t=' + Date.now(), btn: '#btnRebuildDash', name: '管理台顶栏',
        toast: '底表已重建', btnRe: /重建底表/,
        busySel: '#toast', busyRe: /正在重建底表/, busyBtnRe: /重建中/ },
      { url: '/dash?t=' + Date.now(), btn: '#btnRebuild', name: '看板顶栏',
        toast: 'Dashboard tables rebuilt', btnRe: /Rebuild/i,
        busySel: '#fyBanner.on', busyRe: /Rebuilding dashboard data/, busyBtnRe: /Rebuilding/,
        doneSel: '#fyBanner.done', doneRe: /Dashboard tables rebuilt/ },
    ]) {
      const p = await b.newPage();
      await p.setViewport({ width: 1280, height: 900 });
      const errs = [];
      p.on('pageerror', e => errs.push(e.message));
      p.on('dialog', async d => { await d.accept(); });
      await p.goto(BASE + item.url, { waitUntil: 'networkidle0' });
      const before = await p.evaluate(sel => {
        const el = document.querySelector(sel);
        return { exists: !!el, right: el ? el.getBoundingClientRect().right : 0,
                 w: window.innerWidth };
      }, item.btn);
      chk(item.name + '有重建按钮且未溢出视口', before.exists && before.right <= before.w + 1, before);

      await p.click(item.btn);
      /* 重建约 10 秒：期间必须有进行中提示 + 按钮禁用变字 */
      try {
        await p.waitForFunction((sel, re) => {
          const el = document.querySelector(sel);
          return !!el && new RegExp(re).test(el.textContent);
        }, { timeout: 8000, polling: 80 }, item.busySel, item.busyRe.source);
        chk(item.name + '重建期间有进行中提示', true);
      } catch (e) {
        const busy = await p.evaluate(sel => {
          const el = document.querySelector(sel);
          return el ? { cls: el.className, txt: el.textContent } : null;
        }, item.busySel);
        chk(item.name + '重建期间有进行中提示', false, busy);
      }
      const busyBtn = await p.evaluate(sel => {
        const el = document.querySelector(sel);
        return { disabled: el.disabled, text: el.textContent.trim() };
      }, item.btn);
      chk(item.name + '重建期间按钮禁用并显示进行中',
        busyBtn.disabled && item.busyBtnRe.test(busyBtn.text), busyBtn);
      try {
        await p.waitForFunction(t => (document.getElementById('toast') || {}).textContent
          && document.getElementById('toast').textContent.includes(t),
          { timeout: 120000, polling: 300 }, item.toast);
        chk(item.name + '重建成功并提示行数', true);
      } catch (e) {
        const msg = await p.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
        chk(item.name + '重建成功并提示行数', false, msg);
      }
      if (item.doneSel) {
        try {
          await p.waitForFunction((sel, re) => {
            const el = document.querySelector(sel);
            return !!el && new RegExp(re).test(el.textContent) &&
              getComputedStyle(el).opacity !== '0';
          }, { timeout: 15000, polling: 80 }, item.doneSel, item.doneRe.source);
          chk(item.name + '重建完成横幅转绿提示', true);
        } catch (e) {
          const st = await p.evaluate(sel => {
            const el = document.querySelector(sel);
            return el ? { cls: el.className, txt: el.textContent } : null;
          }, item.doneSel);
          chk(item.name + '重建完成横幅转绿提示', false, st);
        }
      }
      const after = await p.evaluate(sel => ({
        text: document.querySelector(sel).textContent.trim(),
        disabled: document.querySelector(sel).disabled,
      }), item.btn);
      chk(item.name + '按钮恢复可点', !after.disabled && item.btnRe.test(after.text), after);
      chk(item.name + '无 JS 报错', errs.length === 0, errs);
      await p.close();
    }
  } finally {
    await b.close();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
