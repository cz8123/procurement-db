const puppeteer = require("C:/Users/CONG ZHU/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BASE = "http://127.0.0.1:5000";
const OUT = "D:/code/采购数据库建设/前端建设";

(async () => {
  const b = await puppeteer.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: "new", args: ["--no-sandbox"], defaultViewport: { width: 1585, height: 1246 }
  });
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", e => errs.push(String(e)));
  await p.goto(BASE + "/dash", { waitUntil: "networkidle2" });
  await sleep(1200);

  const info = await p.evaluate(() => {
    const r = s => { const e = document.querySelector(s); return e ? e.getBoundingClientRect().toJSON() : null; };
    return {
      cat: r("#catCard"), pareto: r("#pgOverview .card.g4"), top: r("#topCard"), heat: r("#heatCard"),
      vaf: document.querySelectorAll("#pgOverview .v-flt").length,
      vhl: document.querySelectorAll("#pgOverview .v-hl").length,
      spec: document.querySelectorAll("#pgOverview .spec-btn").length,
      badges: [...document.querySelectorAll("#pgOverview .v-flt .v-badge")].map(e => e.textContent),
      tabOn: getComputedStyle(document.querySelector(".pg-tab.on")).boxShadow,
      heatCells: document.querySelectorAll("#chHeat .hcell").length
    };
  });
  console.log("LAYOUT", JSON.stringify(info, null, 1));
  await p.screenshot({ path: OUT + "/_v5_overview.png", fullPage: true });

  // 点击一个靠下的切片器，检查弹窗是否贴着它
  const btn = await p.$('.fdrop[data-k="category"] .fd-btn');
  const br = await btn.boundingBox();
  await btn.click();
  await sleep(250);
  const pop = await p.$eval("#slicerPop", e => e.getBoundingClientRect().toJSON());
  console.log("POPUP", JSON.stringify({ btnTop: br.y, popTop: pop.y, popLeft: pop.x, diff: pop.y - br.y }));
  await p.screenshot({ path: OUT + "/_v5_popup.png" });
  await p.$eval("#slicerPopClose", e => e.click());

  // 切到子类别
  await p.select("#heatDim", "sub");
  await sleep(1000);
  const sub = await p.evaluate(() => ({
    cells: document.querySelectorAll("#chHeat .hcell").length,
    cols: document.querySelectorAll("#chHeat .hcell[data-cat]").length,
    white: [...document.querySelectorAll("#chHeat .hcell")].filter(e => e.getAttribute("fill") === "#FFFFFF").length,
    svg: document.querySelector("#chHeat svg").getBoundingClientRect().toJSON()
  }));
  console.log("SUB", JSON.stringify(sub));
  await p.screenshot({ path: OUT + "/_v5_sub.png", fullPage: true });

  console.log("PAGEERRORS", errs.length, errs.slice(0, 5));
  await b.close();
})();
