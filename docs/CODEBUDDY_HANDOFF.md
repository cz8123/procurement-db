# 采购数据库建设 · 项目交接（给 CodeBuddy 继续实施）

> 交接时间：2026-12-04（2026-12-24 目录整理后更新路径）。本文件是历史接手入口；**最新全面交接文档见 `docs/项目开发文档.md`**。其余按需读 `../前端建设/00_实现路径规划.md`（早期规划）、`../.workbuddy/memory/MEMORY.md`（长期约定）、`../.workbuddy/memory/BOARD.md`（看板口径）、`FC规则表.md`（规则表与匹配流程）。
> 真相源：代码在 git（`main`，remote `https://github.com/cz8123/procurement-db.git`）；数据在 `procurement.db`（不入库，本机 209MB）；FC 维度表双源 `dim_fc_category.csv`（入库）↔ 库表 `dim_fc_category`。

---

## 1. 项目是什么

森那美（Sime Darby）采购数据的**本地 SQLite 数据库 + 管理台 + Web 看板**三合一系统：

- **数据层**：SQLite `procurement.db`，7 张事实表 + 3 个视图 + 元数据/映射/聚合维度表（共 30 表 3 视图）。
- **管理台**（Flask，`app.py`）：导入校验、转换规则、聚合映射、质量规则、删表。
- **看板**（`/dash`）：复刻 Power BI 的 Web 看板，Overview / Geo / Detail 三页，只读 `dash_po` 底表；支持离线单文件导出。
- **FC 匹配**：规则存独立表 `fc_rule(id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT)`（只有主键+长文本，系统不解析/不执行）；匹配由大模型读规则表逐行判断（`fc_llm_label.py`，逐行审计）。已移除维护中心页面/接口、`fc_model/` 训练推断工程与 kNN 样本匹配。
  **打标签相关的一切改动手册见 `打标签交接.md`（自包含）；本工作区只做数据库与看板，不主动改打标逻辑。**

---

## 2. 环境与启动（先做这一步）

```bash
# Python（项目自带 .venv 优先；否则用 WorkBuddy 用户环境）
PY="C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe"

# 启动管理台+看板（端口 5000，默认 127.0.0.1）
# 最省事：双击 start-dbadmin.bat（自动杀旧进程+找 Python+启动）
$PY app.py                      # BROWSER=0 可禁自动开浏览器
# 共享访问：HOST=0.0.0.0 DBADMIN_TOKEN=口令 $PY app.py，用 ?token= 或 X-Token
```

- **改了后端 `app.py`/`maint_engine.py`/`board_api.py` 或前端 JS 必须重启服务**：先结束占用 5000 端口的进程，再后台启动（尾随 `&` 会被回收）。只改库/CSV 不需要重启。
- 依赖：Flask、openpyxl（pandas 等已在环境）；前端测试用 puppeteer，在 `C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules`，通过 `NODE_PATH` 指向。
- 入口页：`http://127.0.0.1:5000/`（管理台）、`/dash`（看板）、`/dash#detail`（Detail 大表）。

---

## 3. 目录与文件地图

| 路径 | 作用 |
|---|---|
| `app.py` | Flask 主程序，路由/KNOWN_TABLES/TABLE_LABELS；导入钩子调 `sync_new_fc_rows` |
| `db_manager.py` `apply_import.py` `diff_import.py` | 建库/导入/增量比对；`apply_import`=追加+更新（先预演 `--yes` 写入） |
| `transform.py` `aggmap.py` `clean.py` | 转换步骤链→CTE SQL→视图/物化表；聚合映射；清洗 |
| `dash_build.py` | 由 `fct_prpo` 构建 `dash_po` 看板底表；**事实表/映射变更后必跑** |
| `board_api.py` `board_export.py` `supplier_name.py` | 看板接口、离线单文件导出、供应商 AVL 归并 |
| `maint_engine.py` | 规则表 `fc_rule` 建表与读取、新单号补行（只补来源字段）、人工标注写回；不做任何分类 |
| `fc_category_build.py` / `dim_fc_category.csv` | FC 维度表重建脚本 + CSV 真相源（重建会全量覆写） |
| `fc_llm_label.py` | 大模型匹配工具：rules（读 fc_rule）/ prepare（带规则+公司名单）/ apply（校验+写回+审计）/ audit |
| `templates/index.html` `static/` | 管理台前端；看板 `templates/board.html` + `static/board/{board.js,snapshot.js,board.css}` |
| `tests/` | Python 单测 + puppeteer UI 回归（`*_check.js`）；见 §8 |
| `前端建设/` | 836 个跟踪文件、约 139MB，**绝大多数是 Power BI 参考素材/截图/官方示例**（`参考powerBI项目`、`microsoft官方 powerBI示例`、`_pbi_shots`、`素材`）。活跃实现以 `board_api.py`/`static/board/` 为准；该目录仅作视觉/口径参考，勿当运行时依赖 |
| `.workbuddy/memory/` | 工作日志（按日期）+ MEMORY.md（长期约定）+ BOARD.md（看板口径） |
| `backups/` `*.bak_*` | 本机历史备份，**不随包迁移** |

> 已跟踪文件合计约 155MB（含上述参考素材）；数据库、备份包、导出快照均已 gitignore，不会随版本控制迁移。

---

## 4. 数据现状（2026-12-04 实测）

| 资产 | 行数/大小 | 说明 |
|---|---:|---|
| `fct_prpo` / `dash_po` / `dim_fc_category` | 各 46,321 | 一一对应；PRPO 事实表 |
| `fct_po` | 49,339 | PO 事实表 |
| `dim_company_map` | 63 | 公司映射（id=34 与 38「北京启悦」保留两条，勿合并） |
| `dim_supplier_alias` | 8,800 | 供应商别名 |
| `maint_sample` | 14,378 | 历史训练样本（归档，不再写入、不参与匹配） |
| `fc_rule` | 3 | 匹配规则表：`id` 自增主键 + `rule` 长文本（唯一匹配依据，含样本行基准规则） |
| `vw_fa_analysis` | 197 | 框架协议分析视图 |
| `procurement.db` | 209.5 MB | 主库 |
| FC 历史模型产物 | `_archive/fc_model_artifacts_20261214/` | 已移除的 `fc_model/` 归档（只作历史参考） |

---

## 5. 关键口径（违反会算错钱）

1. **金额列**是 REAL 但实存 `'¥30,000.00'` 文本，裸 `SUM()`=0；必须套 `num_expr` 去符号。
2. **日期**：`date(列)` 只认 ISO；采购日期是中文/Excel 序列，用 `_date_parse()` 纯 SQL（不能注册 Python 函数，ODBC 不支持）。
3. **看板底表** `dash_po` 来自 `fct_prpo`（**不用** `fct_po`）；FY2627 ¥221.6M / 5892 单 / 1041 供应商 / 52 门店；`RM = RMB/1.5`；周期按天。
4. **框架协议**：`预估金额` 绝不能直接 SUM，用 `预估金额_可加`；执行率分子仅 `Ongoing Frame Contract`；PO Paid 关联 PO `总支付总额`（Cancelled 不计）。
5. **双轨数字化**：事实表保留 `'¥30,000.00'` 原文，视图 `change_type` 转 REAL，**绝不原地覆盖**。
6. **FC 匹配度**：是排序分不是概率，不作置信阈值。规则命中或参照基准样本 95–100，纯语义判断 60–95；标「样本」「手动」的行不覆盖。标签只由大模型按规则表 `fc_rule` 与基准样本给出。
7. **业务类别2/3**：类别2 的「赠送/续保」由大模型按说明判断；内部公司、厂家采购按规则表 `fc_rule` 的文本规则（含公司映射表对照）判断。系统内没有写死分类脚本。
8. **供应商 6127 家**，`fct_po.supplier_cn` 孤儿 3.16%；PRPO 框架合同号 51.36% 孤儿（不补历史）。缺口勿编造。

---

## 6. 关键纪律（踩过的坑）

- **每次导入前**先跑 `python diff_import.py`（只读比对最新两个 xlsx），确认后再导入。增量用 `classify_import()` 临时表存主键再 JOIN，只比文件提供的列。
- **导入 PRPO 后**：自动触发 `sync_new_fc_rows`（只把新单号补进 FC 表，类别与匹配度留空）；**不自动打标**，须走 `fc_llm_label.py` 规则+大模型流程。导入后**必跑 `python dash_build.py`** 重建看板底表。
- **FC 表 DB+CSV 双源**：改 `dim_fc_category` 数据必须同步 `dim_fc_category.csv`，否则 `fc_category_build.py` 重建会丢改动。写前留 `.bak_*` 备份。
- **FC 表列序（2026-12-14 调整）**：`id,提交日期,说明,供应商名称,业务类别,业务类别匹配度,业务子类别,业务子类别匹配度,保险类别,保险类别匹配度,是否内部采购,是否内部采购匹配度,是否厂家采购,是否厂家采购匹配度,prpo单号`。**「部门」列已删除**，不再从 PRPO 带过来；业务类别按采购内容判断、不看部门（`fc_llm_label.py` 的 `SOURCE_COLS` 只有说明/供应商/提交日期）。
- **数据表浏览默认**：带日期的表默认按日期降序（`api_rows` 的 `_default_date_col` 兜底）；筛选/排序/页码按表名存 sessionStorage，刷新与切表回来都保持视图。
- **视图只读**：`kind=view` 不进 `KNOWN_TABLES`；映射建立在事实表上。
- **聚合表** `dim_agg_*`：`id|原始值(PK)|聚合值`；`agSave()` 是唯一写库入口；导入后 `refreshAggPending()` 驱动红点。
- **性能勿回退**：聚合列 `WITH _m AS MATERIALIZED`；LIKE 用 `_like_esc()`+`ESCAPE '\'`；导出 `fetchmany(8000)`+按下标 `writerows`。
- **看板缓存**：`board_api._CACHE` 以库文件 mtime 为版本号，库被改会自动失效；Detail 实时 JOIN `dim_fc_category`，类别改动**无需重建底表**，刷新即可见。响应缓存按参数组合存（上限 40），命中毫秒级、新组合要重算；财年/切片器切换冷请求原 10-15s。
- **看板提速关键索引** `ix_cmap_abbr ON dim_company_map("CompanyAbbreviation")`：Closed 开关的 `NOT EXISTS` 相关子查询没它时冷请求 10-15s、有它约 1-2s（约 7 倍）。已建到生产库，并由 `board_api._ensure_board_indexes()`（warm_up 启动时）与 `db_manager.create_indexes()` 双处固化，换电脑/重建库自动补。**勿删**。
- **顶部刷新提示**：`loadAll(opts)` 默认挂「正在刷新数据…」，财年 change 传 `opts.notice` 覆盖为「正在切换至 X」；180ms 延迟显示（热命中不闪）、落地转绿驻留 1.6s 淡出。`tests/fy_banner_check.js` 16/0。离线 `snapshot.js` 尚未同步该提示。
- **频繁环境故障**：shell 偶发 `0xC0000005`（连 `echo` 都失败），等几分钟自愈+重试；Bash 与 PowerShell 可互换通道。用户常开着自己的 Chrome 占资源，puppeteer 回归偶发 flaky（不同步骤超时），以专项测试为准、必要时预热缓存。

---

## 7. FC 匹配命令（规则表 fc_rule + 大模型）

```bash
python maint_engine.py rule list                                  # 查看规则表全部规则
python maint_engine.py rule add "说明包含车险且不含财产险时，保险类别 = 续保"   # 新增规则（自动去重）
python maint_engine.py rule del 5                                 # 删除规则
python fc_llm_label.py rules                                      # 同上，走打标工具查看
python fc_llm_label.py prepare --refs empty --limit 200 --out .workbuddy/llm_prepare.json
python fc_llm_label.py prepare --refs @.workbuddy/targets.txt --out .workbuddy/llm_prepare.json
python fc_llm_label.py prepare --refs @targets.txt --base-samples 120   # 基准样本条数可调，0=不导出
python fc_llm_label.py apply --run 20261214_1010 --labels .workbuddy/llm_result.json
python fc_llm_label.py audit --run 20261214_1010
```

- 规则存 `fc_rule(id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT)`，只有两列；
  在数据表页「匹配规则」直接编辑，或在对话里让我写入。
- **硬约定：用户口头给出的新规则一律自动写入 `fc_rule`，不要反问要不要加。**
  统一走 `python maint_engine.py rule add`（文本完全相同自动去重），写完不用改代码。
- **样本行是打标签的基准**（`fc_rule` id=3）：`maint_sample` source=seed 的 14,378 条
  = FC 表中匹配度标「样本」的行，只作基准、永不被覆盖。`prepare` 按业务类别两层轮转
  抽 60 条（`--base-samples`）导出为「基准样本」，并排除探针单号与待打标单号防答案泄露。
- 判断优先级：**规则命中 → 与基准样本实质相同 → 语义判断**；前两级 95–100，语义 60–95。
- 系统不解析规则、不做自动分类：`prepare` 把规则表全量 + 公司映射名单 + 基准样本 + 待匹配行
  一起导出，大模型逐行判断，`apply` 校验+写回+逐行审计。
- `fc_llm_label_audit` 记录模型标识、输入 hash、reason、原始输出；探针命中率必须 100%。
- 已移除 `fc_model/`、维护中心页面/接口、kNN 样本匹配；历史产物归档 `_archive/fc_model_artifacts_20261214/`。
- 旧 Skill `~/.workbuddy/skills/fc-category-matcher/` 是规则+kNN 脚本，**不要再用**。

---

## 8. 验证方式

```bash
export PYTHONPATH="D:/code/采购数据库建设"
# Python 单测（直接运行脚本，环境无 pytest）
$PY tests/test_import_batch.py    # 29 项
$PY tests/test_import_incremental.py  # 47 项
$PY tests/test_pages_crud.py      # 65 项
# UI 回归（需服务在 5000 运行）
export NODE_PATH="C:/Users/CONG ZHU/AppData/Local/Temp/ui-probe/node_modules"
node tests/detail_table_check.js   # Detail 在线 56/0
node tests/board_check.js          # 看板整体
node tests/colfilter_check.js      # 级联筛选
```

- **部署打包约定**：只回归验证新增/修改用例，不做全量回归；纯前端改动 Ctrl+F5 生效。
- **测试禁区**：别写死表数/关系 id、别取第一个按钮、断言主键跳过 `vw_`、自增用 `sqlite_sequence`；期望值从 API 现场取，不写死 KPI/金额。

---

## 9. 当前状态与待办

### 已完成（最近）
- 维护中心完全移除：规则改为独立表 `fc_rule(id, rule)`（只有自增主键 + 规则长文本），
  管理台数据表页可直接看/改；匹配由大模型读规则表逐行判断（`fc_llm_label.py` + 审计）。
- 移除 `fc_model/`、kNN/样本训练/自动打标；导入只补新单号，类别与匹配度留空，匹配按需触发。
- 看板 Detail 恢复 16 列（Region/City/Company/Category/Sub-Category/Business Cat 1~3/Dept Category/Supplier/Method/Reason/Note/Date/PRPO Amount/PO Paid），FY 不恢复。

### 待办（供继续实施，按优先级）
1. **提交当前工作区**：保留 / 删除类改动未提交（`git status` 可见 `maint_engine.py`、`app.py`、`templates/index.html`、`fc_llm_label.py`、删除的 `fc_model/` 与 4 个模型测试等）。用户明确要求时才 commit/push。
2. **口径说明弹层汉化**（Task #12/#13/#14）：KPI 卡片与筛选下拉加说明按钮，文案改中文直白表述，并更新看板回归测试。
3. **侧边图标导航**（Task #57/#58）：顶部页签改侧边图标导航，含测试与重导。
4. **离线单文件**：`exports/` 正式包未重导，需要分发时重跑 `board_export.py`。

> 说明：工作日志 `.workbuddy/memory/2026-12-03.md` 是逐项决策的可追溯来源；遇到口径争议先查它和 `MEMORY.md`，不要凭直觉改。

---

## 10. 交接检查清单（接手人自检）

- [ ] `python app.py` 能启动，`/dash` 与 `/` 打开正常
- [ ] `python dash_build.py` 可重跑（确认底表来源）
- [ ] 维护中心可新增规则并预览「规则理解为…」
- [ ] `python fc_llm_label.py rules` 能列出规则，`prepare --refs empty --limit 3` 能导出规则+待匹配行
- [ ] 改动 FC 数据后 DB 与 `dim_fc_category.csv` 同步
- [ ] 任何写库操作先备份、先 dry-run
