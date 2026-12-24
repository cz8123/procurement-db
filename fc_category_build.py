# -*- coding: utf-8 -*-
"""业务分类维度表 dim_fc_category 的幂等构建脚本。

来源（固化入库 dim_fc_category.csv，源 Excel 在桌面且 *.xlsx 不入库）：
    - 全量 PRPO 单号（fct_prpo.表单编号，46,321 行）为基准，一单一行；
    - 「业务类别 / 业务子类别 / 保险类别」来自 FC占比分析.xlsx「清洁版」，
      仅 14,378 个单号有值，其余留空；
    - 「部门 / 说明 / 供应商名称 / 提交日期」来自 fct_prpo 同名字段，全量带入。
用法：
    python fc_category_build.py            # 重建表 + 导入
    python fc_category_build.py --report   # 只读：核对库内数据

表结构：
    id           INTEGER PRIMARY KEY AUTOINCREMENT  序号
    prpo单号     TEXT   映射 fct_prpo.表单编号
    业务子类别   TEXT   清洁版历史标签 / 人工标注 / 大模型按规则匹配写入
    业务子类别匹配度 TEXT 百分比，或「样本」「手动」文字标记
    保险类别     TEXT   同上（赠送/续保等）
    保险类别匹配度 TEXT
    是否内部采购 TEXT   同上：是/否
    是否内部采购匹配度 TEXT
    是否厂家采购 TEXT   同上：是/否
    是否厂家采购匹配度 TEXT
    业务类别     TEXT   同上（附件/售后/市场/行政/销售/DT/二手车/PX/工程/财务/ESG）
    业务类别匹配度 TEXT
    部门 / 说明 / 供应商名称 / 提交日期 TEXT 来自 fct_prpo
"""
import csv
import os
import sqlite3
import sys

import db_manager as db

TABLE = "dim_fc_category"
CSV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dim_fc_category.csv")
LABEL = "业务分类(FC)"
DESCR = "PRPO 全量单号 → 业务类别/业务子类别/保险类别/是否内部采购/是否厂家采购（清洁版14378标「原始」+ 推断带匹配度）+ PRPO 说明/供应商/提交日期"

# 列序：来源列前置（提交日期/说明/供应商），业务类别紧随，其余类别在后，单号收尾。
# 「部门」列已于 2026-12-14 移除，不再从 PRPO 带过来（部门看 fct_prpo.部门）。
COLS = ["提交日期", "说明", "供应商名称",
        "业务类别", "业务类别匹配度",
        "业务子类别", "业务子类别匹配度",
        "保险类别", "保险类别匹配度",
        "市场活动类型", "市场活动类型匹配度",
        "是否内部采购", "是否内部采购匹配度",
        "是否厂家采购", "是否厂家采购匹配度",
        "厂家指定供应商", "厂家指定供应商匹配度",
        "prpo单号"]


def read_csv():
    with open(CSV_PATH, encoding="utf-8-sig", newline="") as f:
        r = csv.DictReader(f)
        return [tuple(row.get(c, "") or "" for c in COLS) for row in r]


def report(con):
    n = con.execute('SELECT COUNT(*) FROM "%s"' % TABLE).fetchone()[0]
    fy = con.execute(
        'SELECT COUNT(*) FROM "%s" d JOIN fct_prpo p ON p."表单编号"=d."prpo单号"' % TABLE
    ).fetchone()[0]
    cat1 = con.execute('SELECT COUNT(*) FROM "%s" WHERE TRIM("业务子类别")<>\'\'' % TABLE
                       ).fetchone()[0]
    dept = con.execute('SELECT COUNT(*) FROM "%s" WHERE TRIM("业务类别")<>\'\'' % TABLE
                       ).fetchone()[0]
    print("%s：%d 行；映射 fct_prpo 命中 %d 行；清洁版有分类 %d 行 / 有业务类别 %d 行"
          % (TABLE, n, fy, cat1, dept))


def build(con, recreate=False):
    rows = read_csv()
    if recreate and con.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='%s'" % TABLE
    ).fetchone()[0]:
        con.execute('DROP TABLE "%s"' % TABLE)   # 列顺序调整时用，数据来自 CSV
    con.execute(
        'CREATE TABLE IF NOT EXISTS "%s" (id INTEGER PRIMARY KEY AUTOINCREMENT)' % TABLE)
    cols = {r[1] for r in con.execute('PRAGMA table_info("%s")' % TABLE)}
    for c in COLS:
        if c not in cols:
            con.execute('ALTER TABLE "%s" ADD COLUMN "%s" TEXT' % (TABLE, c))
    con.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS ix_fc_cat_prpo ON "%s"("prpo单号")' % TABLE)
    # 看板四个全局筛选要走索引，否则带筛选的 /data 会退化成多次全表扫描
    for name, col in (("ix_fc_biz", "业务类别"), ("ix_fc_sub", "业务子类别"),
                      ("ix_fc_internal", "是否内部采购"), ("ix_fc_oemp", "是否厂家采购")):
        con.execute('CREATE INDEX IF NOT EXISTS "%s" ON "%s"("%s")' % (name, TABLE, col))
    # 幂等：清空后全量重写；清 sqlite_sequence 保证 id 恒从 1 连续
    con.execute('DELETE FROM "%s"' % TABLE)
    if con.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
            "AND name='sqlite_sequence'").fetchone()[0]:
        con.execute("DELETE FROM sqlite_sequence WHERE name=?", (TABLE,))
    ph = ",".join("?" for _ in COLS)
    names = ",".join('"%s"' % c for c in COLS)
    con.executemany(
        'INSERT INTO "%s"(%s) VALUES (%s)' % (TABLE, names, ph), rows)
    con.commit()
    print("已重建 %s：导入 %d 行（来源 dim_fc_category.csv）" % (TABLE, len(rows)))
    report(con)


def main():
    if not os.path.isfile(CSV_PATH):
        print("缺少数据源 dim_fc_category.csv，无法构建。")
        return 1
    con = sqlite3.connect(db.DB_PATH)
    try:
        if "--report" in sys.argv:
            report(con)
        else:
            build(con, recreate="--recreate" in sys.argv)
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
