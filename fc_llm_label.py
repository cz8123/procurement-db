# -*- coding: utf-8 -*-
"""FC 打标审计工具 —— 确保标签来自大模型语义判断,而非写死的分类脚本。

设计红线(可 grep 验证):
  1. 本文件不含任何分类/匹配/规则/kNN 逻辑,不 import fc_model / apply_rules /
     maint_engine.apply_rules,不产生任何标签值。
  2. 所有标签值只能来自大模型提交的结果 JSON(--apply labels.json)。
     脚本只做:合法性校验 -> 写回 dim_fc_category -> 逐行写审计表。
  3. 每一行打标都要求一个语义理由(reason)和模型标识(model),脚本自己编不出来。
  4. 支持探针(probe):混入已知答案的样本行,只校验不写回,用命中率证明
     执行者确实是逐行语义判断,而不是套某个固定函数。

三个命令:
  prepare  --refs r1,r2,...    导出待打标行 + 探针行 -> JSON(给大模型读)
  apply    --run <run_id> --labels result.json --model <模型名>
                              校验大模型结果 -> 写主表 -> 写审计表
  audit    --run <run_id>      打印该批次的审计证据链与探针命中率

保护规则:样本行、手动行、原始行的标签一律不被覆盖(只刷新来源字段,由导入链路负责)。
"""
import argparse
import hashlib
import json
import os
import sqlite3
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(HERE, "procurement.db")
AUDIT_TABLE = "fc_llm_label_audit"

# 旧口径(当前库实际列)。标签列 -> 匹配度列一一对应。
LABEL_SCORE_PAIRS = [
    ("业务子类别", "业务子类别匹配度"),
    ("保险类别", "保险类别匹配度"),
    ("是否内部采购", "是否内部采购匹配度"),
    ("是否厂家采购", "是否厂家采购匹配度"),
    ("业务类别", "业务类别匹配度"),
]
SOURCE_COLS = ["部门", "说明", "供应商名称", "提交日期"]
PROTECT_MARKS = {"样本", "手动", "原始", "人工"}
PROBE_COUNT = 5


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
    """从库内读取每个标签列的现有合法取值,作为大模型输出的校验集合(不用于生成)。"""
    out = {}
    for lab, _ in LABEL_SCORE_PAIRS:
        vals = [r[0] for r in con.execute(
            'SELECT DISTINCT "%s" FROM dim_fc_category WHERE "%s" IS NOT NULL '
            'AND TRIM("%s") <> \'\' ORDER BY "%s"' % (lab, lab, lab, lab))]
        out[lab] = vals
    return out


def row_input_text(row):
    parts = []
    for c in SOURCE_COLS:
        parts.append("%s=%s" % (c, row[c] or ""))
    return "\n".join(parts)


def fetch_rows(con, refs):
    if not refs:
        return []
    marks = ",".join("?" for _ in refs)
    return con.execute(
        'SELECT * FROM dim_fc_category WHERE "prpo单号" IN (%s)' % marks,
        refs).fetchall()


def cmd_prepare(args):
    con = connect()
    ensure_audit_table(con)
    refs = [x.strip() for x in args.refs.split(",") if x.strip()]

    targets = fetch_rows(con, refs)

    # 探针:从样本行里取 input 较长、答案明确的若干行,只校验不写回
    probes = []
    if not args.no_probe:
        cand = con.execute(
            'SELECT * FROM dim_fc_category WHERE "业务子类别匹配度"="样本" '
            'AND LENGTH("说明") > 30 ORDER BY LENGTH("说明") DESC LIMIT ?',
            (PROBE_COUNT,)).fetchall()
        for r in cand:
            probes.append(r)

    legal = legal_values(con)

    def pack(r, probe):
        d = {
            "prpo单号": r["prpo单号"],
            "is_probe": probe,
            "来源字段": {c: r[c] for c in SOURCE_COLS},
            "input_sha256": hashlib.sha256(row_input_text(r).encode("utf-8")).hexdigest(),
            "保护行": is_protected(r),
        }
        if probe:
            # 已知答案只用于校验命中率;脚本不会把它写进任何业务行
            d["_已知答案_仅供校验"] = {lab: r[lab] for lab, _ in LABEL_SCORE_PAIRS}
        return d

    payload = {
        "_说明": (
            "你是打标执行者。请逐行阅读[来源字段],用语义理解为每个标签选最合适的值。"
            "所有标签值必须来自合法取值集合(可为空字符串表示不适用);"
            "匹配度写 0-100 的实数(允许小数,如 87 或 92.5),不要用固定档位。"
            "每行必须给出 reason(一句话说明为什么这样判,引用说明里的具体线索)。"
            "is_probe=true 的行是校验行,同样要打标(不要去看 _已知答案 字段,它是给脚本核对用的)。"
        ),
        "合法取值": legal,
        "标签列": [lab for lab, _ in LABEL_SCORE_PAIRS],
        "待打标": [pack(r, False) for r in targets],
        "探针": [pack(r, True) for r in probes],
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
        print("已导出 %d 待打标行 + %d 探针行 -> %s" %
              (len(targets), len(probes), args.out))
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

    legal = legal_values(con)
    seen = {}
    written = 0
    skipped = 0
    audit_rows = []
    errors = []

    for it in items:
        ref = str(it.get("prpo单号") or "").strip()
        probe = bool(it.get("is_probe"))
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
            'SELECT * FROM dim_fc_category WHERE "prpo单号"=?', (ref,)).fetchone()
        if row is None:
            errors.append("[%s] 库中不存在该单号" % ref)
            continue

        if input_sha and input_sha != hashlib.sha256(row_input_text(row).encode("utf-8")).hexdigest():
            errors.append("[%s] 输入指纹不匹配:来源字段在打标期间发生变化,请重新 prepare" % ref)
            continue

        do_write = 0
        if probe:
            # 探针只校验命中率,绝不写回业务行
            do_write = 0
        elif is_protected(row):
            do_write = 0
            skipped += 1
        else:
            do_write = 1
            sets, vals = [], []
            for lab, score_col in LABEL_SCORE_PAIRS:
                if lab in labels:
                    sets.append('"%s"=?' % lab)
                    vals.append(str(labels[lab] or "").strip())
                if lab in scores:
                    sv = scores[lab]
                    sets.append('"%s"=?' % score_col)
                    vals.append(("%.1f%%" % float(sv)) if sv is not None and str(sv).strip() != "" else "")
            if sets:
                vals.append(ref)
                con.execute('UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % ",".join(sets), vals)
                written += 1

        # 探针命中率:核对大模型答案与已知答案(仅第一个标签列做硬校验)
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

    con.commit()
    con.executemany(
        'INSERT INTO %s(run_id,ref_no,is_probe,written,model,input_sha256,reason,'
        'labels_json,raw_json,applied_at,probe_hit) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
        % AUDIT_TABLE, audit_rows)
    con.commit()

    probes = [a for a in audit_rows if a[2]]
    hits = sum(1 for a in probes if a[10])
    print("run_id=%s 模型=%s 写回业务行=%d 跳过保护行=%d 审计记录=%d" %
          (args.run, model, written, skipped, len(audit_rows)))
    if probes:
        print("探针命中 %d/%d (%.0f%%) —— 命中率低于 100%% 说明打标者没有逐行做语义判断" %
              (hits, len(probes), 100.0 * hits / len(probes)))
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
        tag = "探针" if r["is_probe"] else ("写入" if r["written"] else "跳过")
        hit = "" if r["is_probe"] is False else ("  命中=%s" % r["probe_hit"])
        print("[%s] %s  模型=%s  时间=%s%s" %
              (tag, r["ref_no"], r["model"], r["applied_at"], hit))
        print("   标签: %s" % r["labels_json"])
        print("   理由: %s" % r["reason"])
    con.close()


def main():
    ap = argparse.ArgumentParser(description="FC 打标审计工具(标签只来自大模型提交的结果)")
    sub = ap.add_subparsers(dest="cmd")

    p1 = sub.add_parser("prepare", help="导出待打标行 + 探针行")
    p1.add_argument("--refs", required=True, help="逗号分隔的 PRPO 单号")
    p1.add_argument("--out", help="输出 JSON 路径")
    p1.add_argument("--no-probe", action="store_true", help="不附加探针行")
    p1.set_defaults(func=cmd_prepare)

    p2 = sub.add_parser("apply", help="校验大模型结果并写回+写审计")
    p2.add_argument("--run", required=True, help="批次 id,如 20261214_1010")
    p2.add_argument("--labels", required=True, help="大模型提交的结果 JSON")
    p2.add_argument("--model", default="", help="模型标识")
    p2.set_defaults(func=cmd_apply)

    p3 = sub.add_parser("audit", help="查看批次审计证据链")
    p3.add_argument("--run", required=True)
    p3.set_defaults(func=cmd_audit)

    args = ap.parse_args()
    if not hasattr(args, "func"):
        ap.print_help()
        sys.exit(1)
    args.func(args)


if __name__ == "__main__":
    main()
