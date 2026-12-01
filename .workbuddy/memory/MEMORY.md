# 采购数据库建设 · 长期记忆

SQLite `procurement.db`（~208MB，.gitignore 不入库），Power BI 经 64 位 SQLite ODBC 接入。详细实现见 `前端建设/00_实现路径规划.md`（G 看板、H 表头筛选）、看板见 `.workbuddy/memory/BOARD.md`。

## 0 用户约定
- 仅用户明确说「提交/推送」才 commit/push；否则只报状态，不擅自提交。
- 不每次改动都重导离线单文件，仅在用户要求或需交付离线版时导出。

## 1 启动/代码
Python `C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe app.py`；默认 127.0.0.1:5000，共享 `HOST=0.0.0.0 DBADMIN_TOKEN=口令`（`?token=` cookie / `X-Token`），`BROWSER=0`。**改前后端必须重启**：taskkill 5000 后 `run_in_background=true`（尾随 `&` 会被回收）。核心：`db_manager.py`·`app.py`(KNOWN_TABLES/TABLE_LABELS)·`transform.py`·`aggmap.py`·`clean.py`·`dash_build.py`·`board_api.py`·`board_export.py`·`supplier_dedup.py`·`maint_engine.py`·`templates/{index,board}.html`。

## 2 结构
7 事实表 + 视图(`vw_prpo`/`vw_fa_analysis`；`vw_supplier_dedup` 已删) + 6 元数据 + `dim_company_map`(63) + `dim_supplier_alias` + `dim_fc_category`(46321)。事实表：`fct_supplier`(6222)/`fct_preapproval`(204)/`fct_framework_agreement`(190)/`fct_bom`/`fct_prpo`(44987)/`fct_po`(48007)/`fct_company_location`(62)。主键多为 TEXT「表单编号」。
`dim_fc_category` 列序：`id,prpo单号,业务类别1,匹配度1,业务类别2,匹配度2,业务类别3,匹配度3,部门类别,部门匹配度,部门,说明,供应商名称,提交日期`。匹配度1=类别1推断置信(原始)；匹配度2=类别2沿用推断(全100%)；匹配度3=类别3规则写入——company_map 精确=100%、contains/regex/in 模糊=90%（均百分比，不用文字标记）。每类别独立匹配度；动态新增类别加 `业务类别N`+`匹配度N` 两列。清洁版 14378 有分类/部门标「原始」，其余由供应商/说明推断补类别+匹配度（供应商94%/公司93%/knn56%，纯 Python bigram 倒排+knn）。`fc_category_build.py` 幂等重建，`--recreate` 修列序；CSV 固化全部结果。

## 3 导入硬约束
- 源 `KUBE采购数据导出.xlsx`（`find_xlsx()` 取最新、缺表回退 CSV）；`update` 幂等需 openpyxl。三层适配 `HEADER_ALIASES`/`VALUE_ALIASES`/`map_method`；`load_table` 按 `PRAGMA table_info` 过滤列。
- **Dataverse**：带 `Table - ` 前缀是 lookup 显示文本（真实数据），不带的是空 ID。
- **派生键必须保留** `supplier_cn`/`procurement_method_key`/`supplier_attribute_key`（原始列孤儿 97%/99%，派生 0%）。
- 前缀 `fct_`/`dim_`（聚合 `dim_agg_`）；中文名单一出处 `app.TABLE_LABELS`。`_existing_tables` = `KNOWN_TABLES` ∩ `sqlite_master`，否则删表后侧栏空壳。
- `ensure_meta_tables` 只在 `map_config` 新建时播种 `FKS`；改元数据用表级 JSON 快照。备份留「最老1 + 最新N-1」，禁 `ls -t|tail -n +4|rm`。
- **常量重名会静默失效**（`_NUM_TYPES` 覆盖→合计空）；`create_table` 不建 FK；`verify` 有 `dangling_fks()`。

## 4 增量导入
`classify_import()` 临时表存主键再 JOIN，分 `new/same/conflict`；**只比文件提供的列**（缺列不清空），金额按数值比、其余 trim。`_apply_conflicts()` 支持 skip/overwrite/fields；**网页与 API 默认 overwrite**。校验/导入支持 `?stream=1` SSE，前端 XHR 上传字节进度（0~20%）+服务端阶段事件，**生成器内不能读上传流**（路由先 `read()` 或落临时文件）。
- **硬规则**：每次导入前先跑 `python diff_import.py`（只读，比对最新两个 xlsx），报新增/消失主键、内容变化、新列，**等确认后再导入**。
- `db_manager.py update` 只 `INSERT OR IGNORE`；「追加+更新已有行」用 `python apply_import.py`（先预演，`--yes` 写入，自动备份）。
- **同一主键多行取最后一行**：新导出在正式行前插草稿行（协议 63 组/BOM 46 组），取首行会把 `参考编号` 写成 `FormRef-_Draft_*`，打断 PRPO→协议关联（孤儿 7077→8317）。
- 导入后必须重跑 `python dash_build.py`（`to_amount()` 兼容文本 `'¥30,000.00'` 与数值）。测试期望值一律从 API 现场取，不写死 KPI/行数/金额。

## 5 数据转换 `#transform`
步骤链→CTE SQL→视图/物化表，18 种步骤（新增同步 `STEP_LABELS`/`_APPLIERS`/`_apply_xxx`/`TF_FIELDS`）。**视图只读**，映射建在事实表。
1. `filter` 比较字段叫 `cmp`，不能与 `op` 同 dict（互相覆盖→筛选失效）。
2. **金额列声明 REAL 实存 `'¥30,000.00'`，裸 `SUM()`=0.0**；`get_columns` 采样 `typeof` 标 `store='text'`，`_needs_wash()` 决定套 `num_expr`（去 `HK$/¥/￥/$/,/空格` 再 CAST）。
3. 预览走 `_ro_con()`；`check_expr` 拦 `; -- /* */ attach/drop/insert/update/delete/load_extension`。
4. **`date(列)` 只认 ISO**；`_date_parse()` 出 5 层 CTE 纯 SQL，**不能注册 Python 函数**（ODBC 报 `no such function`）。判序 `_p1` 年在先/`_p3` 年在后，解析不出 `keep_raw=True`。
5. `_ROW_PRESERVING` 快路径（否则全表 14s）；`count_all` 分组项别 `continue` 掉。弹层 fixed 挂 body（`.tf-prev-wrap` 会裁剪），滚动关弹层留 260ms；列名含 `"` 时禁内联 `onclick`，用 `data-col` + 委托。
6. **改类型报错写预览区 `.tf-err`**（非 toast）。静默失败：非数字 `CAST→0.0`、整数截断、日期认不出。`suggest_name()` 去前缀→查重加序号（`tf.nameTouched` 防覆盖）。

## 6 聚合映射 `#agg`
`dim_agg_*` 结构 **`id|原始值(PK)|聚合值列`(+附加字段)**，不建「源行数」列（`_value_rows()` 现算），关系建在「原始值」。`/api/agg/scan?saved=1` 以库里映射为准，源新增取值 1:1 追加标 `new`，否则 `auto_map` 建议；`agSave()` 唯一写库入口（有 task→PUT，无→POST）。**导入后红点**：`refreshAggPending()` 走 `/api/agg/pending` 驱动 `#navAgg .agg-dot`，映射聚合页 `#agPendingBar` 列新增词；启动/单表/批量导入后都调用。`rewrite_mapping` 按原始值 diff（DELETE+重插会丢手工附加字段）。
**导入「表头即字段」**：首列永远是原始值，只有表头写「聚合值」的列才改；`/api/agg/import` 收 `base` 当基线，文件里没有的取值保持现状。删表后前端缓存旧 task → `agSave` 捕 404 后快照、重 scan、套回。

## 7 管理台坑与表头筛选
- `#model` 悬浮高亮两端、其余淡到 .10（线宽/透明度只由 CSS 定）；`mvSizeStage`/`mvDrawEdges` 必须 `requestAnimationFrame` 延迟量算，`_mvRenderToken` 防旧请求。
- `/api/backfill-map`：`dim→fact` 需 `confirm:true`，`fact→fact` 400；默认 skip，≥0.80 预填且 `qual.touched` 防覆盖。
- `showResult()` 必须显式 `display="block"`；`api_rows.num_cols` 排除主键；新增行不填 ID（schema 每列带 `auto`）；`/api/tables` 追加视图标 `kind=view/readonly=true`，别进 `KNOWN_TABLES`。
- **表头下拉筛选**：列头漏斗 → `#filterMenu.pm-wide` 300px：取值勾选（带次数）+搜索+固定「（空值）」`#pmNull`+全选/清空+折叠高级操作符。后端 `GET /api/tables/<t>/values?col=&q=&limit=200`；`_build_where` 的 `in`/`notin`（`inclEmpty`）**原列比较、不走 `num_expr`**。`PM` 面板态与 `state.filters` 分离，重开用 `vals` 回显。**Excel 式级联**：`/api/tables/<t>/values` 收 `filters`(当前筛选JSON)+`search`，`_build_where` 排除本列自身筛选后作为附加条件（返回值带 " WHERE " 前缀需转 " AND "，distinct 查询也要传 params）；前端 `loadColValues` 带 filters/search。看板 Detail `/detail/values` 用 `_detail_extra(skip=col)` 级联。

## 8 测试
后端 592 / 前端 240；看板 `board_check` 294 · `snapshot_check` 77 · `detail_table_check` 56 · `page_tabs_check` 28 · `visual_tools_check` 31 · `ui_focus_check` 41 · `perf_check` 11 · `grid_sum_check` 14 · `admin_export_check` 16 · `colfilter_check` 34 + 维护中心 `maint_center/readable/rule_ui_check`。puppeteer 在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`（`NODE_PATH`）。**别写死表数/关系 id**、别取「第一个按钮」、断言主键跳过 `vw_`、自增用 `sqlite_sequence`。CSS 大改后加跑 `grid_sum_check`/`tf_click_check`/`tf_qb_check`/`colfilter_check`。无头坑：`page.goto(url#hash2)` 不重载→加 `?t=TS`；**别用固定 sleep**，轮询文本；SVG `<g>` 没 `.click()`，用 `dispatchEvent`。

## 9 数据缺口（勿编造补）
供应商仅 6127 家（`fct_po.supplier_cn` 孤儿 3.16%）；**PRPO 框架合同号 51.36% 孤儿**（只导 2026-04~10，用户已定不补历史）；部门名 0.6% 变种；`框架合同到期日` 97 行是 Excel 序列号；`fct_company_location` 缺 Color 的是「深圳悦之宝」；公司键 `fct_prpo` 零孤儿、`fct_po` 2 行 NULL。

## 10 管理台设计系统
**既有 class/id 与几何必须保留**：`.tf-prev-wrap` overflow / `.tf-pop` fixed / `.tf-left` 250 / `.tf-qb` 5px；旧变量名保留（`--primary/--card/--fact/--dim`）。顶栏 58 + 可折叠左栏 252（`#sbToggle`/Ctrl+B/localStorage `dbadmin-sb`）。亮色令牌：品牌 `#1e4d78/#153a5c/#eef3f8`、画布 `#e8eaee`、文字 `#18222d/#4e5a69/#7d8797`、状态 `ok:#0f7a5a/warn:#a9721c/danger:#b4232b`。双主题 `[data-theme="dark"]`（`#171c23`）+ `<head>` 内联脚本防闪白；暗色斑马纹 `--row-alt:#222932`；**数据表头禁 `text-transform:uppercase`**。

## 11 性能（勿回退）
聚合列 `WITH _m AS MATERIALIZED`（0.72s→0.19s）；LIKE 加 `_like_esc()`+`ESCAPE '\'`；导出流式 `fetchmany(8000)`+按下标 `writerows`；`_CON_PRAGMAS` 在 `get_con`/`_ro_con` 都设。

## 12 待决（用户暂缓）
**双轨数字化**：事实表留 `¥30,000.00` 原文 + 视图 `change_type` 转 REAL，绝不原地覆盖（`CAST('abc' AS REAL)`=0.0、精度漂移、丢币种）。

## 13 公司维度 / 删表
**独立维度表**：`/api/import/new-table-preview|new-table`；全列 TEXT + 单列 PK、不写 FK，必须落 `imported_table` 才能恢复。`dim_company_map`(63×10) 主键已改 `INTEGER PRIMARY KEY AUTOINCREMENT`（`reid_table.py`），**再导入别带 id 列**。关系 `fct_prpo.公司→dim_company_map.Company`（id=37）100% 命中；`fct_po.公司` 暂未建；地图侧 `CompanyAbbreviation→fct_company_location.Company_cn`（id=48）62→63 扇出 1。**「北京启悦」id=34 + id=38 历史遗留，用户确认保留两条，勿合并**；map 63 vs 坐标 62 是预期。
**删表**：`GET /api/tables/<t>/drop-info` + `DELETE`（`confirm` 必须等于表名）。拒绝 `_META_TABLES`/`sqlite_*`/视图/被 `transform_query`·`agg_task` 引用/真外键；级联清 map_config/map_layout/quality_rules/agg_task/imported_table，`_db_backup(tag, keep=5)`。

## 14 维护中心（规则+训练自动维护）
`maint_engine.py`（特征抽取/规则执行/样本kNN/自动维护/日志）+ app.py `/api/maint/*` + 管理台「维护中心」页（3 Tab：规则中心/样本与匹配度/运行日志）。三表 `maint_rule`/`maint_sample`/`maint_log` 入库。文档 `维护中心.md`。
- **训练特征只用两字段**（用户指定）：`supplier_keywords()` 去地名/法律形式/英文段提品牌词 + `core_content()` 去金额/日期/审批话术/门店代号/人名提标的词，不用全文 bigram。优先级：确定性规则(contains/eq/in/regex，priority 升序)→样本 kNN→保持原值；不覆盖「原始」「人工」行。导入 PRPO 后自动触发增量维护（失败不阻断，结果带 `auto_maintain`）；人工调整即时生效+写样本。种子样本 14378。
- **已落两规则**（均写业务类别3，12-01 由类别2改）：华晨宝马 contains→厂家采购(优先级10，110行)；内部公司→内部采购(优先级20，592行)。业务类别2 原有赠送/续保/BMW邮箱不动。**内部公司规则用 `company_map` 算子**（弃用 regex 防中文名错配如青岛海卓）：运行时查 `dim_company_map.Company`（英文名-中文名），供应商名按 `-` 拆段任一段精确等于中文段/英文全称即命中（188写法）；`company_segments()/_match_company_map()`，`_RULE_OPS` 含 company_map，`validate_rule` 对其免 value，`describe_rule` 显"命中公司映射表"，编译器识别"公司映射表/内部公司清单/内部公司"，`apply_rules(row,rules,con,company)` 批量预取映射集。规则结果已固化进 CSV，重建不丢；`auto_maintain` 只写 then 非空字段、只写类别3时不改匹配度也不碰类别1/2；规则写类别3时 company_map→100%、其它→90%。
- **大模型调用时机**：系统运行时**零 LLM 调用**，全本地确定性执行。大模型只在**对话端**帮用户把自然语言编译成结构化 JSON 时用（尤其复杂正则/`in` 清单）；界面新增/编辑走后端 `compile_nl_rule()` 正则解析（字段 供应商/说明/部门，操作 为/包含/不含/以…开头/等于，动作 业务类别1/2；省略字段名时由板块决定）。规则落库即脱离大模型独立运行。简单规则界面自助，复杂规则(regex/in)只能对话编译。
- **板块 = 目标字段**：`BOARDS` 动态识别业务类别1/2/3(+新增)，`load_rules(con)` 不传 board 加载全部，前端保存用板块覆盖 then 的 key。
- **动态类别/维护中心重构**：`categories_of(con)` 从列名推断类别，`add_category(con)` 动态加列并同步CSV+COLS（仅主库生效，防副本污染）；`/api/maint/add-category`。规则中心按业务类别卡片展示(样本数+规则数)+自然语言描述，可增/改/启停/删/看匹配写法。样本 `maint_sample.cats_json` 存全类别值；`save_sample(cats=)` 按类别写匹配度。手动编辑 dim_fc_category 任一类别列→该类别匹配度100%+入训练集(app.py 编辑钩子)。
- **可搜索下拉(combo)**：编辑弹窗/行内编辑的业务类别及部门类别字段用 `attachCombo(input,opts,onChange)`（index.html）——输入即过滤、点▼展开全量(`show(false)`，默认不按当前值过滤)、菜单挂 body(fixed) 防裁剪；▼按钮与选中项均须 `onmousedown preventDefault`（否则 input 失焦触发 onblur 保存关菜单）。`saveEditor` 读 `input[data-col]` 无需改。datalist/原生 select 已弃用。
- **部门类别补全**：「按部门」改名「部门类别」+新增「部门匹配度」，用清洁版 14378 行按 maint_engine kNN(feature_of=供应商关键词+说明核心内容)给 31943 空行匹配，填 31860 行（46238 有值/83空），匹配度清洁版「原始」、推断多 95.0%；优化：docs 按部门预分桶(否则 O(n×m) 3万行超时)，批量 executemany 提交。CSV+fc_category_build.py 同步。

## 15 框架协议 `vw_fa_analysis`
导入后 197 行。**`预估金额` 绝不能直接 SUM**（前置审批被多份协议共用会行级虚高），汇总一律 `预估金额_可加`（`ROW_NUMBER() OVER (PARTITION BY 前置审批单号)=1`）。金额用 `transform.num_expr()`，防空串 CAST→0。快照：CV ¥639,349,191、PA ¥239,431,029、执行率 37.45%、超100% 20份、已过期 70份。

## 16 单页看板 `/dash`
**文件**：`templates/board.html` · `static/board/{board.css,board.js,snapshot.js}` · `board_api.py` · `board_export.py` · `supplier_name.py`。动手前先读 `BOARD.md`。看板只读 `dash_po` 底表，导入后须重跑 `dash_build.py`；顶栏「重建底表」按钮 `POST /api/dash/rebuild`。仓库不含 `procurement.db`/源 xlsx，换电脑需另带库。
**口径（勿改）**：`dash_po` ← `fct_prpo`（**不用 fct_po**）；FY2627 = ¥221.6M / 5,892 单 / 1,041 供应商(归并后) / 52 门店 / PO 实付 ¥84.6M；RMB 原值，`RM=RMB/1.5`；周期展示**天**。`Expense Type` 取 `fct_prpo."支出类型"` 再查 `dim_agg_支出类型`；`PO Paid` = 关联 PO 的 `总支付总额`之和(Cancelled 不计)。执行率分子只算 `"豁免单一来源的理由"='Ongoing Frame Contract'`；协议汇总 `SUM(PA)/SUM(预估金额_可加)`，**绝不能 SUM 预估金额**（虚高 5,832 万）。点图＝全页交叉筛选；点 Top10/热力格＝右侧抽屉(按公司聚合7列，无PR单号)；底部协议统计独立数据源，不吃全局筛选。
**结构/坑**：固定区钻取**零位移**：`#chips` 在 `.fbar-r`(`:empty` 不占位、限宽滚动)，`.card-tools{min-height:22px}`、`.card-h{min-height:32px}`，返回图标放等宽 `.v-slot`；每张图返回只清自己造成的维度；饼图满环 `<circle>` 也带 `class="dseg" data-exp`。表头 `--hdr-bg:#8CAACD`/字 `#122745`；Remain Days 17px 圆徽标 ✓/!/✕/–；Usage 条 `sqrt` 归一。多页面 `BoardPages.register/go/current`；`#kpis`/`.fbar` 全局 DOM，`showChrome()` 一起切，CSS `.kpis[hidden]{display:none!important}` 必加；Detail/Framework `height:calc(100vh-68px)`+flex 铺满，`.card-h/.fc-summary/.pager{flex:0 0 auto}`。Detail 区域/公司按金额降序；`fsec` 与 `#dtPop` 都有 `All`；Overview 双饼图 `renderDonut(field,chartId,legendId)`。**采购方式下钻**：`GET /api/board/method-drill?method=SS-Exempt|SS-Non%20Exempt`，0.16s，**别塞进 /data**；理由筛选走 `p."No." IN (SELECT 表单编号 …)`，key `exempt_reason`/`single_reason`。**供应商归并(AVL口径)**：`supplier_dedup.py --report|--apply` → `dim_supplier_alias`+`fct_supplier.供应商归集名`派生列(旧视图已删，键=NFKC+去空白/标点+中文全称，规范名=格式分×10+√次数，manual 不覆盖；来源含 fct_po/fct_prpo/fct_supplier，见 `供应商名称归并.md`)。PRPO 每张表单以「供应商 AVL 编号」反查 `fct_supplier.Vendor Code` 取归集名，62 行 AVL 空/未命中才回退名称归并；PRPO 缺名且无 AVL 时用关联 PO 供应商名经别名反查(补3行，59行源数据无名保持空)；`dash_build.resolve_supplier()` 实现，`Supplier_cn/en` 写该名、原文留 `Supplier_raw`。**列表单写法沿用 Vendor Name 原文**，仅列表内多写法组才收敛；改后供应商 3,215(FY2627 1,058)；改 `_distinct_names()` 必保留 fct_po/fct_prpo 原文来源。**视觉对象头部** `v-back/v-down/v-exp/v-flt(#vtPop)/v-hl`，只有能力的图才显示按钮(`updateVisualTools`)；`S.methodDrill`/`S.subLevel`/`S.catSub`(分支按 `#chCat`/`#chPareto`)；突出 `S.hl`+`hlDim()` 加 `.dv`。X 轴 3 字母月份(tooltip全称)；刷新保持层级 `sessionStorage['board-view-v1']`(sel/fy/cur/methodDrill/subLevel/catSub/expR/expC，下钻/展开单独存)；页签写 URL hash、数据加载后再恢复；`sub` 走 `dim_agg_采购子类别`(`FILTER_EXPR["sub"]` 子查询)；月度图例英文 `REGION_EN`；KPI/列名统一 Orders；`--title:#2E5177`、`--card-a:.80`；`#catCard{align-self:stretch}`+`fitCatTable()`；`.hd-sub` 必 nowrap。
**Detail 树（四级，12-01）**：`/api/board/detail` 不分页、一次返回筛选全集 + `regionTotals`/`cityTotals`/`companyTotals`；默认全折叠 `.dt-group`→`.dt-city`→`.dt-company`→`.dt-child`，折叠态 `S.detail.expR/expY/expC` 不重新请求；键 `region+'\u0001'+city/company`；模板无 `#dtPager`；`dtSetAll` 只展 region+city(展公司=铺6200行会卡死)。**Detail 14 列**：region/city/company/cat1/cat2/cat3/deptcat/supplier/method/reason/note/date/amount/paid；业务类别1/2/3+部门类别来自 `dim_fc_category`(`DETAIL_BASE` LEFT JOIN `fc."prpo单号"=p."No."`，46321/46321命中)，已去掉 FY/Category/Sub-Category(全局筛选 sub 仍保留)；`board_export` ROW_COLS 末尾加4列供离线。reason 豁免/单一来源理由互斥(同时非空0条，`DETAIL_BASE` LEFT JOIN fct_prpo+2张 dim_agg，COALESCE 聚合名→原文)；note 第7位，`DETAIL_EXPR["note"]`=`dash_po."Note"`，**只加 EXPR 不加 `DETAIL_LONG`，LIKE 会被静默忽略**。文本列统一 `data-tip`(不用 title 避双浮窗)，`#dtTip` body 级 fixed 浮窗(`.dt-note` 恒显示、其余按 `scrollWidth>clientWidth`)，80ms 延迟，滚动/移出/重渲染收起；`fetchDtValues` 挡 long 与空 key。`board_api` note 上限4000，`board_export` NOTE_LIMIT=3000。

## 17 整本 Excel 批量导入
弹窗第三种模式「整本 Excel 一次导入」：选一次 xlsx 自动识别 6 张事实表工作表，逐表校验+勾选后一次写入。后端 `/api/import-batch-preview`(只读)与 `/api/import-batch`(写入)，`_batch_analyze()` 一次打开工作簿逐 sheet 复用 `_analyze_rows`，28MB 约 28s。写入 `INSERT OR IGNORE` + 每表独立事务，默认 skip 不改事实表；写库前 `_db_backup('batch_import')` 一次。测试 `tests/test_import_batch.py` 22/0(临时库副本)。导入后仍需重跑 `python dash_build.py`。

## 18 分类能力 Skill（用户级）
`~/.workbuddy/skills/fc-category-matcher/`：把业务类别1/2/3+部门类别匹配能力做成可复用 skill。分析新数据时加载它，用当前 procurement.db 已标注行作训练集 + maint_rule 规则 + dim_company_map 匹配新数据。脚本 `scripts/match_fc.py` 自包含(内联特征抽取/规则算子/kNN，不依赖项目 maint_engine)；两入口：`--input xlsx/csv --out`(外部文件)、`--db-new [--write --backup]`(补库内空类别行，只补空不覆盖)。口径：规则 company_map=100%、其它=90%，kNN 上限95%。遇到"给新数据匹配业务类别/部门类别"直接用此 skill，不要重写脚本。
