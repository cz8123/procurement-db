const puppeteer = require('puppeteer-core');
const URL = 'http://127.0.0.1:5000/#maint';
let PASS=0, FAIL=0;
function chk(name, cond, extra){ if(cond){PASS++;console.log('  OK  '+name);}else{FAIL++;console.log('  XX  '+name+(extra?' | '+extra:''));} }
(async()=>{
  const browser = await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox']});
  const page = await browser.newPage();
  const errs=[]; page.on('pageerror',e=>errs.push(String(e)));
  await page.goto(URL,{waitUntil:'networkidle2'});
  await page.waitForFunction(()=>document.querySelector('.mt-page'),{timeout:15000}).catch(()=>{});

  // Tab 合并为 3 个（规则中心 / 样本与匹配度 / 运行日志）
  const tabs = await page.evaluate(()=>[...document.querySelectorAll('.mt-tab')].map(x=>x.textContent));
  chk('三个 Tab（规则中心合并说明）', tabs.length===3 && tabs.some(t=>t.includes('规则中心')), tabs.join('/'));

  // 规则中心：类别卡片 + 按类别分组的规则自然语言列表
  const readableIdx = await page.evaluate(()=>[...document.querySelectorAll('.mt-tab')].findIndex(x=>x.textContent.includes('规则中心')));
  await page.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), readableIdx);
  await new Promise(r=>setTimeout(r,300));
  chk('类别卡片渲染', (await page.$$('.mt-cat-card')).length>=3);
  chk('规则列表内容渲染', await page.$('.mt-rule-list')!==null || await page.$('.mt-empty')!==null);

  // 若有规则，验证自然语言句子
  const hasRules = await page.evaluate(()=>!!document.querySelector('.mt-rule-item'));
  if(hasRules){
    const sent = await page.evaluate(()=>document.querySelector('.mt-rule-sent').textContent);
    chk('规则以自然语言句子展示', /当/.test(sent) && /时/.test(sent), sent);
    chk('展示优先级/命中元信息', await page.$('.mt-rule-meta')!==null);
  }else{
    // 无规则时也通过（空态正常）
    chk('无规则时显示空态', await page.$('.mt-empty')!==null);
  }
  chk('全程无 JS 报错', errs.length===0, errs.slice(0,2).join(' | '));
  await browser.close();
  console.log(`\n结果：${PASS} 通过 / ${FAIL} 失败`);
  process.exit(FAIL?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
