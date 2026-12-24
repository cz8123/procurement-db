# -*- coding: utf-8 -*-
"""数据库跨端同步标记与校验（只读校验 / 更新基线记录）。

用法：
  python db_sync.py check                # 另一边 git pull 后运行：核对本地库与远端记录
  python db_sync.py mark "变化摘要"      # 本边数据库有变化、准备 commit+push 前运行

记录文件：docs/数据库同步记录.md（随 git 入库）
"""
import csv
import datetime
import hashlib
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
REC = os.path.join(ROOT, "docs", "数据库同步记录.md")
DB = os.path.join(ROOT, "procurement.db")
CSV = os.path.join(ROOT, "dim_fc_category.csv")
BEGIN, END = "<!-- DB_SYNC_BEGIN -->", "<!-- DB_SYNC_END -->"
HBEGIN, HEND = "<!-- DB_SYNC_HISTORY_BEGIN -->", "<!-- DB_SYNC_HISTORY_END -->"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1024 * 1024), b""):
            h.update(b)
    return h.hexdigest()


def stats():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    db = {r["prpo单号"]: dict(r) for r in c.execute("SELECT * FROM dim_fc_category")}
    with open(CSV, encoding="utf-8-sig", newline="") as f:
        csvr = {r["prpo单号"]: r for r in csv.DictReader(f)}
    diff = sum(
        1 for k, r in db.items() for col, v in r.items()
        if ("" if v is None else str(v)) != (csvr[k].get(col) or "")
    )
    return {
        "rows": len(db),
        "diff": diff,
        "samples": sum(1 for r in db.values() if r["业务子类别匹配度"] == "样本"),
        "rule_max": c.execute("SELECT max(id) FROM fc_rule").fetchone()[0],
        "db_sha": sha256(DB),
        "db_size": os.path.getsize(DB),
        "csv_sha": sha256(CSV),
        "csv_size": os.path.getsize(CSV),
    }


def parse_block(text, begin, end):
    if begin not in text or end not in text:
        return None
    return text.split(begin, 1)[1].split(end, 1)[0]


def kv(block):
    out = {}
    for line in block.splitlines():
        if ":" in line and not line.lstrip().startswith("#"):
            k, v = line.split(":", 1)
            out[k.strip().lstrip("-* ").strip()] = v.strip()
    return out


def check():
    if not os.path.isfile(REC):
        print("[DB_SYNC] 缺少记录文件 docs/数据库同步记录.md，请先 git pull 或运行 python db_sync.py mark")
        return 1
    text = open(REC, encoding="utf-8").read()
    block = parse_block(text, BEGIN, END)
    if not block:
        print("[DB_SYNC] 记录文件缺少基线标记块")
        return 1
    rec = kv(block)
    s = stats()
    ok_db = rec.get("procurement.db SHA256") == s["db_sha"]
    ok_csv = rec.get("dim_fc_category.csv SHA256") == s["csv_sha"]
    if ok_db and ok_csv:
        print("[DB_SYNC] ✅ 本地数据库与远端记录一致，无需更新")
        print("  基线: %s | %s" % (rec.get("更新时间", "?"), rec.get("变化摘要", "?")))
        return 0
    print("[DB_SYNC] ⚠️ 本地数据库与远端记录不一致，需要更新数据库！")
    for name, ok, cur, want in (
        ("procurement.db", ok_db, s["db_sha"], rec.get("procurement.db SHA256")),
        ("dim_fc_category.csv", ok_csv, s["csv_sha"], rec.get("dim_fc_category.csv SHA256")),
    ):
        if not ok:
            print("  %s: 本地 %s / 远端 %s" % (name, cur[:16], (want or "")[:16]))
    print("  远端基线: %s | %s" % (rec.get("更新时间", "?"), rec.get("变化摘要", "?")))
    print("  获取方式: %s" % rec.get("获取方式", "向另一边索取同版本 procurement.db + dim_fc_category.csv"))
    print("  提示: 数据库不入库(.gitignore)，git pull 只更新代码与记录；请成对同步 db 与 csv 后重跑本命令。")
    return 2


def mark(summary):
    s = stats()
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    if not os.path.isfile(REC):
        print("[DB_SYNC] 缺少记录文件:", REC)
        return 1
    text = open(REC, encoding="utf-8").read()
    block = "\n".join([
        "- 更新时间: %s" % now,
        "- 变化摘要: %s" % summary,
        "- procurement.db SHA256: %s" % s["db_sha"],
        "- procurement.db 大小: %.1f MB (%d bytes)" % (s["db_size"] / 1024 ** 2, s["db_size"]),
        "- dim_fc_category.csv SHA256: %s" % s["csv_sha"],
        "- dim_fc_category.csv 大小: %.1f MB (%d bytes)" % (s["csv_size"] / 1024 ** 2, s["csv_size"]),
        "- 核对: FC %d 行, DB/CSV 差异 %d, 样本 %d, fc_rule max id=%d" % (
            s["rows"], s["diff"], s["samples"], s["rule_max"]),
        "- 获取方式: 从本边拷贝同版本 procurement.db + dim_fc_category.csv（洁净交接包亦含此基线）",
    ])
    a, b = text.split(BEGIN, 1)
    _, c = b.split(END, 1)
    text = a + BEGIN + "\n" + block + "\n" + END + c
    row = "| %s | %s | `%s` | `%s` |" % (now, summary, s["db_sha"][:12], s["csv_sha"][:12])
    ha, hb = text.split(HBEGIN, 1)
    hbody, hc = hb.split(HEND, 1)
    lines = hbody.strip("\n").splitlines()
    # 保留表头两行，插入最新行，最多 31 行历史
    head = lines[:2]
    rest = [row] + [x for x in lines[2:] if x.strip().startswith("|")]
    text = ha + HBEGIN + "\n" + "\n".join(head + rest[:30]) + "\n" + HEND + hc
    open(REC, "w", encoding="utf-8").write(text)
    print("[DB_SYNC] 基线已更新 -> %s" % REC)
    print("  %s | %s | db %s | csv %s" % (now, summary, s["db_sha"][:16], s["csv_sha"][:16]))
    return 0


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    if cmd == "check":
        sys.exit(check())
    elif cmd == "mark":
        sys.exit(mark(" ".join(sys.argv[2:]) or "数据库更新"))
    else:
        print(__doc__)
        sys.exit(1)
