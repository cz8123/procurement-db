# -*- coding: utf-8 -*-
"""fc_model.reinfer 回归测试：只保护样本行，手动/空标记等非样本行重推断。"""
import csv
import os
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from fc_model import common as C
from fc_model import model as M
from fc_model import reinfer as R
from fc_model import serve as S

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS " if cond else "FAIL ") + name + (" | " + str(detail) if detail else ""))


COLS = ["prpo单号", "供应商名称", "说明", "部门"] + R.VALUE_COLS
BASE = {c: "" for c in COLS}


def row(no, **kw):
    r = dict(BASE)
    r["prpo单号"] = no
    r["供应商名称"] = "华晨宝马汽车有限公司"
    r["说明"] = "采购办公用品"
    r.update(kw)
    return r


rows = [
    row("INF", 业务子类别匹配度="80.0%"),
    row("SAMPLE", 业务子类别匹配度="样本"),
    row("MANUAL", 业务子类别匹配度="90.0%", 保险类别匹配度="手动"),
    row("MANUAL_TEXT", 业务子类别匹配度="手动"),
    row("EMPTY", 业务子类别匹配度=""),
]
NON_SAMPLE = ["INF", "MANUAL", "MANUAL_TEXT", "EMPTY"]

with tempfile.TemporaryDirectory() as td:
    db = os.path.join(td, "test.db")
    csv_path = os.path.join(td, "dim_fc_category.csv")
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE dim_fc_category (%s)" % ", ".join('"%s" TEXT' % c for c in COLS))
    con.execute("CREATE TABLE maint_sample (ref_no TEXT)")
    for r in rows:
        con.execute("INSERT INTO dim_fc_category (%s) VALUES (%s)" % (
            ", ".join('"%s"' % c for c in COLS), ", ".join("?" for _ in COLS)),
            [r[c] for c in COLS])
    con.execute("INSERT INTO maint_sample VALUES (?)", ("SAMPLE",))
    con.commit()
    con.close()
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS)
        w.writeheader()
        w.writerows(rows)

    model = S.load_model()
    ctx = M.prepare_context(model["snapshot"])
    expect = M.predict_one({"供应商名称": "华晨宝马汽车有限公司", "说明": "采购办公用品", "部门": ""},
                           model["indices"], model["snapshot"], apply_cat2_rule=True, context=ctx)
    if expect["业务子类别"] != "保险":
        expect["保险类别"] = ""
        expect["保险类别匹配度"] = ""

    old_db, old_root = C.DEFAULT_DB, C.ROOT
    C.DEFAULT_DB, C.ROOT = db, td
    try:
        dry = R.run(write=False)
        check("dry-run 不写库", not dry["write"] and dry["覆盖行数"] == 4, dry["覆盖行数"])
        check("只保护样本行", dry["样本保护行数"] == 1, dry["样本保护行数"])

        res = R.run(write=True, tag="unittest", out_dir=td)
        check("写入4个非样本行", res["覆盖行数"] == 4)
        check("备份存在", os.path.exists(res["db_backup"]) and os.path.exists(res["csv_backup"]))
        check("摘要与日志存在", os.path.exists(res["summary"]) and os.path.exists(res["log"]))

        con = sqlite3.connect(db)
        con.row_factory = sqlite3.Row
        got = {r["prpo单号"]: dict(r) for r in con.execute("SELECT * FROM dim_fc_category")}
        con.close()
        for no in NON_SAMPLE:
            check("%s按模型覆盖" % no, all(got[no][c] == expect[c] for c in R.VALUE_COLS),
                  {c: got[no][c] for c in R.VALUE_COLS})
        check("样本行不动", all(got["SAMPLE"][c] == rows[1][c] for c in R.VALUE_COLS))

        with open(csv_path, encoding="utf-8-sig", newline="") as f:
            csv_got = {r["prpo单号"]: r for r in csv.DictReader(f)}
        check("CSV与库一致", all(
            csv_got[no][c] == got[no][c] for no in NON_SAMPLE for c in R.VALUE_COLS))
    finally:
        C.DEFAULT_DB, C.ROOT = old_db, old_root

print("\n=== %d passed, %d failed ===" % (len(PASS), len(FAIL)))
if FAIL:
    print("FAILED:", FAIL)
sys.exit(1 if FAIL else 0)
