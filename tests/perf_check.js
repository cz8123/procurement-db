/**
 * 首屏性能与缓存契约检查（服务先起）
 *   NODE_PATH="<puppeteer-core 所在 node_modules>" node tests/perf_check.js
 *
 * 盯住三件事，防止以后改回去：
 *   1) 首屏只打 4 个 /api/board/* 请求（框架协议别再多打一次 size=1 的元数据请求）
 *   2) 同参数重复请求走内存缓存（< 120ms；没缓存时是 300–500ms）
 *   3) 缓存返回的内容与直算一致（summary.n == total，行里不带窗口列的 _ 前缀字段）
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
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  try {
    await page.goto(BASE + '/dash?t=' + Date.now(), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => document.querySelectorAll('#chHeat .hcell').length > 0, { timeout: 15000 });
    /* 图表出现不等于 3 个请求都回来了（/contracts 可能还在路上）：
       等资源条目到齐再统计，否则冷启动第一次跑会只抓到 2 条，误判成 URL 不一致 */
    await page.waitForFunction(
      () => performance.getEntriesByType('resource')
        .filter(x => /\/api\/board\//.test(x.name)).length >= 3,
      { timeout: 15000 }).catch(() => {});
    await sleep(120);
    const r = await page.evaluate(() => {
      const rs = performance.getEntriesByType('resource')
        .filter(x => /\/api\/board\//.test(x.name));
      const norm = u => {
        const a = new URL(u, location.origin);
        const q = [...a.searchParams].map(p => p[0] + '=' + p[1]).sort().join('&');
        return a.pathname.replace('/api/board', '') + (q ? '?' + q : '');
      };
      return {
        n: rs.length,
        urls: rs.map(x => x.name.split('/api/board')[1].split('?')[0]),
        full: rs.map(x => norm(x.name)).sort(),
        firstReady: Math.round(performance.now())
      };
    });
    console.log('    requests=' + JSON.stringify(r.urls) + ' ready@' + r.firstReady + 'ms');
    chk('首屏只打 3 个看板接口（默认热力图由 /data 携带）', r.n === 3, r.urls);
    chk('不再为 Type 选项单打一次 contracts',
      r.urls.filter(u => u.indexOf('/contracts') === 0).length === 1, r.urls);

    console.log('=== 2. 缓存命中 ===');
    const warm = await page.evaluate(async () => {
      const t = async (url) => {
        const t0 = performance.now();
        const res = await fetch(url);
        const j = await res.json();
        return { ms: +(performance.now() - t0).toFixed(1), j: j };
      };
      await t('/api/board/data?cur=RMB');          // 预热（首次可能 300ms+）
      const a = await t('/api/board/data?cur=RMB');
      const b = await t('/api/board/contracts?cur=RMB&page=1&size=50');
      const c = await t('/api/board/contracts?cur=RMB&page=1&size=50');
      return { data: a.ms, contr1: b.ms, contr2: c.ms, j: a.j, k: c.j };
    });
    console.log('    data ' + warm.data + 'ms · contracts ' + warm.contr1 + '→' + warm.contr2 + 'ms');
    chk('重复 /data 走缓存 (< 120ms)', warm.data < 120, warm.data);
    chk('重复 /contracts 走缓存 (< 120ms)', warm.contr2 < 120, warm.contr2);

    console.log('=== 3. 缓存内容与直算一致 ===');
    chk('/data 仍带 6 个 KPI', (warm.j.kpi || []).length >= 6, (warm.j.kpi || []).length);
    chk('/data 月度 12 个财月', (warm.j.monthly.labels || []).length === 12);
    chk('/contracts summary.n == total', warm.k.summary.n === warm.k.total,
      [warm.k.summary.n, warm.k.total]);
    chk('/contracts 行内不泄漏窗口列', warm.k.rows.every(x => Object.keys(x).every(k => k[0] !== '_')));
    chk('/contracts 仍带 types / bounds / supplier_en',
      (warm.k.types || []).length > 0 && !!warm.k.bounds.mn && !!warm.k.rows[0].supplier_en);

    /* 启动预热（board_api.WARMUP_URLS）覆盖首屏 3 条默认参数 + 1 条子类别维度预热。
       前端默认参数一改，预热就白做，所以这里把契约钉住。
       /data 会带上当前财年（开年就变），比较时把 fy 去掉，只比路径与其余参数。 */
    console.log('=== 5. 首屏请求 == 启动预热 URL ===');
    const stripFy = u => u.replace(/[?&]fy=[^&]*/, '').replace(/[?&]$/, '');
    const got = r.full.map(stripFy).sort();
    const TRI = 'closed=exclude&cur=RMB&internal=exclude&mkt=exclude&oemp=exclude&pa=exclude&vehicle=exclude';
    const WARM = [
      '/options',
      '/data?' + TRI,
      '/contracts?cur=RMB&dir=desc&page=1&size=50&sort=start'
    ].sort();
    console.log('    首屏 ' + JSON.stringify(r.full));
    chk('首屏 URL 与 WARMUP_URLS 一致（忽略 fy）', JSON.stringify(got) === JSON.stringify(WARM),
      { got: got, want: WARM });
    chk('/data 带上已解析的财年', r.full.some(u => /^\/data\?.*fy=/.test(u)), r.full);

    console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + pass);
  } catch (e) {
    fail++;
    console.log('  XX  ' + e.message);
  } finally {
    await browser.close();
    process.exit(fail ? 1 : 0);
  }
})();
