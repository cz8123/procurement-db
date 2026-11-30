# -*- coding: utf-8 -*-
"""PRPO 供应商以 AVL 编号反查供应商列表 + 列表归集名列回归（临时库副本）。"""
import os
import shutil
import sqlite3
import sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import db_manager as db  # noqa: E402

COPY = os.path.join(HERE, "_tmp_supplier_avl.db")
if os.path.exists(COPY):
    os.remove(COPY)
shutil.copyfile(db.DB_PATH, COPY)

import dash_build  # noqa: E402
import supplier_dedup  # noqa: E402

con = sqlite3.connect(COPY)
PASS = FAIL = 0


def check(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [OK] " + name)
    else:
        FAIL += 1
        print("  [XX] %s  %s" % (name, extra))


print("== A. AVL 优先于名称归并 ==")
row = con.execute(
    'SELECT p."供应商名称", p."供应商 AVL 编号", s."Vendor Name" '
    'FROM fct_prpo p JOIN fct_supplier s ON s."Vendor Code"=p."供应商 AVL 编号" '
    'WHERE p."供应商名称"<>s."Vendor Name" LIMIT 1').fetchone()
check("找到 PRPO 与供应商列表写法不同的样例", row is not None, row)
if row:
    raw, avl, list_name = row
    grouped = con.execute(
        'SELECT COALESCE("供应商归集名","Vendor Name") FROM fct_supplier '
        'WHERE "Vendor Code"=?', (avl,)).fetchone()[0]
    vendor = {avl: grouped}
    alias = {raw: "名称归并会被选中的错误名字"}
    got = dash_build.resolve_supplier(avl, raw, vendor, alias)
    check("AVL 命中时取供应商列表归集名", got == grouped, (got, grouped))
    check("未命中时才退回名称归并",
          dash_build.resolve_supplier("NO-SUCH-AVL", raw, vendor, alias) == alias[raw])
    check("AVL 空值走名称归并",
          dash_build.resolve_supplier(None, raw, vendor, alias) == alias[raw])
    check("AVL 带空白也能命中",
          dash_build.resolve_supplier("  " + avl + "  ", raw, vendor, alias) == grouped)

print("\n== B. 供应商列表归集名列 ==")
cols = {r[1] for r in con.execute("PRAGMA table_info(fct_supplier)")}
check("Vendor Name 原文列仍在", "Vendor Name" in cols)
supplier_dedup.build(con, apply=True, quiet=True)   # 内部会刷新归集名列并清理旧视图
cols = {r[1] for r in con.execute("PRAGMA table_info(fct_supplier)")}
check("派生列已建", supplier_dedup.VENDOR_GROUP_COL in cols, sorted(cols))
check("旧视图 vw_supplier_dedup 已清理",
      con.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='view' "
                  "AND name='vw_supplier_dedup'").fetchone()[0] == 0)
n_total, n_filled = con.execute(
    'SELECT COUNT(*),SUM(CASE WHEN "{0}" IS NOT NULL AND "{0}"<>"" THEN 1 ELSE 0 END) '
    'FROM fct_supplier'.format(supplier_dedup.VENDOR_GROUP_COL)).fetchone()
check("6,222 行列表全部有归集名", n_total == n_filled and n_total > 6000,
      (n_total, n_filled))
single = con.execute(
    'SELECT "Vendor Name","{0}" FROM fct_supplier WHERE "Vendor Name" LIKE ?'
    .format(supplier_dedup.VENDOR_GROUP_COL), ('%浦诺菲%',)).fetchone()
check("列表只有一种写法时沿用原文（浦诺菲）",
      single is not None and single[0] == single[1], single)

groups = defaultdict(list)
for (name,) in con.execute(
        'SELECT DISTINCT "Vendor Name" FROM fct_supplier WHERE "Vendor Name" IS NOT NULL'):
    groups[supplier_dedup.norm_key(name)].append(name)
multi = next((v for v in groups.values() if len(v) > 1), None)
check("列表存在多种写法的组", multi is not None, None)
if multi:
    vals = [r[0] for r in con.execute(
        'SELECT DISTINCT "{0}" FROM fct_supplier WHERE "Vendor Name" IN ({1})'.format(
            supplier_dedup.VENDOR_GROUP_COL, ",".join("?" * len(multi))), multi)]
    check("多写法组收敛到列表内的一个写法",
          len(vals) == 1 and vals[0] in multi, (vals, multi[:3]))

print("\n== C. PRPO 缺名且无 AVL 时用 PO 名反查列表 ==")
list_name = "东莞市中凡汽车用品有限公司-Dongguan Zhongfan Car Accessories Supplies Co. LTD"
po_variant = "东莞市中凡汽车用品有限公司-DongguanZhongfanautosuppliesCo.,LTD"
vkey = {supplier_dedup.norm_key(list_name): list_name}
got = dash_build.resolve_supplier(None, None, {}, {}, po_variant, vkey,
                                  supplier_dedup.norm_key)
check("PO 名经别名命中列表归集名", got == list_name, got)
check("PRPO 有名时不被 PO 覆盖",
      dash_build.resolve_supplier(None, "原文", {}, {"原文": "别名值"}, po_variant,
                                  vkey, supplier_dedup.norm_key) == "别名值")

dash_build.build_po(con)   # 临时库副本上重建，验证真实 3 行被补上
filled = con.execute('''
SELECT p."表单编号", d."Supplier_cn"
FROM fct_prpo p JOIN dash_po d ON d."No."=p."表单编号"
WHERE (p."供应商名称" IS NULL OR TRIM(p."供应商名称")='')
  AND (p."供应商 AVL 编号" IS NULL OR TRIM(p."供应商 AVL 编号")='')
  AND d."Supplier_cn" IS NOT NULL AND TRIM(d."Supplier_cn")<>''
''').fetchall()
check("缺名且无 AVL 的 3 行由 PO 名补上", len(filled) == 3, filled)

print("\n结果：%d PASS / %d FAIL" % (PASS, FAIL))
con.close()
try:
    os.remove(COPY)
except OSError:
    pass
sys.exit(1 if FAIL else 0)
