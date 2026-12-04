# -*- coding: utf-8 -*-
"""fc_model.audit 复核模块回归测试（只读真实库，不写生产工件）。

覆盖：
- integrity：孤立匹配度、非法取值、越界、样本行未标样本 的识别
- cat2_text：赠送/续保字眼不符、保险类孤立保险类别匹配度 的识别
- consistency：推断行筛选、按来源分层、一致率计算、总数不重复计数
- 端到端：run() 产出 JSON/CSV，绑定版本指纹
"""
import os
import sys
import json
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from fc_model import audit as A
from fc_model import common as C

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS " if cond else "FAIL ") + name + (" | " + str(detail) if detail else ""))


def mkrow(no, c1="", d1="", c2="", d2="", c3="", d3="", dept="", ddept="", desc=""):
    return {"prpo单号": no, "业务子类别": c1, "业务子类别匹配度": d1,
            "保险类别": c2, "保险类别匹配度": d2, "是否内部采购": c3, "是否内部采购匹配度": d3,
            "业务类别": dept, "业务类别匹配度": ddept, "说明": desc, "供应商名称": no}


# ---------- 1 integrity ----------
rows = [
    mkrow("OK1", "办公用品", "样本", c2="", d2="", dept="行政部", ddept="样本"),
    mkrow("ISO", "保险", "85.0%", c2="", d2="100.0%"),          # 孤立保险类别匹配度
    mkrow("BAD", "办公用品", "原始"),                             # 非法取值(旧文字)
    mkrow("OOR", "办公用品", "150.0%"),                           # 越界
    mkrow("SMP", "办公用品", "样本", c2="赠送", d2="85.0%"),      # 样本行类别有值未标样本
]
integ = A.audit_integrity(rows)
check("integrity-孤立匹配度", integ.get("孤立匹配度(匹配度有值类别空)", {}).get("n") == 1, integ.keys())
check("integrity-非法取值", integ.get("匹配度取值非法(残留旧文字)", {}).get("n") == 1)
check("integrity-越界", integ.get("百分比越界", {}).get("n") == 1)
check("integrity-样本行未标样本", integ.get("样本行未标样本", {}).get("n") == 1)
check("integrity-干净行不误报", all("OK1" not in str(v.get("sample", "")) for v in integ.values()))

# ---------- 2 cat2_text ----------
c2rows = [
    mkrow("G1", "保险", "85.0%", c2="赠送", d2="100.0%", desc="赠送客户车载充电器"),
    mkrow("X1", "保险", "85.0%", c2="续保", d2="100.0%", desc="支付办公用品费用"),
    mkrow("X2", "保险", "85.0%", c2="", d2="100.0%", desc="车辆保险续保"),
    mkrow("N1", "办公用品", "85.0%", c2="续保", d2="100.0%", desc="随便写"),  # 非保险类跳过
]
c2 = A.audit_cat2_text(c2rows)
check("cat2-字眼不符识别", c2["赠送续保字眼不符"]["n"] == 1, c2["赠送续保字眼不符"]["sample"])
check("cat2-孤立保险类别匹配度", c2["保险类孤立保险类别匹配度"]["n"] == 1)

# ---------- 3 consistency（构造确定性小样本，只验计数不重复） ----------
snap, _ = C.load_snapshot(C.active_version())
idx = None
try:
    from fc_model import model as M
    idx = M.compile_indices(snap)
    ctx = M.prepare_context(snap)
except Exception as e:
    check("consistency-模型可加载", False, e)

if idx is not None:
    # 用真实库里 5 行推断样本做最小一致率检查（不关心具体值，只验总数不重复）
    con = C.connect()
    real = con.execute(
        'SELECT * FROM dim_fc_category WHERE "业务子类别匹配度" GLOB "*%" LIMIT 5').fetchall()
    con.close()
    real = [dict(r) for r in real]
    cons = A.audit_consistency(real, idx, snap, ctx)
    for t in C.TARGETS:
        v = cons["目标"][t]
        parts = v["一致率(有预测)"]
        check("consistency-%s-推断行数不重复" % t, v["推断行数"] == len(real), v["推断行数"])
        check("consistency-%s-冲突分解自洽" % t,
              v["冲突数"] == v["冲突_rule源"] + v["冲突_knn源"], v)
    check("consistency-返回口径说明", "不是概率" in cons["口径说明"])

# ---------- 4 端到端 run() ----------
if C.active_version():
    with tempfile.TemporaryDirectory() as td:
        r = A.run(max_rows=20, out_dir=td)
        check("e2e-JSON产出", os.path.exists(os.path.join(td, "audit.json")))
        check("e2e-CSV产出", os.path.exists(os.path.join(td, "audit_suspects.csv")))
        check("e2e-绑定版本", r["模型版本"] == C.active_version())
        check("e2e-三层齐全",
              all(k in r for k in ("1_规范合规", "2_保险类别专项", "3_模型一致性")))

print("\n=== %d passed, %d failed ===" % (len(PASS), len(FAIL)))
if FAIL:
    print("FAILED:", FAIL)
sys.exit(1 if FAIL else 0)
