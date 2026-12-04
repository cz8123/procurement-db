# -*- coding: utf-8 -*-
"""FC 分类模型工程化包。

流程：train（冻结快照）→ evaluate（holdout + 基线）→ registry activate → serve predict。
单一真相源：maint_engine（特征/规则/保险类别口径）。
"""
from . import common, model, train, evaluate, serve, registry  # noqa: F401

__all__ = ["common", "model", "train", "evaluate", "serve", "registry"]
