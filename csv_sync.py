# -*- coding: utf-8 -*-
"""把库里的 FC 标签同步回 dim_fc_category.csv（只改指定单号的行）。

CSV 是必须入库的真相源之一，但全量重建会用旧值覆盖库里的新打标结果，
所以这里按单号做增量同步：只更新给定单号的标签/匹配度列，其余行原样保留。

用法：
    python csv_sync.py --refs .workbuddy/fuel_targets.txt
    python csv_sync.py --refs "单号1,单号2"
    python csv_sync.py --empty            # 同步所有类别为空的行
"""
import argparse
import csv
import os
import shutil
import sqlite3
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "dim_fc_category.csv")
DB = os.path.join(HERE, "procurement.db")

LABELS = ["业务子类别", "业务子类别匹配度", "保险类别", "保险类别匹配度",
          "市场活动类型", "市场活动类型匹配度",
          "是否内部采购", "是否内部采购匹配度", "是否厂家采购", "是否厂家采购匹配度",
          "业务类别", "业务类别匹配度",
          "厂家指定供应商", "厂家指定供应商匹配度"]


def parse_refs(spec):
    """解析单号列表。注意单号内部可能含空格（如 CN-PRPO-HZZY -2024-000017，库里共 117 个），
    因此只能按行/逗号切分并 strip 两端，绝不能用 str.split() 按任意空白切碎。"""
    spec = (spec or "").strip()
    if not spec:
        return []
    if os.path.exists(spec):
        with open(spec, encoding="utf-8-sig") as f:
            raw = f.read()
        # 每行一个单号；兼容一行内逗号分隔；只去两端空白，保留单号内部空格
        parts = []
        for line in raw.splitlines():
            for x in line.split(","):
                x = x.strip()
                if x:
                    parts.append(x)
        return parts
    return [x.strip() for x in spec.split(",") if x.strip()]


def main():
    ap = argparse.ArgumentParser(description="按单号增量同步 FC 标签到 CSV")
    ap.add_argument("--refs", help="单号文件路径，或逗号分隔的单号")
    ap.add_argument("--empty", action="store_true", help="同步所有类别为空的行")
    a = ap.parse_args()

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cols = ",".join('"%s"' % c for c in LABELS)
    if a.empty:
        cur = con.execute(
            'SELECT "prpo单号",%s FROM dim_fc_category '
            'WHERE "业务子类别" IS NULL OR TRIM("业务子类别")=\'\'' % cols)
        nos = None
    else:
        nos = parse_refs(a.refs)
        if not nos:
            print("错误：需要 --refs 或 --empty", file=sys.stderr)
            return 2
        cur = con.execute(
            'SELECT "prpo单号",%s FROM dim_fc_category WHERE "prpo单号" IN (%s)'
            % (cols, ",".join("?" * len(nos))), nos)
    upd = {r["prpo单号"]: {c: (r[c] or "") for c in LABELS} for r in cur}
    con.close()
    if not upd:
        print("没有需要同步的行。")
        return 0

    tag = datetime.now().strftime("%Y%m%d_%H%M%S")
    shutil.copyfile(CSV, "%s.bak_%s" % (CSV, tag))

    changed, rows = 0, []
    with open(CSV, encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        fields = rd.fieldnames
        for row in rd:
            ref = (row.get("prpo单号") or "").strip()
            if ref in upd:
                if any((row.get(c) or "") != upd[ref][c] for c in LABELS):
                    changed += 1
                row.update(upd[ref])
            rows.append(row)

    with open(CSV, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)

    missing = set(upd) - {(r.get("prpo单号") or "").strip() for r in rows}
    print("CSV 同步：命中 %d 行 / 实际改动 %d 行 / CSV 共 %d 行" %
          (len(upd) - len(missing), changed, len(rows)))
    print("备份：%s.bak_%s" % (os.path.basename(CSV), tag))
    if missing:
        print("警告：库里有 %d 个单号不在 CSV 中（CSV 缺行）：%s" %
              (len(missing), ", ".join(sorted(missing)[:5])))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
