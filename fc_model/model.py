# -*- coding: utf-8 -*-
"""统一预测内核：单一真相源 = 生产 maint_engine。

关键工程约束：
- 特征（feature_of）、规则（apply_rules/load_rules）、公司映射（company_segments）、
  保险类别口径（judge_fc_cat2）全部直接调用 maint_engine，不复制实现。
  这样生产维护中心改了规则/口径，训练与推理同步生效，不会出现「三份代码三种结果」。
- kNN 索引基于冻结快照构建，与推理共用同一个 match() 函数，保证训推一致。
"""
import collections
import json

from . import common as C

# 单一真相源：生产引擎
import maint_engine as ME


def build_index(rows, target):
    """按目标列建 kNN 索引：inv[词][类别]=计数 + docs[类别]=[特征集合]。

    只纳入该目标非空的行；rows 已是冻结快照中的训练行。
    """
    inv = collections.defaultdict(collections.Counter)
    docs = collections.defaultdict(list)
    n = 0
    for r in rows:
        label = str(r.get(target) or "").strip()
        if not label:
            continue
        fs = _features(r)
        if not fs:
            continue
        docs[label].append(fs)
        for t in fs:
            inv[t][label] += 1
        n += 1
    return {"inv": inv, "docs": docs, "n_train": n, "target": target}


def _features(row):
    """统一特征入口：调用生产引擎，返回词集合。"""
    if isinstance(row, dict):
        sup, desc = row.get("供应商名称"), row.get("说明")
    else:
        sup = row["供应商名称"] if "供应商名称" in row.keys() else None
        desc = row["说明"] if "说明" in row.keys() else None
    return set(ME.feature_of(sup, desc)["all"])


def match_index(index, supplier, desc, k=5):
    """与 maint_engine.match_sample 完全一致的打分：词频候选 + 覆盖率 sim，置信度封顶95%。"""
    fs = set(ME.feature_of(supplier, desc)["all"])
    if not fs or not index or not index.get("inv"):
        return "", 0.0
    inv, docs = index["inv"], index["docs"]
    cand = collections.Counter()
    # 必须按词排序遍历：set 迭代顺序受 PYTHONHASHSEED 影响，会让候选 Counter
    # 的插入顺序变化，在票数相同时改变 most_common 的截断结果（同输入不同输出）。
    for t in sorted(fs):
        if t in inv:
            for label, cnt in inv[t].items():
                cand[label] += cnt
    if not cand:
        return "", 0.0
    scored = []
    # 候选截断同样显式按 (-票数, 类别名) 排序，不依赖 Counter 的插入顺序。
    for label, _ in sorted(cand.items(), key=lambda kv: (-kv[1], kv[0]))[:k]:
        overlap = sum(1 for fs2 in docs[label] if fs & fs2)
        sim = overlap / max(1, len(docs[label]))
        scored.append((cand[label] + sim, label, sim))
    if not scored:
        return "", 0.0
    scored.sort(reverse=True)
    conf = min(0.95, scored[0][0] / (len(fs) + 1))
    return scored[0][1], round(conf, 4)


def compile_indices(snapshot):
    """从冻结快照编译所有 kNN 索引（是否内部采购由规则写，不建索引）。"""
    rows = snapshot["rows"]
    out = {}
    for t in C.TARGETS:
        if t == "是否内部采购":
            continue
        out[t] = build_index(rows, t)
    return out


def _rules_from_snapshot(snapshot):
    """把快照里的规则 dict 还原为 apply_rules 期望的结构。"""
    rules = []
    for rr in snapshot.get("rules", []):
        try:
            rj = rr["rule_json"] if isinstance(rr.get("rule_json"), dict) else json.loads(rr.get("rule_json") or "{}")
        except Exception:
            continue
        rules.append({"name": rr.get("name", ""), "rule": rj,
                      "priority": rr.get("priority", 0),
                      "id": rr.get("id"), "rule_name": rr.get("name", "")})
    return rules


def _company_from_snapshot(snapshot):
    en, cn = set(), set()
    for s in snapshot.get("company", []):
        s = str(s).strip()
        if not s:
            continue
        parts = s.rsplit("-", 1)
        if len(parts) == 2:
            en.add(parts[0].strip()); cn.add(parts[1].strip())
        else:
            cn.add(s)
    return en, cn


def prepare_context(snapshot):
    """预解析规则与公司映射，供批量预测/复核复用。

    predict_one 默认每次调用都从 snapshot 重建这两份结构；全量复核数万行时
    开销显著。批量场景先调本函数一次，把结果作为 context 传给每条预测。
    """
    return {"rules": _rules_from_snapshot(snapshot),
            "company": _company_from_snapshot(snapshot)}


def predict_one(row, indices, snapshot, apply_cat2_rule=True, context=None):
    """单条预测。输入 row 需含 供应商名称/说明/部门；输出四个类别+匹配度+来源。

    优先级（与生产 auto_maintain 一致）：规则 > kNN；保险类别 保险类按说明字眼校正。
    context 可选：prepare_context() 的返回值，用于批量复用规则/公司映射。
    """
    if context is None:
        context = prepare_context(snapshot)
    rules, company = context["rules"], context["company"]
    r = {"供应商名称": row.get("供应商名称") or "", "说明": row.get("说明") or "",
         "部门": row.get("部门") or ""}
    out, sources = {}, {}
    # 契约：四个类别+四个匹配度键始终存在，未预测到也返回空串
    for t in C.TARGETS:
        out[t] = ""
        out[C.DEG_OF[t]] = ""
        sources[t] = "none"
    hit = ME.apply_rules(r, rules, company=company) if rules else None
    rule_written = set()
    if hit:
        # 生产 apply_rules 把 then 的三个类别平铺到顶层返回，並非嵌套在 "then" 键下
        op = hit.get("rule_op", "")
        for k in C.TARGETS:
            v = hit.get(k, "")
            if str(v or "").strip():
                out[k] = str(v).strip()
                sources[k] = "rule"
                rule_written.add(k)
                out[C.DEG_OF[k]] = "100.0%" if op == "company_map" else "90.0%"
    for t in C.TARGETS:
        if t in rule_written or t == "是否内部采购":
            continue
        idx = indices.get(t)
        if not idx:
            continue
        val, conf = match_index(idx, r["供应商名称"], r["说明"])
        out[t] = val
        out[C.DEG_OF[t]] = "%.1f%%" % (conf * 100) if conf else ""
        sources[t] = "knn" if val else "none"
    # 保险类别：保险类按说明字眼口径校正（与生产 sync_new_fc_rows 一致）
    if apply_cat2_rule and out.get("业务子类别") == "保险":
        want = ME.judge_fc_cat2(r["说明"])
        out["保险类别"] = want
        out["保险类别匹配度"] = "100.0%" if want else ""
        sources["保险类别"] = "rule:cat2_text"
    result = dict(out)
    result["_sources"] = sources
    return result


def empty_prediction():
    """无特征/无命中时的安全返回，契约与正常预测一致。"""
    out = {}
    for t in C.TARGETS:
        out[t] = ""
        out[C.DEG_OF[t]] = ""
    out["_sources"] = {t: "none" for t in C.TARGETS}
    return out
