# FC 匹配规则表（`fc_rule`）

## 表结构

```sql
CREATE TABLE fc_rule (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,   -- 自增主键
    rule TEXT NOT NULL                        -- 规则长文本（自然语言）
);
```

只有这两列。系统**不解析、不执行**规则：规则只是给大模型匹配时读的判断依据。

## 现有规则

| id | rule |
|---|---|
| 1 | 供应商名称包含「华晨宝马」时，是否厂家采购 = 是 |
| 2 | 供应商名称按「-」拆段后，任一段与公司映射表 dim_company_map.Company 的中文名或英文名完全一致（即内部公司）时，是否内部采购 = 是 |
| 3 | 样本行是打标签的基准：样本行指 maint_sample 中 source=seed 的 14378 条记录，对应 dim_fc_category 中任一匹配度列标为「样本」的行。给新行打标签时必须先比对基准样本，当新行的采购对象与业务场景与某条样本实质相同时，按该样本的标签取值，匹配度给 95-100，并在 reason 中注明参照的样本单号。基准样本自身的标签与匹配度不得改动。 |
| 4 | 公司自有车辆加油、油卡充值的采购（售后用车、试驾车、代步车、二手车部用车、抢修车的加油卡充值/油费/预存油卡，供应商为中国石化等加油站），业务子类别=车辆加油，业务类别=行政，保险类别=空，是否内部采购=否，是否厂家采购=否。排除：客户续保赠送、营销活动用的加油卡或京东E卡（属市场费用，不适用本规则）。 |

## 合法取值扩展表 `fc_legal_value`

规则要用、但库里还没出现过的标签值，必须先登记，否则打标时取值校验会拒写。

| label | value | note |
|---|---|---|
| 业务子类别 | 车辆加油 | 公司自有车辆加油（规则 #4 引入） |

```bash
python maint_engine.py legal list
python maint_engine.py legal add "业务子类别" "车辆加油"
```

## 怎么加规则（固定约定）

**用户口头给出的新规则，一律自动写入 `fc_rule`，不需要再问要不要加。** 统一走命令行入口：

```bash
python maint_engine.py rule list                    # 查看全部规则
python maint_engine.py rule add "条件 → 结论 的一句话"  # 新增（文本完全相同自动去重）
python maint_engine.py rule del 5                   # 按 id 删除
```

- `add` 会做去重：完全相同的文本不会重复插入，只返回已有 id。
- 写完规则不需要改任何代码：`fc_llm_label.py prepare` 每次都会读 `fc_rule` 全量带给大模型。

## 怎么看 / 怎么改

- **管理台**：数据表页左侧列表里的「匹配规则」，可直接查看和编辑 `rule` 文本。
- **对话**：直接说“规则表加一条：……”，我写入 `fc_rule`。
- **命令行**：`python maint_engine.py rule add "……"`（推荐，自带去重）。
- **SQL**：`INSERT INTO fc_rule(rule) VALUES('……')` / `UPDATE fc_rule SET rule='……' WHERE id=…`。

规则写法建议写成「条件 → 结论」的一句话，条件里写清按哪个字段判断（供应商名称 / 说明），
结论写清目标列与取值，例如：

> 说明包含「车险」且不含「财产险」时，保险类别 = 续保

## 匹配流程（大模型按规则打标）

说「匹配数据」「更新数据匹配」时：

1. `python fc_llm_label.py rules` —— 查看规则表全部规则
2. **规则理解自检**（每次匹配前跑，用来证明真的在读规则表）：
   ```bash
   python fc_llm_label.py challenge --run challenge_20261214 --out .workbuddy/challenge_20261214.json
   # 按临时规则作答 → 结果 JSON → 再 apply 同一 run_id
   python fc_llm_label.py apply --run challenge_20261214 --labels .workbuddy/challenge_result.json
   ```
   随机令牌只写在临时规则里，写死脚本答不出来；必须 3/3 通过，否则本次不匹配。
3. `python fc_llm_label.py prepare --refs @目标单号.txt --out .workbuddy/llm_prepare.json`
   - `--refs` 支持：逗号分隔单号 / `@文件`（每行一个）/ `empty`（自动取类别为空的行，配 `--limit`）
   - 导出的 JSON 含：`规则`（fc_rule 全量 id+rule）、`公司映射表`（dim_company_map.Company 名单）、
     `基准样本`（默认 60 条，按业务类别均衡抽样，含来源字段 + 标准标签）、
     待匹配行（目标行 + **盲校验行**，打乱顺序，每行只有单号/来源字段/指纹）、合法取值
   - `--base-samples N` 控制基准样本条数（0=不导出）
   - **盲校验行**：混入 5 条样本/手动行，但**不标记哪几行是校验行、也不给答案**，
     打标者只能逐行认真判断；校验行身份与答案由 `apply` 从数据库读取
4. 大模型逐行判断（优先级从高到低）：
   - 规则明确命中 → 按规则结论取值，匹配度 95–100，结果带 `rule_id`
   - 规则提到「公司映射表」→ 供应商名按 `-` 拆段，任一段与名单中中文名/英文名完全一致即命中
   - 与某条「基准样本」实质相同 → 按该样本的标准标签取值，匹配度 95–100，reason 注明样本单号
   - 都没覆盖 → 按说明/供应商语义判断（不看部门），取值必须来自合法取值，匹配度 60–95
   - 每行写 reason（命中规则写规则 id，参照样本写样本单号）
5. `python fc_llm_label.py apply --run 批次 --labels 结果.json`
   - 校验取值与输入指纹 → 只写回非「样本/手动/原始」行 → 写 `fc_llm_label_audit`
     （模型标识、输入 hash、reason、原始输出、时间）
   - **盲校验行命中率必须 100%，否则整批作废、一行都不写**
   - 本批没有任何校验行也会被拒绝（需 `--force` 才放行，不建议）
   - 结果 JSON 里不要写 `is_probe`：校验行身份只认数据库，自称不是探针也没用
6. `python fc_llm_label.py audit --run 批次` —— 查看审计证据链

## 导入新数据

导入 PRPO 后只把新单号补进 `dim_fc_category`（说明/供应商/提交日期），
**类别与匹配度留空**，等上面的匹配流程来填（`maint_engine.sync_new_fc_rows()`）。

## 已移除（2026-12-14）

- 维护中心页面与 `/api/maint/*` 全部接口
- `fc_model/` 整套模型（train/evaluate/predict/registry/audit/repair/reinfer）
- kNN / 训练样本 / 自动打标 / "立即维护" / "初始化训练样本"

历史产物归档在 `_archive/fc_model_artifacts_20261214/`；`maint_sample`(14,378 行) 与
`maint_log` 仅作历史存档，系统不再写入、不参与任何匹配。

## 样本行 = 打标签的基准（2026-12-14 起）

- 样本行 = `maint_sample` 中 `source='seed'` 的 **14,378** 条，对应 `dim_fc_category` 里
  任一匹配度列标为「样本」的行。
- 它们**只作基准，不改动**：`fc_llm_label.py apply` 会跳过（`is_protected`），
  也不参与写回。
- 新行打标时优先向基准样本靠拢：`prepare` 按业务类别均衡抽 60 条基准样本喂给大模型，
  实质相同的行直接沿用样本标签，匹配度 95–100，并在 reason 里写明参照的样本单号。
- 抽样会排除探针单号与待打标单号，确保校验有效。

## 怎么证明「真的是大模型在打标」（三道硬关卡）

1. **脚本里没有分类能力**：`fc_llm_label.py` 不 import 任何模型、不跑相似度、不解析规则，
   只能导出数据和校验结果；标签值只能来自大模型提交的 JSON（可 grep 验证）。
2. **盲校验行**：每批混入 5 条样本/手动行，不告诉打标者哪几行是校验行、也不给答案；
   `apply` 从数据库读答案核对，命中率不到 100% 就整批作废、一行不写。
   结果 JSON 里自称 `is_probe:false` 无效——校验行身份只认数据库。
3. **规则冷启动挑战**：`challenge` 随机生成令牌，造一条只在本批生效的临时规则
   （令牌 → 标签的映射），合成 3 行数据。令牌写死脚本不可能预知，答对 3/3 才能说明
   它真的读了规则表里的自然语言并据此判断。定时任务每周先跑这一步。

**诚实边界**：执行者若拥有本机 shell 全权，理论上总能写脚本冒充。上面三道关卡做到的是
「作弊成本极高 + 必留痕迹 + 事后可查」：审计表存模型标识、输入指纹、reason、原始输出；
挑战答错或校验行不过就会被拒绝。要 100% 依赖外部证明，需要走带 request_id/计费日志的
真实 LLM API，本地会话拿不到这类凭证。
