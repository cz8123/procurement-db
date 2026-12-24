# -*- coding: utf-8 -*-
"""采购周更新 · FC 表同步（只同步来源字段 + 补入新行，不打标签）。

设计目标：
  · 只做两件事：存量行来源字段刷新、新单号补入；绝不写任何类别标签与匹配度。
  · 容忍结构不一致：来源字段按「两表都存在」取交集；缺列只告警、跳过，不中断。
  · CSV 按 prpo单号 增量同步来源字段，不重建、不覆盖标签列。

用法：
  python fc_sync_weekly.py snapshot   # 导入前：存 fct_prpo 现有表单编号到 baseline
  python fc_sync_weekly.py sync       # 导入后：算 new_nos，刷新 + 补入 + CSV 同步
"""
import argparse
import csv
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import maint_engine as me

DB = os.path.join(HERE, "procurement.db")
STATE = os.path.join(HERE, ".workbuddy", "automation_state")
BASELINE = os.path.join(STATE, "baseline_prpo_nos.json")
RESULT = os.path.join(STATE, "fc_sync_result.json")
CSV_PATH = os.path.join(HERE, "dim_fc_category.csv")
SRC_COLS = ["说明", "供应商名称", "提交日期"]


def _cols(con, table):
    return [r[1] for r in con.execute('PRAGMA table_info("%s")' % table)]


def _load_nos(path):
    data = json.load(open(path, encoding="utf-8"))
    if isinstance(data, dict):
        data = next((data[k] for k in ("nos", "form_nos", "表单编号", "baseline") if k in data),
                    list(data))
    return [str(x).strip() for x in data if str(x).strip()]


def do_snapshot():
    os.makedirs(STATE, exist_ok=True)
    con = sqlite3.connect(DB)
    try:
        nos = [str(r[0]).strip() for r in con.execute('SELECT "表单编号" FROM fct_prpo')]
    finally:
        con.close()
    json.dump(nos, open(BASELINE, "w", encoding="utf-8"), ensure_ascii=False)
    print("baseline 记录表单编号数:", len(nos))
    print("baseline 文件:", BASELINE)


def _sync_csv_source(no_to_src, src_cols, warnings):
    """按 prpo单号 增量同步来源字段到 CSV；不动标签列、不重建。"""
    if not os.path.exists(CSV_PATH):
        warnings.append("CSV 不存在，来源字段未同步: " + CSV_PATH)
        return {"synced": 0}
    try:
        with open(CSV_PATH, encoding="utf-8-sig", newline="") as f:
            rd = csv.DictReader(f)
            fields = rd.fieldnames or []
            rows = list(rd)
    except Exception as e:  # noqa: BLE001 - 结构不一致时降级为告警
        warnings.append("CSV 读取失败，来源字段未同步: %s" % e)
        return {"synced": 0}
    if "prpo单号" not in fields:
        warnings.append("CSV 缺 prpo单号 列，来源字段未同步")
        return {"synced": 0}
    write_cols = [c for c in src_cols if c in fields]
    miss_cols = [c for c in src_cols if c not in fields]
    if miss_cols:
        warnings.append("CSV 缺来源字段列，跳过: %s" % miss_cols)
    changed, hit = 0, 0
    for row in rows:
        no = (row.get("prpo单号") or "").strip()
        if no in no_to_src:
            hit += 1
            for c in write_cols:
                v = no_to_src[no].get(c) or ""
                if (row.get(c) or "") != v:
                    changed += 1
                    row[c] = v
    tag = datetime.now().strftime("%Y%m%d_%H%M%S")
    try:
        shutil.copyfile(CSV_PATH, "%s.bak_%s" % (CSV_PATH, tag))
        with open(CSV_PATH, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(rows)
        return {"synced": changed, "matched": hit, "rows": len(rows), "cols": write_cols}
    except Exception as e:  # noqa: BLE001
        warnings.append("CSV 写回失败，来源字段未同步: %s" % e)
        return {"synced": 0}


def do_sync():
    warnings = []
    base = _load_nos(BASELINE)
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    try:
        fct_cols = _cols(con, "fct_prpo")
        fc_cols = _cols(con, "dim_fc_category")
        if "表单编号" not in fct_cols:
            raise SystemExit("fct_prpo 缺主键列「表单编号」，无法计算新增单号")
        if "prpo单号" not in fc_cols:
            raise SystemExit("dim_fc_category 缺主键列「prpo单号」，无法同步")

        now_nos = [str(r[0]).strip() for r in con.execute('SELECT "表单编号" FROM fct_prpo')]
        base_set = set(base)
        new_nos = [n for n in dict.fromkeys(now_nos) if n and n not in base_set]

        # 来源字段取两表交集：结构不一致时缺谁跳谁，只告警不中断
        src_cols = [c for c in SRC_COLS if c in fct_cols and c in fc_cols]
        miss = [c for c in SRC_COLS if c not in src_cols]
        if miss:
            warnings.append("来源字段在 fct_prpo/dim_fc_category 缺失，跳过: %s" % miss)

        changed_nos = []
        if src_cols:
            sel = ", ".join('p."%s" AS "%s"' % (c, c) for c in src_cols)
            joined = {}
            for r in con.execute('SELECT d."prpo单号" AS no, %s FROM dim_fc_category d '
                                 'JOIN fct_prpo p ON p."表单编号"=d."prpo单号"' % sel):
                joined[r["no"]] = {c: r[c] for c in src_cols}
            set_sql = ", ".join('"%s"=?' % c for c in src_cols)
            for r in con.execute('SELECT "prpo单号" AS no, %s FROM dim_fc_category'
                                 % ", ".join('"%s"' % c for c in src_cols)):
                no = r["no"]
                if no not in joined:
                    continue
                new = joined[no]
                old = {c: r[c] for c in src_cols}
                if any((old[c] or "") != (new[c] or "") for c in src_cols):
                    con.execute('UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % set_sql,
                                [new[c] for c in src_cols] + [no])
                    changed_nos.append(no)
            con.commit()

        # 新单号补入（只补来源字段，类别/匹配度留空）；结构不一致时降级告警
        if new_nos:
            try:
                inserted = me.sync_new_fc_rows(con, new_nos, trigger="每周一定时导入").get("inserted", 0)
            except Exception as e:  # noqa: BLE001
                inserted = 0
                warnings.append("新增补入失败（结构不一致？）: %s；数据库其余数据未受影响" % e)
        else:
            inserted = 0

        # 收集需要同步到 CSV 的来源字段（存量变化 + 新增）
        no_to_src = {}
        if src_cols:
            q = 'SELECT %s FROM dim_fc_category WHERE "prpo单号"=?' % ", ".join('"%s"' % c for c in src_cols)
            for no in set(changed_nos) | set(new_nos):
                row = con.execute(q, (no,)).fetchone()
                if row:
                    no_to_src[no] = {c: row[c] for c in src_cols}
        csv_res = _sync_csv_source(no_to_src, src_cols, warnings) if no_to_src else {"synced": 0}

        result = {
            "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "baseline_count": len(base_set),
            "new_nos": new_nos,
            "new_prpo_count": len(new_nos),
            "fc_inserted": inserted,
            "changed_nos": changed_nos,
            "source_field_changes": len(changed_nos),
            "source_cols": src_cols,
            "csv_sync": csv_res,
            "warnings": warnings,
        }
        json.dump(result, open(RESULT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print("新增 PRPO:", len(new_nos))
        print("FC 新增补入:", inserted)
        print("存量来源字段刷新:", len(changed_nos))
        print("CSV 来源字段同步:", json.dumps(csv_res, ensure_ascii=False))
        print("告警:", json.dumps(warnings, ensure_ascii=False))
        print("结果文件:", RESULT)
    finally:
        con.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["snapshot", "sync"])
    a = ap.parse_args()
    if a.mode == "snapshot":
        do_snapshot()
    else:
        do_sync()
