# -*- coding: utf-8 -*-
"""标记复核（audit）：用冻结的激活模型回头审视 dim_fc_category 的现有标记。

与 evaluate 的区别：
- evaluate 在权威样本的 holdout 上算准确率，评估「模型能力」；
- audit 扫描库内**全部**标记，检查「已有标记是否自洽、是否与当前口径一致」，
  输出可人工确认的清单，只读不改库。

三层复核（严格区分确定问题与线索）：
1. integrity 规范合规：匹配度取值合法性、类别/匹配度交叉一致性、孤立匹配度。
   —— 客观确定，可直接判定为需修正。
2. cat2_text 保险类别专项：用 maint_engine.judge_fc_cat2 按说明字眼复核
   保险类的 赠送/续保 标记（用户确认的口径）。
   —— 客观确定（口径即规则），可直接判定。
3. consistency 模型一致性：对**推断行**（业务子类别匹配度 为百分比）用冻结模型重预测，
   分一致/冲突/漏标/空缺。样本与手动行是训练来源，不参与评分（自匹配无意义）。
   —— 仅为复核线索：库内值是历史推断，模型是新口径+新切分，差异不等于错误；
      只有「模型高置信且与库内冲突」才值得人工优先看。

纪律：
- 只读生产库，不改任何数据；
- 单一真相源：判定/规则/特征全部走 maint_engine，不复制口径；
- 报告绑定激活版本、数据指纹、代码指纹，同输入同输出。
"""
import argparse
import collections
import csv
import datetime
import json
import os
import re

from . import common as C
from . import model as M

import maint_engine as ME

_PCT = re.compile(r"^\d+(?:\.\d+)?%$")
_LEGACY_WORDS = ("原始", "训练", "规则", "人工")  # 12-03 口径后不应再出现


def _num(mark):
    """把 '85.0%' 转 float；非百分比返回 None。"""
    s = str(mark or "").strip()
    if not _PCT.match(s):
        return None
    try:
        return float(s[:-1])
    except Exception:
        return None


def _val(row, col):
    return str(row.get(col) or "").strip()


def integrity_issues(rows):
    """规范合规层：返回全部确定问题，供 CSV 完整导出。"""
    issues = collections.defaultdict(list)
    pairs = [("业务子类别", "业务子类别匹配度"), ("保险类别", "保险类别匹配度"),
             ("是否内部采购", "是否内部采购匹配度"), ("业务类别", "业务类别匹配度")]
    for r in rows:
        no = _val(r, "prpo单号")
        for cat, deg in pairs:
            cv, dv = _val(r, cat), _val(r, deg)
            if cv and not dv:
                issues["类别有值但匹配度空"].append((no, cat, cv, dv))
            if dv and not cv:
                issues["孤立匹配度(匹配度有值类别空)"].append((no, cat, cv, dv))
            if dv and dv not in ("样本", "手动") and not _PCT.match(dv):
                issues["匹配度取值非法(残留旧文字)"].append((no, cat, cv, dv))
            n = _num(dv)
            if n is not None and not (0 <= n <= 100):
                issues["百分比越界"].append((no, cat, cv, dv))
    # 样本行：有类别值的字段必须标「样本」（用户 12-03 口径）
    sample_nos = {_val(r, "prpo单号") for r in rows if _val(r, "业务子类别匹配度") == "样本"}
    samples_missing = []
    for r in rows:
        if _val(r, "prpo单号") not in sample_nos:
            continue
        for cat, deg in pairs:
            if _val(r, cat) and _val(r, deg) != "样本":
                samples_missing.append((_val(r, "prpo单号"), cat, _val(r, cat), _val(r, deg)))
    if samples_missing:
        issues["样本行未标样本"] = samples_missing
    return dict(issues)


def audit_integrity(rows):
    """规范合规层摘要：只给数量与样例，避免 JSON 膨胀。"""
    issues = integrity_issues(rows)
    return {k: {"n": len(v), "sample": v[:8]} for k, v in sorted(issues.items())}


def cat2_text_issues(rows):
    """保险类别 专项：返回全部确定问题，供 CSV 完整导出。"""
    bad, empty_marked = [], []
    for r in rows:
        if _val(r, "业务子类别") != "保险":
            continue
        cur, desc = _val(r, "保险类别"), _val(r, "说明")
        want = ME.judge_fc_cat2(desc)
        if cur in ("赠送", "续保") and cur != want:
            bad.append({"prpo单号": _val(r, "prpo单号"), "库内": cur, "应为": want or "空",
                        "说明": desc[:120]})
        # 孤立保险类别匹配度：类别空但保险类别匹配度 有值（历史重判脚本无条件写 100% 所致）
        if not cur and _val(r, "保险类别匹配度"):
            empty_marked.append(_val(r, "prpo单号"))
    return {"赠送续保字眼不符": bad, "保险类孤立保险类别匹配度": empty_marked}


def audit_cat2_text(rows):
    """保险类别 专项摘要：只给数量与样例，避免 JSON 膨胀。"""
    issues = cat2_text_issues(rows)
    return {
        "赠送续保字眼不符": {"n": len(issues["赠送续保字眼不符"]),
                            "sample": issues["赠送续保字眼不符"][:10]},
        "保险类孤立保险类别匹配度": {"n": len(issues["保险类孤立保险类别匹配度"]),
                            "sample": issues["保险类孤立保险类别匹配度"][:10]},
    }


def audit_consistency(rows, indices, snapshot, context, max_rows=0, min_conf=0.85):
    """模型一致性层：仅对推断行重预测，输出分歧线索（按来源分层）。

    注意：kNN 匹配度被 min(0.95) 封顶，几乎所有命中都顶到 95%，**不是概率**，
    不能当置信阈值用。故冲突按来源分层：
    - rule：确定性规则命中，与库内冲突更值得优先看；
    - knn：近似检索命中，冲突多为特征重叠，仅作线索。
    """
    # 推断行 = 业务子类别匹配度 为百分比（样本/手动是训练来源，跳过）
    infer = [r for r in rows if _num(r.get("业务子类别匹配度")) is not None]
    if max_rows and len(infer) > max_rows:
        step = len(infer) / float(max_rows)
        infer = [infer[int(i * step)] for i in range(max_rows)]
    stats = {t: collections.Counter() for t in C.TARGETS}
    conflicts = []
    for r in infer:
        p = M.predict_one(r, indices, snapshot, apply_cat2_rule=True, context=context)
        for t in C.TARGETS:
            cur, pred = _val(r, t), str(p.get(t) or "").strip()
            deg_col = C.DEG_OF[t]
            conf = _num(p.get(deg_col)) or 0.0
            src = (p.get("_sources") or {}).get(t, "")
            if cur and pred:
                key = "一致" if cur == pred else "冲突"
                stats[t][key] += 1
                if key == "冲突":
                    stats[t]["冲突_rule源" if str(src).startswith("rule") else "冲突_knn源"] += 1
                    conflicts.append({"prpo单号": _val(r, "prpo单号"), "目标": t,
                                      "库内": cur, "模型": pred, "模型匹配度": conf,
                                      "来源": src})
            elif not cur and pred:
                stats[t]["漏标(库空模型有)"] += 1
            elif cur and not pred:
                stats[t]["库有模型空"] += 1
            else:
                stats[t]["两者皆空"] += 1
    # 规则冲突优先，其次匹配度；但匹配度为封顶排序分，非概率
    conflicts.sort(key=lambda x: (not str(x["来源"]).startswith("rule"), -x["模型匹配度"]))
    out = {}
    for t in C.TARGETS:
        c = stats[t]
        # 每个推断行对本目标必落入 5 个互斥分支之一；rule/knn 源是「冲突」的子集，
        # 不能再计入 total（否则重复）。直接取 len(infer)。
        total = len(infer)
        agree = c["一致"]
        comparable = agree + c["冲突"]
        out[t] = {
            "推断行数": total,
            "可比对数": comparable,
            "一致率(有预测)": round(agree / comparable, 4) if comparable else None,
            "冲突数": c["冲突"],
            "冲突_rule源": c["冲突_rule源"],
            "冲突_knn源": c["冲突_knn源"],
            "漏标数": c["漏标(库空模型有)"],
            "库有模型空": c["库有模型空"],
            "两者皆空": c["两者皆空"],
        }
    return {"推断行数": len(infer), "目标": out,
            "冲突样本Top": conflicts[:30], "冲突总数": len(conflicts),
            "口径说明": "一致率仅为复核线索：库内为历史推断、模型为新口径+新切分，差异不等于错误；"
                        "匹配度被 min(0.95) 封顶、不是概率，不可当置信阈值；"
                        "rule 源冲突（确定性规则）优先于 knn 源冲突（特征重叠近似）。"}


def run(version=None, db_path=None, out_dir=None, max_rows=0, min_conf=0.85):
    version = version or C.active_version()
    if not version:
        raise SystemExit("无激活版本，请先 python -m fc_model train --activate")
    snap, vdir = C.load_snapshot(version)
    if out_dir is None:
        out_dir = vdir
    os.makedirs(out_dir, exist_ok=True)

    con = C.connect(db_path)
    try:
        rows = C.read_fc_rows(con)
    finally:
        con.close()
    indices = M.compile_indices(snap)
    context = M.prepare_context(snap)

    report = {
        "审计时间": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "模型版本": version,
        "代码指纹": C.code_fingerprint()[:16],
        "训练数据指纹": C.data_fingerprint(snap["rows"])[:16],
        "库内行数": len(rows),
        "说明": "只读复核；integrity/cat2_text 为确定问题，consistency 仅为线索。",
        "1_规范合规": audit_integrity(rows),
        "2_保险类别专项": audit_cat2_text(rows),
        "3_模型一致性": audit_consistency(rows, indices, snap, context,
                                      max_rows=max_rows, min_conf=min_conf),
    }
    report["清单口径"] = ("确定问题全量写入 CSV；保险类孤立保险类别匹配度 已归入规范合规层，不重复列出；"
                       "模型一致性仅导出 Top30 冲突样本（线索，非错误判定）。")
    json_path = os.path.join(out_dir, "audit.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    # 可疑清单 CSV：全部确定问题 + Top30 模型冲突线索，供人工逐条确认/修正。
    # 保险类孤立保险类别匹配度 是「孤立匹配度」的子集，已在规范合规层全量列出，不重复写入。
    all_integrity = integrity_issues(rows)
    all_cat2 = cat2_text_issues(rows)
    csv_path = os.path.join(out_dir, "audit_suspects.csv")
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["类别", "PRPO单号", "字段/目标", "库内值", "应为/模型值", "匹配度", "说明"])
        for k, items in sorted(all_integrity.items()):
            for no, cat, cv, dv in items:
                w.writerow(["规范:" + k, no, cat, cv, "", dv, ""])
        for b in all_cat2["赠送续保字眼不符"]:
            w.writerow(["类别2字眼不符", b["prpo单号"], "保险类别", b["库内"], b["应为"], "", b["说明"]])
        for c in report["3_模型一致性"]["冲突样本Top"]:
            w.writerow(["模型冲突(%s源)" % c["来源"], c["prpo单号"], c["目标"], c["库内"],
                        c["模型"], c["模型匹配度"], ""])
    print(json.dumps({"ok": True, "version": version, "json": json_path,
                      "csv": csv_path,
                      "summary": {
                          "规范问题": {k: v["n"] for k, v in report["1_规范合规"].items()},
                          "类别2字眼不符": report["2_保险类别专项"]["赠送续保字眼不符"]["n"],
                          "模型冲突线索": report["3_模型一致性"]["冲突总数"],
                      }}, ensure_ascii=False, indent=2))
    return report


def main():
    ap = argparse.ArgumentParser(description="FC 标记复核（只读）")
    ap.add_argument("--version", default=None, help="模型版本，默认激活版本")
    ap.add_argument("--db", default=None)
    ap.add_argument("--out-dir", default=None, help="报告输出目录，默认写入版本工件目录")
    ap.add_argument("--max-rows", type=int, default=0, help="一致性层最多抽样行数，0=全量")
    ap.add_argument("--min-conf", type=float, default=0.85, help="兼容参数（匹配度为封顶排序分，已不作置信阈值）")
    a = ap.parse_args()
    run(a.version, a.db, a.out_dir, a.max_rows, a.min_conf)


if __name__ == "__main__":
    main()
