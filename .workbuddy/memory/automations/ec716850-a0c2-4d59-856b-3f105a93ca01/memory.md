# 自动化执行记忆 · 采购数据周更新（wecom_prpo）

## 2026-12-11 首次执行（成功）
- 文件来源：本地 WXWork 下载目录（邮件接口报外部邮箱不支持、微盘 0 命中）。SHA256 前缀 69a574d6，已写入去重状态 JSON。
- 导入：venv Python 跑 apply_import.py --yes；合计新增 665/更新 427；fct_prpo +313 单。默认 python 缺 openpyxl，必须用 `C:/Users/CONG ZHU/.workbuddy/binaries/python/envs/procurement/Scripts/python.exe`。
- FC：存量来源字段刷新 0；sync_new_fc_rows 补入 313、自动维护 5、保险校正 25。**已修复 maint_engine.py 保险类别校正 SELECT 漏列「保险类别匹配度」的 bug**（原首次调用 IndexError）。
- LLM 打标：313 行全部复核调整（补 业务类别 + 内部/厂家采购；59 行修正误标），旧口径列，CSV 追加 313 行、0 不一致。
- 日志：.workbuddy/automation_logs/wecom_prpo_20261211.md
- 经验：事故后务必比对 fct_prpo 基线集合求 new_nos；CSV 新行原本不在其中，需追加而非就地更新。

## 2026-12-21 执行（去重跳过，未导入）
- 前置：wecom-cli 1.3.5、全局 authorized；但通讯录/消息/邮件/微盘四个服务授权均过期（850003），来源 1-3 全部不可用。
- 本地 WXWork 目录命中多个同名文件；近 7 天内唯一一份为 12-14 的 `(1).xlsx`，SHA256 前缀 c6b64f24 已在去重状态文件（12-14 导入过，+341 单）→ 按规则跳过，未跑 baseline/import/sync，状态文件未改。
- 日志：.workbuddy/automation_logs/wecom_prpo_20261221.md。待办：提醒用户重新授权企业微信机器人四个服务权限，否则后续无法走聊天/邮件/微盘来源。
