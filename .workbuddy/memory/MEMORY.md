# 采购数据库建设 · 长期记忆

SQLite `procurement.db`（~208MB，不入库），Power BI 经 64 位 SQLite ODBC。详细实现见 `前端建设/00_实现路径规划.md`，看板见 `.workbuddy/memory/BOARD.md`。

## 约定/启动
- 仅用户明确说「提交/推送」才 commit/push；不每次改动都重导离线单文件。
- Python：`C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe app.py`；默认 127.0.0.1:5000，共享用 `HOST=0.0.0.0 DBADMIN_TOKEN=口令`（`?token=`/`X-Token`），`BROWSER=0`。改前后端必须重启：先结束 5000 端口进程，再后台启动（尾随 `&` 会被回收）。
- 核心：`db_manager.py`·`app.py`(KNOWN_TABLES/TABLE_LABELS)·`transform.py`·`aggmap.py`·`clean.py`·`dash_build.py`·`board_api.py`·`board_export.py`·`supplier_dedup.py`·`maint_engine.py`·`templates/{index,board}.html`。

## 结构/导入
- 7 事实表 + 视图(`vw_prpo`/`vw_fa_analysis`) + 6 元数据 + `dim_company_map`(63) + `dim_supplier_alias` + `dim_fc_category`(46321)。主键多为 TEXT「表单编号」。
- 源 `KUBE采购数据导出.xlsx`（`find_xlsx()` 取最新，缺表回退 CSV）；适配 `HEADER_ALIASES`/`VALUE_ALIASES`/`map_method`；`load_table` 按 `PRAGMA table_info` 过滤。Dataverse 带 `Table - ` 前缀是 lookup 显示文本，真实数据。派生键 `supplier_cn`/`procurement_method_key`/`supplier_attribute_key` 必须保留。前缀 `fct_`/`dim_`（聚合 `dim_agg_`），中文名单一出处 `app.TABLE_LABELS`。
- 硬规则：每次导入前先跑 `python diff_import.py`（只读比对最新两个 xlsx），等确认后再导入。增量用 `classify_import()` 临时表存主键再 JOIN，只比文件提供的列；冲突支持 skip/overwrite/fields，网页/API 默认 overwrite。`db_manager.py update` 只 `INSERT OR IGNORE`；追加+更新用 `apply_import.py`（先预演，`--yes` 写入）。同一主键多行取最后一行（草稿行在正式行前）。导入后必须重跑 `python dash_build.py`。测试期望值从 API 现场取，不写死 KPI/金额。备份保留最老1+最新N-1，禁 `ls -t|tail -n +4|rm`。

## 转换/聚合/管理台
- 转换步骤链→CTE SQL→视图/物化表，18 种步骤；新增同步 `STEP_LABELS`/`_APPLIERS`/`_apply_xxx`/`TF_FIELDS`。视图只读，映射建在事实表。`filter` 比较字段叫 `cmp`。金额列 REAL 但实存 `'¥30,000.00'`，裸 `SUM()`=0，必须套 `num_expr` 去符号；`date(列)` 只认 ISO，用 `_date_parse()` 纯 SQL，不能注册 Python 函数（ODBC 不支持）。预览走 `_ro_con()`，`check_expr` 拦注入；`_ROW_PRESERVING` 快路径必须保留。改类型错误写预览区 `.tf-err`。
- 聚合表 `dim_agg_*`：`id|原始值(PK)|聚合值列`(+附加字段)，关系建在原始值；`agSave()` 唯一写库入口；导入后 `refreshAggPending()` 驱动红点；`rewrite_mapping` 按原始值 diff，避免 DELETE+重插丢手工字段；导入「表头即字段」。
- 管理台：`#model` 悬浮高亮用 CSS；`mvSizeStage`/`mvDrawEdges` 用 `requestAnimationFrame` + `_mvRenderToken`。`/api/backfill-map`：dim→fact 需 `confirm:true`，fact→fact 400；`qual.touched` 防覆盖。`showResult()` 显式 `display="block"`；新增行不填 ID；视图标 `kind=view/readonly=true`，不进 `KNOWN_TABLES`。表头筛选：列头漏斗→`#filterMenu.pm-wide` 300px，取值勾选+搜索+`（空值）`+高级操作符；后端 `/api/tables/<t>/values?col=&q=&limit=200`；`in`/`notin` 原列比较不走 `num_expr`；Excel式级联传 `filters`/`search`，排除本列自身筛选，返回值含 `WHERE` 要转 `AND`，distinct 也传 params；看板 Detail 用 `_detail_extra(skip=col)`。

## 测试/设计/性能
- 后端 592 / 前端 240；看板多项测试（board/snapshot/detail/page_tabs/visual_tools/ui_focus/perf/grid_sum/admin_export/colfilter）+ 维护中心测试。puppeteer 在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`（`NODE_PATH`）。别写死表数/关系 id、别取第一个按钮、断言主键跳过 `vw_`、自增用 `sqlite_sequence`。CSS 大改后加跑 `grid_sum_check`/`tf_click_check`/`tf_qb_check`/`colfilter_check`。无头坑：`page.goto(url#hash2)` 不重载加 `?t=TS`；别固定 sleep，轮询文本；SVG `<g>` 用 `dispatchEvent`。
- 设计系统：既有 class/id 与几何保留（`.tf-prev-wrap`/`.tf-pop fixed`/`.tf-left 250`/`.tf-qb 5px`、旧 CSS 变量）。顶栏 58 + 左栏 252（`#sbToggle`/Ctrl+B/localStorage `dbadmin-sb`）。亮色令牌品牌 `#1e4d78/#153a5c/#eef3f8`、画布 `#e8eaee`、文字 `#18222d/#4e5a69/#7d8797`、状态 ok/warn/danger；暗色 `[data-theme="dark"]` + `<head>` 防闪白；数据表头禁 uppercase。
- 性能勿回退：聚合列 `WITH _m AS MATERIALIZED`；LIKE 用 `_like_esc()`+`ESCAPE '\'`；导出 `fetchmany(8000)`+按下标 `writerows`；`_CON_PRAGMAS` 在 `get_con`/`_ro_con` 都设。
- 待决：双轨数字化——事实表留 `'¥30,000.00'` 原文 + 视图 `change_type` 转 REAL，绝不原地覆盖。

## 公司维度/删表/数据缺口
- 独立维度表走 `/api/import/new-table-preview|new-table`，全列 TEXT + 单列 PK、不写 FK，必须落 `imported_table` 才能恢复。`dim_company_map` 主键 `INTEGER PRIMARY KEY AUTOINCREMENT`，再导入别带 id 列。关系 `fct_prpo.公司→dim_company_map.Company`(id=37) 100% 命中；地图侧 `CompanyAbbreviation→fct_company_location.Company_cn`(id=48) 62→63 扇出 1。**「北京启悦」id=34 + id=38 保留两条勿合并**，map 63 vs 坐标 62 是预期。
- 删表：`GET /api/tables/<t>/drop-info` + `DELETE`（confirm 必须等于表名）。拒绝 `_META_TABLES`/`sqlite_*`/视图/被 transform 或 agg_task 引用/真外键；级联清 map_config/map_layout/quality_rules/agg_task/imported_table，`_db_backup(tag, keep=5)`。
- 缺口勿编造：供应商仅 6127 家（`fct_po.supplier_cn` 孤儿 3.16%）；PRPO 框架合同号 51.36% 孤儿（不补历史）；部门名 0.6% 变种；框架合同到期日 97 行 Excel 序列号；`fct_company_location` 缺 Color 的是「深圳悦之宝」；`fct_po.公司` 2 行 NULL。

## 维护中心/FC 标记
- `maint_engine.py` + `/api/maint/*` + 管理台 3 Tab（规则中心/样本与匹配度/运行日志），三表 `maint_rule`/`maint_sample`/`maint_log`。训练特征只用 `supplier_keywords()` + `core_content()`，不用全文 bigram。优先级：规则→样本 kNN→保持原值；种子样本 14378。系统运行时零 LLM 调用；大模型只在对话端把自然语言编译成结构化 JSON，简单规则界面自助，复杂 regex/in 只能对话编译。板块=目标字段，动态识别业务类别1/2/3(+新增)。
- `dim_fc_category` 列序：`id,prpo单号,业务类别1,匹配度1,业务类别2,匹配度2,业务类别3,匹配度3,部门类别,部门匹配度,部门,说明,供应商名称,提交日期`。匹配度：样本行有值处标「样本」，手动改哪个类别仅该类别标「手动」（两者都进 maint_sample 训练），其余全是推断百分比（kNN conf*100 上限95、规则类别1/2=100、类别3 company_map=100 其余90、部门推断百分比）；不写「原始/训练/规则」文字。`auto_maintain` where 用 GLOB 限定纯百分比，避免文字 CAST→0。match_col_of 映射类别→匹配度列。
- 业务类别2：赠送=说明含赠/送；续保=车辆保险线索且排除财产险/工程险/公众责任/油费；仅类别1=保险的推断行重判，原始样本和 BMW 邮箱不动。业务类别3：内部公司用 `company_map` 算子按 `dim_company_map.Company` 精确段匹配（供应商名按 `-` 拆段），华晨宝马 contains→厂家采购；规则只写类别3，不改类别1/2或匹配度。
- 新单号入 FC：`sync_new_fc_rows(con, ref_nos)` 从 `fct_prpo` 幂等插入 FC 表→auto_maintain→类别2校正→主库追加 CSV；导入 PRPO 后自动触发。`fc_category_build.py` 幂等重建，`--recreate` 修列序；DB+CSV 同步。combo：`attachCombo()` 输入过滤、点▼展开全量、菜单挂 body(fixed)、▼和选中项 `onmousedown preventDefault`。

## 看板/框架协议/模型
- 看板文件：`templates/board.html`·`static/board/{board.css,board.js,snapshot.js}`·`board_api.py`·`board_export.py`·`supplier_name.py`；动手前读 BOARD.md。看板只读 `dash_po`，导入后重跑 `dash_build.py`；顶栏「重建底表」`POST /api/dash/rebuild`。仓库不含 db/源 xlsx，换电脑需带库。
- 口径：`dash_po` 来自 `fct_prpo`（不用 fct_po）；FY2627 ¥221.6M/5892单/1041供应商/52门店/PO实付¥84.6M；`RM=RMB/1.5`；周期按天；Expense Type 取 `fct_prpo."支出类型"`再查 `dim_agg_支出类型`；PO Paid 关联 PO `总支付总额`（Cancelled 不计）；执行率分子仅 `Ongoing Frame Contract`；协议汇总 `SUM(PA)/SUM(预估金额_可加)`，绝不能 SUM 预估金额。供应商归并 AVL 口径见 `供应商名称归并.md`，`dash_build.resolve_supplier()`，列表单沿用 Vendor Name 原文。
- Detail 树四级，`/api/board/detail` 不分页；默认全折叠，展开态存 `S.detail.expR/expY/expC`，`dtSetAll` 只展 region+city。**16 列**（2026-12-03 恢复 Category/Sub-Category）：region/city/company/category/sub/cat1/cat2/cat3/deptcat/supplier/method/reason/note/date/amount/paid；category/sub 走 `dim_agg_采购子类别` 聚合值，cat1~3+部门类别来自 `dim_fc_category` LEFT JOIN `fc."prpo单号"=p."No."`，**FY 不恢复**。排序列才渲染箭头（避免表头截断），分组行 colspan 13/12/11。note 只加 EXPR 不加 LONG；文本列用 `data-tip` + `#dtTip` body fixed 浮窗；`board_api` note 上限4000，`board_export` 3000。
- `vw_fa_analysis` 导入后197行；`预估金额` 绝不能直接 SUM，使用 `预估金额_可加`（ROW_NUMBER 按前置审批单号=1）。快照：CV ¥639,349,191、PA ¥239,431,029、执行率37.45%、超100% 20份、过期70份。
- FC 模型工程化 `fc_model/`：`python -m fc_model <train|evaluate|predict|registry|audit|repair|reinfer>`；单一真相源复用生产 `maint_engine`，冻结 gzip 快照（artifacts/<version>/入库），manifest 三指纹，holdout 按单号 sha256 mod5，索引只用 train；激活/回滚切 `fc_model/ACTIVE`（不入库）。晋升门槛：新版本 cat1 准确率低于激活版本拒升（除 --force）。基线 `v20261203_baseline`：cat1 .741/cat2 1.0/cat3 1.0/部门 .815；匹配度非概率。坑：`apply_rules` 返回顶层类别键不是 `hit['then']`；`evaluate.top_confusions` 先过滤 a!=b 再排序；`__main__` 用 `importlib.import_module`；`match_index` 候选要按 `(-票数,类别名)` 显式排序才可复现。
- FC 数据修正链：`repair` 只修 audit 确定问题、样本/手动不动（491 行孤立匹配度2 已清）；`reinfer` 用当前激活模型重推断——**只保护样本行**（`maint_sample.source='seed'` + 匹配度含「样本」），手动/百分比/空标记行全改；类别2只在新类别1=保险时写，非保险清空。2026-12-03 已对生产库执行：覆盖 31943 行、变更 32346 目标，样本 14378 行哈希不变，重跑 audit 模型冲突 11301→**0**。备份 `.bak_reinfer_guard_20261203`，日志 `artifacts/v20261203_baseline/reinfer_{log.csv,summary.json}`。回归 `tests/test_fc_{model,audit,repair,reinfer}.py`。
- 分类 Skill：`~/.workbuddy/skills/fc-category-matcher/`，遇到给新数据匹配业务类别/部门类别直接用它，不重写脚本；`scripts/match_fc.py` 自包含，支持 `--input` 外部文件和 `--db-new [--write --backup]` 补库内空类别，规则 company_map=100%、其它90%、kNN上限95%。
