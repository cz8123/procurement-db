const puppeteer = require('puppeteer-core');
const URL = 'http://127.0.0.1:5000/#maint';
const TOKEN = '';
let PASS=0, FAIL=0;
function chk(name, cond, extra){ if(cond){PASS++;console.log('  OK  '+name);}else{FAIL++;console.log('  XX  '+name+(extra?' | '+extra:''));} }
(async()=>{
  const browser = await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox']});
  const page = await browser.newPage();
  const errs=[];
  page.on('pageerror',e=>errs.push(String(e)));
  await page.goto(URL,{waitUntil:'networkidle2'});
  await page.waitForFunction(()=>document.querySelector('.mt-page'),{timeout:15000}).catch(()=>{});
  chk('维护中心页面渲染', await page.$('.mt-page')!==null);
  chk('三个 Tab 存在', (await page.$$('.mt-tab')).length===3);
  const navActive = await page.evaluate(()=>document.getElementById('navMaint')?.classList.contains('active'));
  chk('导航高亮维护中心', navActive===true);

  // Tab 切换（按文本定位，避免新增 Tab 后索引偏移）
  const tabIdx = name => page.evaluate(n=>[...document.querySelectorAll('.mt-tab')].findIndex(x=>x.textContent.includes(n)), name);
  await page.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), await tabIdx('样本'));
  await new Promise(r=>setTimeout(r,300));
  chk('样本Tab显示训练卡片', (await page.$$('.mt-card')).length>=2);
  chk('样本Tab有调整输入框', await page.$('#mtRef')!==null);
  await page.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), await tabIdx('日志'));
  await new Promise(r=>setTimeout(r,200));
  chk('日志Tab渲染', (await page.$('.mt-body'))!==null);

  // 规则Tab + 新增弹窗
  await page.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), await tabIdx('规则中心'));
  await new Promise(r=>setTimeout(r,200));
  await page.evaluate(()=>[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('新增规则')).click());
  await new Promise(r=>setTimeout(r,200));
  chk('规则弹窗打开', await page.$('#mRuleNL')!==null);
  const ph = await page.evaluate(()=>document.getElementById('mRuleNL').placeholder);
  chk('弹窗为自然语言输入（非JSON）', /供应商/.test(ph) && /归为/.test(ph), ph);
  chk('弹窗无 JSON 输入框', await page.$('#mRuleJson')===null);

  chk('全程无 JS 报错', errs.length===0, errs.slice(0,2).join(' | '));
  await browser.close();
  console.log(`\n结果：${PASS} 通过 / ${FAIL} 失败`);
  process.exit(FAIL?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
