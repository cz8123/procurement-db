# -*- coding: utf-8 -*-
"""整本 Excel 批量导入接口回归（临时库副本，绝不触碰真实 procurement.db）。

覆盖：一次预览识别全部工作表、勾选子集写入、skip 不改已有行、overwrite 覆盖、
一张表失败不影响其它表、写入前备份、表范围校验。
"""
import io
import json
import os
import shutil
import sqlite3
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import db_manager as db  # noqa: E402

COPY = os.path.join(HERE, "_tmp_batch.db")
if os.path.exists(COPY):
    os.remove(COPY)
shutil.copyfile(db.DB_PATH, COPY)
db.DB_PATH = COPY

import app  # noqa: E402

client = app.app.test_client()
PASS = 0
FAIL = 0


def check(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [OK] " + name)
    else:
        FAIL += 1
        print("  [XX] %s  %s" % (name, extra))


def con():
    c = sqlite3.connect(COPY)
    c.row_factory = sqlite3.Row
    return c


def cols(table):
    c = con()
    out = [r["name"] for r in c.execute('PRAGMA table_info("%s")' % table)]
    c.close()
    return out


def count(table):
    c = con()
    n = c.execute('SELECT COUNT(*) FROM "%s"' % table).fetchone()[0]
    c.close()
    return n


def make_xlsx(sheets):
    """sheets = {表名: (sheet名, [表头], [数据行...])}"""
    import openpyxl
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for table, (sheet, header, rows) in sheets.items():
        ws = wb.create_sheet(sheet)
        ws.append(header)
        for r in rows:
            ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


def post(path, data, tables=None, mode=None):
    form = {"file": (io.BytesIO(data), "batch.xlsx")}
    if tables is not None:
        form["tables"] = ",".join(tables)
    if mode:
        form["conflict_mode"] = mode
    return client.post(path, data=form, content_type="multipart/form-data")


# 只选两张小表做写入测试，避免动大表
T1, T2 = "fct_preapproval", "fct_supplier"
S1, S2 = db.XLSX_SHEET_OF_TABLE[T1], db.XLSX_SHEET_OF_TABLE[T2]
H1, H2 = cols(T1), cols(T2)
PK1, PK2 = db.FILE_MAP[[k for k, v in db.FILE_MAP.items() if v[0] == T1][0]][1], \
           db.FILE_MAP[[k for k, v in db.FILE_MAP.items() if v[0] == T2][0]][1]

c = con()
BASE1 = [tuple(r) for r in c.execute('SELECT * FROM "%s" ORDER BY "%s" LIMIT 2' % (T1, PK1))]
BASE2 = [tuple(r) for r in c.execute('SELECT * FROM "%s" ORDER BY "%s" LIMIT 2' % (T2, PK2))]
c.close()

# 构造：T1 一条纯新增 + 一条冲突（改第一个非主键列）；T2 一条纯新增
i1 = H1.index(PK1)
i_pk1 = H1.index(PK1)
r1 = list(BASE1[0]); r1[i_pk1] = "TEST-BATCH-NEW-001"
r2 = list(BASE1[1])
d1 = H1[1] if H1[1] != PK1 else H1[0]
i2 = H1.index(d1); r2[i2] = "测试覆盖值"
i3 = H2.index(PK2)
r3 = list(BASE2[0]); r3[i3] = "TEST-BATCH-NEW-002"
i4 = H2.index(d1) if d1 in H2 else -1
if i4 >= 0 and i4 != i3:
    r3[i4] = "测试值2"

XLSX = make_xlsx({
    T1: (S1, H1, [r1, r2]),
    T2: (S2, H2, [r3]),
})

print("== A. 一次预览识别全部工作表 ==")
pv = post("/api/import-batch-preview", XLSX).get_json()
check("预览成功", pv.get("ok") is True, pv.get("error"))
check("识别出 6 张工作表", len(pv.get("sheets", [])) == 6, len(pv.get("sheets", [])))
by_t = {s["table"]: s for s in pv.get("sheets", [])}
check("T1 计划：新增 1 / 冲突 1", by_t[T1]["new"] == 1 and by_t[T1]["conflict"] == 1,
      {k: by_t[T1].get(k) for k in ("new", "same", "conflict")})
check("T2 计划：新增 1", by_t[T2]["new"] == 1, by_t[T2].get("new"))
check("识别到的表带中文标签与字段名",
      all(s.get("label") and s.get("pk") for s in pv["sheets"] if s.get("can_import")),
      [(s.get("label"), s.get("pk")) for s in pv["sheets"]])
check("不在文件里的工作表给出提示而非报错",
      sum(1 for s in pv["sheets"] if s.get("error")) == 4,
      [(s["table"], s.get("error")) for s in pv["sheets"]])
check("预览不回传 valid_rows 大数据", all("valid_rows" not in s for s in pv["sheets"]))

print("\n== B. 勾选子集一次写入（skip） ==")
before1, before2 = count(T1), count(T2)
r = post("/api/import-batch", XLSX, [T1], "skip").get_json()
check("写入成功", r.get("ok") is True, r.get("error"))
check("只写入勾选的 T1", len(r.get("results", [])) == 1 and r["results"][0]["table"] == T1)
check("T1 新增 1 行", count(T1) == before1 + 1, (before1, count(T1)))
check("未勾选的 T2 行数不变", count(T2) == before2, (before2, count(T2)))
check("skip 不覆盖冲突行", r["results"][0]["updated"] == 0)
c = con()
v = c.execute('SELECT "%s" FROM "%s" WHERE "%s"=?' % (d1, T1, PK1),
              (BASE1[1][i_pk1],)).fetchone()[0]
c.close()
check("库里冲突行仍是原值", v == BASE1[1][i2], (v, BASE1[1][i2]))
check("写入前已备份", bool(r.get("backup")) and os.path.exists(r["backup"]), r.get("backup"))

print("\n== C. overwrite 覆盖冲突行 ==")
r = post("/api/import-batch", XLSX, [T1], "overwrite").get_json()
check("覆盖成功", r.get("ok") is True, r.get("error"))
check("覆盖 1 行、新增 0 行（新增已入库）",
      r["results"][0]["updated"] == 1 and r["results"][0]["inserted"] == 0,
      r["results"][0])
c = con()
v = c.execute('SELECT "%s" FROM "%s" WHERE "%s"=?' % (d1, T1, PK1),
              (BASE1[1][i_pk1],)).fetchone()[0]
c.close()
check("库里冲突行已改新值", v == "测试覆盖值", v)

print("\n== D. 表范围与空勾选校验 ==")
r = post("/api/import-batch", XLSX, ["fct_not_exist"]).get_json()
check("未知表被拒绝", r.get("ok") is False and "不在批量导入范围" in r.get("error", ""), r)
r = post("/api/import-batch", XLSX, []).get_json()
check("空勾选被拒绝", r.get("ok") is False and "没有勾选" in r.get("error", ""), r)

print("\n== E. 一张表失败不影响其它表 ==")
# 手工构造一个缺主键列的工作表：这里用 CSV 走不到批量接口，改为让 T1 缺主键
bad = make_xlsx({T1: (S1, [x for x in H1 if x != PK1], [tuple(r[1:]) for r in [r1]]),
                 T2: (S2, H2, [r3])})
r = post("/api/import-batch", bad, [T1, T2], "skip").get_json()
check("整体仍返回成功", r.get("ok") is True, r.get("error"))
res = {x["table"]: x for x in r.get("results", [])}
check("T1 因缺主键失败", res[T1]["ok"] is False and "主键" in res[T1]["error"], res.get(T1))
check("T2 仍照常写入", res[T2]["ok"] is True and res[T2]["inserted"] == 1, res.get(T2))

print("\n== F. 同主键多行取最后一行（草稿/正式） ==")
# 同一主键两行：首行是草稿（差异字段被改），末行与库里完全一致 → 应判为「一致」而非「冲突」
_c = con()
official = list(_c.execute('SELECT * FROM "%s" WHERE "%s"=?' % (T1, PK1),
                           (BASE1[1][i_pk1],)).fetchone())
_c.close()
draft = list(official); draft[i2] = "FormRef-_Draft_TEST"
dupxlsx = make_xlsx({T1: (S1, H1, [draft, official])})
pv = post("/api/import-batch-preview", dupxlsx).get_json()
s1 = [x for x in pv["sheets"] if x["table"] == T1][0]
check("重复主键预览：valid 不重复计数、dup 标记、冲突按末行算为 0",
      s1["valid"] == 1 and s1["rows"] == 2 and s1.get("dup_in_file") == 1 and
      s1["conflict"] == 0 and s1["same"] == 1, s1)
r = post("/api/import-batch", dupxlsx, [T1], "overwrite").get_json()
res = r["results"][0]
check("写入用末行：覆盖 0 行（没有把草稿写进库）",
      res.get("ok") and res.get("updated") == 0, res)
c = con()
v = c.execute('SELECT "%s" FROM "%s" WHERE "%s"=?' % (d1, T1, PK1),
              (BASE1[1][i_pk1],)).fetchone()[0]
c.close()
check("库里字段仍是正式值（未被草稿覆盖）", v == official[i2], (v, official[i2]))

print("\n== G. SSE 进度事件（stream=1） ==")


def sse_events(resp):
    out = []
    for block in resp.get_data(as_text=True).strip().split("\n\n"):
        ev, raw = "", ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev = line[6:].strip()
            elif line.startswith("data:"):
                raw += line[5:].strip()
        if ev and raw:
            out.append((ev, json.loads(raw)))
    return out


for path, extra in (("/api/import-batch-preview", None),
                    ("/api/import-batch", [T2])):
    resp = post(path + "?stream=1", XLSX, extra, "skip")
    events = sse_events(resp)
    progs = [d["pct"] for e, d in events if e == "progress"]
    last = events[-1] if events else ("", {})
    check("%s 流式返回进度与结果" % path,
          resp.status_code == 200 and len(progs) >= 2 and
          progs == sorted(progs) and last[0] == "result" and last[1].get("ok") is True,
          (resp.status_code, progs, last[0], last[1].get("error")))
    check("%s 进度带中文阶段说明" % path,
          all(d.get("msg") for e, d in events if e == "progress"), events)

print("\n== H. 备份清理 ==")
if os.path.exists(COPY):
    os.remove(COPY)

print("\n结果：%d PASS / %d FAIL" % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
