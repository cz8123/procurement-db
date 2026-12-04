# -*- coding: utf-8 -*-
"""fc_model.repair_audit 回归测试：临时库/临时 CSV，绝不碰生产文件。"""
import csv
import os
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from fc_model import repair_audit as R
from fc_model import common as C

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS " if cond else "FAIL ") + name + (" | " + str(detail) if detail else ""))


COLS = ["prpo单号", "业务子类别", "业务子类别匹配度", "保险类别", "保险类别匹配度",
        "是否内部采购", "是否内部采购匹配度", "业务类别", "业务类别匹配度", "说明", "供应商名称"]
BASE = {c: "" for c in COLS}


def row(no, **kw):
    r = dict(BASE)
    r["prpo单号"] = no
    r.update(kw)
    return r


rows = [
    row("ISO", 业务子类别="保险", 业务子类别匹配度="90.0%", 保险类别="", 保险类别匹配度="100.0%",
        说明="车辆保险续保", 供应商名称="A"),
    row("ISO_SAMPLE", 业务子类别="保险", 业务子类别匹配度="样本", 保险类别="", 保险类别匹配度="100.0%",
        说明="车辆保险续保", 供应商名称="B"),  # maint_sample 中，必须不动
    row("CAT2", 业务子类别="保险", 业务子类别匹配度="85.0%", 保险类别="续保", 保险类别匹配度="100.0%",
        说明="支付办公用品费用", 供应商名称="C"),
    row("CAT2_MANUAL", 业务子类别="保险", 业务子类别匹配度="手动", 保险类别="续保", 保险类别匹配度="100.0%",
        说明="支付办公用品费用", 供应商名称="D"),  # 匹配度手动，必须不动
    row("OK", 业务子类别="办公用品", 业务子类别匹配度="95.0%", 保险类别="", 保险类别匹配度="",
        说明="办公用品", 供应商名称="E"),
]

with tempfile.TemporaryDirectory() as td:
    db = os.path.join(td, "test.db")
    csv_path = os.path.join(td, "dim_fc_category.csv")
    art = os.path.join(td, "artifacts")
    os.makedirs(art)
    active = os.path.join(td, "ACTIVE")
    with open(active, "w", encoding="utf-8") as f:
        f.write("v_test")

    con = sqlite3.connect(db)
    cols_sql = ", ".join('"%s" TEXT' % c for c in COLS)
    con.execute("CREATE TABLE dim_fc_category (%s)" % cols_sql)
    con.execute("CREATE TABLE maint_sample (ref_no TEXT)")
    for r in rows:
        con.execute("INSERT INTO dim_fc_category (%s) VALUES (%s)" % (
            ", ".join('"%s"' % c for c in COLS), ", ".join("?" for _ in COLS)),
            [r[c] for c in COLS])
    con.execute("INSERT INTO maint_sample VALUES (?)", ("ISO_SAMPLE",))
    con.commit()
    con.close()

    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS)
        w.writeheader()
        w.writerows(rows)

    old_db, old_root = C.DEFAULT_DB, C.ROOT
    old_art, old_active = C.ARTIFACT_DIR, C.ACTIVE_FILE
    C.DEFAULT_DB, C.ROOT = db, td
    C.ARTIFACT_DIR, C.ACTIVE_FILE = art, active
    try:
        dry = R.run(write=False)
        check("dry-run 不写库", not dry["write"] and dry["待修正"] == 2, dry["分类"])

        res = R.run(write=True, tag="unittest")
        check("写入2条", res["待修正"] == 2)
        check("备份存在", os.path.exists(res["db_backup"]) and os.path.exists(res["csv_backup"]))
        check("修正日志存在", os.path.exists(res["repair_log"]))

        con = sqlite3.connect(db)
        con.row_factory = sqlite3.Row
        got = {r["prpo单号"]: dict(r) for r in con.execute("SELECT * FROM dim_fc_category")}
        con.close()
        check("孤立匹配度已清", got["ISO"]["保险类别匹配度"] == "")
        check("类别2字眼不符已清", got["CAT2"]["保险类别"] == "" and got["CAT2"]["保险类别匹配度"] == "")
        check("样本行不动", got["ISO_SAMPLE"]["保险类别匹配度"] == "100.0%")
        check("手动行不动", got["CAT2_MANUAL"]["保险类别"] == "续保")
        check("正常行不动", got["OK"]["业务子类别"] == "办公用品")

        with open(csv_path, encoding="utf-8-sig", newline="") as f:
            csv_got = {r["prpo单号"]: r for r in csv.DictReader(f)}
        check("CSV与库一致", all(csv_got[n][k] == got[n][k]
              for n, k in (("ISO", "保险类别匹配度"), ("CAT2", "保险类别"),
                           ("ISO_SAMPLE", "保险类别匹配度"), ("CAT2_MANUAL", "保险类别"))))

        with open(res["repair_log"], encoding="utf-8-sig", newline="") as f:
            log = list(csv.DictReader(f))
        check("日志只记2条", len(log) == 2, len(log))
    finally:
        C.DEFAULT_DB, C.ROOT = old_db, old_root
        C.ARTIFACT_DIR, C.ACTIVE_FILE = old_art, old_active

print("\n=== %d passed, %d failed ===" % (len(PASS), len(FAIL)))
if FAIL:
    print("FAILED:", FAIL)
sys.exit(1 if FAIL else 0)
