// 导入弹窗「整本 Excel 一次导入」默认模式的 UI 回归。
// 用法：NODE_PATH=<puppeteer 目录> node tests/import_batch_ui_check.js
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
  await p.setViewport({ width: 1440, height: 900 });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  try {
    await p.goto(`${BASE}/?t=${Date.now()}`, { waitUntil: 'networkidle0' });
    await p.evaluate(() => openImport());
    await new Promise(r => setTimeout(r, 500));

    const m = await p.evaluate(() => ({
      checked: [...document.querySelectorAll('input[name=importMode]')]
        .filter(x => x.checked).map(x => x.value),
      order: [...document.querySelectorAll('input[name=importMode]')].map(x => x.value),
      batchShown: getComputedStyle(document.getElementById('batchModeBox')).display !== 'none',
      targetShown: getComputedStyle(document.getElementById('appendModeBox')).display !== 'none',
      btn: document.getElementById('confirmImportBtn').textContent.trim(),
      hint: document.getElementById('importFileHint').textContent.trim(),
    }));
    chk('打开弹窗默认选中「整本 Excel 一次导入」',
      m.checked.length === 1 && m.checked[0] === 'batch' && m.order[0] === 'batch', m);
    chk('默认不显示目标数据表下拉', m.batchShown && !m.targetShown, m);
    chk('确认按钮文案为批量导入', /批量导入/.test(m.btn), m.btn);
    chk('文件提示语为整本导入说明', /KUBE|自动识别/.test(m.hint), m.hint);

    // 切回单表模式仍能看到目标表（保留 CSV / 单表导入能力）
    await p.evaluate(() => {
      const r = document.querySelector('input[name=importMode][value=append]');
      r.checked = true; onImportMode();
    });
    const s = await p.evaluate(() => ({
      targetShown: getComputedStyle(document.getElementById('appendModeBox')).display !== 'none',
      batchShown: getComputedStyle(document.getElementById('batchModeBox')).display !== 'none',
      btn: document.getElementById('confirmImportBtn').textContent.trim(),
    }));
    chk('手动切回追加模式仍可选目标表', s.targetShown && !s.batchShown && /确认导入/.test(s.btn), s);

    chk('无运行期 JS 错误', errs.length === 0, errs);
  } finally {
    await b.close();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
