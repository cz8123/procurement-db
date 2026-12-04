# -*- coding: utf-8 -*-
"""用当前激活模型重新推断 dim_fc_category 的全部非样本行（默认 dry-run）。

纪律：
- 只保护样本行：maint_sample 中 source=seed 的单号，以及任一匹配度为「样本」的行；
- 手动行、百分比行、空标记行等非样本行全部按冻结模型重推断；
- 四个目标及其匹配度全部用冻结模型输出覆盖，包括补漏标、清空模型空；
- 保险类别只在新类别1=保险时保留，避免 kNN 给非保险行伪补标；
- 数据库与 dim_fc_category.csv 同步写；写前各备份；CSV 失败自动回滚数据库；
- 输出 reinfer_summary.json + reinfer_log.csv，可追溯。

用法：
    python -m fc_model reinfer                    # 预演
    python -m fc_model reinfer --write             # 备份后写入
    python -m fc_model reinfer --write --version v_xxx
"""
import argparse
import collections
import csv
import datetime
import json
import os
import shutil
import sqlite3

from . import common as C
from . import model as M
from . import serve as S

CSV_NAME = "dim_fc_category.csv"
VALUE_COLS = [t for t in C.TARGETS] + [C.DEG_OF[t] for t in C.TARGETS]


def _s(v):
    return str(v if v is not None else "").strip()


def sample_protected_nos(con, rows):
    """仅样本行不可动：maint_sample 的 seed 单号 + 任一匹配度为「样本」的行。"""
    nos = set()
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(maint_sample)")}
        if "source" in cols:
            sql = "SELECT ref_no FROM maint_sample WHERE board='category' AND source='seed'"
        else:
            sql = "SELECT ref_no FROM maint_sample"
        for r in con.execute(sql):
            no = _s(r[0])
            if no:
                nos.add(no)
    except sqlite3.Error:
        pass
    for r in rows:
        if any(_s(r.get(d)) == "样本" for d in C.DEG_OF.values()):
            nos.add(_s(r.get("prpo单号")))
    return nos


def is_reinferable(row, protected):
    """非样本行均可重推断：百分比、手动、空标记都算。"""
    no = _s(row.get("prpo单号"))
    return bool(no) and no not in protected and not any(
        _s(row.get(d)) == "样本" for d in C.DEG_OF.values())


def build_updates(rows, protected, model):
    """返回 (updates, changes, stats)。updates 覆盖全部非样本行。"""
    ctx = M.prepare_context(model["snapshot"])
    updates, changes = {}, []
    stats = {t: collections.Counter() for t in C.TARGETS}
    for r in rows:
        no = _s(r.get("prpo单号"))
        if not is_reinferable(r, protected):
            continue
        pred = M.predict_one(
            {"供应商名称": _s(r.get("供应商名称")), "说明": _s(r.get("说明")),
             "部门": _s(r.get("部门"))},
            model["indices"], model["snapshot"], apply_cat2_rule=True, context=ctx)
        upd = {c: _s(pred.get(c)) for c in VALUE_COLS}
        # 业务约束：类别2只用于保险类赠送/续保。kNN 会为非保险行给出类别2候选，
        # 属模型伪影，不能直接落库；用本次新推断的类别1判断，而非库内旧类别1。
        if upd["业务子类别"] != "保险":
            upd["保险类别"] = ""
            upd["保险类别匹配度"] = ""
        updates[no] = upd
        for t in C.TARGETS:
            deg = C.DEG_OF[t]
            old_v, new_v = _s(r.get(t)), upd[t]
            old_d, new_d = _s(r.get(deg)), upd[deg]
            if old_v and new_v and old_v != new_v:
                kind = "改值"
            elif not old_v and new_v:
                kind = "补标"
            elif old_v and not new_v:
                kind = "清空"
            elif old_d != new_d:
                kind = "匹配度更新"
            else:
                kind = "不变"
            stats[t][kind] += 1
            if kind != "不变":
                changes.append({"单号": no, "目标": t, "变化": kind,
                                "原值": old_v, "原匹配度": old_d,
                                "新值": new_v, "新匹配度": new_d,
                                "来源": _s((pred.get("_sources") or {}).get(t))})
    return updates, changes, stats


def _backup(path, tag):
    bak = "%s.bak_reinfer_%s" % (path, tag)
    n = 1
    while os.path.exists(bak):
        bak = "%s.bak_reinfer_%s_%d" % (path, tag, n)
        n += 1
    shutil.copy2(path, bak)
    return bak


def _apply_db(db_path, updates):
    cols = VALUE_COLS
    set_sql = ", ".join('"%s"=?' % c for c in cols)
    sql = 'UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % set_sql
    con = sqlite3.connect(db_path)
    try:
        con.execute("BEGIN")
        con.executemany(sql, [[u[c] for c in cols] + [no] for no, u in updates.items()])
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def _apply_csv(csv_path, updates):
    with open(csv_path, "r", encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        fields = rd.fieldnames
        if not fields or "prpo单号" not in fields:
            raise RuntimeError("CSV 缺少 prpo单号 列")
        missing_cols = [c for c in VALUE_COLS if c not in fields]
        if missing_cols:
            raise RuntimeError("CSV 缺列: %s" % missing_cols)
        rows = list(rd)
    hit = set()
    for row in rows:
        upd = updates.get(_s(row.get("prpo单号")))
        if not upd:
            continue
        for c in VALUE_COLS:
            row[c] = upd[c]
        hit.add(_s(row["prpo单号"]))
    missing = set(updates) - hit
    if missing:
        raise RuntimeError("CSV 未找到 %d 个单号，示例 %s" % (len(missing), sorted(missing)[:3]))
    tmp = csv_path + ".tmp_reinfer"
    with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, csv_path)


def _write_artifacts(out_dir, model, updates, changes, stats):
    os.makedirs(out_dir, exist_ok=True)
    summ = {
        "时间": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "模型版本": model["version"],
        "代码指纹": (model["manifest"].get("code_fingerprint") or "")[:16],
        "覆盖行数": len(updates),
        "变更目标数": len(changes),
        "各目标变更": {t: dict(stats[t]) for t in C.TARGETS},
    }
    with open(os.path.join(out_dir, "reinfer_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summ, f, ensure_ascii=False, indent=2)
    log = os.path.join(out_dir, "reinfer_log.csv")
    with open(log, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["PRPO单号", "目标", "变化", "原值", "原匹配度", "新值", "新匹配度", "来源"])
        for c in changes:
            w.writerow([c["单号"], c["目标"], c["变化"], c["原值"], c["原匹配度"],
                        c["新值"], c["新匹配度"], c["来源"]])
    return summ, os.path.join(out_dir, "reinfer_summary.json"), log


def run(write=False, tag=None, db_path=None, version=None, out_dir=None):
    db_path = db_path or C.DEFAULT_DB
    csv_path = os.path.join(C.ROOT, CSV_NAME)
    model = S.load_model(version)
    con = C.connect(db_path)
    try:
        rows = C.read_fc_rows(con)
        protected = sample_protected_nos(con, rows)
    finally:
        con.close()
    updates, changes, stats = build_updates(rows, protected, model)
    reinferable_n = sum(1 for r in rows if is_reinferable(r, protected))
    out = {"ok": True, "write": bool(write), "模型版本": model["version"],
           "库内行数": len(rows), "非样本行": reinferable_n,
           "样本保护行数": len(protected), "覆盖行数": len(updates),
           "变更目标数": len(changes),
           "各目标变更": {t: dict(stats[t]) for t in C.TARGETS}}
    if not write:
        out["提示"] = "dry-run：未改库/CSV；确认后加 --write"
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return out
    for p in (db_path, csv_path):
        if not os.path.exists(p):
            raise RuntimeError("文件不存在: %s" % p)
    stamp = tag or datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    db_bak = _backup(db_path, stamp)
    csv_bak = _backup(csv_path, stamp)
    try:
        _apply_db(db_path, updates)
        _apply_csv(csv_path, updates)
    except Exception:
        shutil.copy2(db_bak, db_path)
        shutil.copy2(csv_bak, csv_path)
        raise
    out_dir = out_dir or os.path.join(C.ARTIFACT_DIR, model["version"])
    summ, summary_path, log_path = _write_artifacts(out_dir, model, updates, changes, stats)
    out.update({"db_backup": db_bak, "csv_backup": csv_bak,
                "summary": summary_path, "log": log_path})
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return out


def main():
    ap = argparse.ArgumentParser(description="用当前模型重新推断全部非样本行（样本不动）")
    ap.add_argument("--write", action="store_true", help="实际写入；默认 dry-run")
    ap.add_argument("--tag", default=None, help="备份后缀，默认时间戳")
    ap.add_argument("--db", default=None)
    ap.add_argument("--version", default=None, help="指定模型版本，默认激活版本")
    a = ap.parse_args()
    run(a.write, a.tag, a.db, a.version)


if __name__ == "__main__":
    main()
