const puppeteer=require('puppeteer-core');
const URL='http://127.0.0.1:5000/#maint';
let PASS=0,FAIL=0;
function chk(n,c,e){if(c){PASS++;console.log('  OK  '+n);}else{FAIL++;console.log('  XX  '+n+(e?' | '+e:''));}}
(async()=>{
  const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox']});
  const p=await b.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto(URL,{waitUntil:'networkidle2'});
  await p.waitForFunction(()=>document.querySelector('.mt-page'),{timeout:15000}).catch(()=>{});
  const idx=n=>p.evaluate(x=>[...document.querySelectorAll('.mt-tab')].findIndex(t=>t.textContent.includes(x)),n);

  // 规则中心：点击展开详情
  await p.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), await idx('规则中心'));
  await new Promise(r=>setTimeout(r,300));
  const rules=await p.$$('.mt-rule-item');
  chk('规则说明有规则条目', rules.length>=2, '条数='+rules.length);
  if(rules.length){
    await p.evaluate(()=>document.querySelector('.mt-rule-item').click());
    await new Promise(r=>setTimeout(r,500));
    const detail=await p.evaluate(()=>{const d=document.querySelector('.mt-rule-detail');return d&&d.style.display==='block'?d.textContent:'';});
    chk('点击规则展开匹配写法', /匹配到/.test(detail) && /写法/.test(detail), detail.slice(0,80));
  }

  // 编辑弹窗：自然语言输入 + 编译预览
  await p.evaluate(i=>document.querySelectorAll('.mt-tab')[i].click(), await idx('规则中心'));
  await new Promise(r=>setTimeout(r,200));
  await p.evaluate(()=>[...document.querySelectorAll('.btn')].find(x=>x.textContent.includes('新增规则')).click());
  await new Promise(r=>setTimeout(r,200));
  chk('弹窗无 JSON 输入框', await p.$('#mRuleJson')===null);
  chk('弹窗有自然语言输入框', await p.$('#mRuleNL')!==null);
  chk('有编译提示', await p.$('#mCompileHint')!==null);
  // 输入自然语言，等预览
  await p.evaluate(()=>{const t=document.getElementById('mRuleNL');t.value='供应商为华晨宝马的，业务类别3都归为厂家采购';t.dispatchEvent(new Event('input'));});
  await p.waitForFunction(()=>{const p=document.getElementById('mRulePreview');return p&&p.style.display==='block'&&/规则理解为/.test(p.textContent);},{timeout:8000}).catch(()=>{});
  const pv=await p.evaluate(()=>document.getElementById('mRulePreview').textContent);
  chk('自然语言实时编译预览', /当.*供应商名称.*包含.*华晨宝马.*业务类别3/.test(pv), pv.slice(0,100));

  chk('全程无 JS 报错', errs.length===0, errs.slice(0,2).join(' | '));
  await b.close();
  console.log(`\n结果：${PASS} 通过 / ${FAIL} 失败`);
  process.exit(FAIL?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
