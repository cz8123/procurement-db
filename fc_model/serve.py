# -*- coding: utf-8 -*-
"""推理服务：稳定的输入输出契约，加载指定/激活版本工件，不读实时库。

Python API:
    from fc_model.serve import load_model, predict, predict_rows
    model = load_model()                 # 用激活版本
    predict(model, {"供应商名称": "...", "说明": "..."})

CLI:
    python -m fc_model predict --input rows.json --out result.json
    python -m fc_model predict --supplier "..." --desc "..." [--dept "..."]

输入契约：dict 或 dict 列表，字段 供应商名称/说明/部门（后两者可空）。
输出契约：四类别 + 四匹配度 + _sources(来源) + version + model_code_fingerprint。
"""
import argparse
import json
import os
import sys

from . import common as C
from . import model as M


def load_model(version=None):
    """加载模型工件到内存。version=None 时使用激活版本。"""
    version = version or C.active_version()
    if not version:
        raise RuntimeError("没有激活模型版本，请先 python -m fc_model train --activate")
    snapshot, d = C.load_snapshot(version)
    indices = M.compile_indices(snapshot)
    mf = C.read_json(d, "manifest.json") or {}
    return {"version": version, "snapshot": snapshot,
            "indices": indices, "manifest": mf}


def predict(model, row):
    if not isinstance(row, dict):
        raise TypeError("输入必须是 dict：{供应商名称, 说明, 部门}")
    supplier = str(row.get("供应商名称") or row.get("supplier") or "").strip()
    desc = str(row.get("说明") or row.get("desc") or "").strip()
    dept = str(row.get("部门") or row.get("department") or "").strip()
    if not supplier and not desc:
        out = M.empty_prediction()
    else:
        out = M.predict_one({"供应商名称": supplier, "说明": desc, "部门": dept},
                            model["indices"], model["snapshot"])
    out["version"] = model["version"]
    out["model_code_fingerprint"] = (model["manifest"].get("code_fingerprint") or "")[:12]
    return out


def predict_rows(model, rows):
    return [predict(model, r) for r in rows]


def _run(input_path, out_path, supplier, desc, dept, version):
    model = load_model(version)
    if input_path:
        with open(input_path, encoding="utf-8") as f:
            data = json.load(f)
        rows = data if isinstance(data, list) else data.get("rows", [data])
    elif supplier or desc:
        rows = [{"供应商名称": supplier, "说明": desc, "部门": dept}]
    else:
        raise SystemExit("请提供 --input 或 --supplier/--desc")
    result = predict_rows(model, rows)
    payload = {"count": len(result), "version": model["version"], "results": result}
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        print("已输出 %d 行 → %s" % (len(result), out_path))
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(description="FC 分类推理服务")
    ap.add_argument("--input", help="输入 JSON（单条 dict 或列表）")
    ap.add_argument("--out", help="输出 JSON 路径")
    ap.add_argument("--supplier", default="")
    ap.add_argument("--desc", default="")
    ap.add_argument("--dept", default="")
    ap.add_argument("--version", default=None, help="指定模型版本，默认激活版本")
    a = ap.parse_args()
    _run(a.input, a.out, a.supplier, a.desc, a.dept, a.version)


if __name__ == "__main__":
    main()
