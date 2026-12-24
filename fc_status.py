# -*- coding: utf-8 -*-
"""FC 打标现状自检：开工前跑一遍，确认库、规则、样本、CSV 与文档记录一致。

    python fc_status.py

只读，不写任何数据。
"""
import csv
import os
import sqlite3
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "procurement.db")
CSV = os.path.join(HERE, "dim_fc_category.csv")
TABLE = "dim_fc_category"


def main():
    if not os.path.exists(DB):
        print("❌ 找不到数据库：%s" % DB)
        return 2
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row

    cols = [r["name"] for r in con.execute('PRAGMA table_info("%s")' % TABLE)]
    total = con.execute('SELECT COUNT(*) FROM "%s"' % TABLE).fetchone()[0]
    samples = con.execute(
        'SELECT COUNT(*) FROM "%s" WHERE "业务子类别匹配度"=\'样本\'' % TABLE).fetchone()[0]
    empty = con.execute(
        'SELECT COUNT(*) FROM "%s" WHERE "业务子类别" IS NULL '
        'OR TRIM("业务子类别")=\'\'' % TABLE).fetchone()[0]
    subs = con.execute(
        'SELECT COUNT(DISTINCT "业务子类别") FROM "%s" '
        'WHERE TRIM(COALESCE("业务子类别",\'\'))<>\'\'' % TABLE).fetchone()[0]
    rules = con.execute("SELECT COUNT(*) FROM fc_rule").fetchone()[0]
    try:
        legal = con.execute("SELECT COUNT(*) FROM fc_legal_value").fetchone()[0]
    except sqlite3.Error:
        legal = -1
    try:
        audit = con.execute("SELECT COUNT(*) FROM fc_llm_label_audit").fetchone()[0]
        last = con.execute(
            "SELECT run_id, COUNT(*) n FROM fc_llm_label_audit "
            "GROUP BY run_id ORDER BY MAX(applied_at) DESC LIMIT 1").fetchone()
    except sqlite3.Error:
        audit, last = -1, None

    print("=" * 62)
    print("数据库：%s" % DB)
    print("=" * 62)
    print("FC 表列序（%d 列）：" % len(cols))
    for i, c in enumerate(cols, 1):
        print("  %2d. %s" % (i, c))
    print("-" * 62)
    print("总行数        %s" % f"{total:,}")
    print("样本行        %s   （匹配度=样本，永不改动）" % f"{samples:,}")
    print("空类别        %s   （待打标）" % f"{empty:,}")
    print("业务子类别种数 %s" % f"{subs:,}")
    print("规则条数      %s" % rules)
    print("合法取值扩展  %s" % ("(表不存在)" if legal < 0 else legal))
    print("审计记录      %s" % ("(表不存在)" if audit < 0 else f"{audit:,}"))
    if last:
        print("最近批次      %s（%d 行）" % (last["run_id"], last["n"]))

    print("-" * 62)
    print("规则明细：")
    for r in con.execute("SELECT id, rule FROM fc_rule ORDER BY id"):
        txt = r["rule"] if len(r["rule"]) <= 56 else r["rule"][:56] + "…"
        print("  #%s %s" % (r["id"], txt))
    ex = con.execute("SELECT label, value FROM fc_legal_value ORDER BY label").fetchall()
    if ex:
        print("合法取值扩展：" + "、".join("%s=%s" % (r["label"], r["value"]) for r in ex))

    # CSV 一致性
    if os.path.exists(CSV):
        n = 0
        with open(CSV, encoding="utf-8-sig") as f:
            hdr = next(csv.reader(f))
            for _ in csv.reader(f):
                n += 1
        ok = (n == total and hdr[1:] == cols[1:])
        print("-" * 62)
        print("CSV：%s 行 × %s 列  %s" %
              (f"{n:,}", len(hdr), "✅ 与库一致" if ok else "⚠️ 与库不一致，先查清再动"))
    else:
        print("⚠️ 找不到 CSV：%s" % CSV)

    con.close()
    print("=" * 62)
    print("提示：数字与交接文档不一致时以库为准，动手前先说明差异。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
