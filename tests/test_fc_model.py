# -*- coding: utf-8 -*-
"""fc_model 工程化流水线回归测试（自包含，直接运行）。

覆盖：训练工件 → holdout 评估 → 版本登记/激活/回滚 → 推理契约 → 边界与失败情形。
策略：在临时目录建独立 artifacts，不触碰真实库（只读）与默认 artifacts。
"""
import io
import json
import os
import shutil
import sys
import tempfile

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import fc_model.common as C  # noqa: E402

# 静音流水线内部的 JSON 输出，测试只看断言结果
import contextlib
from io import StringIO


def quiet(fn, *a, **kw):
    with contextlib.redirect_stdout(StringIO()):
        return fn(*a, **kw)


PASS, FAIL = [], []
def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  OK   " if cond else "  FAIL ") + name + ((" :: " + str(detail)) if detail and not cond else ""))


def main():
    tmp = tempfile.mkdtemp(prefix="fc_model_test_")
    old_art, old_active = C.ARTIFACT_DIR, C.ACTIVE_FILE
    C.ARTIFACT_DIR = os.path.join(tmp, "artifacts")
    C.ACTIVE_FILE = os.path.join(tmp, "ACTIVE")
    os.makedirs(C.ARTIFACT_DIR, exist_ok=True)
    try:
        from fc_model import train as T, evaluate as E, registry as R, serve as S, model as M

        print("=== 1. 训练工件 ===")
        m1 = quiet(T.run, version="v_t1", activate=True)
        check("训练产出 14378 权威样本", m1["train_rows"] == 14378, m1["train_rows"])
        check("数据指纹非空", len(m1["data_fingerprint"]) == 64)
        check("激活指针写入", C.active_version() == "v_t1")
        snap, d = C.load_snapshot("v_t1")
        check("快照冻结 4 目标", all(t in snap["rows"][0] for t in C.TARGETS))
        check("manifest 与工件同目录", os.path.exists(os.path.join(d, "manifest.json")))

        print("=== 2. 评估（无泄漏 + 基线） ===")
        rep = quiet(E.run, "v_t1")
        check("train/holdout 不相交且非空", rep["n_train"] > 0 and rep["n_holdout"] > 0)
        tr = {r["prpo单号"] for r in C.stable_holdout(snap["rows"])[0]}
        ho = {r["prpo单号"] for r in C.stable_holdout(snap["rows"])[1]}
        check("切分确定性且互斥", not (tr & ho))
        c1 = rep["targets"]["业务子类别"]
        check("业务子类别 优于多数类基线", c1["lift"] > 0.3, c1)
        check("top_confusions 非空", len(c1["top_confusions"]) > 0)
        check("置信度校准已记录", len(c1["calibration"]) > 0)
        check("90-100%桶准确率<标称(暴露未校准)",
              any(b["bucket"] == "90-100%" and b["accuracy"] < 0.95 for b in c1["calibration"]))
        check("类别3 数据缺口已注明", "note" in rep["targets"]["是否内部采购"])
        check("已知限制写入报告", len(rep["known_limitations"]) >= 2)
        mf = C.read_json(d, "manifest.json")
        check("评估结果写回 manifest", mf.get("eval", {}).get("业务子类别", {}).get("lift", 0) > 0)

        print("=== 3. 可复现性 ===")
        rep2 = quiet(E.run, "v_t1")
        check("同版本评估完全可复现",
              rep2["targets"]["业务子类别"]["accuracy"] == c1["accuracy"])
        # 同一快照建索引两次结果一致
        idx1 = M.compile_indices(snap)
        idx2 = M.compile_indices(snap)
        p1 = M.predict_one(snap["rows"][0], idx1, snap)
        p2 = M.predict_one(snap["rows"][0], idx2, snap)
        check("同快照推理一致", p1 == p2)

        print("=== 4. 版本管理 ===")
        vs = R._versions()
        check("版本列表含 v_t1", "v_t1" in vs)
        quiet(T.run, version="v_t2", activate=False)
        quiet(E.run, "v_t2")
        check("激活仍为 v_t1", C.active_version() == "v_t1")
        # 退化版本应被晋升门槛拒绝：篡改 v_t2 的 eval 分数为更低
        d2 = os.path.join(C.ARTIFACT_DIR, "v_t2")
        ev2 = C.read_json(d2, "eval.json")
        ev2["targets"]["业务子类别"]["accuracy_on_all_truth"] = 0.01
        C.write_json(d2, "eval.json", ev2)
        try:
            quiet(R.activate, "v_t2")
            rejected = False
        except SystemExit:
            rejected = True
        check("退化版本晋升被拒绝", rejected)
        quiet(R.activate, "v_t2", force=True)
        check("--force 可强制晋升", C.active_version() == "v_t2")
        quiet(R.rollback)
        check("回滚到上一版本", C.active_version() == "v_t1")

        print("=== 5. 服务契约 ===")
        model = S.load_model()
        out = S.predict(model, {"供应商名称": "广州市乾程汽车用品有限公司", "说明": "支付钣喷耗材费用"})
        for t in C.TARGETS:
            check("输出含 " + t, t in out)
            check("输出含 " + C.DEG_OF[t], C.DEG_OF[t] in out)
        check("输出含版本", out.get("version") == "v_t1")
        check("输出含来源", "_sources" in out)
        empty = S.predict(model, {})
        check("空输入安全返回", all(empty.get(t) == "" for t in C.TARGETS))
        batch = S.predict_rows(model, [{}, {"供应商名称": "华晨宝马", "说明": "采购"}])
        check("批量契约一致", len(batch) == 2 and all("version" in x for x in batch))
        try:
            S.predict(model, "not a dict")
            check("非法输入被拒", False)
        except TypeError:
            check("非法输入被拒", True)

        print("\n=== 结果 ===")
        print("PASS %d / FAIL %d" % (len(PASS), len(FAIL)))
        if FAIL:
            print("FAILED:", FAIL)
            sys.exit(1)
    finally:
        C.ARTIFACT_DIR, C.ACTIVE_FILE = old_art, old_active
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
