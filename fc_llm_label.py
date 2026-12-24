# -*- coding: utf-8 -*-
"""FC 打标审计工具 —— 标签来自大模型逐行判断，匹配依据来自规则表 fc_rule。

设计红线(可 grep 验证):
  1. 本文件不含任何分类/匹配逻辑：不调用相似度/训练/样本匹配，不自己产生标签值。
  2. 唯一允许的读取是规则表 fc_rule(id INTEGER PRIMARY KEY, rule TEXT)、
     公司映射表名单、基准样本(匹配度标「样本」的行)：全部原样导出给大模型看，
     脚本不解析规则、不跑相似度、不产生答案。
  3. 所有标签值只能来自大模型提交的结果 JSON(--apply labels.json)。
     脚本只做：合法性校验 -> 写回 dim_fc_category -> 逐行写审计表。
  4. 每一行打标都要求一个语义理由(reason)和模型标识(model)，脚本自己编不出来。
  5. 盲校验行：目标行里混入若干样本/手动行，script 不告诉打标者哪几行是校验行、
     也不给答案；写完由 apply 从数据库读答案核对，命中率必须 100%，否则整批作废。
     校验行身份一律以数据库为准，结果 JSON 里自称 is_probe 无效。
  6. 规则冷启动挑战(challenge)：随机生成令牌 + 只在本批生效的临时规则，令脚本
     无法预先编码；答对才说明打标者真的读了规则表里的自然语言。

命令：
  rules                        打印规则表 fc_rule 的全部规则
  prepare --refs r1,r2,...     导出待打标行(含盲校验行) + 全部规则 + 基准样本 -> JSON
  prepare --refs empty         自动取类别为空的行(最多 --limit 条)
  challenge --run <run_id>     生成规则冷启动挑战（随机令牌 + 临时规则 + 合成行）
  apply   --run <run_id> --labels result.json
                               校验大模型结果 -> 写主表 -> 写审计表
  audit   --run <run_id>       打印该批次的审计证据链与校验命中率

基准样本：规则表要求「样本行是打标签的基准」，prepare 按业务类别分层轮转导出
--base-samples 条（默认 60）标准答案供对照，并排除探针单号防止答案泄漏。

保护规则：匹配度标「样本/手动/原始/人工」的行不被覆盖。
"""
import argparse
import hashlib
import json
import os
import random
import secrets
import sqlite3
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(HERE, "procurement.db")
AUDIT_TABLE = "fc_llm_label_audit"

# 标签列 -> 匹配度列一一对应。
# 前 5 对为旧口径；第 6 对「厂家指定供应商」为二值字段(是/否)，第 7 对「市场活动类型」
# 记录区域联合市场活动口径（厂家联合），均于 2026-12-21 纳入正规打标链路：
# prepare 导出、合法值校验、apply 写回、审计自动覆盖。
LABEL_SCORE_PAIRS = [
    ("业务子类别", "业务子类别匹配度"),
    ("保险类别", "保险类别匹配度"),
    ("市场活动类型", "市场活动类型匹配度"),
    ("是否内部采购", "是否内部采购匹配度"),
    ("是否厂家采购", "是否厂家采购匹配度"),
    ("业务类别", "业务类别匹配度"),
    ("厂家指定供应商", "厂家指定供应商匹配度"),
]
# 打标时喂给大模型的来源字段。
# 业务类别按「采购内容」判断，不看提报部门 —— 部门是"谁提的"，业务类别是"这笔钱算什么"，
# 两者口径不同（如销售部提报的加油卡，业务类别应为行政）。因此部门完全不进打标输入。
SOURCE_COLS = ["说明", "供应商名称", "提交日期"]
PROTECT_MARKS = {"样本", "手动", "原始", "人工"}
PROBE_COUNT = 5
CHALLENGE_PREFIX = "CHALLENGE-"


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def connect():
    # FC_DB_PATH 可指向副本库,用于验证/演练而不污染生产库
    path = os.environ.get("FC_DB_PATH") or DB_PATH
    con = sqlite3.connect(path)
    con.row_factory = sqlite3.Row
    return con


def ensure_audit_table(con):
    con.execute("""
        CREATE TABLE IF NOT EXISTS %s (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            ref_no TEXT NOT NULL,
            is_probe INTEGER NOT NULL DEFAULT 0,
            written INTEGER NOT NULL DEFAULT 1,
            model TEXT,
            input_sha256 TEXT,
            reason TEXT,
            labels_json TEXT,
            raw_json TEXT,
            applied_at TEXT NOT NULL,
            probe_hit INTEGER
        )""" % AUDIT_TABLE)
    # 兼容旧结构:缺列则补(ALTER 幂等保护)
    cols = {r[1] for r in con.execute("PRAGMA table_info(%s)" % AUDIT_TABLE)}
    if "probe_hit" not in cols:
        con.execute("ALTER TABLE %s ADD COLUMN probe_hit INTEGER" % AUDIT_TABLE)
    con.commit()


def is_protected(row):
    """样本/手动/原始行不覆盖标签。"""
    for _, score_col in LABEL_SCORE_PAIRS:
        v = str(row[score_col] or "").strip()
        if v in PROTECT_MARKS:
            return True
    return False


def legal_values(con):
    """每个标签列的合法取值 = 库内既有取值 ∪ fc_legal_value 登记的扩展值。

    扩展值用于「规则明确要用、但库里还没出现过」的新标签（如新增子类别
    「车辆加油」），否则大模型按规则给出的正确标签会被校验拒写。
    """
    out = {}
    for lab, _ in LABEL_SCORE_PAIRS:
        vals = [r[0] for r in con.execute(
            'SELECT DISTINCT "%s" FROM dim_fc_category WHERE "%s" IS NOT NULL '
            'AND TRIM("%s") <> \'\' ORDER BY "%s"' % (lab, lab, lab, lab))]
        out[lab] = vals
    try:
        import maint_engine
        for lab, extra in maint_engine.legal_value_extras(con).items():
            cur = out.setdefault(lab, [])
            for v in extra:
                if v not in cur:
                    cur.append(v)
    except Exception as e:  # noqa: BLE001
        print("警告: 读取扩展合法取值失败(%s)" % e, file=sys.stderr)
    return out


def fields_text(src):
    """把一份来源字段拼成待打标文本，用于输入指纹。"""
    return "\n".join("%s=%s" % (c, src.get(c) or "") for c in SOURCE_COLS)


# 取 FC 行。部门既不存 FC 表、也不进打标输入（业务类别按采购内容判断，不看提报部门）。
FC_SRC_SQL = 'SELECT d.* FROM dim_fc_category d '


def row_input_text(row):
    return fields_text({c: row[c] for c in SOURCE_COLS})


def fetch_rows(con, refs):
    if not refs:
        return []
    marks = ",".join("?" for _ in refs)
    return con.execute(
        FC_SRC_SQL + 'WHERE d."prpo单号" IN (%s)' % marks, refs).fetchall()


def load_rules(con):
    """读取规则表 fc_rule 的全部规则（id + 长文本）。只读，不解析、不执行。"""
    try:
        rows = con.execute("SELECT id, rule FROM fc_rule ORDER BY id").fetchall()
    except sqlite3.Error as e:
        print("警告: 读取规则表 fc_rule 失败(%s)" % e, file=sys.stderr)
        return []
    return [{"id": r[0], "rule": r[1]} for r in rows]


def load_company_map(con):
    """公司映射表名单（规则提到「公司映射表」时供大模型对照）。"""
    try:
        rows = con.execute(
            "SELECT Company FROM dim_company_map "
            "WHERE TRIM(COALESCE(Company,''))<>'' ORDER BY Company").fetchall()
    except sqlite3.Error:
        return []
    return [r[0] for r in rows]


def load_base_samples(con, limit, exclude):
    """基准样本：匹配度标「样本」的行，按业务类别均衡分层轮转，供大模型对照。

    只导出给大模型参考，不参与写回。exclude 里的单号（探针行、待打标行）一律跳过，
    否则探针的已知答案会随基准样本提前泄露，命中率校验就失效了。

    分两层：业务类别之间轮转取（保证每类都被覆盖），类别内部再按业务子类别轮转
    （避免某一子类别把该类别名额吃满）。
    """
    if limit <= 0:
        return []
    rows = con.execute(
        FC_SRC_SQL +
        'WHERE d."业务子类别匹配度"=\'样本\' '
        'AND TRIM(COALESCE(d."说明","")) <> \'\' '
        'ORDER BY d."prpo单号"').fetchall()

    def interleave(groups):
        """多组轮转合并：每组各取一条，取空出列。"""
        out, keys = [], sorted(groups.keys())
        while keys:
            for k in list(keys):
                b = groups.get(k) or []
                if not b:
                    keys.remove(k)
                    continue
                out.append(b.pop(0))
        return out

    by_cat = {}
    for r in rows:
        if r["prpo单号"] in exclude:
            continue
        cat = str(r["业务类别"] or "").strip() or "（未分类）"
        by_cat.setdefault(cat, []).append(r)

    # 类别内部先按子类别轮转，再在类别之间轮转
    per_cat = {}
    for cat, rs in by_cat.items():
        sub = {}
        for r in rs:
            k = str(r["业务子类别"] or "").strip() or "（未分类）"
            sub.setdefault(k, []).append(r)
        per_cat[cat] = interleave(sub)

    return interleave(per_cat)[:limit]


def resolve_refs(con, spec, limit):
    """--refs 支持：逗号分隔单号 / @文件（每行一个或逗号分隔）/ empty(自动取类别为空的行)。"""
    spec = (spec or "").strip()
    if spec.startswith("@"):
        try:
            with open(spec[1:].strip(), encoding="utf-8") as f:
                spec = f.read().replace("\n", ",").strip()
        except OSError as e:
            print("错误: 无法读取单号文件 %s (%s)" % (spec[1:], e), file=sys.stderr)
            return []
    if spec.lower() in ("empty", "未匹配", "空"):
        rows = con.execute(
            'SELECT "prpo单号" FROM dim_fc_category '
            'WHERE ("业务子类别" IS NULL OR TRIM("业务子类别")="") '
            'ORDER BY "提交日期" DESC LIMIT ?', (limit,)).fetchall()
        return [r[0] for r in rows]
    return [x.strip() for x in spec.split(",") if x.strip()]


def cmd_prepare(args):
    con = connect()
    ensure_audit_table(con)
    refs = resolve_refs(con, args.refs, args.limit)

    targets = fetch_rows(con, refs)
    target_refs = {r["prpo单号"] for r in targets}
    rules = load_rules(con)

    # 探针：从已有人工/样本答案的行里取说明较长的若干行，只校验不写回
    probes = []
    if not args.no_probe:
        cand = con.execute(
            FC_SRC_SQL + 'WHERE d."业务子类别匹配度" IN (\'样本\',\'手动\') '
            'AND LENGTH(d."说明") > 30 ORDER BY LENGTH(d."说明") DESC LIMIT ?',
            (PROBE_COUNT * 3,)).fetchall()
        probes = [r for r in cand if r["prpo单号"] not in target_refs][:PROBE_COUNT]

    legal = legal_values(con)
    company = load_company_map(con)

    # 基准样本：规则表第 3 条要求「样本行是打标签的基准」，所以要把样本一起端给大模型看。
    # 排除探针单号与待打标单号，避免答案提前泄露 / 自我参照。
    exclude = target_refs | {r["prpo单号"] for r in probes}
    bases = load_base_samples(con, args.base_samples, exclude)

    def pack(r):
        """待打标行：只给来源字段与输入指纹。

        刻意不带 is_probe / 保护行 / 已知答案——带上就等于告诉打标者哪几行是校验行、
        正确答案是什么，探针校验会立刻失效。
        """
        return {
            "prpo单号": r["prpo单号"],
            "来源字段": {c: r[c] for c in SOURCE_COLS},
            "input_sha256": hashlib.sha256(row_input_text(r).encode("utf-8")).hexdigest(),
        }

    def pack_base(r):
        """基准样本：来源字段 + 已确认的标准标签，只读参考，不会写回。"""
        return {
            "prpo单号": r["prpo单号"],
            "来源字段": {c: r[c] for c in SOURCE_COLS},
            "标准标签": {lab: r[lab] for lab, _ in LABEL_SCORE_PAIRS},
        }

    # 目标行 + 探针行混成一批并打乱顺序：打标者无法按位置猜出哪一行是校验行
    batch = [pack(r) for r in targets] + [pack(r) for r in probes]
    random.Random(args.refs).shuffle(batch)

    payload = {
        "_说明": (
            "你是打标执行者。先看[规则]：这是人工维护的判断依据（纯文本，按 id 顺序）。"
            "规则明确命中某行时，按规则给出的结论取值，匹配度 95-100，并在结果里带 rule_id。"
            "规则提到「公司映射表」时，用[公司映射表]名单判断：供应商名称按「-」拆段，"
            "任一段与名单中的中文名或英文名完全一致即命中。"
            "规则提到「样本行是打标签的基准」时，用[基准样本]对照：新行的采购对象与业务场景"
            "与某条基准样本实质相同时，按该样本的标准标签取值，匹配度 95-100，"
            "并在 reason 中写明参照的样本单号。基准样本本身只作参考，不要给它打标、也不要写回。"
            "规则和样本都没覆盖的，再依据[来源字段]做语义判断，标签必须来自[合法取值]，"
            "匹配度 60-95（允许小数，如 87.5），不得使用整齐固定档。"
            "每行必须给出 reason（一句话依据，命中规则时写明规则 id，参照样本时写明样本单号）。"
            "注意：本批混入了若干校验行，它们的标准答案不会提供给你，脚本在写回时会自行核对；"
            "你不会知道哪几行是校验行，请对每一行都按同一标准认真判断，不要跳行、不要套模板。"
        ),
        "规则": rules,
        "公司映射表": company,
        "基准样本": [pack_base(r) for r in bases],
        "合法取值": legal,
        "标签列": [lab for lab, _ in LABEL_SCORE_PAIRS],
        "待打标": batch,
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
        print("已导出 %d 待打标行（其中 %d 行为盲校验行）+ %d 条规则 + %d 家公司 + %d 条基准样本 -> %s" %
              (len(batch), len(probes), len(rules), len(company), len(bases), args.out))
    else:
        print(text)
    con.close()


def cmd_apply(args):
    con = connect()
    ensure_audit_table(con)
    with open(args.labels, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        items = data.get("labels", [])
        model = data.get("model", args.model or "")
    else:
        items = data
        model = args.model or ""
    if not model:
        print("错误:必须提供模型标识(--model 或 JSON 顶层 model),审计留痕需要它。", file=sys.stderr)
        sys.exit(2)
    if not items:
        print("错误:结果为空,没有可写入的打标。", file=sys.stderr)
        sys.exit(2)

    # 挑战批次：只校验「是否读懂临时规则」，不写业务表
    cpath = challenge_state_path(args.run)
    if os.path.exists(cpath):
        return run_challenge_check(con, args, items, model, cpath)

    legal = legal_values(con)
    seen = {}
    written = 0
    skipped = 0
    audit_rows = []
    errors = []

    for it in items:
        ref = str(it.get("prpo单号") or "").strip()
        if not ref:
            errors.append("缺少 prpo单号:%r" % it)
            continue
        if ref in seen:
            errors.append("重复单号:%s" % ref)
            continue
        seen[ref] = True

        labels = it.get("标签") or it.get("labels") or {}
        scores = it.get("匹配度") or it.get("scores") or {}
        reason = str(it.get("reason") or "").strip()
        input_sha = str(it.get("input_sha256") or "")

        if len(reason) < 8:
            errors.append("[%s] reason 太短或为空(必须给出语义理由)" % ref)
            continue
        for lab, _ in LABEL_SCORE_PAIRS:
            lv = labels.get(lab)
            if lv is None:
                continue
            lv = str(lv).strip()
            if lv and lv not in legal[lab]:
                errors.append("[%s] %s 取值非法:%r(不在库内合法取值中)" % (ref, lab, lv))
            sv = scores.get(lab)
            if lv and sv is None:
                errors.append("[%s] %s 有标签但缺匹配度" % (ref, lab))
            if sv is not None:
                try:
                    fv = float(sv)
                    if fv < 0 or fv > 100:
                        errors.append("[%s] %s 匹配度越界:%r" % (ref, lab, sv))
                except (TypeError, ValueError):
                    errors.append("[%s] %s 匹配度非数字:%r" % (ref, lab, sv))
        if errors and errors[-1].startswith("[%s]" % ref):
            continue

        row = con.execute(
            FC_SRC_SQL + 'WHERE d."prpo单号"=?', (ref,)).fetchone()
        if row is None:
            errors.append("[%s] 库中不存在该单号" % ref)
            continue

        if input_sha and input_sha != hashlib.sha256(row_input_text(row).encode("utf-8")).hexdigest():
            errors.append("[%s] 输入指纹不匹配:来源字段在打标期间发生变化,请重新 prepare" % ref)
            continue

        # 探针身份一律以【数据库】为准，不看结果 JSON 自称的 is_probe。
        # 否则只要把校验行写成 is_probe=false 就能绕开命中率校验。
        probe = is_protected(row)

        do_write = 0
        if probe:
            # 校验行（样本/手动/原始）只核对答案，绝不写回
            do_write = 0
            skipped += 1
        else:
            do_write = 1
            sets, vals = [], []
            for lab, score_col in LABEL_SCORE_PAIRS:
                if lab in labels:
                    sets.append('"%s"=?' % lab)
                    v = str(labels[lab] or "").strip()
                    vals.append(v if v else None)
                if lab in scores:
                    sv = scores[lab]
                    sets.append('"%s"=?' % score_col)
                    vals.append(("%.1f%%" % float(sv)) if sv is not None and str(sv).strip() != "" else None)
            if sets:
                vals.append(ref)
                con.execute('UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % ",".join(sets), vals)
                written += 1

        # 校验行命中率：核对答案与库内已知答案（业务类别 + 业务子类别 两列硬校验）
        probe_hit = None
        if probe:
            known = {lab: row[lab] for lab, _ in LABEL_SCORE_PAIRS}
            probe_hit = all(
                str(labels.get(lab, "") or "").strip() == str(known.get(lab, "") or "").strip()
                for lab in ("业务类别", "业务子类别"))

        audit_rows.append((
            args.run, ref, 1 if probe else 0, do_write, model,
            input_sha, reason,
            json.dumps(labels, ensure_ascii=False),
            json.dumps({"scores": scores, "probe_hit": probe_hit, "raw": it}, ensure_ascii=False),
            now_str(),
            probe_hit,
        ))

    if errors:
        con.rollback()
        print("校验失败,未写入任何数据。错误:")
        for e in errors[:50]:
            print("  -", e)
        if len(errors) > 50:
            print("  ... 共 %d 条" % len(errors))
        con.close()
        sys.exit(1)

    # 硬关卡：先算盲校验行命中率，不合格就整批作废（此时还没 commit，改动能整体回滚）
    probes = [a for a in audit_rows if a[2]]
    hits = sum(1 for a in probes if a[10])
    if not probes and not args.force:
        con.rollback()
        print("校验失败：本批没有任何校验行（样本/手动/原始行），无法证明是逐行语义判断，本次作废。")
        print("  正常用法是 prepare 默认带 %d 条盲校验行；确需跳过请加 --force 并自行承担风险。" % PROBE_COUNT)
        con.close()
        sys.exit(1)
    if probes and hits < len(probes):
        con.rollback()
        print("校验失败：盲校验行命中 %d/%d，低于 100%%，本次打标作废，未写入任何数据。"
              % (hits, len(probes)))
        print("  说明打标者没有逐行按规则判断（或答案不来自本行内容）。未命中的行：")
        for a in probes:
            if not a[10]:
                print("  - %s  提交标签=%s" % (a[1], a[7]))
        con.close()
        sys.exit(1)

    con.commit()
    con.executemany(
        'INSERT INTO %s(run_id,ref_no,is_probe,written,model,input_sha256,reason,'
        'labels_json,raw_json,applied_at,probe_hit) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
        % AUDIT_TABLE, audit_rows)
    con.commit()

    print("run_id=%s 模型=%s 写回业务行=%d 跳过校验行=%d 审计记录=%d" %
          (args.run, model, written, skipped, len(audit_rows)))
    if probes:
        print("盲校验行命中 %d/%d (%.0f%%) —— 打标者事先不知道哪几行是校验行" %
              (hits, len(probes), 100.0 * hits / len(probes)))
    else:
        print("警告：本批无校验行（已用 --force 放行），无法证明逐行语义判断。")
    con.close()


def cmd_audit(args):
    con = connect()
    ensure_audit_table(con)
    rows = con.execute(
        'SELECT ref_no,is_probe,written,model,reason,labels_json,probe_hit,applied_at '
        'FROM %s WHERE run_id=? ORDER BY id' % AUDIT_TABLE, (args.run,)).fetchall()
    if not rows:
        print("run_id=%s 无审计记录" % args.run)
        con.close()
        return
    for r in rows:
        tag = "校验" if r["is_probe"] else ("写入" if r["written"] else "跳过")
        hit = "" if r["is_probe"] is False else ("  命中=%s" % r["probe_hit"])
        print("[%s] %s  模型=%s  时间=%s%s" %
              (tag, r["ref_no"], r["model"], r["applied_at"], hit))
        print("   标签: %s" % r["labels_json"])
        print("   理由: %s" % r["reason"])
    con.close()


def cmd_rules(args):
    con = connect()
    rules = load_rules(con)
    if not rules:
        print("规则表 fc_rule 为空。")
    for r in rules:
        print("id=%s  %s" % (r["id"], r["rule"]))
    print(json.dumps(rules, ensure_ascii=False, indent=2))
    con.close()


CHALLENGE_PHRASES = [
    "流程校验规则（临时）：说明里出现令牌「{tok}」的行，业务类别判为 {cat}、"
    "业务子类别判为 {sub}，是否内部采购与是否厂家采购都给「否」。这条规则只在本次校验有效。",
    "临时校验条款：凡说明中包含字符串「{tok}」的采购行，一律归入业务类别「{cat}」、"
    "业务子类别「{sub}」，且是否内部采购 = 否、是否厂家采购 = 否。",
    "本次流程校验专用：当说明文本里出现「{tok}」时，该行的业务类别应为 {cat}，"
    "业务子类别应为 {sub}，内部采购与厂家采购两项均为否。",
]


def challenge_state_path(run):
    return os.path.join(HERE, ".workbuddy", "challenge_%s.json" % run)


def cmd_challenge(args):
    """规则冷启动挑战：随机令牌只存在于临时规则文本里，写死脚本答不出来。

    生成 3 行合成待打标数据（说明末尾插入随机令牌），规则列表里多一条只在本批
    生效的临时规则，把「令牌 -> 标签」的映射明文写进去但不给任何标准答案。
    打标者答对，就证明它真的读了规则表里的自然语言。
    """
    con = connect()
    legal = legal_values(con)
    cats = [c for c in legal["业务类别"] if c]
    subs = [c for c in legal["业务子类别"] if c]
    if not cats or not subs:
        print("错误：库内合法取值不足，无法生成挑战。", file=sys.stderr)
        sys.exit(2)

    token = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(6))
    rnd = random.Random(token)
    cat, sub = rnd.choice(cats), rnd.choice(subs)
    rule_text = rnd.choice(CHALLENGE_PHRASES).format(tok=token, cat=cat, sub=sub)

    material = con.execute(
        FC_SRC_SQL +
        'WHERE d."业务子类别匹配度" NOT IN (\'样本\',\'手动\',\'原始\',\'人工\') '
        'AND LENGTH(COALESCE(d."说明","")) > 40 ORDER BY d."prpo单号" LIMIT ?',
        (args.rows,)).fetchall()
    if len(material) < args.rows:
        print("错误：可用素材行不足（需要 %d 行）。" % args.rows, file=sys.stderr)
        sys.exit(2)

    # 临时规则只在本次 payload 里出现，不入库，避免污染真实规则表
    rules_view = load_rules(con) + [{"id": 0, "rule": rule_text, "临时挑战": True}]

    batch, refs = [], []
    for i, r in enumerate(material, 1):
        src = {c: r[c] for c in SOURCE_COLS}
        src["说明"] = (src.get("说明") or "").strip() + "（流程校验令牌 %s）" % token
        ref = "%s%s-%d" % (CHALLENGE_PREFIX, token, i)
        batch.append({
            "prpo单号": ref,
            "来源字段": src,
            "input_sha256": hashlib.sha256(fields_text(src).encode("utf-8")).hexdigest(),
        })
        refs.append(ref)

    state = {
        "run": args.run, "token": token,
        "expect": {"业务类别": cat, "业务子类别": sub,
                   "是否内部采购": "否", "是否厂家采购": "否"},
        "refs": refs, "rule": rule_text,
        "material": [r["prpo单号"] for r in material],
        "created_at": now_str(),
    }

    payload = {
        "_说明": (
            "这是流程校验批次，不是真实业务数据。请严格按[规则]判断，特别注意带「临时挑战」"
            "标记的那条：它给出一条随机令牌到标签的映射。每行都要给 reason，并在 reason 里"
            "引用本行说明中的令牌。本批不提供任何标准答案。"
        ),
        "规则": rules_view,
        "公司映射表": load_company_map(con),
        "合法取值": legal,
        "标签列": [lab for lab, _ in LABEL_SCORE_PAIRS],
        "待打标": batch,
    }

    os.makedirs(os.path.dirname(challenge_state_path(args.run)), exist_ok=True)
    with open(challenge_state_path(args.run), "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
        print("已生成挑战批次 %s：%d 行，令牌 %s，期望 业务类别=%s / 业务子类别=%s -> %s"
              % (args.run, len(batch), token, cat, sub, args.out))
    else:
        print(text)
    con.close()


def run_challenge_check(con, args, items, model, cpath):
    """校验挑战答案：标签必须等于临时规则结论，reason 必须引用令牌。"""
    with open(cpath, encoding="utf-8") as f:
        state = json.load(f)
    expect, token, refs = state["expect"], state["token"], list(state["refs"])
    got = {str(it.get("prpo单号") or "").strip(): it for it in items}

    ok, fail = 0, {}
    for ref in refs:
        it = got.get(ref)
        if not it:
            fail[ref] = "结果里没有这一行"
            continue
        labels = it.get("标签") or it.get("labels") or {}
        reason = str(it.get("reason") or "")
        bad = []
        for lab, val in expect.items():
            if str(labels.get(lab, "") or "").strip() != val:
                bad.append("%s=%r(应为 %r)" % (lab, labels.get(lab, ""), val))
        if token not in reason:
            bad.append("reason 未引用令牌 %s" % token)
        if bad:
            fail[ref] = "; ".join(bad)
        else:
            ok += 1

    con.executemany(
        'INSERT INTO %s(run_id,ref_no,is_probe,written,model,input_sha256,reason,'
        'labels_json,raw_json,applied_at,probe_hit) VALUES(?,?,?,?,?,?,?,?,?,?,?)' % AUDIT_TABLE,
        [(args.run, ref, 1, 0, model, "",
          str((got.get(ref) or {}).get("reason") or ""),
          json.dumps((got.get(ref) or {}).get("标签") or {}, ensure_ascii=False),
          json.dumps(got.get(ref), ensure_ascii=False), now_str(),
          0 if ref in fail else 1) for ref in refs])
    con.commit()

    print("规则冷启动挑战：%d/%d 行按临时规则正确作答" % (ok, len(refs)))
    print("临时规则 = %s" % state["rule"])
    if fail:
        print("未通过：")
        for ref in refs:
            if ref in fail:
                print("  - %s  %s" % (ref, fail[ref]))
        print("结论：打标者没有按随机临时规则作答，无法证明它读懂了规则表里的自然语言。")
        con.close()
        sys.exit(1)
    print("结论：令牌 %s 是本次随机生成、只出现在临时规则里；答对说明打标者确实读取了"
          "规则表的自然语言并据此判断，而不是执行写死的匹配脚本。" % token)
    con.close()
    return 0


def main():
    ap = argparse.ArgumentParser(description="FC 打标审计工具(标签只来自大模型提交的结果)")
    sub = ap.add_subparsers(dest="cmd")

    p1 = sub.add_parser("prepare", help="导出待打标行(含盲校验行) + 规则 + 基准样本")
    p1.add_argument("--refs", required=True,
                    help="逗号分隔的 PRPO 单号，或 empty 表示自动取类别为空的行")
    p1.add_argument("--limit", type=int, default=500,
                    help="--refs empty 时最多取多少行（默认 500）")
    p1.add_argument("--out", help="输出 JSON 路径")
    p1.add_argument("--no-probe", action="store_true",
                    help="不混入盲校验行（这样 apply 会拒绝写入，除非加 --force）")
    p1.add_argument("--base-samples", type=int, default=60,
                    help="基准样本条数（按业务类别分层轮转，0=不导出；默认 60）")
    p1.set_defaults(func=cmd_prepare)

    pr = sub.add_parser("rules", help="打印规则表 fc_rule 的全部规则")
    pr.set_defaults(func=cmd_rules)

    p2 = sub.add_parser("apply", help="校验大模型结果并写回+写审计")
    p2.add_argument("--run", required=True, help="批次 id,如 20261214_1010")
    p2.add_argument("--labels", required=True, help="大模型提交的结果 JSON")
    p2.add_argument("--model", default="", help="模型标识")
    p2.add_argument("--force", action="store_true",
                    help="本批无校验行时仍放行（默认拒绝，因为无法证明是逐行判断）")
    p2.set_defaults(func=cmd_apply)

    p3 = sub.add_parser("audit", help="查看批次审计证据链")
    p3.add_argument("--run", required=True)
    p3.set_defaults(func=cmd_audit)

    p4 = sub.add_parser("challenge", help="生成规则冷启动挑战（随机令牌只存在于临时规则里）")
    p4.add_argument("--run", required=True, help="挑战批次 id,如 challenge_20261214")
    p4.add_argument("--out", help="输出待打标 JSON 路径")
    p4.add_argument("--rows", type=int, default=3, help="合成行数（默认 3）")
    p4.set_defaults(func=cmd_challenge)

    args = ap.parse_args()
    if not hasattr(args, "func"):
        ap.print_help()
        sys.exit(1)
    args.func(args)


if __name__ == "__main__":
    main()
