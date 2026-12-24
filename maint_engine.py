# -*- coding: utf-8 -*-
"""FC 规则表与维度表辅助（极简）。

规则表 fc_rule 只有两列：
    id    INTEGER PRIMARY KEY AUTOINCREMENT   自增主键
    rule  TEXT                                规则长文本（自然语言）

规则只供大模型匹配时读取，系统内不解析、不执行任何规则，也没有任何
机器学习/相似度/样本匹配逻辑。匹配由 fc_llm_label.py 导给大模型逐行判断。

另两部分：
  sync_new_fc_rows     新 PRPO 单号补进 dim_fc_category，只补来源字段，类别留空
  set_manual_categories 人工改类别，只写回并把该类别匹配度标「手动」
"""
import os
import sqlite3

import db_manager as db

FC_RULE_TABLE = "fc_rule"
LABEL_COLS = ("业务子类别", "保险类别", "市场活动类型", "是否内部采购", "是否厂家采购",
              "业务类别", "厂家指定供应商")
MATCH_COLS = {
    "业务子类别": "业务子类别匹配度",
    "保险类别": "保险类别匹配度",
    "市场活动类型": "市场活动类型匹配度",
    "是否内部采购": "是否内部采购匹配度",
    "是否厂家采购": "是否厂家采购匹配度",
    "业务类别": "业务类别匹配度",
    "厂家指定供应商": "厂家指定供应商匹配度",
}


def ensure_tables(con):
    con.execute("""CREATE TABLE IF NOT EXISTS fc_rule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rule TEXT NOT NULL)""")
    # 合法取值扩展：库里还没有、但规则明确要用的新标签值放这里，
    # 否则 fc_llm_label.py 的取值校验会拒绝写入（如新增子类别「车辆加油」）。
    con.execute("""CREATE TABLE IF NOT EXISTS fc_legal_value (
        label TEXT NOT NULL,
        value TEXT NOT NULL,
        note  TEXT,
        PRIMARY KEY (label, value))""")
    con.commit()


def con_open():
    con = sqlite3.connect(db.DB_PATH)
    con.row_factory = sqlite3.Row
    ensure_tables(con)
    return con


def list_rules(con):
    """规则表全量（id, rule），按主键顺序。"""
    return [dict(r) for r in con.execute(
        "SELECT id, rule FROM fc_rule ORDER BY id").fetchall()]


def add_rule(con, text):
    """新增一条规则（文本完全相同的视为重复，返回已存在的 id）。

    用户口头给出的新规则一律走这里入库，避免手工拼 SQL 造成重复或格式不一。
    返回 (id, created)。
    """
    text = (text or "").strip()
    if not text:
        raise ValueError("规则文本不能为空")
    ensure_tables(con)
    row = con.execute("SELECT id FROM fc_rule WHERE rule=?", (text,)).fetchone()
    if row:
        return row[0], False
    cur = con.execute("INSERT INTO fc_rule(rule) VALUES(?)", (text,))
    con.commit()
    return cur.lastrowid, True


def match_col_of(cat_col):
    """类别列 → 对应匹配度列。"""
    return MATCH_COLS.get(cat_col, "")


def add_legal_value(con, label, value, note=""):
    """登记一个合法取值（库里还没有、但规则要用的新标签）。

    例：规则要求「业务子类别=车辆加油」，而库里从没出现过这个值，
    不登记的话 fc_llm_label.py 的取值校验会拒写。返回 (created)。
    """
    label = (label or "").strip()
    value = (value or "").strip()
    if not label or not value:
        raise ValueError("label 和 value 都不能为空")
    if label not in LABEL_COLS:
        raise ValueError("未知标签列：%s（可选 %s）" % (label, "、".join(LABEL_COLS)))
    ensure_tables(con)
    row = con.execute(
        "SELECT value FROM fc_legal_value WHERE label=? AND value=?",
        (label, value)).fetchone()
    if row:
        return False
    con.execute("INSERT INTO fc_legal_value(label,value,note) VALUES(?,?,?)",
                (label, value, (note or "").strip()))
    con.commit()
    return True


def legal_value_extras(con):
    """{标签列: [扩展合法值...]}，供 fc_llm_label.py 与库内既有取值合并。"""
    ensure_tables(con)
    out = {}
    for r in con.execute(
            "SELECT label, value FROM fc_legal_value ORDER BY label, value"):
        out.setdefault(r[0], []).append(r[1])
    return out


def set_manual_categories(con, ref_no, cats, changed=None):
    """人工确认的类别写回维表；changed 限定的类别匹配度标「手动」。

    cats：{类别列: 值}；changed：本次实际改动的类别列名列表。返回 (ok, message)。
    """
    ref_no = str(ref_no or "").strip()
    if not ref_no:
        return False, "单号为空"
    fcols = {r[1] for r in con.execute('PRAGMA table_info(dim_fc_category)')}
    changed_set = set(changed) if changed is not None else None
    sets, vals = [], []
    for cname, cval in (cats or {}).items():
        if cname not in fcols:
            continue
        if changed_set is not None and cname not in changed_set:
            continue
        sets.append('"%s"=?' % cname)
        vals.append(cval)
        mcol = match_col_of(cname)
        if mcol and mcol in fcols:
            sets.append('"%s"=?' % mcol)
            vals.append("手动")
    if not sets:
        return False, "没有可写入的类别"
    vals.append(ref_no)
    con.execute('UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % ",".join(sets), vals)
    con.commit()
    return True, "已手动标注（改动类别匹配度标「手动」）"


def sync_new_fc_rows(con, ref_nos, trigger="import"):
    """把新导入的 PRPO 单号补进 dim_fc_category（只补来源字段，类别留空）。

    幂等：已存在单号不重复插入。返回 {"inserted": n}。
    """
    ref_nos = list(dict.fromkeys(str(x) for x in (ref_nos or []) if str(x).strip()))
    if not ref_nos:
        return {"inserted": 0}
    # 临时表承载单号，避免 IN(...) 变量数超 SQLite 上限
    con.execute("CREATE TEMP TABLE IF NOT EXISTS _fc_new_nos(no TEXT PRIMARY KEY)")
    con.execute("DELETE FROM _fc_new_nos")
    con.executemany("INSERT OR IGNORE INTO _fc_new_nos(no) VALUES(?)",
                    [(n,) for n in ref_nos])
    src = con.execute(
        'SELECT p."表单编号",p."说明",p."供应商名称",p."提交日期" '
        'FROM fct_prpo p JOIN _fc_new_nos t ON t.no=p."表单编号"').fetchall()
    existing = {r[0] for r in con.execute(
        'SELECT d."prpo单号" FROM dim_fc_category d JOIN _fc_new_nos t '
        'ON t.no=d."prpo单号"').fetchall()}
    inserted = 0
    for r in src:
        no = str(r[0] or "").strip()
        if not no or no in existing:
            continue
        # 「部门」列已从 FC 表移除（2026-12-14），只补说明/供应商/提交日期
        con.execute(
            'INSERT INTO dim_fc_category("prpo单号","说明","供应商名称","提交日期") '
            'VALUES(?,?,?,?)', (no, r[1], r[2], r[3]))
        inserted += 1
    if inserted:
        con.commit()
    # 同步 CSV（仅主库）：追加新行，避免 fc_category_build.py 全量覆写时丢失
    if inserted:
        try:
            con_db = ""
            try:
                con_db = con.execute("PRAGMA database_list").fetchone()[2] or ""
            except Exception:
                pass
            if con_db and os.path.abspath(con_db) == os.path.abspath(db.DB_PATH):
                import csv as _csv
                csv_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                        "dim_fc_category.csv")
                with open(csv_path, encoding="utf-8-sig", newline="") as f:
                    rd = _csv.DictReader(f)
                    fields = rd.fieldnames
                    have = {r.get("prpo单号", "") for r in rd}
                new_rows = con.execute(
                    'SELECT d."prpo单号",d."业务子类别",d."业务子类别匹配度",'
                    'd."保险类别",d."保险类别匹配度",'
                    'd."市场活动类型",d."市场活动类型匹配度",'
                    'd."是否内部采购",d."是否内部采购匹配度",'
                    'd."是否厂家采购",d."是否厂家采购匹配度",'
                    'd."厂家指定供应商",d."厂家指定供应商匹配度",'
                    'd."业务类别",d."业务类别匹配度",d."说明",'
                    'd."供应商名称",d."提交日期" FROM dim_fc_category d '
                    'JOIN _fc_new_nos t ON t.no=d."prpo单号"').fetchall()
                with open(csv_path, "a", encoding="utf-8-sig", newline="") as f:
                    w = _csv.DictWriter(f, fieldnames=fields)
                    for r in new_rows:
                        no = str(r["prpo单号"] or "").strip()
                        if no and no not in have:
                            w.writerow({k: (r[k] or "") for k in fields})
        except Exception:
            pass
    return {"inserted": inserted}


def _cli():
    """命令行入口：规则表与合法取值的增删查。

    python maint_engine.py rule list
    python maint_engine.py rule add "用一句话写清规则"
    python maint_engine.py rule del 5
    python maint_engine.py legal list
    python maint_engine.py legal add "业务子类别" "车辆加油"
    """
    import argparse
    ap = argparse.ArgumentParser(description="FC 规则表 fc_rule 维护")
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("rule", help="规则表操作")
    p.add_argument("action", choices=["list", "add", "del"])
    p.add_argument("text", nargs="?", default="",
                   help="add 时为规则文本；del 时为规则 id")
    q = sub.add_parser("legal", help="合法取值扩展（库里还没有的新标签值）")
    q.add_argument("action", choices=["list", "add"])
    q.add_argument("label", nargs="?", default="", help="标签列，如 业务子类别")
    q.add_argument("value", nargs="?", default="", help="取值，如 车辆加油")
    a = ap.parse_args()
    if a.cmd not in ("rule", "legal"):
        ap.print_help()
        return 0

    con = con_open()
    try:
        if a.cmd == "legal":
            if a.action == "list":
                ex = legal_value_extras(con)
                if not ex:
                    print("还没有扩展合法取值。")
                for lab, vals in ex.items():
                    print("%s: %s" % (lab, "、".join(vals)))
            else:
                created = add_legal_value(con, a.label, a.value)
                print("%s %s=%s" % ("已登记" if created else "已存在，未重复登记",
                                    a.label, a.value))
            return 0
        if a.action == "list":
            rows = list_rules(con)
            for r in rows:
                print("%s | %s" % (r["id"], r["rule"]))
            print("共 %d 条规则" % len(rows))
        elif a.action == "add":
            rid, created = add_rule(con, a.text)
            print("%s id=%s" % ("已新增" if created else "已存在，未重复添加", rid))
        else:
            rid = int(a.text)
            cur = con.execute("DELETE FROM fc_rule WHERE id=?", (rid,))
            con.commit()
            print("已删除 %d 条（id=%s）" % (cur.rowcount, rid))
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli())
