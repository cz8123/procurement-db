# -*- coding: utf-8 -*-
"""版本管理：list / activate / rollback / inspect。

晋升规则（对应「模型晋升需基线比较与回归检查」）：
- activate 前读取该版本 eval.json，若关键目标的准确率低于当前激活版本则拒绝，
  除非 --force。这样不会把退化的模型推到线上。
- rollback 直接把 ACTIVE 指针切回历史版本，不删任何工件，可随时再切回。
"""
import argparse
import json
import os

from . import common as C


def _versions():
    if not os.path.isdir(C.ARTIFACT_DIR):
        return []
    return sorted([d for d in os.listdir(C.ARTIFACT_DIR)
                   if os.path.exists(os.path.join(C.ARTIFACT_DIR, d, "manifest.json"))],
                  reverse=True)


def _score(version):
    d = os.path.join(C.ARTIFACT_DIR, version)
    ev = C.read_json(d, "eval.json")
    if not ev:
        return None
    # 主口径：业务子类别 的 accuracy_on_all_truth（覆盖+准确综合）
    t1 = ev.get("targets", {}).get("业务子类别", {})
    return t1.get("accuracy_on_all_truth")


def list_versions():
    active = C.active_version()
    out = []
    for v in _versions():
        d = os.path.join(C.ARTIFACT_DIR, v)
        mf = C.read_json(d, "manifest.json") or {}
        out.append({
            "version": v, "active": v == active,
            "created_at": mf.get("created_at"),
            "train_rows": mf.get("train_rows"),
            "data_fingerprint": (mf.get("data_fingerprint") or "")[:12],
            "code_fingerprint": (mf.get("code_fingerprint") or "")[:12],
            "score_cat1": _score(v),
            "evaluated": os.path.exists(os.path.join(d, "eval.json")),
        })
    print(json.dumps({"active": active, "versions": out}, ensure_ascii=False, indent=2))
    return out


def activate(version, force=False):
    if version not in _versions():
        raise SystemExit("版本不存在：" + version)
    cur = C.active_version()
    new_score, cur_score = _score(version), _score(cur) if cur else None
    if not force and cur and new_score is not None and cur_score is not None:
        if new_score < cur_score:
            raise SystemExit(
                "晋升被拒绝：新版本业务子类别准确率 %.4f < 当前 %.4f；确需切换请加 --force"
                % (new_score, cur_score))
    C.set_active(version)
    print(json.dumps({"ok": True, "from": cur, "to": version,
                      "score": new_score, "force": force}, ensure_ascii=False))
    return True


def rollback():
    vs = _versions()
    active = C.active_version()
    if not active:
        raise SystemExit("当前无激活版本，无需回滚")
    try:
        i = vs.index(active)
    except ValueError:
        raise SystemExit("激活版本不在工件目录：" + active)
    if i + 1 >= len(vs):
        raise SystemExit("已是最后（最旧）版本，无法继续回滚")
    prev = vs[i + 1]
    C.set_active(prev)
    print(json.dumps({"ok": True, "from": active, "to": prev}, ensure_ascii=False))
    return True


def inspect(version=None):
    version = version or C.active_version()
    if not version:
        raise SystemExit("无版本可查看")
    d = os.path.join(C.ARTIFACT_DIR, version)
    print(json.dumps({"version": version,
                      "manifest": C.read_json(d, "manifest.json"),
                      "eval": C.read_json(d, "eval.json")}, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(description="FC 模型版本管理")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    p = sub.add_parser("activate"); p.add_argument("version"); p.add_argument("--force", action="store_true")
    sub.add_parser("rollback")
    p = sub.add_parser("inspect"); p.add_argument("version", nargs="?")
    a = ap.parse_args()
    {"list": list_versions, "activate": lambda: activate(a.version, a.force),
     "rollback": rollback, "inspect": lambda: inspect(a.version)}[a.cmd]()


if __name__ == "__main__":
    main()
