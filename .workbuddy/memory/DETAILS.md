# 采购数据库建设 · 长期记忆

SQLite `procurement.db`（~208MB，不入库），Power BI 经 64 位 SQLite ODBC。细节见 `前端建设/00_实现路径规划.md`、`.workbuddy/memory/BOARD.md`、每日日志。

## 约定/启动
- 仅用户明确说「提交/推送」才 commit/push；不每次改动重导离线单文件。
- Python `C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe app.py`，默认 127.0.0.1:5000（共享 `HOST=0.0.0.0 DBADMIN_TOKEN=口令`，`?token=`/`X-Token`）；改前后端须重启：先 `stop-service.bat` 或管理页「终止服务」(`POST /api/shutdown`)，再启动。桌面入口 `start-dbadmin.bat`/`start-dashboard.bat` 用 pythonw 后台启动并自动关窗（`make_shortcuts.py` 重建），日志 `logs/service.log` >5MB 轮转。
- 核心：`app.py`(KNOWN_TABLES/TABLE_LABELS)·`db_manager.py`·`transform.py`·`aggmap.py`·`clean.py`·`dash_build.py`·`board_api.py`·`board_export.py`·`supplier_dedup.py`·`maint_engine.py`·`templates/{index,board}.html`。

## 结构/导入
- 7 事实表+视图(`vw_prpo`/`vw_fa_analysis`)+6 元数据+`dim_company_map`(63)+`dim_supplier_alias`+`dim_fc_category`(46321)；主键多为 TEXT「表单编号」，前缀 `fct_`/`dim_`（聚合 `dim_agg_`），中文名单一出处 `app.TABLE_LABELS`。
- 源 `KUBE采购数据导出.xlsx`（`find_xlsx()` 最新，缺表回退 CSV），`HEADER_ALIASES`/`VALUE_ALIASES`/`map_method`；`load_table` 按 `PRAGMA table_info` 过滤；Dataverse `Table - ` 前缀为 lookup 显示文本，是真实数据。派生键 `supplier_cn`/`procurement_method_key`/`supplier_attribute_key` 必须保留。
- **硬规则**：导入前先跑 `python diff_import.py`（只读比对最新两 xlsx），等确认再导入；增量 `classify_import()` 临时表存主键 JOIN，只比文件列，冲突 skip/overwrite/fields（网页/API 默认 overwrite）；`db_manager.py update` 只 `INSERT OR IGNORE`，追加+更新用 `apply_import.py`（先预演、`--yes` 写入）；同主键多行取最后一行（草稿行在正式行前）；导入后必须重跑 `python dash_build.py`。测试期望值从 API 现场取，不写死 KPI/金额。备份保留最老1+最新N-1，禁 `ls -t|tail -n +4|rm`。

## 转换/聚合/管理台
- 18 种转换步骤链→CTE→视图/物化表（新增同步 `STEP_LABELS`/`_APPLIERS`/`_apply_xxx`/`TF_FIELDS`）；视图只读，映射建在事实表，`filter` 比较字段叫 `cmp`。金额 REAL 列实存 `'¥30,000.00'`，裸 `SUM()`=0，必须套 `num_expr`；`date(列)` 只认 ISO，用 `_date_parse()` 纯 SQL，**不可注册 Python 函数**（ODBC 不支持）。预览走 `_ro_con()`，`check_expr` 拦注入，`_ROW_PRESERVING` 快路径必须保留；类型错误写 `.tf-err`。
- 聚合表 `dim_agg_*`：`id|原始值(PK)|聚合值列`(+附加字段)，关系建在原始值，`agSave()` 唯一写库入口，导入后 `refreshAggPending()` 驱动红点，`rewrite_mapping` 按原始值 diff 防丢手工字段；导入「表头即字段」。
- 管理台：`#model` 悬浮高亮用 CSS，`mvSizeStage`/`mvDrawEdges` 用 `requestAnimationFrame`+`_mvRenderToken`；`/api/backfill-map` dim→fact 需 `confirm:true`、fact→fact 400，`qual.touched` 防覆盖；`showResult()` 显式 `display="block"`；新增行不填 ID；视图标 `kind=view/readonly=true`，不进 `KNOWN_TABLES`。列头漏斗→`#filterMenu.pm-wide` 300px，后端 `/api/tables/<t>/values?col=&q=&limit=200`；`in`/`notin` 不走 `num_expr`；级联传 `filters`/`search` 排除本列自身筛选，`WHERE` 转 `AND`，distinct 也传 params；看板 Detail 用 `_detail_extra(skip=col)`。
- 数据表浏览：带日期表默认按日期降序（`_default_date_col` 兜底，回传 `sort`/`order`）；筛选/排序/页码/搜索按表名存 `sessionStorage`（`tblState:<表名>`），刷新不改筛选视图。

## 测试/设计/性能
- 后端 592/前端 240；看板回归 board/snapshot/detail/page_tabs/visual_tools/ui_focus/perf/grid_sum/admin_export/colfilter。puppeteer 在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`（`NODE_PATH`）。别写死表数/关系 id、别取第一个按钮、断言主键跳过 `vw_`、自增用 `sqlite_sequence`。CSS 大改后加跑 `grid_sum_check`/`tf_click_check`/`tf_qb_check`/`colfilter_check`。无头坑：`page.goto(url#hash2)` 不重载加 `?t=TS`；别固定 sleep，轮询文本；SVG `<g>` 用 `dispatchEvent`。
- 设计系统：保留既有 class/id 与几何（`.tf-prev-wrap`/`.tf-pop fixed`/`.tf-left 250`/`.tf-qb 5px`、旧 CSS 变量）；顶栏 58+左栏 252（`#sbToggle`/Ctrl+B/localStorage `dbadmin-sb`）；亮色品牌 `#1e4d78/#153a5c/#eef3f8`、画布 `#e8eaee`、文字 `#18222d/#4e5a69/#7d8797`，暗色 `[data-theme="dark"]`+`<head>` 防闪白；数据表头禁 uppercase。
- **性能勿回退**：聚合列 `WITH _m AS MATERIALIZED`；LIKE 用 `_like_esc()`+`ESCAPE '\'`；导出 `fetchmany(8000)`+按下标 `writerows`；`_CON_PRAGMAS` 在 `get_con`/`_ro_con` 都设。
- 待决：双轨数字化，事实表留 `'¥30,000.00'` 原文+视图 `change_type` 转 REAL，绝不原地覆盖。

## 公司维度/删表/数据缺口
- 独立维度表走 `/api/import/new-table-preview|new-table`，全列 TEXT+单列 PK、不写 FK，必须落 `imported_table` 才可恢复。`dim_company_map` 主键 `INTEGER PRIMARY KEY AUTOINCREMENT`，再导入别带 id 列；`fct_prpo.公司→dim_company_map.Company`(id=37) 100% 命中，`CompanyAbbreviation→fct_company_location.Company_cn`(id=48) 62→63 扇出 1。**「北京启悦」id=34+38 保留两条勿合并**，map 63 vs 坐标 62 是预期。
- 删表：`GET /api/tables/<t>/drop-info`+`DELETE`（confirm 等于表名）；拒绝 `_META_TABLES`/`sqlite_*`/视图/被 transform 或 agg_task 引用/真外键；级联清 map_config/map_layout/quality_rules/agg_task/imported_table，`_db_backup(tag, keep=5)`。
- 缺口勿编造：供应商仅 6127 家（`fct_po.supplier_cn` 孤儿 3.16%）；PRPO 框架合同号 51.36% 孤儿（不补历史）；部门名 0.6% 变种；框架合同到期日 97 行 Excel 序列号；`fct_company_location` 缺 Color 是「深圳悦之宝」；`fct_po.公司` 2 行 NULL。

## FC 打标签（边界）
- **打标签已移交独立对话**：本工作区只做数据库与看板，**不主动改打标逻辑/规则/样本或重跑打标**，交接见 `docs/打标签交接.md`，全面交接见 `docs/项目开发文档.md`。维护中心已删，规则存 `fc_rule(id, rule)` 不解析不执行；匹配只在模型侧 `fc_llm_label.py prepare → 逐行判断 → apply → audit`，盲校验行须 100% 命中。
- `dim_fc_category` 19 列（2026-12-22）：`id,提交日期,说明,供应商名称,业务类别,业务类别匹配度,业务子类别,业务子类别匹配度,保险类别,保险类别匹配度,市场活动类型,市场活动类型匹配度,是否内部采购,是否内部采购匹配度,是否厂家采购,是否厂家采购匹配度,厂家指定供应商,厂家指定供应商匹配度,prpo单号`（「部门」已删）；业务类别按采购内容判断、不看提报部门；样本 14,378 条为基准，改动走受控脚本保留「样本」匹配度身份与 `maint_sample` 原文指纹。
- 2026-12-22 口径：「业务子类别=整车采购」改名「整车」，全库涉及整车 485 行统一归「整车」（`fc_rule` id=31）；曾试改独立「整车」二值列并回滚，勿重做。看板 Vehicle 开关命中「业务子类别=整车」。

## 看板（当前）
- `templates/board.html`·`static/board/{board.css,board.js,snapshot.js}`·`board_api.py`·`board_export.py`·`supplier_name.py`；只读 `dash_po`（来自 `fct_prpo`），导入后重跑 `dash_build.py`；顶栏「重建底表」`POST /api/dash/rebuild`。仓库不含 db/源 xlsx，换电脑需带库。
- 口径：`RM=RMB/1.5`；周期按天；Expense Type 取 `fct_prpo."支出类型"`查 `dim_agg_支出类型`；PO Paid 关联 PO `总支付总额`（Cancelled 不计）；执行率分子仅 `Ongoing Frame Contract`；协议汇总 `SUM(PA)/SUM(预估金额_可加)`，绝不 SUM 预估金额；`vw_fa_analysis` 197 行用 `预估金额_可加`（ROW_NUMBER 按前置审批单号=1）。供应商归并见 `供应商名称归并.md`、`dash_build.resolve_supplier()`，列表单沿用 Vendor Name 原文。
- 页面：Overview 与 Company/Suppliers/Category 各页筛选彻底独立；Company 五级树（区域→城市→公司→业务类别→业务子类别→明细，展开态 `expR/expY/expC/expD/expS`，Expand all 只展到业务类别标题）；Suppliers 三级链 `supplier/deptcat/cat1`，Category 三级链 `deptcat/cat1/supplier`，保险类别普通列；后三页均含 `Marketing Activity Type`(`mtype`)。
- 六枚三段式开关统一大胶囊（Only/Exclude/Include，默认 Exclude，各页独立，AND 叠加）：`internal`(是否内部采购=是)、`oemp`(是否厂家采购=是)、`closed`(公司维度 Closed=是)、`pa`(厂家指定供应商=是)、`vehicle`(业务子类别=整车)、`mkt`/PA Marketing(市场活动类型=厂家联合)；兼容旧 `是/否`。
