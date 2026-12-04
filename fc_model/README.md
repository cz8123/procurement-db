# FC 业务类别 / 部门类别分类模型 — 工程化运行手册

把原先「每次实时读库、无评估、无版本」的匹配原型，工程化为**训练 → 验证 → 服务 → 版本管理**四段可复现流水线。

## 为什么这样设计（关键决策）

| 原型的问题 | 工程化做法 |
|---|---|
| 特征/规则在 `match_fc.py` 与 `maint_engine.py` 各一份，会漂移 | **单一真相源**：一律调用生产 `maint_engine` 的 `feature_of`/`apply_rules`/`judge_fc_cat2`，不复制第三份 |
| 每次读实时库，结果随标注变化不可复现 | 训练产出**自包含冻结快照**（gzip），推理只读快照不读库 |
| 全库训练又全库预测，自匹配虚高 | holdout 按单号哈希切分，**索引只用 train 部分**，holdout 全程不参与训练 |
| 拿推断值当训练标签会循环论证 | 训练/评估**只用权威标注行**（匹配度1 = 样本/手动，14378 行） |
| 无基线，不知道是否真的有用 | 每个目标都对比**多数类基线**，报告 lift |
| 无版本、无法回滚 | manifest 记录数据/代码/规则三重指纹；激活/回滚只切指针，工件不删 |

一句话：**同一工件 → 同一索引 → 同一结果**，且每次晋升都有评估证据。

## 环境

- Python：`C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe`
- 依赖：仅标准库（无 sklearn/numpy）；数据库只读，不修改 `procurement.db`
- 统一入口：`python -m fc_model <命令>`（在 `D:/code/采购数据库建设` 下运行）

## 四个流程

### 1. 训练（冻结快照）

```bash
python -m fc_model train --activate
# 指定版本标签：python -m fc_model train --version v20261203_baseline --activate
```

产出 `fc_model/artifacts/<version>/`：
- `snapshot.json.gz`：14378 权威样本的供应商/说明/四类别 + 规则 + 公司映射
- `manifest.json`：版本、时间、数据指纹、代码指纹、规则指纹、规模

**代码指纹变化后必须重训**：改了 `maint_engine.py` 或 `fc_model/model.py`，旧工件即过期。

### 2. 验证（holdout + 基线）

```bash
python -m fc_model evaluate                      # 评估激活版本
python -m fc_model evaluate --version v_xxx      # 指定版本
python -m fc_model evaluate --train-first        # 训练并评估（自检用）
```

产出 `eval.json`（同时摘要写回 manifest）：每个目标的准确率、覆盖率、多数类基线与 lift、混淆 Top5、置信度分桶校准。

### 3. 版本管理（晋升/回滚）

```bash
python -m fc_model registry list                 # 列出所有版本、激活态、评分
python -m fc_model registry activate v_xxx       # 晋升（有门槛）
python -m fc_model registry activate v_xxx --force
python -m fc_model registry rollback             # 回退到上一版本
python -m fc_model registry inspect v_xxx        # 查看 manifest + eval
```

**晋升门槛**：新版本业务类别1准确率低于当前激活版本时拒绝晋升，除非 `--force`。回滚只切 `ACTIVE` 指针，不删任何工件。

### 4. 服务（推理）

```bash
# 单条
python -m fc_model predict --supplier "华晨宝马汽车有限公司" --desc "采购"
# 批量：输入 JSON（单条 dict 或数组），字段 供应商名称/说明/部门
python -m fc_model predict --input rows.json --out result.json
```

### 5. 复核（audit，只读）

用冻结模型回头审视库内 `dim_fc_category` 的已有标记，找出结构异常与口径分歧。**不改任何数据**。

```bash
python -m fc_model audit                          # 全量，报告写入激活版本工件目录
python -m fc_model audit --max-rows 500           # 一致性层抽样 500 行（快）
python -m fc_model audit --out-dir ./audit_out    # 指定输出目录
```

产出 `audit.json`（三层报告）+ `audit_suspects.csv`（可疑清单，供人工确认）：

- **1 规范合规**（确定问题）：类别/匹配度交叉异常、孤立匹配度、匹配度非法取值（残留旧文字）、百分比越界、样本行未标"样本"。
- **2 业务类别2专项**（确定问题）：保险类 `赠送/续保` 与说明字眼不符、保险类孤立匹配度2。
- **3 模型一致性**（**仅线索，非错误判定**）：对推断行（匹配度1 为百分比）用冻结模型重预测，给一致率与冲突分布。样本/手动行是训练来源，不参与（自匹配无意义）。冲突按 rule 源 / knn 源分层——rule 源（确定性规则）优先看。

> 注意：kNN 匹配度是 `min(0.95)` 封顶的**排序分、不是概率**，不能当置信阈值；跨口径一致率差异不等于标记错误，需人工抽检确认。

Python API：

```python
from fc_model.serve import load_model, predict, predict_rows
model = load_model()                       # 激活版本；load_model("v_xxx") 指定
out = predict(model, {"供应商名称": "...", "说明": "...", "部门": "..."})
```

**输入契约**：dict 或 dict 列表，`供应商名称`（必填其一）、`说明`、`部门`。
**输出契约**：`业务类别1/2/3`、`部门类别` + 各自 `匹配度N`/`部门匹配度` + `_sources`（每字段来源：rule/knn/none）+ `version` + `model_code_fingerprint`。空输入安全返回全空，非法输入抛 `TypeError`。

## 当前基线（`v20261203_baseline`，2026-12-03）

holdout 2890 行（切分 11488/2890，互斥）：

| 目标 | 准确率 | 覆盖率 | 多数类基线 | lift |
|---|---|---|---|---|
| 业务类别1 | 0.741 | 0.999 | 0.159 | +0.582 |
| 业务类别2 | 1.000 | 1.000 | 0.878 | +0.122 |
| 业务类别3 | 1.000 | 1.000 | 1.000 | 0.000（规则全集仅2类，基线即上限） |
| 部门类别 | 0.815 | 0.999 | 0.275 | +0.539 |

## 标记复核发现（2026-12-03，见 `audit.json`）

对库内 46321 行全量复核，其中推断行 31943 行参与一致性层：

| 层 | 发现 | 性质 |
|---|---|---|
| 规范合规 | 原 **491 行孤立匹配度2**（业务类别2 空、匹配度2=100.0%）| 已于 12-03 14:02 修正清空；复核后该层为 0 |
| 类别2专项 | **1 行**保险类"续保"与说明字眼不符（非车险新规说明）| 该行是**样本行**（匹配度1/2、部门匹配度均为「样本」），按用户要求保留不动 |
| 一致性 | 业务类别2/3、部门类别一致率 ≥0.9876；业务类别1 一致率 0.647（11248 条冲突） | 线索：类别1 历史推断多为细分类，模型重预测偏大类，跨口径差异 |

`audit_suspects.csv` 当前仅保留 **1 行样本边界提示 + Top30 模型冲突线索**（确定问题已修完）。修正明细见 `artifacts/v20261203_baseline/repair_log.csv`（491 行），数据库与 CSV 已同步，备份为 `.bak_auditfix_20261203_140226`。一致性冲突仅为抽检线索，非错误清单。公共脚本已修复 per-target「推断行数」重复计数（此前类别1 显示 43192，现统一为 31943）。

回归：`tests/test_fc_model.py` 34/0、`tests/test_fc_audit.py` 20/0；全量 audit 已按修复后脚本重跑。

**可复现性修复（12-03）**：`model.match_index` 原先直接遍历 `set(features)` 并用 `Counter.most_common(k)`，票数相同时候选顺序受 `PYTHONHASHSEED` 影响，导致两次全量复核冲突数一度差 1（11301/11302）。已改为按词排序遍历，并以 `(-票数, 类别名)` 显式排序截断候选；随后重训基线并连跑两次 audit，除「审计时间」外 JSON 完全一致（冲突数 11301），符合「同一工件→同一结果」。

### 按确定问题修正（repair）

```bash
python -m fc_model repair             # 预演：只打印待修正清单，不改任何文件
python -m fc_model repair --write      # 备份 DB+CSV 后写入，再重跑 audit
```

纪律：只修 audit 的**确定问题**（孤立匹配度2、保险类赠送/续保字眼不符）；**样本/手动行一律不动**（`maint_sample` 单号 + 任一匹配度为「样本/手动」的行）。数据库与 `dim_fc_category.csv` 同步写，写前各留 `.bak_auditfix_<时间戳>`；CSV 写失败自动回滚数据库备份。修正明细写 `artifacts/<version>/repair_log.csv`，可追溯。模型一致性冲突（线索）**不批量修**。

### 按当前模型重新推断（reinfer）

```bash
python -m fc_model reinfer                    # 预演：统计 31943 个非样本行将如何变化
python -m fc_model reinfer --write             # 备份后覆盖全部非样本行的四目标+四匹配度
python -m fc_model reinfer --write --version v_xxx
```

范围：**只保护样本行**（`maint_sample.source='seed'` 的单号 + 任一匹配度为「样本」的行）；手动、百分比、空标记等非样本行全部重推断。用冻结模型重预测并覆盖业务类别1/2/3、部门类别及各自匹配度，包含补漏标和清空模型空。**业务约束**：类别2只用于保险类赠送/续保；kNN 对非保险行给出的类别2候选属模型伪影，重推断时按**本次新推断的类别1**判断，非保险行清空业务类别2和匹配度2，不用库内旧类别1。DB+CSV 同步写，备份为 `.bak_reinfer_<tag>`，日志为 `artifacts/<version>/reinfer_log.csv` + `reinfer_summary.json`。**注意**：业务类别1可能从历史细分类变为模型大类，属预期口径变化。

**实际执行（2026-12-03）**：已在生产库按本口径重推断，覆盖 31,943 个非样本行、变更 32,346 个目标点（类别1 改值 11,248 / 匹配度更新 20,613 / 清空 82；类别2 补标 270 / 清空 132；类别3 不变；部门类别补标 1）。样本 14,378 行哈希写前写后完全一致。备份 `.bak_reinfer_guard_20261203`（DB 209MB + CSV 16MB），日志 `artifacts/v20261203_baseline/reinfer_log.csv`（32,346 行）+ `reinfer_summary.json`。重跑 audit：模型冲突线索从 11,301 归零，规范问题 0；类别2字眼不符 1（样本行，按要求保留）。

## 已知限制（勿当业务承诺）

1. **匹配度不是概率**：kNN 分被 `min(0.95)` 封顶，校准分桶显示「90-100%」桶实际准确率仅约 0.75。匹配度仅用于**排序/优先复核**，不可解释为置信概率。
2. **业务类别3 无 kNN 兜底**：仅由 `maint_rule` 确定性规则写入；规则未覆盖即留空，应补规则/公司映射而非调 kNN。
3. **评估只覆盖权威样本**：推断行是模型自身输出，不作 ground truth，避免循环论证；因此指标反映的是「在干净标注上的复现能力」，非全量业务准确率。
4. 类别1 主要混淆：餐厅→市场活动、车间耗材→脚垫、打印机→市场活动（见 `eval.json` 的 `top_confusions`）。提升方向是补这些类别的代表性样本与规则，而非调阈值。

## 回归测试

```bash
python tests/test_fc_model.py     # 34 项：训练/评估/可复现/版本/服务契约/边界
python tests/test_fc_audit.py     # 20 项：三层复核 + 端到端产出 + 计数不重复
python tests/test_fc_repair.py    # 修正脚本：样本/手动保护、DB+CSV 同步、备份与日志
python tests/test_fc_reinfer.py   # 重推断：按模型覆盖非样本行、只保护样本、同步与日志
```

测试在临时目录建独立 artifacts，只读真实库，不污染生产工件。相关既有回归：`tests/test_import_batch.py`（29）、`tests/test_import_incremental.py`（47）。

## 与旧 skill 的关系

`~/.workbuddy/skills/fc-category-matcher/scripts/match_fc.py` 是**外部文件匹配原型**（自包含、逐目标从全库建索引），保留给"给临时 xlsx/csv 打标签"的轻量场景。本工程化包是**可复现、可评估、可回滚**的正式流程；两者特征同源（都走 `maint_engine`），但训练标签口径不同（本包只用权威样本），结果不可直接对比数值。新项目优先用本包。
