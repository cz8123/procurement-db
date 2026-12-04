# -*- coding: utf-8 -*-
"""统一入口：python -m fc_model <train|evaluate|predict|registry> ..."""
import argparse
import importlib
import sys


def main():
    ap = argparse.ArgumentParser(prog="python -m fc_model", description="FC 分类模型工程化流水线")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("train", help="训练：冻结权威样本为版本工件")
    sub.add_parser("evaluate", help="验证：holdout 评估 + 基线对比")
    sub.add_parser("predict", help="服务：加载版本工件做推理")
    sub.add_parser("registry", help="版本管理：list/activate/rollback/inspect")
    sub.add_parser("audit", help="复核：审视库内已有标记的自洽性与口径一致性（只读）")
    sub.add_parser("repair", help="修正：按 audit 确定问题修推断行（样本/手动不动）")
    sub.add_parser("reinfer", help="重推断：用当前模型覆盖全部非样本行（样本不动）")
    a, rest = ap.parse_known_args()
    mod = {"train": "fc_model.train", "evaluate": "fc_model.evaluate",
           "predict": "fc_model.serve", "registry": "fc_model.registry",
           "audit": "fc_model.audit", "repair": "fc_model.repair_audit",
           "reinfer": "fc_model.reinfer"}[a.cmd]
    sys.argv = [mod] + rest
    importlib.import_module(mod).main()


if __name__ == "__main__":
    main()
