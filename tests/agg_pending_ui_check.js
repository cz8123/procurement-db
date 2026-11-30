// 导入增量后聚合映射红点 + 映射聚合页横幅。
// 用法：NODE_PATH=<puppeteer 目录> node tests/agg_pending_ui_check.js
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
  await p.setRequestInterception(true);
  let total = 3;
  p.on('request', req => {
    if (req.url().indexOf('/api/agg/pending') >= 0) {
      req.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, total_new: total, items: total ? [{
          name: '部门聚合', source_table: 'fct_prpo', source_col: '部门',
          new_count: total, new_rows: 12, samples: ['新部门A', '新部门B']
        }] : [], avl_codes: total ? 2 : 0, avl_rows: total ? 9 : 0,
        avl_items: total ? [{ avl: 'CP999999', rows: 9, samples: ['新供应商A'] }] : [] })
      });
    } else req.continue();
  });
  try {
    await p.goto(BASE + '/?t=' + Date.now(), { waitUntil: 'networkidle0' });
    const dot = await p.evaluate(() => ({
      cls: document.getElementById('navAgg').className,
      disp: getComputedStyle(document.getElementById('aggDot')).display,
      txt: document.getElementById('navAgg').textContent.trim(),
    }));
    chk('有未映射取值时映射聚合显示红点',
      /has-pending/.test(dot.cls) && dot.disp === 'block', dot);
    chk('红点不改变导航文字', dot.txt === '映射聚合', dot.txt);

    await p.evaluate(() => showView('agg'));
    await p.waitForFunction(() => {
      const e = document.getElementById('agPendingBar');
      return e && getComputedStyle(e).display !== 'none';
    }, { timeout: 10000, polling: 200 });
    const bar = await p.evaluate(() => document.getElementById('agPendingBar').textContent);
    chk('映射聚合页横幅列出新增取值', /3 个新增取值/.test(bar) && /部门/.test(bar), bar);
    chk('横幅同时提示未登记 AVL', /AVL 编号未在供应商列表登记/.test(bar), bar);

    total = 0;
    const cleared = await p.evaluate(async () => {
      await refreshAggPending();
      return { cls: document.getElementById('navAgg').className,
               disp: getComputedStyle(document.getElementById('agPendingBar')).display };
    });
    chk('映射补齐后红点与横幅消失',
      !/has-pending/.test(cleared.cls) && cleared.disp === 'none', cleared);
    chk('无运行期 JS 错误', errs.length === 0, errs);
  } finally {
    await b.close();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
