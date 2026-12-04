# -*- coding: utf-8 -*-
"""fc_model 基础设施：路径、版本指纹、训练快照的读写。

设计约束：
- 只依赖 Python 标准库；特征 / 规则 / 保险类别判定一律转发到生产引擎
  maint_engine，保证「训练与推理同源」，不在这里复制第三份算法。
- 训练工件（artifact）是自包含的冻结快照：同一工件必然重建出同一索引，
  推理不依赖实时数据库，因此结果可复现。
"""
import gzip
import hashlib
import json
import os
import sqlite3
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

DEFAULT_DB = os.path.join(ROOT, "procurement.db")
ARTIFACT_DIR = os.path.join(HERE, "artifacts")
ACTIVE_FILE = os.path.join(HERE, "ACTIVE")

TARGETS = ("业务子类别", "保险类别", "是否内部采购", "业务类别")
DEG_OF = {"业务子类别": "业务子类别匹配度", "保险类别": "保险类别匹配度",
          "是否内部采购": "是否内部采购匹配度", "业务类别": "业务类别匹配度"}

# 权威标注标记：只有这些行可作训练标签与评估 ground truth。
# 推断行（纯百分比）是模型自己的输出，用它当标签会造成循环论证与自匹配虚高。
AUTHORITATIVE_MARKS = ("样本", "手动")


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def code_fingerprint():
    """生产引擎 + 本工程模块的源码指纹；源码一变即要求重训。"""
    files = [
        os.path.join(ROOT, "maint_engine.py"),
        os.path.join(HERE, "common.py"),
        os.path.join(HERE, "model.py"),
    ]
    h = hashlib.sha256()
    for p in files:
        if os.path.exists(p):
            h.update(os.path.basename(p).encode("utf-8"))
            h.update(sha256_file(p).encode("ascii"))
    return h.hexdigest()


def data_fingerprint(rows):
    """训练行集合的内容指纹：按键排序后逐行哈希，顺序无关。"""
    keys = sorted(str(r.get("prpo单号") or "") for r in rows)
    h = hashlib.sha256()
    for k in keys:
        h.update(k.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def connect(db_path=None):
    con = sqlite3.connect(db_path or DEFAULT_DB)
    con.row_factory = sqlite3.Row
    return con


def read_fc_rows(con, where="", params=()):
    sql = "SELECT * FROM dim_fc_category"
    if where:
        sql += " WHERE " + where
    cur = con.execute(sql, params)
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def authoritative_rows(con):
    """只取权威标注行（业务子类别匹配度 为 样本/手动）。"""
    marks = ",".join("?" for _ in AUTHORITATIVE_MARKS)
    return read_fc_rows(con, '"业务子类别匹配度" IN (%s)' % marks, AUTHORITATIVE_MARKS)


def rule_rows(con):
    cols = [d[1] for d in con.execute("PRAGMA table_info(maint_rule)")]
    cur = con.execute("SELECT * FROM maint_rule WHERE enabled=1 ORDER BY priority,id")
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def company_rows(con):
    return [str(r[0]) for r in con.execute("SELECT Company FROM dim_company_map") if r[0]]


def stable_holdout(rows, mod=5, target=0, salt="fc-model-v1"):
    """按单号做确定性切分（不依赖随机种子），同一数据永远同一划分。

    返回 (train_rows, holdout_rows)。target=0 表示 hash%mod==0 进 holdout（约 20%）。
    """
    train, hold = [], []
    for r in rows:
        key = str(r.get("prpo单号") or "")
        bucket = int(sha256_text(salt + "|" + key)[:16], 16) % mod
        (hold if bucket == target else train).append(r)
    return train, hold


def _gzip_json(path, obj):
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def _gunzip_json(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def save_snapshot(version, snapshot):
    """写入冻结快照。目录结构：artifacts/<version>/snapshot.json.gz + rules.json"""
    d = os.path.join(ARTIFACT_DIR, version)
    os.makedirs(d, exist_ok=True)
    _gzip_json(os.path.join(d, "snapshot.json.gz"), snapshot)
    return d


def load_snapshot(version):
    d = os.path.join(ARTIFACT_DIR, version)
    p = os.path.join(d, "snapshot.json.gz")
    if not os.path.exists(p):
        raise FileNotFoundError("模型版本不存在：%s" % version)
    return _gunzip_json(p), d


def write_json(d, name, obj):
    with open(os.path.join(d, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


def read_json(d, name):
    p = os.path.join(d, name)
    if not os.path.exists(p):
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def active_version():
    if not os.path.exists(ACTIVE_FILE):
        return None
    with open(ACTIVE_FILE, encoding="utf-8") as f:
        v = f.read().strip()
    return v or None


def set_active(version):
    with open(ACTIVE_FILE, "w", encoding="utf-8") as f:
        f.write(version)
