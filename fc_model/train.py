# -*- coding: utf-8 -*-
"""训练入口：把权威标注行 + 规则 + 公司映射冻结成自包含快照工件。

用法：
    python -m fc_model train [--db PATH] [--version TAG]

产出：artifacts/<version>/
    snapshot.json.gz   冻结的训练行与规则（推理只读它，不读实时库）
    manifest.json      版本/时间/数据指纹/代码指纹/规则指纹/规模
"""
import argparse
import datetime
import json
import os

from . import common as C


def build_snapshot(db_path=None):
    con = C.connect(db_path)
    try:
        rows = C.authoritative_rows(con)
        rules = C.rule_rows(con)
        company = C.company_rows(con)
    finally:
        con.close()
    if not rows:
        raise RuntimeError("没有权威标注行（业务子类别匹配度=样本/手动），无法训练")
    # 快照只保留推理所需字段，体积可控且不含无关列
    keep = ["prpo单号", "供应商名称", "说明", "部门"] + list(C.TARGETS)
    slim = [{k: (r.get(k) or "") for k in keep} for r in rows]
    rules_hash = C.sha256_text(json.dumps(rules, ensure_ascii=False, sort_keys=True, default=str))
    return {
        "rows": slim,
        "rules": rules,
        "company": company,
        "meta": {
            "n_train": len(slim),
            "rules_hash": rules_hash,
            "n_rules": len(rules),
            "n_company": len(company),
            "marks": list(C.AUTHORITATIVE_MARKS),
        },
    }


def run(db_path=None, version=None, activate=False):
    snap = build_snapshot(db_path)
    version = version or ("v" + datetime.datetime.now().strftime("%Y%m%d_%H%M%S"))
    d = C.save_snapshot(version, snap)
    manifest = {
        "version": version,
        "created_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "db": os.path.abspath(db_path or C.DEFAULT_DB),
        "data_fingerprint": C.data_fingerprint(snap["rows"]),
        "code_fingerprint": C.code_fingerprint(),
        "rules_hash": snap["meta"]["rules_hash"],
        "train_rows": snap["meta"]["n_train"],
        "rules": snap["meta"]["n_rules"],
        "company": snap["meta"]["n_company"],
        "authoritative_marks": list(C.AUTHORITATIVE_MARKS),
        "predictor": "maint_engine.feature_of + rules + kNN(cosine-lite, cap 95%)",
    }
    C.write_json(d, "manifest.json", manifest)
    if activate:
        C.set_active(version)
    print(json.dumps({"ok": True, "dir": d, "manifest": manifest}, ensure_ascii=False, indent=2))
    return manifest


def main():
    ap = argparse.ArgumentParser(description="训练 FC 分类模型工件")
    ap.add_argument("--db", default=None)
    ap.add_argument("--version", default=None, help="版本标签，默认按时间戳")
    ap.add_argument("--activate", action="store_true", help="训练后设为激活版本")
    a = ap.parse_args()
    run(a.db, a.version, a.activate)


if __name__ == "__main__":
    main()
