# -*- coding: utf-8 -*-
"""维护引擎：导入新数据后，按「规则 + 训练样本」自动维护维度映射/聚合归集/业务类别。

设计要点
--------
1. 自然语言规则在对话时由 Skill 编译成结构化 JSON，落 maint_rule；运行时只执行结构，不做语义理解。
2. 训练特征只用「供应商名关键字 + 说明核心采购内容」两个字段（用户指定），不用全文 bigram。
3. 人工调整即时生效 + 写 maint_sample 作为训练样本；每次自动维护写 maint_log 可回滚。
4. 全部落库，跨机器一致；不依赖对话在线。

三张表：
  maint_rule    id, board, name, nl_text, rule_json, priority, enabled, hit_count, created_at, updated_at
  maint_sample  id, board, sup_keys, core, cat1, cat2, source, ref_no, created_at
  maint_log     id, board, run_at, trigger, new_rows, applied, rule_hits, match_dist, backup
"""
import collections
import json
import math
import os
import re
import sqlite3
import unicodedata

import db_manager as db

# 板块即目标业务类别字段：规则写入哪个字段由板块决定
BOARDS = ("业务类别1", "业务类别2", "业务类别3")
BOARD_LABELS = {"业务类别1": "业务类别1", "业务类别2": "业务类别2",
                "业务类别3": "业务类别3"}

# ---------------------------------------------------------------------------
# 特征抽取：供应商关键字 + 说明核心采购内容（训练匹配的唯一来源）
# ---------------------------------------------------------------------------
# 供应商名里的地名前缀（市/省/区 + 常见城市名）
_PLACE = re.compile(
    r"^(北京|上海|广州|深圳|天津|重庆|成都|昆明|曲靖|玉溪|东莞|佛山|南京|武汉|西安|杭州|苏州|无锡|"
    r"宁波|厦门|青岛|长沙|郑州|济南|合肥|福州|南昌|沈阳|大连|珠海|中山|惠州|汕头|南宁|贵阳|"
    r"太原|石家庄|哈尔滨|长春|兰州|乌鲁木齐|呼和浩特|海口|三亚|徐州|常州|温州|嘉兴|绍兴|"
    r"广东|江苏|浙江|四川|山东|河南|河北|湖南|湖北|福建|安徽|辽宁|陕西|云南|贵州|广西|"
    r"中国|香港|澳门|台湾)(市|省|自治区|特别行政区)?")
#  legal form / 组织后缀：命中即截断其后的内容
_LEGAL = re.compile(
    r"(有限责任公司|股份有限公司|有限公司|有限公司公司|分公司|经营部|服务部|商贸行|贸易行|"
    r"商行|工厂|厂|店|中心|事务所|合作社|个体工商户|的经营部)")
# 说明噪声：金额、日期、流程话术、申请人等
_NOISE = re.compile(
    r"(申请支付|申请|支付|采购|购买|费用|金额|小计|合计|共计|元|人民币|¥|￥|\$|"
    r"请领导审批|谢谢|领导|审批|理由|申请人|活动名称|活动计划|供应商|报价|含税|不含税|"
    r"根据|需求|用于|不变|以及|其他|如下|特此|现|拟|需|部|店|公司|"
    # 门店缩写/系统代号/单据代号（大写字母串，NFKC 后已小写）
    r"\b(?:cn|prpo|po|gzby|szby|kube|gzbypy|cnprpo|[a-z]{2,8}by)\b|"
    r"\d{4}年|\d{1,2}月|\d{1,2}日|\d+|[（）()【】\[\]：:；;，,。、“”\"'\-—/\\|\s]+)")
# 说明里出现但不属于采购标的的机构/地名/内部部门词
_CORE_STOP = {"售后", "售后部", "行政", "行政部", "市场", "市场部", "销售", "销售部",
              "财务", "财务部", "二手车", "二手车部", "享悦", "享悦店", "宝悦", "广州",
              "深圳", "上海", "北京", "成都", "昆明", "门店", "领导", "不变", "审批",
              "客户", "员工", "同事", "活动"}
# 含这些身份词的窗口是人名/职务碎片，不是采购标的
_PERSON_MARK = re.compile(r"顾问|客户|申请人|经理|先生|女士|黄|李然|刘|周超|曾利娇")
# 编码型噪声：gzby/kube/prpo 等（无论大小写）
_CODE_NOISE = re.compile(r"^(gzby|szby|kube|prpo|cn|[a-z]{2,6}by)$")
# 弱偏好的通用采购词，保留但降权（它们是品类信号的一部分）
_GENERIC = {"采购", "申请", "费用", "服务", "支付", "公司", "有限", "责任"}


def _tokens(text):
    """中文按 2~4 字滑窗取词，英文/数字按单词取；返回词集合。"""
    if not text:
        return set()
    text = unicodedata.normalize("NFKC", str(text)).lower()
    out = set()
    for seg in re.findall(r"[a-z]+|\d+|[\u4e00-\u9fa5]+", text):
        if re.match(r"^[a-z]+$", seg):
            if len(seg) >= 2:
                out.add(seg)
        elif re.match(r"^\d+$", seg):
            continue
        else:
            n = len(seg)
            if n <= 4:
                out.add(seg)
            else:
                # 2/3/4 gram 滑窗，覆盖"钣喷耗材""车衣""探测器"等不同粒度
                for k in (2, 3, 4):
                    for i in range(n - k + 1):
                        out.add(seg[i:i+k])
    return out


def supplier_keywords(name):
    """从供应商全名提品牌关键字：去英文段、地名前缀、法律形式后缀。

    例：广州市乾程汽车用品有限公司-Guangzhou dry trip → {乾程, 汽车用品, 乾程汽车用品}
       中国人民财产保险股份有限公司深圳市分公司 → {财产保险, 人民财产保险}
    """
    if not name:
        return set()
    cn = re.split(r"[-—–|]", str(name))[0]          # 去英文段
    cn = unicodedata.normalize("NFKC", cn).strip()
    cn = re.sub(r"\s+", "", cn)
    m = _PLACE.match(cn)
    if m:
        cn = cn[m.end():]
    m = _LEGAL.search(cn)
    if m:
        cn = cn[:m.start()]
    # 公司名前常见的无意义前缀
    cn = re.sub(r"^(深圳市|广州市|上海市|北京市|深圳市|中国)", "", cn)
    toks = _tokens(cn)
    return {t for t in toks if t and t not in _GENERIC}


def core_content(desc):
    """从说明提核心采购内容：去金额/日期/流程话术，保留标的相关词。

    例：支付广州享悦店25年6月的钣喷耗材费用：25836.7元，请领导审批 → {钣喷, 耗材, 钣喷耗材}
       根据售后部的需求采购局部车衣 → {局部车衣, 车衣}
    """
    if not desc:
        return set()
    text = unicodedata.normalize("NFKC", str(desc)).lower()
    text = _NOISE.sub(" ", text)
    toks = _tokens(text)
    # 去掉噪声碎片、过泛词、机构/地名词、人名窗口、编码代号
    toks = {t for t in toks if len(t) >= 2 and t not in _GENERIC and t not in _CORE_STOP
            and not _PERSON_MARK.search(t) and not _CODE_NOISE.match(t)}
    keep = set()
    for t in toks:
        # "喷耗"被"喷耗材"包含 → 只留长的；"汽车用品"保留，"汽车"若被包含则丢
        if any(t != u and t in u for u in toks):
            continue
        keep.add(t)
    return keep


def feature_of(supplier, desc):
    """训练/匹配统一特征：供应商关键字 ∪ 说明核心内容，各带来源标记。"""
    sk = supplier_keywords(supplier)
    cc = core_content(desc)
    return {"sup": sk, "core": cc, "all": sk | cc}


# ---------------------------------------------------------------------------
# 建表（幂等）
# ---------------------------------------------------------------------------
def ensure_tables(con):
    con.execute("""CREATE TABLE IF NOT EXISTS maint_rule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        board TEXT NOT NULL,
        name TEXT,
        nl_text TEXT,
        rule_json TEXT NOT NULL,
        priority INTEGER DEFAULT 100,
        enabled INTEGER DEFAULT 1,
        hit_count INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT)""")
    con.execute("CREATE INDEX IF NOT EXISTS ix_maint_rule_board ON maint_rule(board,priority)")
    con.execute("""CREATE TABLE IF NOT EXISTS maint_sample (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        board TEXT NOT NULL,
        sup_keys TEXT,
        core TEXT,
        cat1 TEXT,
        cat2 TEXT,
        source TEXT,
        ref_no TEXT,
        created_at TEXT)""")
    con.execute("CREATE INDEX IF NOT EXISTS ix_maint_sample_board ON maint_sample(board)")
    con.execute("""CREATE TABLE IF NOT EXISTS maint_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        board TEXT,
        run_at TEXT,
        trigger TEXT,
        new_rows INTEGER DEFAULT 0,
        applied INTEGER DEFAULT 0,
        rule_hits TEXT,
        match_dist TEXT,
        backup TEXT,
        detail TEXT)""")
    con.commit()


def con_open():
    con = sqlite3.connect(db.DB_PATH)
    con.row_factory = sqlite3.Row
    ensure_tables(con)
    return con


# ---------------------------------------------------------------------------
# 规则执行（结构化 DSL，运行时不做语义理解）
#   rule_json = {
#     "when": {"field": "供应商名称|说明|部门", "op": "contains|eq|regex|in|not_contains",
#              "value": "...", "value2": "..."},
#     "then": {"业务类别1": "...", "业务类别2": "...", "业务类别3": "..."},
#     "note": "可选"
#   }
# ---------------------------------------------------------------------------
_RULE_FIELDS = {"供应商名称": "供应商名称", "说明": "说明", "部门": "部门"}
_RULE_OPS = {"contains", "not_contains", "eq", "neq", "regex", "in", "startswith",
             "company_map"}  # company_map：供应商名按 - 拆段，任一段精确命中公司映射表 Company 的中/英段


def categories_of(con):
    """从 dim_fc_category 的列名推断当前所有业务类别（业务类别1/2/3...），升序返回。"""
    try:
        cols = [r[1] for r in con.execute('PRAGMA table_info(dim_fc_category)')]
    except Exception:
        cols = []
    cats = sorted({int(str(c).replace("业务类别", "")) for c in cols
                   if str(c).startswith("业务类别") and str(c).replace("业务类别", "").isdigit()})
    return ["业务类别%d" % n for n in cats] or list(BOARDS)


def add_category(con):
    """新增业务类别：dim_fc_category 加 业务类别N + 匹配度N 两列，并同步 CSV 表头与构建脚本 COLS。"""
    import csv as _csv
    cats = categories_of(con)
    n = max((int(str(c).replace("业务类别", "")) for c in cats), default=0) + 1
    ccol, mcol = "业务类别%d" % n, "匹配度%d" % n
    con.execute('ALTER TABLE dim_fc_category ADD COLUMN "%s" TEXT' % ccol)
    con.execute('ALTER TABLE dim_fc_category ADD COLUMN "%s" TEXT' % mcol)
    con.commit()
    # 仅当操作的是主库时才同步 CSV / 构建脚本（避免测试副本污染主库文件）
    con_db = ""
    try:
        con_db = con.execute("PRAGMA database_list").fetchone()[2] or ""
    except Exception:
        pass
    is_main = bool(con_db) and os.path.abspath(con_db) == os.path.abspath(db.DB_PATH)

    # 同步 CSV：在末列后追加两列空值
    csv_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dim_fc_category.csv")
    try:
        if not is_main:
            raise RuntimeError("非主库，跳过文件同步")
        with open(csv_path, encoding="utf-8-sig", newline="") as f:
            rd = _csv.DictReader(f); fields = rd.fieldnames; rows = list(rd)
        if ccol not in fields:
            fields = fields + [ccol, mcol]
            for row in rows:
                row[ccol] = ""; row[mcol] = ""
            with open(csv_path + ".tmp", "w", encoding="utf-8-sig", newline="") as f:
                w = _csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(rows)
            os.replace(csv_path + ".tmp", csv_path)
    except Exception:
        pass
    # 同步 fc_category_build.py 的 COLS（在按部门前插入新列对）
    try:
        if not is_main:
            raise RuntimeError("非主库，跳过文件同步")
        bp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fc_category_build.py")
        with open(bp, encoding="utf-8") as f:
            src = f.read()
        old = 'COLS = ["prpo单号", "业务类别1", "匹配度1", "业务类别2", "匹配度2", "业务类别3", "匹配度3",\n        "按部门", "部门", "说明", "供应商名称", "提交日期"]'
        if old in src and ccol not in src.split("COLS =")[1].split("]")[0]:
            new = old.replace('"业务类别3", "匹配度3",',
                              '"业务类别3", "匹配度3", "%s", "%s",' % (ccol, mcol))
            with open(bp, "w", encoding="utf-8", newline="") as f:
                f.write(src.replace(old, new))
    except Exception:
        pass
    return ccol


def company_segments(con):
    """从 dim_company_map.Company（英文名-中文名）拆出英文段/中文段精确集合。"""
    en, cn = set(), set()
    try:
        rows = con.execute("SELECT Company FROM dim_company_map").fetchall()
    except Exception:
        return en, cn
    for r in rows:
        s = str(r["Company"] or "").strip()
        if not s:
            continue
        parts = s.rsplit("-", 1)
        if len(parts) == 2:
            en.add(parts[0].strip())
            cn.add(parts[1].strip())
        else:
            cn.add(s)
    return en, cn


def _match_company_map(val, en, cn):
    """供应商名按 '-' 拆段，任一段精确等于映射表英文段或中文段即命中。"""
    for seg in str(val or "").split("-"):
        seg = seg.strip()
        if seg and (seg in en or seg in cn):
            return True
    return False


def validate_rule(rule):
    """编译产物校验：返回 (ok, error)。规则必须 when+then 完整且字段/操作合法。"""
    if not isinstance(rule, dict):
        return False, "规则必须是对象"
    when = rule.get("when")
    then = rule.get("then")
    if not isinstance(when, dict) or not isinstance(then, dict):
        return False, "缺少 when / then"
    fld = when.get("field")
    op = when.get("op", "contains")
    if fld not in _RULE_FIELDS:
        return False, "字段必须是 供应商名称 / 说明 / 部门"
    if op not in _RULE_OPS:
        return False, "操作符不支持：" + str(op)
    if op != "company_map" and ("value" not in when or when["value"] is None):
        return False, "when 缺少 value"
    if op == "in" and not isinstance(when["value"], (list, tuple)):
        return False, "in 操作的 value 必须是数组"
    if op == "regex":
        try:
            re.compile(str(when["value"]))
        except re.error as e:
            return False, "正则无效：" + str(e)
    if not any(str(k).startswith("业务类别") and str(v or "").strip()
               for k, v in then.items()):
        return False, "then 至少要设置一个业务类别的值"
    return True, ""


def _match_when(when, row, con=None):
    fld = _RULE_FIELDS.get(when.get("field"))
    if not fld:
        return False
    val = str(row.get(fld) or "")
    op = when.get("op", "contains")
    target = str(when.get("value") or "")
    try:
        if op == "company_map":
            en, cn = company_segments(con) if con is not None else (set(), set())
            return _match_company_map(val, en, cn)
        if op == "contains":
            return target.lower() in val.lower()
        if op == "not_contains":
            return target.lower() not in val.lower()
        if op == "eq":
            return val.strip() == target.strip()
        if op == "neq":
            return val.strip() != target.strip()
        if op == "startswith":
            return val.strip().startswith(target.strip())
        if op == "in":
            return val.strip() in {str(x).strip() for x in when["value"]}
        if op == "regex":
            return bool(re.search(target, val))
    except Exception:
        return False
    return False


def load_rules(con, board=None):
    # board=None 表示加载全部板块规则（自动维护按优先级统一执行）
    if board is None:
        rows = con.execute(
            "SELECT * FROM maint_rule WHERE enabled=1 ORDER BY priority,id").fetchall()
    else:
        rows = con.execute(
            "SELECT * FROM maint_rule WHERE board=? AND enabled=1 ORDER BY priority,id",
            (board,)).fetchall()
    out = []
    for r in rows:
        try:
            rule = json.loads(r["rule_json"])
        except Exception:
            continue
        out.append({"id": r["id"], "name": r["name"], "priority": r["priority"],
                    "rule": rule})
    return out


def apply_rules(row, rules, con=None, company=None):
    """按优先级执行规则，返回首个命中的 {业务类别1,业务类别2,业务类别3,规则id,规则名} 或 None。

    company：可选 (en_set, cn_set)，company_map 算子的映射集，批量执行时预先取一次避免重复查表。
    """
    for item in rules:
        when = item["rule"].get("when", {})
        if when.get("op") == "company_map" and company is not None:
            en, cn = company
            hit = _match_company_map(str(row.get(_RULE_FIELDS.get(when.get("field"), "")) or ""),
                                     en, cn)
        else:
            hit = _match_when(when, row, con=con)
        if hit:
            then = item["rule"]["then"]
            return {"业务类别1": str(then.get("业务类别1") or ""),
                    "业务类别2": str(then.get("业务类别2") or ""),
                    "业务类别3": str(then.get("业务类别3") or ""),
                    "rule_id": item["id"], "rule_name": item["name"],
                    "rule_op": when.get("op", "contains")}
    return None


# ---------------------------------------------------------------------------
# 训练样本：手动调整 → 即时生效（写 dim_fc_category）+ 持久化样本
# ---------------------------------------------------------------------------
def save_sample(con, ref_no, cat1, cat2, source="manual", cats=None):
    """把一行的人工调整写成训练样本；同时立即更新 dim_fc_category。

    cats：可选 {业务类别N: 值}，存进 cats_json 并逐类写回匹配度；不传则用 cat1/cat2。
    """
    row = con.execute(
        'SELECT "供应商名称","说明","部门" FROM fct_prpo WHERE "表单编号"=?',
        (ref_no,)).fetchone()
    if not row:
        return False, "找不到 PRPO 单号：" + ref_no
    feat = feature_of(row["供应商名称"], row["说明"])
    now = _now()
    cats_json = json.dumps(cats or {"业务类别1": cat1, "业务类别2": cat2},
                           ensure_ascii=False)
    # 同单号已有样本则更新（manual 优先），避免重复累积
    old = con.execute(
        "SELECT id,source FROM maint_sample WHERE board='category' AND ref_no=?",
        (ref_no,)).fetchone()
    if old and old["source"] == "manual" and source != "manual":
        return True, "已有人工样本，跳过"
    if old:
        con.execute(
            "UPDATE maint_sample SET sup_keys=?,core=?,cat1=?,cat2=?,cats_json=?,source=?,created_at=? WHERE id=?",
            (json.dumps(sorted(feat["sup"]), ensure_ascii=False),
             json.dumps(sorted(feat["core"]), ensure_ascii=False),
             cat1, cat2, cats_json, source, now, old["id"]))
    else:
        con.execute(
            "INSERT INTO maint_sample(board,sup_keys,core,cat1,cat2,cats_json,source,ref_no,created_at) "
            "VALUES('category',?,?,?,?,?,?,?,?)",
            (json.dumps(sorted(feat["sup"]), ensure_ascii=False),
             json.dumps(sorted(feat["core"]), ensure_ascii=False),
             cat1, cat2, cats_json, source, ref_no, now))
    # 即时生效：更新业务分类表
    if con.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='dim_fc_category'"
    ).fetchone()[0]:
        # 手动修改视为 100% 匹配；训练写入标「训练」。各类别写各自的匹配度列
        deg = "100.0%" if source == "manual" else "训练"
        fcols = {r[1] for r in con.execute('PRAGMA table_info(dim_fc_category)')}
        sets, vals = [], []
        for cname, cval in (cats or {"业务类别1": cat1, "业务类别2": cat2}).items():
            if not str(cname).startswith("业务类别") or str(cval or "").strip() == "":
                continue
            n = str(cname).replace("业务类别", "")
            if cname not in fcols:
                continue
            sets.append('"%s"=?' % cname); vals.append(cval)
            mcol = "匹配度" + n
            if mcol in fcols:
                sets.append('"%s"=?' % mcol); vals.append(deg)
        if sets:
            vals.append(ref_no)
            con.execute('UPDATE dim_fc_category SET %s WHERE "prpo单号"=?' % ",".join(sets), vals)
    con.commit()
    return True, "已保存样本并即时生效"


def sample_index(con, board="category"):
    """从 maint_sample 构建 (sup U core 词 -> 类别) 倒排 + 计数，供 kNN 使用。"""
    rows = con.execute(
        "SELECT sup_keys,core,cat1,cat2 FROM maint_sample WHERE board=?",
        (board,)).fetchall()
    inv = collections.defaultdict(collections.Counter)
    docs = []
    for r in rows:
        sup = set(json.loads(r["sup_keys"] or "[]"))
        core = set(json.loads(r["core"] or "[]"))
        cat = (r["cat1"] or "", r["cat2"] or "")
        fs = sup | core
        docs.append((fs, cat))
        for t in fs:
            inv[t][cat] += 1
    return inv, docs


def match_sample(row, inv, docs, k=5):
    """用供应商关键字+说明核心内容做 kNN 匹配，返回 (类别, 匹配度)。"""
    feat = feature_of(row.get("供应商名称"), row.get("说明"))
    fs = feat["all"]
    if not fs:
        return None, 0.0
    cand = collections.Counter()
    for t in fs:
        if t in inv:
            for cat, cnt in inv[t].items():
                cand[cat] += cnt
    if not cand:
        return None, 0.0
    # 词频加权候选 + 余弦相似度综合
    scored = []
    for cat, _ in cand.most_common(k):
        overlap = sum(1 for fs2, c2 in docs if c2 == cat and fs & fs2)
        sim = overlap / max(1, len(docs))
        scored.append((cand[cat] + sim, cat, sim))
    if not scored:
        return None, 0.0
    scored.sort(reverse=True)
    best = scored[0]
    conf = min(0.95, best[0] / (len(fs) + 1))
    return best[1], round(conf, 4)


def _now():
    import datetime
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log_run(con, board, trigger, new_rows, applied, rule_hits, match_dist, backup):
    con.execute(
        "INSERT INTO maint_log(board,run_at,trigger,new_rows,applied,rule_hits,match_dist,backup) "
        "VALUES(?,?,?,?,?,?,?,?)",
        (board, _now(), trigger, new_rows, applied,
         json.dumps(rule_hits, ensure_ascii=False),
         json.dumps(match_dist, ensure_ascii=False), backup))
    con.commit()


# ---------------------------------------------------------------------------
# 自动维护主流程（导入后触发；增量处理未分类/低置信的新行）
# ---------------------------------------------------------------------------
def auto_maintain_category(con, trigger="import", backup=None, limit=None, ref_nos=None):
    """对 dim_fc_category 中未分类或 kNN 低置信的行，按优先级链重新匹配。

    ref_nos：只处理这些 PRPO 单号（导入增量时传入），None 表示全表待处理行。
    返回 {scanned, applied, rules, samples, knn, dist}。
    不自动覆盖「原始」和「人工」标记的行（那是权威数据）。
    """
    if not con.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='dim_fc_category'"
    ).fetchone()[0]:
        return {"scanned": 0, "applied": 0, "skip": "dim_fc_category 不存在"}
    rules = load_rules(con)
    company = company_segments(con) if any(
        x["rule"].get("when", {}).get("op") == "company_map" for x in rules) else None
    inv, docs = sample_index(con, "category")
    # 待处理：分类为空，或匹配度是低置信百分比（<60%）；保留原始/人工
    where = ('"业务类别1" IS NULL OR TRIM("业务类别1")="" OR '
             '("匹配度1" LIKE "%" AND CAST(REPLACE("匹配度1","%","") AS REAL) < 60)')
    sql = 'SELECT * FROM dim_fc_category WHERE %s' % where
    params = ()
    if ref_nos:
        ref_nos = list(ref_nos)
        if not ref_nos:
            return {"scanned": 0, "applied": 0, "skip": "无新单号"}
        ph = ",".join("?" for _ in ref_nos)
        sql += ' AND "prpo单号" IN (%s)' % ph
        params = tuple(ref_nos)
    rows = con.execute(sql, params).fetchall()
    if limit:
        rows = rows[:limit]
    hits = collections.Counter()
    applied = 0
    for r in rows:
        row = {"供应商名称": r["供应商名称"] or "", "说明": r["说明"] or "",
               "部门": r["部门"] or ""}
        hit = apply_rules(row, rules, company=company) if rules else None
        src = "rule"
        if hit:
            c1 = hit.get("业务类别1", "")
            c2 = hit.get("业务类别2", "")
            c3 = hit.get("业务类别3", "")
            hits["rule:%s" % hit["rule_name"]] += 1
            if hit.get("rule_id"):
                con.execute("UPDATE maint_rule SET hit_count=hit_count+1 WHERE id=?",
                            (hit["rule_id"],))
        else:
            cat, conf = match_sample(row, inv, docs)
            if cat and cat[0]:
                c1, c2 = cat
                c3 = ""
                src = "sample"
                hits["sample"] += 1
            else:
                continue
        # 只写本次有值的目标字段：规则写业务类别3时不碰原有业务类别1/2
        sets, vals = [], []
        deg = "规则" if src == "rule" else "训练"
        if c1:
            sets += ['"业务类别1"=?', '"匹配度1"=?']; vals += [c1, deg]
        if c2:
            sets += ['"业务类别2"=?', '"匹配度2"=?']; vals += [c2, deg]
        if c3:
            # 匹配度3 一律用百分比：company_map（映射表整段精确匹配）=100%；
            # contains/regex/in 等关键词/模糊匹配=90%（高可信但非完全匹配），不再写文字「规则」。
            if src == "rule":
                c3deg = "100.0%" if hit.get("rule_op") == "company_map" else "90.0%"
            else:
                c3deg = deg
            sets += ['"业务类别3"=?', '"匹配度3"=?']; vals += [c3, c3deg]
        if not sets:
            continue
        vals.append(r["id"])
        con.execute('UPDATE dim_fc_category SET %s WHERE id=?' % ",".join(sets), vals)
        applied += 1
    con.commit()
    dist = dict(con.execute(
        'SELECT COALESCE("匹配度1","(空)"),COUNT(*) FROM dim_fc_category GROUP BY 1'
    ).fetchall())
    log_run(con, "category", trigger, len(rows), applied, dict(hits), dist, backup)
    return {"scanned": len(rows), "applied": applied, "rules": hits.get("rule", 0),
            "samples": hits.get("sample", 0), "dist": dist}


def seed_samples(con, force=False):
    """把 dim_fc_category 里「原始」标记的行灌入样本库作为训练种子（幂等）。"""
    if not force and con.execute(
            "SELECT COUNT(*) FROM maint_sample WHERE board='category' AND source='seed'"
    ).fetchone()[0] > 0:
        return 0
    rows = con.execute(
        'SELECT d."prpo单号",d."供应商名称",d."说明",d."业务类别1",d."业务类别2" '
        'FROM dim_fc_category d WHERE d."匹配度1"="原始" AND TRIM(d."业务类别1")<>""'
    ).fetchall()
    n = 0
    now = _now()
    for r in rows:
        feat = feature_of(r["供应商名称"], r["说明"])
        con.execute(
            "INSERT OR IGNORE INTO maint_sample(board,sup_keys,core,cat1,cat2,source,ref_no,created_at) "
            "VALUES('category',?,?,?,?,'seed',?,?)",
            (json.dumps(sorted(feat["sup"]), ensure_ascii=False),
             json.dumps(sorted(feat["core"]), ensure_ascii=False),
             r["业务类别1"], r["业务类别2"], r["prpo单号"], now))
        n += 1
    con.commit()
    return n


def describe_rule(rule_json):
    """把结构化规则反译成通顺的自然语言（保证手工建的 JSON 也有可读描述）。"""
    try:
        rule = json.loads(rule_json) if isinstance(rule_json, str) else (rule_json or {})
    except Exception:
        return "（规则结构无法解析）"
    when = rule.get("when") or {}
    then = rule.get("then") or {}
    field = when.get("field") or "字段"
    op = when.get("op", "contains")
    val = when.get("value")
    if isinstance(val, (list, tuple)):
        val_s = "、".join(str(x) for x in val)
    else:
        val_s = str(val if val is not None else "")
    op_cn = {
        "contains": "包含", "not_contains": "不包含", "eq": "等于", "neq": "不等于",
        "startswith": "以…开头", "in": "属于", "regex": "匹配正则",
    }.get(op, op)
    if op == "company_map":
        cond = "%s 命中公司映射表（中英文任一段精确匹配）" % field
    elif op == "startswith":
        cond = "%s 以「%s」开头" % (field, val_s)
    elif op == "in":
        cond = "%s 属于【%s】" % (field, val_s)
    else:
        cond = "%s %s「%s」" % (field, op_cn, val_s)
    acts = []
    # 按 then 里所有「业务类别N」键输出（支持动态新增的类别4/5/...）
    for k, v in then.items():
        if str(k).startswith("业务类别") and str(v or "").strip():
            acts.append("%s 设为「%s」" % (k, v))
    action = "，".join(acts) if acts else "（无赋值）"
    return "当 %s 时，%s。" % (cond, action)


def rule_stats(con):
    """各规则命中数与样本统计，供界面展示。"""
    rules = con.execute(
        "SELECT id,name,board,priority,hit_count,enabled,nl_text,rule_json "
        "FROM maint_rule ORDER BY board,priority,id"
    ).fetchall()
    out = []
    for r in rules:
        d = dict(r)
        d["desc"] = describe_rule(d.get("rule_json"))
        out.append(d)
    samples = dict(con.execute(
        "SELECT source,COUNT(*) FROM maint_sample GROUP BY source").fetchall())
    logs = con.execute(
        "SELECT id,board,run_at,trigger,new_rows,applied FROM maint_log ORDER BY id DESC LIMIT 20"
    ).fetchall()
    return {"rules": out, "samples": samples,
            "logs": [dict(x) for x in logs]}


def rule_matches(con, rid, limit=300):
    """列出一条规则在 dim_fc_category 里实际匹配到的不同写法 + 行数 + 当前类别。

    只按规则的 when 条件筛选（不看 then），展示"这条规则会管到哪些写法"。
    """
    r = con.execute("SELECT rule_json FROM maint_rule WHERE id=?", (rid,)).fetchone()
    if not r:
        return {"ok": False, "error": "规则不存在"}
    try:
        rule = json.loads(r["rule_json"])
    except Exception:
        return {"ok": False, "error": "规则结构无法解析"}
    when = rule.get("when") or {}
    if when.get("field") != "供应商名称":
        return {"ok": False, "error": "仅支持展示「供应商名称」规则的写法"}
    rows = con.execute(
        'SELECT "供应商名称", "业务类别1", COUNT(*) AS n '
        'FROM dim_fc_category WHERE "供应商名称" IS NOT NULL AND TRIM("供应商名称")<>"" '
        'GROUP BY "供应商名称", "业务类别1" ORDER BY n DESC').fetchall()
    company = company_segments(con) if when.get("op") == "company_map" else None
    matched = []
    for row in rows:
        hit = (_match_company_map(row["供应商名称"], *company) if company is not None
               else _match_when(when, {"供应商名称": row["供应商名称"]}, con=con))
        if hit:
            matched.append({"supplier": row["供应商名称"], "cat1": row["业务类别1"] or "",
                            "rows": row["n"]})
    total_rows = sum(x["rows"] for x in matched)
    matched.sort(key=lambda x: -x["rows"])
    return {"ok": True, "variants": len(matched), "total_rows": total_rows,
            "items": matched[:limit], "truncated": len(matched) > limit}


# ---------------------------------------------------------------------------
# 自然语言规则编译：中文句式 → 结构化 JSON（运行时不依赖大模型）
# ---------------------------------------------------------------------------
_NL_FIELD = [
    ("供应商名称", "供应商名称"), ("供应商", "供应商名称"), ("Vendor", "供应商名称"),
    ("说明", "说明"), ("采购内容", "说明"), ("描述", "说明"),
    ("部门", "部门"),
]
_NL_OP_PATTERNS = [
    ("company_map", r"公司映射表|内部公司清单|公司清单|内部公司"),
    ("not_contains", r"不包含|不含|排除"),
    ("startswith", r"以.{1,40}?开头"),
    ("eq", r"等于|精确匹配|完全等于"),
    ("contains", r"包含|含|为|是|属于|匹配"),
]


def compile_nl_rule(text, board=None):
    """把一句中文规则编译成结构化规则 JSON。返回 (rule, error)。

    board：目标板块（业务类别1/业务类别2/业务类别3）。若句子里没写字段名，用 board 决定写入字段。

    支持：
      供应商为华晨宝马的，业务类别3都归为厂家采购
      供应商名称包含XX的，业务类别1设为YY
      说明含XX时，业务类别2归为YY
      供应商以XX开头的，业务类别1=YY
    """
    if not text or not text.strip():
        return None, "规则描述为空"
    s = text.strip().rstrip("。.；; ")
    # 1) 拆条件与动作：优先按逗号，其次按"时/则/那么"
    parts = re.split(r"[，,；;]|(?<=时)(?=(?:业务|产品)类别)|则|那么", s, maxsplit=1)
    if len(parts) < 2:
        return None, "未找到条件与动作的分隔，请用逗号分开，如：供应商为XX的，业务类别2设为YY"
    cond, action = parts[0].strip(), parts[1].strip()
    # 2) 识别字段与操作符
    field = None
    for kw, fld in _NL_FIELD:
        if kw in cond:
            field = fld
            cond = cond.replace(kw, "", 1)
            break
    if not field:
        return None, "未识别字段，条件里请写明「供应商」「说明」或「部门」"
    # 3) 识别操作符与值
    op = None
    val = None
    for candidate, pat in _NL_OP_PATTERNS:
        m = re.search(pat, cond)
        if m:
            op = candidate
            before = cond[:m.start()]
            after = cond[m.end():]
            if op == "company_map":
                val = ""  # 算子直接查公司映射表，无需值
            elif op == "startswith":
                # "以XX开头"：值在"以"和"开头"之间
                sm = re.search(r"以(.{1,40}?)开头", cond)
                val = sm.group(1) if sm else None
            else:
                val = after or before
            if val:
                cond = cond.replace(m.group(0), "", 1)
            break
    if op is None:
        # 默认 contains
        op = "contains"
        val = cond
    if op != "company_map":
        if not val:
            return None, "未识别條件值"
        val = val.strip(" 的的:：为是由于时")
        # 清理常见问题：把"业务类别1/产品类别1"等动作词误入值
        val = re.sub(r"^((?:业务|产品)类别\d+?).*$", "", val).strip() or val
        if not val:
            return None, "条件值为空"
    # 4) 识别动作字段与赋值：句里写了业务类别X用句里的，否则用板块参数
    am = re.search(r"(?:业务|产品)类别\s*(\d+)", action)
    if am:
        idx = am.group(1)
        rest = action[am.end():]
    else:
        # 目标字段由板块决定；接受「归为/设为 X」或不带字段的「X」
        bm = re.match(r"^(业务类别\d+)\s*", str(board or "").strip())
        if not bm:
            return None, "句子里未写明业务类别，且未选择板块"
        idx = bm.group(1)[-1]
        rest = action
    rest = re.sub(r"^(都)?(归为|设为|改为|设置为|改成|改为|是|=|＝|为)", "", rest).strip()
    rest = rest.strip(" 的，,。.；;")
    if not rest:
        return None, "没有给出业务类别的目标值"
    # 5) 组装
    then = {"业务类别" + idx: rest}
    rule = {"when": {"field": field, "op": op, "value": val}, "then": then}
    ok, err = validate_rule(rule)
    if not ok:
        return None, err
    return rule, None
