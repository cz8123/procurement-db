# 采购数据库建设 · 长期记忆

SQLite `procurement.db`（~208MB，不入库），Power BI 经 64 位 SQLite ODBC。**全面交接入口与模块红线见 `docs/项目开发文档.md`**（重大变更必须同步更新）；细节另见 `.workbuddy/memory/DETAILS.md`、看板 `BOARD.md`、历史每日日志、实现 `前端建设/00_实现路径规划.md`。

## 约定
- **对话分工（2026-12-23 用户明确）**：本对话只做**大模型打标 + 数据库相关后端操作**（含 FC 逐单复核、规则/合法值、导入、SQL/视图/聚合、后端脚本与数据核对）；**前端设计与交互**（页面样式、布局、组件、交互、看板前端表现）在另一个对话做，本对话不动前端文件。
- **目录整理与交接文档（2026-12-24 已完成）**：根目录只留 33 个必要运行时文件（`.gitignore`、22 py、4 bat、1 sh、`procurement.db`、`dim_fc_category.csv`、`supplier_en_overrides.json`、`procurement.ico`、`procurement_icon.png`）；10 个 md→`docs/`、46 个复核/备份 CSV→`docs/复核清单/`、7 个 `*_result.txt`→`logs/`（同步改 `tests/*_check.js` 的 OUT）、2 张截图+`建设数据库与看板.miora`→`_archive/`、2 个保留回滚点→`backups/`。全面交接文档 `docs/项目开发文档.md`，**以后遇重大变更必须同步更新该文档**。先前 355 个打标备份已按用户确认删除，日志 `backups/tagging_backup_cleanup_20261223.csv`。
- 仅用户明确说「提交/推送」才 commit/push；不每次改动重导离线单文件。
- **数据库跨端同步（2026-12-24 用户要求）**：`procurement.db` 不入库，每次库变化并推送前必须 `python db_sync.py mark "变化摘要"` 更新 `docs/数据库同步记录.md` 的 SHA256 基线+历史再 commit+push；另一边 `git pull` 后跑 `python db_sync.py check` 自动提示是否要成对更新 `procurement.db`+`dim_fc_category.csv`。`.workbuddy/memory/` 40 个文件已入库并推送，另一边可追溯历史。
- **推送后 OneDrive 数据库提醒（2026-12-30 用户要求）**：只要本次提交推送包含数据库变化，推送完成后必须在回复里主动提醒用户「是否需要拷贝一份 `procurement.db` 到 `D:\OneDrive - Sime Darby Holdings Berhad\过程办公文件\11 WorkBud工作区\采购数据库同步`」（只提醒、不自动拷贝，等用户确认再复制；OneDrive 仅作传输通道，不要在同步盘目录直接运行 SQLite）。
- **双 Agent 同目录并行（2026-12-24 确认，详见 `docs/项目开发文档.md` 1.3）**：两线都在同一文件夹、同一台机工作，不拆目录不拷库；服务只起一个共用 `localhost:5000`，写库与跑前端无头测试错峰，推前先 pull、库变化先 `db_sync.py mark`，每日日志各写各的段。换本机端口 `PORT=5001 python app.py`（前端全相对路径无需改；`.bat` 写死 PORT=5000）。
- Python `C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe app.py`，默认 127.0.0.1:5000（共享 `HOST=0.0.0.0 DBADMIN_TOKEN=口令`）；改前后端须重启：先 `stop-service.bat` 或管理页「终止服务」(`POST /api/shutdown`，仅本机可用) 再启动。桌面入口 pythonw 后台启动。
- 核心：`app.py`·`db_manager.py`·`transform.py`·`aggmap.py`·`clean.py`·`dash_build.py`·`board_api.py`·`board_export.py`·`maint_engine.py`·`templates/{index,board}.html`。

## 硬红线
- 导入前先 `python diff_import.py`，等确认再导入；导入后必须 `python dash_build.py`；备份保留最老1+最新N-1，禁 `ls -t|tail -n +4|rm`；测试期望值从 API 现场取，不写死 KPI/金额。
- 金额列 REAL 实存 `'¥30,000.00'` 原文，裸 `SUM()`=0，必须套 `num_expr`；`date(列)` 只认 ISO，用 `_date_parse()` 纯 SQL，**不可注册 Python 函数**（ODBC 不支持）。事实表绝不原地覆盖为数字。
- 视图只读，映射建在事实表；聚合表 `agSave()` 唯一写库入口；预览走 `_ro_con()`，`check_expr` 拦注入，`_ROW_PRESERVING` 快路径必须保留。
- 性能勿回退：聚合列 `WITH _m AS MATERIALIZED`；LIKE 用 `_like_esc()`+`ESCAPE '\'`；导出 `fetchmany(8000)`+按下标 `writerows`；`_CON_PRAGMAS` 在 `get_con`/`_ro_con` 都设。
- **FC 打标与数据库后端口径**：交接见 `docs/打标签交接.md`；`dim_fc_category` 19 列（「部门」已删），业务类别按采购内容判断、不看提报部门，样本 14,378 条为基准。2026-12-22「整车采购」改名「整车」，全库统一归「整车」（`fc_rule` id=31），曾试改独立二值列并回滚、勿重做。前端不在此对话改动。

## 数据/维度要点
- 7 事实表+视图(`vw_prpo`/`vw_fa_analysis`)+6 元数据+`dim_company_map`(63)+`dim_supplier_alias`+`dim_fc_category`(46321)；主键多为 TEXT「表单编号」，中文名单一出处 `app.TABLE_LABELS`。派生键 `supplier_cn`/`procurement_method_key`/`supplier_attribute_key` 必须保留。
- `dim_company_map` 主键 AUTOINCREMENT、再导入别带 id；「北京启悦」id=34+38 保留勿合并，map 63 vs 坐标 62 是预期。删表须 `drop-info`+`DELETE`(confirm=表名)，拒绝系统表/视图/被引用/真外键，级联清元数据并 `_db_backup(tag, keep=5)`。
- 缺口勿编造：供应商 6127 家、PRPO 框架合同号 51.36% 孤儿（不补历史）、框架合同到期日 97 行 Excel 序列号、缺 Color 的是「深圳悦之宝」、`fct_po.公司` 2 行 NULL。

## 看板（当前）
- 只读 `dash_po`（来自 `fct_prpo`），导入后重跑 `dash_build.py`；仓库不含 db/源 xlsx，换电脑需带库。`RM=RMB/1.5`；PO Paid 关联 PO `总支付总额`（Cancelled 不计）；执行率分子仅 `Ongoing Frame Contract`；协议汇总 `SUM(PA)/SUM(预估金额_可加)`，绝不 SUM 预估金额。
- 各页筛选彻底独立；Company 五级树（区域→城市→公司→业务类别→业务子类别→明细，Expand all 只展到业务类别标题）；Suppliers/Category 三级链，保险类别普通列，后三页含 `Marketing Activity Type`(`mtype`)。
- 六枚三段式开关统一大胶囊（Only/Exclude/Include，默认 Exclude，各页独立、AND 叠加，兼容旧 `是/否`）：`internal`=是否内部采购是、`oemp`=是否厂家采购是、`closed`=公司维度 Closed 是、`pa`=厂家指定供应商是、`vehicle`=业务子类别整车、`mkt`/PA Marketing=市场活动类型厂家联合。
- 回归测试 `tests/*.js`（puppeteer 在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`，`NODE_PATH`）；CSS 大改后加跑 `grid_sum_check`/`tf_click_check`/`tf_qb_check`/`colfilter_check`。
