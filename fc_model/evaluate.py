# -*- coding: utf-8 -*-
"""验证入口：在冻结快照上做确定性 holdout 评估 + 多数类基线对比。

评估纪律（工程化核心）：
- 训练集与 holdout 从同一权威样本集按单号哈希切分，互不重叠；
- 索引只用 train 部分构建，holdout 全程不参与训练 → 杜绝自匹配虚高；
- 与「永远预测多数类」的基线对比，证明模型确实带来增益；
- 分目标列给出准确率/覆盖率/置信度均值，结果与版本 manifest 绑定。
"""
import argparse
import collections
import json

from . import common as C
from . import model as M


def _acc(rows, snaps_idx, snapshot, target):
    """返回 (命中数, 有预测数, 总数, 置信度和, 混淆Top, 置信度分桶)。"""
    hit = pred = conf_sum = 0
    conf_n = 0
    confusion = collections.Counter()
    buckets = collections.defaultdict(lambda: [0, 0])  # 10% 一档 → [样本数, 命中数]
    deg_col = C.DEG_OF[target]
    for r in rows:
        truth = str(r.get(target) or "").strip()
        if not truth:
            continue
        p = M.predict_one(r, snaps_idx, snapshot, apply_cat2_rule=True)
        val = str(p.get(target) or "").strip()
        if val:
            pred += 1
            conf = 0.0
            try:
                conf = float(str(p.get(deg_col, "")).strip().rstrip("%"))
                conf_sum += conf
                conf_n += 1
            except Exception:
                pass
            ok = 1 if val == truth else 0
            hit += ok
            confusion[(truth, val)] += 1
            b = int(conf // 10) * 10
            buckets[b][0] += 1
            buckets[b][1] += ok
    total = sum(1 for r in rows if str(r.get(target) or "").strip())
    calibration = [{"bucket": "%d-%d%%" % (b, b + 10), "n": v[0],
                    "accuracy": round(v[1] / v[0], 4) if v[0] else 0.0}
                   for b, v in sorted(buckets.items())]
    return (hit, pred, total, (conf_sum / conf_n if conf_n else 0.0),
            confusion, calibration)


def evaluate_snapshot(snapshot, mod=5):
    rows = snapshot["rows"]
    train, hold = C.stable_holdout(rows, mod=mod)
    if not train or not hold:
        raise RuntimeError("holdout 切分后为空，无法评估")
    idx = M.compile_indices({"rows": train})
    report = {
        "method": "确定性哈希切分(单号 sha256 mod %d==0 为 holdout)" % mod,
        "n_train": len(train),
        "n_holdout": len(hold),
        "targets": {},
    }
    for t in C.TARGETS:
        hit, pred, total, avg_conf, confusion, calibration = _acc(hold, idx, snapshot, t)
        # 多数类基线：用 train 中该目标的众数作为恒定预测
        cnt = collections.Counter(str(r.get(t) or "").strip() for r in train
                                  if str(r.get(t) or "").strip())
        majority, maj_n = (cnt.most_common(1)[0] if cnt else ("", 0))
        baseline_hit = sum(1 for r in hold if str(r.get(t) or "").strip() == majority)
        # 先过滤掉正确项，再取 Top5（否则前5全是预测正确的，过滤后为空）
        wrong = [(a, b, n) for (a, b), n in confusion.items() if a != b]
        wrong.sort(key=lambda x: -x[2])
        entry = {
            "truth_rows": total,
            "coverage": round(pred / total, 4) if total else 0.0,
            "accuracy": round(hit / pred, 4) if pred else 0.0,
            "accuracy_on_all_truth": round(hit / total, 4) if total else 0.0,
            "baseline_accuracy": round(baseline_hit / total, 4) if total else 0.0,
            "baseline_label": majority,
            "baseline_support": maj_n,
            "lift": round(hit / total - baseline_hit / total, 4) if total else 0.0,
            "avg_confidence_pct": round(avg_conf, 2),
            "top_confusions": [{"truth": a, "pred": b, "n": n} for a, b, n in wrong[:5]],
            "calibration": calibration,
        }
        if t == "是否内部采购":
            entry["note"] = ("是否内部采购 仅由确定性规则写入、无 kNN 兜底；coverage=规则命中率。"
                             "未命中说明供应商名未精确落入 company_map 或关键词规则，"
                             "属规则覆盖缺口，应补规则/公司映射而非调 kNN。"
                             "此目标的 lift 不与 kNN 目标同口径比较。")
        report["targets"][t] = entry
    report["known_limitations"] = [
        "匹配度是 kNN 相对排序分（min(0.95) 封顶），不是概率校准值；"
        "高置信桶准确率仍可能显著低于其标称值，仅供参考排序，勿当业务承诺。",
        "评估仅覆盖权威标注样本（业务子类别匹配度=样本/手动），推断行未作 ground truth，避免循环论证。",
        "是否内部采购 无 kNN 兜底，规则未覆盖即留空。",
    ]
    return report


def run(version=None, mod=5, db_path=None, train_first=False):
    if train_first:
        from . import train as T
        m = T.run(db_path, version, activate=False)
        version = m["version"]
    if not version:
        from . import common as _C
        version = _C.active_version()
        if not version:
            raise SystemExit("未指定版本且无激活版本，请先运行 train")
    snapshot, d = C.load_snapshot(version)
    report = evaluate_snapshot(snapshot, mod=mod)
    C.write_json(d, "eval.json", report)
    # 把评估摘要写回 manifest，使版本与证据一一对应
    mf = C.read_json(d, "manifest.json") or {}
    mf["eval"] = {t: {"accuracy": v["accuracy"], "coverage": v["coverage"],
                      "baseline_accuracy": v["baseline_accuracy"], "lift": v["lift"]}
                  for t, v in report["targets"].items()}
    C.write_json(d, "manifest.json", mf)
    print(json.dumps({"ok": True, "version": version, "report": report}, ensure_ascii=False, indent=2))
    return report


def main():
    ap = argparse.ArgumentParser(description="FC 模型 holdout 评估")
    ap.add_argument("--version", default=None)
    ap.add_argument("--mod", type=int, default=5)
    ap.add_argument("--db", default=None)
    ap.add_argument("--train-first", action="store_true", help="先训练再评估（自检用）")
    a = ap.parse_args()
    run(a.version, a.mod, a.db, a.train_first)


if __name__ == "__main__":
    main()
