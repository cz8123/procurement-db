# -*- coding: utf-8 -*-
"""按 audit 的确定问题修正 dim_fc_category（默认 dry-run，不改库）。

纪律：
- 只修 audit 判定的确定问题：孤立保险类别匹配度、保险类赠送/续保字眼不符；
- 样本/手动行一律不动：maint_sample 中的单号 + 任一匹配度为「样本/手动」的行；
- 数据库与 dim_fc_category.csv 同步写；写前各做一份带时间戳备份；
- 写库失败不落 CSV，CSV 失败自动回滚数据库备份；
- 输出 repair_log.csv 作为可追溯修正记录。

用法：
    python -m fc_model repair                     # 预演，只打印
    python -m fc_model repair --write              # 备份后写入
    python -m fc_model repair --write --tag xxx    # 指定备份后缀
"""
import argparse
import csv
import datetime
import json
import os
import shutil
import sqlite3
import sys

from . import common as C

import maint_engine as ME

CSV_NAME = "dim_fc_category.csv"
PROTECTED_MARKS = ("样本", "手动")


def _s(v):
    return str(v if v is not None else "").strip()


def protected_nos(con, rows):
    """样本/手动单号：maint_sample 全量 + 任一匹配度带样本/手动标记的行。"""
    nos = set()
    try:
        for r in con.execute("SELECT ref_no FROM maint_sample"):
            no = _s(r[0])
            if no:
                nos.add(no)
    except sqlite3.Error:
        pass
    for r in rows:
        if any(_s(r.get(d)) in PROTECTED_MARKS for d in C.DEG_OF.values()):
            nos.add(_s(r.get("prpo单号")))
    return nos


def build_plan(rows, protected):
    """返回 {单号: 修正记录}；同单号若两类问题都命中，以类别2字眼不符为准。"""
    plan = {}
    # 1) 孤立保险类别匹配度：保险类别空、保险类别匹配度非空
    for r in rows:
        no = _s(r.get("prpo单号"))
        if no in protected:
            continue
        if not _s(r.get("保险类别")) and _s(r.get("保险类别匹配度")):
            plan[no] = {
                "单号": no, "类别": "孤立保险类别匹配度", "kind": "isolated",
                "字段": "保险类别匹配度", "原值": _s(r.get("保险类别匹配度")), "新值": "",
                "保险类别新值": "", "说明": "保险类别为空，清空历史遗留保险类别匹配度",
            }
    # 2) 保险类赠送/续保字眼不符：生产口径 judge_fc_cat2
    for r in rows:
        no = _s(r.get("prpo单号"))
        if no in protected or _s(r.get("业务子类别")) != "保险":
            continue
        cur = _s(r.get("保险类别"))
        if cur not in ("赠送", "续保"):
            continue
        want = _s(ME.judge_fc_cat2(_s(r.get("说明"))))
        if cur == want:
            continue
        new_cat = want
        new_deg = "100.0%" if want else ""
        plan[no] = {
            "单号": no, "类别": "类别2字眼不符", "kind": "cat2_text",
            "字段": "保险类别/保险类别匹配度",
            "原值": "%s/%s" % (cur, _s(r.get("保险类别匹配度"))),
            "新值": "%s/%s" % (new_cat, new_deg),
            "保险类别新值": new_cat, "保险类别匹配度新值": new_deg,
            "说明": _s(r.get("说明"))[:120],
        }
    return plan


def _backup(path, tag):
    bak = "%s.bak_auditfix_%s" % (path, tag)
    n = 1
    while os.path.exists(bak):
        bak = "%s.bak_auditfix_%s_%d" % (path, tag, n)
        n += 1
    shutil.copy2(path, bak)
    return bak


def _apply_db(db_path, plan):
    con = sqlite3.connect(db_path)
    try:
        con.execute("BEGIN")
        for rec in plan.values():
            if rec["kind"] == "isolated":
                cur = con.execute('UPDATE dim_fc_category SET "保险类别匹配度"=? WHERE "prpo单号"=?',
                                  ("", rec["单号"]))
            else:
                cur = con.execute(
                    'UPDATE dim_fc_category SET "保险类别"=?, "保险类别匹配度"=? WHERE "prpo单号"=?',
                    (rec["保险类别新值"], rec["保险类别匹配度新值"], rec["单号"]))
            if cur.rowcount != 1:
                raise RuntimeError("主键未唯一命中: %s (rowcount=%s)" % (rec["单号"], cur.rowcount))
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def _apply_csv(csv_path, plan):
    with open(csv_path, "r", encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        fields = rd.fieldnames
        if not fields or "prpo单号" not in fields:
            raise RuntimeError("CSV 缺少 prpo单号 列")
        rows = list(rd)
    hit = set()
    for row in rows:
        rec = plan.get(_s(row.get("prpo单号")))
        if not rec:
            continue
        if "保险类别" not in fields or "保险类别匹配度" not in fields:
            raise RuntimeError("CSV 缺少保险类别/保险类别匹配度列")
        row["保险类别"] = rec.get("保险类别新值", _s(row.get("保险类别")))
        row["保险类别匹配度"] = rec.get("保险类别匹配度新值", "") if rec["kind"] == "cat2_text" else ""
        hit.add(rec["单号"])
    missing = set(plan) - hit
    if missing:
        raise RuntimeError("CSV 未找到 %d 个单号，示例: %s" % (len(missing), sorted(missing)[:3]))
    tmp = csv_path + ".tmp_auditfix"
    with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, csv_path)


def _write_log(plan, db_bak, csv_bak, db_path, csv_path):
    version = C.active_version() or "unknown"
    out_dir = os.path.join(C.ARTIFACT_DIR, version)
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "repair_log.csv")
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["修正时间", "版本", "类别", "PRPO单号", "字段", "原值", "新值", "说明"])
        now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        for rec in plan.values():
            w.writerow([now, version, rec["类别"], rec["单号"], rec["字段"],
                        rec["原值"], rec["新值"], rec["说明"]])
    return path, db_bak, csv_bak


def run(write=False, tag=None, db_path=None):
    db_path = db_path or C.DEFAULT_DB
    csv_path = os.path.join(C.ROOT, CSV_NAME)
    con = C.connect(db_path)
    try:
        rows = C.read_fc_rows(con)
        protected = protected_nos(con, rows)
    finally:
        con.close()
    plan = build_plan(rows, protected)
    by_kind = {}
    for rec in plan.values():
        by_kind[rec["类别"]] = by_kind.get(rec["类别"], 0) + 1
    out = {"ok": True, "write": bool(write), "库内行数": len(rows),
           "保护行数(样本/手动)": len(protected), "待修正": len(plan),
           "分类": by_kind, "示例": [plan[k] for k in sorted(plan)[:5]]}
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
        _apply_db(db_path, plan)
        _apply_csv(csv_path, plan)
    except Exception:
        shutil.copy2(db_bak, db_path)
        shutil.copy2(csv_bak, csv_path)
        raise
    log_path, db_bak, csv_bak = _write_log(plan, db_bak, csv_bak, db_path, csv_path)
    out.update({"db_backup": db_bak, "csv_backup": csv_bak, "repair_log": log_path})
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return out


def main():
    ap = argparse.ArgumentParser(description="按 audit 确定问题修正 FC 标记（样本/手动不动）")
    ap.add_argument("--write", action="store_true", help="实际写入；默认 dry-run")
    ap.add_argument("--tag", default=None, help="备份后缀，默认时间戳")
    ap.add_argument("--db", default=None)
    a = ap.parse_args()
    run(a.write, a.tag, a.db)


if __name__ == "__main__":
    main()
