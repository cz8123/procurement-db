# 采购数据库建设 · 长期记忆

SQLite `procurement.db`（~178MB，不入库），Power BI 经 64 位 SQLite ODBC 接入。细节见 `前端建设/00_实现路径规划.md`（附录 G 看板、H 表头筛选）。

## 0 用户操作约定（11-30）
- **只有用户明确说「提交 / 推送」才 commit / push**；做完改动只报告状态，不擅自提交。
- **不要每次改动都重导离线单文件**；只在用户要求或确实需要交付离线版时导出。

## 1 启动/代码
`"C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe" app.py`；默认 `127.0.0.1:5000`，共享 `HOST=0.0.0.0 DBADMIN_TOKEN=口令`（`?token=` cookie / `X-Token`），`BROWSER=0`。**改前后端必须重启**：taskkill 5000 后 `run_in_background=true`（尾随 `&` 会被回收）。核心：`db_manager.py`·`app.py`(KNOWN_TABLES/TABLE_LABELS)·`transform.py`·`aggmap.py`·`clean.py`·`dash_build.py`·`board_api.py`·`board_export.py`·`supplier_dedup.py`·`templates/{index,board}.html`。

## 2 结构
7 事实表 + 视图(`vw_prpo`/`vw_fa_analysis`；`vw_supplier_dedup` 已于 11-30 删除) + 6 元数据 + `dim_company_map`(63) + `dim_supplier_alias` + `dim_fc_category`(46321 全量PRPO单号：按部门/产品类别1/产品类别2 清洁版14378有值其余留空 + PRPO部门/说明/供应商/提交日期 + 匹配度(推断行可信度%；清洁版原有14378行标「原始」)；产品类别全填：清洁版14378+供应商/说明推断31943(供应商94%/公司93%/knn56%，纯Python bigram倒排+knn)；`fc_category_build.py` 幂等重建)。`fct_supplier`(6222)/`fct_preapproval`(204)/`fct_framework_agreement`(190)/`fct_bom`/`fct_prpo`(44987)/`fct_po`(48007)/`fct_company_location`(62)。主键多为 TEXT「表单编号」。

## 3 导入硬约束
- 源数据单文件 `KUBE采购数据导出.xlsx`（`find_xlsx()` 取最新、缺表回退 CSV）；`update` 幂等需 openpyxl。三层适配 `HEADER_ALIASES`/`VALUE_ALIASES`/`map_method`；`load_table` 按 `PRAGMA table_info` 过滤列。
- **Dataverse**：带 `Table - ` 前缀是 lookup 显示文本（真实数据），不带的是空 ID。
- **派生键必须保留** `supplier_cn`/`procurement_method_key`/`supplier_attribute_key`（原始列孤儿 97%/99%，派生 0%）。
- 前缀 `fct_`/`dim_`（聚合 `dim_agg_`）；中文名单一出处 `app.TABLE_LABELS`。`_existing_tables` = `KNOWN_TABLES` ∩ `sqlite_master`，否则删表后侧栏空壳。
- `ensure_meta_tables` 只在 `map_config` 新建时播种 `FKS`；改元数据用表级 JSON 快照。备份留「最老 1 + 最新 N-1」，禁 `ls -t|tail -n +4|rm`。
- **常量重名会静默失效**（`_NUM_TYPES` 曾覆盖→合计全空）；`create_table` 不建 FOREIGN KEY；`verify` 有 `dangling_fks()`。

## 4 增量导入
`classify_import()` 临时表存主键再 JOIN，分 `new/same/conflict`；**只比文件提供的列**（缺列不清空），金额按数值比、其余 trim。`_apply_conflicts()` 支持 skip/overwrite/fields；**网页与 API 默认 overwrite（11-30 改）**，仍可手动改回；校验/导入接口支持 `?stream=1` SSE 进度，前端用 XHR 上传字节进度（0~20%）+服务端阶段事件，**生成器内不能读上传流**（须路由先 `read()` 或落临时文件）。
- **硬规则（11-23）**：每次导入前先跑 `python diff_import.py`（只读，默认比对目录最新两个 xlsx），把新增/消失主键、内容变化、新列报给用户，**等确认后再导入**。
- `db_manager.py update` 只 `INSERT OR IGNORE`；要「追加+更新已有行」用 `python apply_import.py`（先预演，`--yes` 写入，自动备份）。
- **同一主键多行必须取最后一行**：新导出在正式行前插草稿行（协议 63 组 / BOM 46 组），取首行会把 `参考编号` 写成 `FormRef-_Draft_*`，打断 PRPO→协议关联（孤儿 7077→8317）。
- 导入后必须重跑 `python dash_build.py`（`to_amount()` 兼容文本 `'¥30,000.00'` 与数值）。测试一律从 API 现场取期望值，不写死 KPI/行数/金额。

## 5 数据转换 `#transform`
步骤链→CTE SQL→视图/物化表，18 种步骤（新增同步 `STEP_LABELS`/`_APPLIERS`/`_apply_xxx`/`TF_FIELDS`）。**视图只读**，映射建在事实表。
1. `filter` 比较字段叫 `cmp`，不能与 `op` 同 dict（互相覆盖→筛选失效）。
2. **金额列声明 REAL 实存 `'¥30,000.00'`，裸 `SUM()`=0.0**；`get_columns` 采样 `typeof` 标 `store='text'`，`_needs_wash()` 决定套 `num_expr`（去 `HK$/¥/￥/$/,/空格` 再 CAST）。
3. 预览走 `_ro_con()`；`check_expr` 拦 `; -- /* */ attach/drop/insert/update/delete/load_extension`。
4. **`date(列)` 只认 ISO**；`_date_parse()` 出 5 层 CTE 纯 SQL，**不能注册 Python 函数**（ODBC 报 `no such function`）。`date('45000')` 返非 NULL，判序 `_p1` 年在先/`_p3` 年在后，解析不出 `keep_raw=True`。
5. `_ROW_PRESERVING` 快路径（否则全表 14s）；`count_all` 分组项别 `continue` 掉。弹层 fixed 挂 body（`.tf-prev-wrap` 会裁剪），滚动关弹层留 260ms；列名含 `"` 时禁内联 `onclick`，用 `data-col` + 委托。
6. **改类型报错写预览区 `.tf-err`**（非 toast）。静默失败：非数字 `CAST→0.0`、整数截断、日期认不出。`suggest_name()` 去前缀→查重加序号（`tf.nameTouched` 防覆盖）。

## 6 聚合映射 `#agg`
`dim_agg_*` 结构 **`id|原始值(PK)|聚合值列`（+附加字段）**，不建「源行数」列（`_value_rows()` 现算），关系建在「原始值」。`/api/agg/scan?saved=1` 以库里映射为准，源新增取值 1:1 追加标 `new`，否则 `auto_map` 建议；`agSave()` 是唯一写库入口（有 task→PUT，无→POST）。**导入后红点**：`refreshAggPending()` 走 `/api/agg/pending` 驱动 `#navAgg .agg-dot`，映射聚合页 `#agPendingBar` 列新增词；启动/单表导入/批量导入后调用。`rewrite_mapping` 按原始值 diff（DELETE+重插会丢手工附加字段）。
**导入「表头即字段」**：首列永远是原始值，只有表头写「聚合值」的列才改；`/api/agg/import` 收 `base` 当基线，文件里没有的取值保持现状。删表后前端缓存旧 task → `agSave` 捕 404 后快照、重 scan、套回。

## 7 管理台坑与表头筛选
- `#model` 悬浮高亮两端、其余淡到 .10（线宽/透明度只由 CSS 定）；`mvSizeStage`/`mvDrawEdges` 必须 `requestAnimationFrame` 延迟量算，`_mvRenderToken` 防旧请求。
- `/api/backfill-map`：`dim→fact` 需 `confirm:true`，`fact→fact` 400；默认 skip，≥0.80 预填且 `qual.touched` 防覆盖。
- `showResult()` 必须显式 `display="block"`；`api_rows.num_cols` 排除主键；新增行不填 ID（schema 每列带 `auto`）；`/api/tables` 追加视图为 `kind=view/readonly=true`，别进 `KNOWN_TABLES`。
- **表头下拉筛选（11-20）**：列头漏斗 → `#filterMenu.pm-wide` 300px：取值勾选（带次数）+ 搜索 + 固定「（空值）」`#pmNull` + 全选/清空 + 折叠高级操作符。后端 `GET /api/tables/<t>/values?col=&q=&limit=200`；`_build_where` 的 `in`/`notin`（`inclEmpty`）**原列比较、不走 `num_expr`**。`PM` 面板态与 `state.filters` 分离，重开用 `vals` 回显。

## 8 测试
后端 592 / 前端 240；看板 `board_check` 294 · `snapshot_check` 64 · `detail_table_check` 30 · `page_tabs_check` 20 · `visual_tools_check` 31 · `ui_focus_check` 38 · `perf_check` 11 · `grid_sum_check` 14 · `admin_export_check` 16。puppeteer 在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`（`NODE_PATH`）。**别写死表数/关系 id**、别取「第一个按钮」、断言主键跳过 `vw_`、自增用 `sqlite_sequence`。CSS 大改后加跑 `grid_sum_check`/`tf_click_check`/`tf_qb_check`/`colfilter_check`。无头坑：`page.goto(url#hash2)` 不重载→加 `?t=TS`；**别用固定 sleep**，轮询文本；SVG `<g>` 没 `.click()`，用 `dispatchEvent`。

## 9 数据缺口（勿编造补）
供应商仅 6127 家（`fct_po.supplier_cn` 孤儿 3.16%）；**PRPO 框架合同号 51.36% 孤儿**（只导 2026-04~10，用户已定不补历史）；部门名 0.6% 变种；`框架合同到期日` 97 行是 Excel 序列号；`fct_company_location` 缺 Color 的是「深圳悦之宝」；公司键 `fct_prpo` 零孤儿、`fct_po` 2 行 NULL。

## 10 管理台设计系统
**既有 class/id 与几何必须保留**：`.tf-prev-wrap` overflow / `.tf-pop` fixed / `.tf-left` 250 / `.tf-qb` 5px；旧变量名保留（`--primary/--card/--fact/--dim`）。顶栏 58 + 可折叠左栏 252（`#sbToggle`/Ctrl+B/localStorage `dbadmin-sb`）。亮色令牌：品牌 `#1e4d78/#153a5c/#eef3f8`、画布 `#e8eaee`、文字 `#18222d/#4e5a69/#7d8797`、状态 `ok:#0f7a5a/warn:#a9721c/danger:#b4232b`。双主题 `[data-theme="dark"]`（`#171c23`）+ `<head>` 内联脚本防闪白；暗色斑马纹 `--row-alt:#222932`；**数据表头禁 `text-transform:uppercase`**。

## 11 性能（勿回退）
聚合列 `WITH _m AS MATERIALIZED`（0.72s→0.19s）；LIKE 加 `_like_esc()`+`ESCAPE '\'`；导出流式 `fetchmany(8000)`+按下标 `writerows`；`_CON_PRAGMAS` 在 `get_con`/`_ro_con` 都设。

## 12 待决（用户暂缓）
**双轨数字化**：事实表留 `¥30,000.00` 原文 + 视图 `change_type` 转 REAL，绝不原地覆盖（`CAST('abc' AS REAL)`=0.0、精度漂移、丢币种）。

## 13 公司维度 / 删表
**独立维度表**：`/api/import/new-table-preview|new-table`；全列 TEXT + 单列 PK、不写 FK，必须落 `imported_table` 才能恢复。`dim_company_map`(63×10) 主键已改 `INTEGER PRIMARY KEY AUTOINCREMENT`（`reid_table.py`），**再导入别带 id 列**。关系 `fct_prpo.公司→dim_company_map.Company`（id=37）100% 命中；`fct_po.公司` 暂未建；地图侧 `CompanyAbbreviation→fct_company_location.Company_cn`（id=48）62→63 扇出 1。**「北京启悦」id=34 + id=38 是历史遗留，用户确认保留两条，勿合并**；map 63 vs 坐标 62 是预期。
**删表**：`GET /api/tables/<t>/drop-info` + `DELETE`（`confirm` 必须等于表名）。拒绝 `_META_TABLES`/`sqlite_*`/视图/被 `transform_query`·`agg_task` 引用/真外键；级联清 map_config/map_layout/quality_rules/agg_task/imported_table，`_db_backup(tag, keep=5)`。

## 14 维护中心（规则+训练自动维护，11-30 新建）
`maint_engine.py`（特征抽取/规则执行/样本kNN/自动维护/日志）+ app.py `/api/maint/*` + 管理台「维护中心」页（三Tab）。三表：`maint_rule`/`maint_sample`/`maint_log` 均入库。**训练特征只用两字段**（用户指定）：`supplier_keywords()`去地名/法律形式/英文段提品牌词 + `core_content()`去金额/日期/审批话术/门店代号/人名提标的词，不用全文bigram。优先级：确定性规则(contains/eq/in/regex 等，priority升序)→样本kNN→保持原值；不覆盖「原始」「人工」行。自然语言规则由对话端助手编译成结构化 JSON 落库，运行时只执行结构不依赖对话。导入 PRPO 后自动触发增量维护（失败不阻断，结果带 auto_maintain）。人工调整即时生效+写样本。文档 `维护中心.md`。规则编译示例：供应商 contains 华晨宝马→产品类别1=厂家采购。

## 14 框架协议 `vw_fa_analysis`
11-23 导入后 197 行。**`预估金额` 绝不能直接 SUM**（前置审批被多份协议共用会行级虚高），汇总一律 `预估金额_可加`（`ROW_NUMBER() OVER (PARTITION BY 前置审批单号)=1`）。金额用 `transform.num_expr()`，防空串 CAST→0。快照：CV ¥639,349,191、PA ¥239,431,029、执行率 37.45%、超 100% 20 份、已过期 70 份。

## 15 单页看板 `/dash`
**文件**：`templates/board.html` · `static/board/{board.css,board.js,snapshot.js}` · `board_api.py` · `board_export.py` · `supplier_name.py`。**动手前先读 `BOARD.md`**（视觉令牌、抽屉、接口缓存与预热、离线导出、零位移、列宽浮窗等细节全在里面）。看板只读 `dash_po` 底表，导入后须重跑 `dash_build.py`；管理台/看板顶栏已有「重建底表」按钮（`POST /api/dash/rebuild`）。仓库不含 `procurement.db`/源 xlsx（.gitignore），换电脑需另带数据库。
**口径（勿改）**：
- `dash_po` ← `fct_prpo`（**不用 fct_po**）；FY2627 = ¥221.6M / 5,892 单 / 1,041 供应商（归并后）/ 52 门店 / PO 实付 ¥84.6M；RMB 原值，`RM = RMB/1.5`；周期展示**天**。
- `Expense Type` 取 `fct_prpo."支出类型"` 再查 `dim_agg_支出类型`；`PO Paid` = 关联 PO 的 `总支付总额` 之和（Cancelled 不计）。
- 执行率分子只算 `"豁免单一来源的理由"='Ongoing Frame Contract'`（原始值不映射）；协议汇总 `SUM(PA)/SUM(预估金额_可加)`，**绝不能 SUM 预估金额**（虚高 5,832 万）。
- 点图＝全页交叉筛选；点 Top10/热力格＝右侧抽屉（按公司聚合 7 列，无 PR 单号）；底部协议统计**独立数据源**，不吃全局筛选。
**结构/坑**：
- 固定区**钻取零位移**：`#chips` 在 `.fbar-r`（`:empty` 不占位、限宽滚动），`.card-tools{min-height:22px}`、`.card-h{min-height:32px}`，返回图标放等宽 `.v-slot`。每张图的返回只清**自己造成的**维度；饼图满环那支 `<circle>` 也带 `class="dseg" data-exp`。
- 表头 `--hdr-bg:#8CAACD`/字 `#122745`；Remain Days 17px 圆徽标 ✓/!/✕/–；Usage 条 `sqrt` 归一。
- 多页面：`BoardPages.register/go/current`；`#kpis`/`.fbar` 全局 DOM，`showChrome()` 一起切，CSS `.kpis[hidden]{display:none!important}` 必加；Detail/Framework 用 `height:calc(100vh-68px)`+flex 铺满，`.card-h/.fc-summary/.pager{flex:0 0 auto}`。
- Detail 区域/公司按金额降序；`fsec` 与 `#dtPop` 都有 `All`；Overview 双饼图 `renderDonut(field,chartId,legendId)`。
- **采购方式下钻**：`GET /api/board/method-drill?method=SS-Exempt|SS-Non%20Exempt`，0.16s，**别塞进 /data**（+2 次全表 JOIN → 2.5s）；理由筛选走 `p."No." IN (SELECT 表单编号 …)`，key `exempt_reason`/`single_reason`。
- **供应商归并（11-30 改 AVL 口径）**：`supplier_dedup.py --report|--apply` → `dim_supplier_alias` + `fct_supplier.供应商归集名` 派生列（旧视图 `vw_supplier_dedup` 已删，`--apply` 会自动 DROP）（键=NFKC+去空白+去标点+中文全称，规范名=格式分×10+√次数，manual 不覆盖；名称来源含 fct_po/fct_prpo/fct_supplier，规则见 `供应商名称归并.md`）。**PRPO 每张表单以「供应商 AVL 编号」反查 `fct_supplier.Vendor Code` 取归集名**，62 行 AVL 空/未命中才回退名称归并；**PRPO 缺名且无 AVL 时用关联 PO 供应商名经别名反查列表**（补 3 行，59 行源数据无名保持空）；`dash_build.resolve_supplier()` 实现，`dash_po.Supplier_cn/en` 写该名、PRPO 原文留 `Supplier_raw`。**列表单写法供应商沿用 Vendor Name 原文**（如浦诺菲 Punofi，不被 PRPO 的 Profilm 规范名改掉），仅列表内多写法组才收敛；改后供应商 3,215（FY2627 1,058）。**改 `_distinct_names()` 必须保留 fct_po/fct_prpo 原文来源**，否则协议表英文补空格失效。
- **视觉对象头部**：`v-back/v-down/v-exp/v-flt(#vtPop)/v-hl`，**只有能力的图才显示按钮**（`updateVisualTools`）；`S.methodDrill`（Method→Reason）、`S.subLevel`（Category→Sub）、`S.catSub`（明细 expand⇄collapse，分支按 `#chCat`/`#chPareto` 区分）；突出显示 `S.hl`+`hlDim()` 加 `.dv`。
- **Detail 三级树**：`/api/board/detail` **不分页**、一次返回筛选全集 + `regionTotals`/`companyTotals`；默认全折叠 `.dt-group`→`.dt-company`→`.dt-child`，折叠态 `S.detail.expR/expC` 不重新请求；公司键 `region+'\u0001'+company`；模板无 `#dtPager`。
- **明细列/列宽/浮窗（11-24）**：9 列，Method 后插 `reason`（豁免理由/单一来源理由互斥，同时非空 0 条，`DETAIL_BASE` LEFT JOIN fct_prpo+2 张 dim_agg，COALESCE 聚合名→原文），note 第 7 位；`DETAIL_EXPR["note"]`=`dash_po."Note"`，**只加 EXPR 不加 `DETAIL_LONG`，LIKE 搜索被静默忽略**。`td.dt-note` 单行 ellipsis；区域行 colspan 6、公司行 5。列宽 % 6.25/8.43/8.84/18.7/10.94/11.08/16.59/10.81/8.36（表头 padding 8/2 + gap2 + arrow8 + funnel20，9 列刚好 1471px，长表头各留 3-6px 余量）。文本列统一 `data-tip`（不用 title，避免双浮窗），`#dtTip` 是 body 级 fixed 浮窗（`.dt-note` 恒显示、其余按 `scrollWidth>clientWidth`），80ms 延迟，滚动/移出/重渲染收起。长文本列浮层只有搜索框，`fetchDtValues` 要挡 long 与空 key。`board_api` note 上限 4000，`board_export` NOTE_LIMIT=3000（离线全量说明，单文件 9.1→12.2MB）。分组行 `<td>` 也带 data-tip，`.dt-toggle` 上不弹。
- **口径补充（11-24）**：X 轴用 3 字母月份（tooltip 仍全称）；刷新保持层级：`sessionStorage['board-view-v1']` 存 sel/fy/cur/methodDrill/subLevel/catSub/expR/expC，`init` 发请求前还原、`pagehide` 兜底（下钻/展开不走 `loadAll`，必须单独存）；页签写 URL hash、数据加载后再恢复（早切→隐藏容器量到 0 宽）；`sub` 一律走 `dim_agg_采购子类别`（`FILTER_EXPR["sub"]` 用子查询，裸列名选不中）；月度图例英文用 `REGION_EN`（`Region_en` 里二手车/多品牌都是 Others）；KPI 与列名统一 Orders；`--title:#2E5177`、`--card-a:.80`（实测只比纯白暗 2%）；`#catCard{align-self:stretch}`+`fitCatTable()` 与热力卡等高；`.hd-sub` 必须 nowrap（否则 1280 顶栏 68→74）。

## 15 整本 Excel 批量导入（11-30）
管理台导入弹窗第三种模式「整本 Excel 一次导入」：选一次 xlsx 自动识别 6 张事实表工作表，逐表校验 + 勾选后一次写入。后端 `app.py` 的 `/api/import-batch-preview`（只读）与 `/api/import-batch`（写入），`_batch_analyze()` 一次打开工作簿逐 sheet 复用 `_analyze_rows`，28MB 文件约 28s。写入走 `INSERT OR IGNORE` + 每表独立事务，默认 skip 不改事实表；写库前 `_db_backup('batch_import')` 一次。测试 `tests/test_import_batch.py` 22/0（临时库副本）。**导入后仍需重跑 `python dash_build.py` 刷新看板底表。**
