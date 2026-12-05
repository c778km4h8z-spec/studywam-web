# 轨 A 批次 B：catalog 与 copy 实施记录

- 日期：2026-10-24
- 执行者：Codex
- 分支：`codex/quota-track-a-copy`
- 基点：`7cda22bd`
- 内容：Free catalog 默认额度改为 20，并导出 5 小时滑动窗口常量；Max（内部 `max`）新购额度改为 3000；Max 洞察预估百分比改为读取 `PLAN_CATALOG.max.quotaLimit`。同步订阅、帮助、账户中英文说明和 README 表格。更新 Max 礼物与套餐目录相关断言、百分比和洞察测试；`providerTokenBilling` 只更新过时注释，没有改费率。
- 未改动：SQL/SQL 测试、价格、图片额度、功能表、模型权限、补充包、轨 B；`effectiveEntitlement.ts` 与 `maxGift.ts` 继续从 catalog 取值。`test/account-usage.test.js` 由 live_read 同步修改，本批没有编辑该文件。
- 验证：指定的 `billing`、`usage-percentage`、`account-usage`、`max-gift`、`max-gift-api`、`effective-entitlement`、`i18n-copy` 和 `max-learning-insights` 测试共 53 项通过；`git diff --check` 通过。未跑完整 verify、类型检查、构建或浏览器。
- 安卓影响：额度逻辑为网页与 APK 共用代码；账户、订阅和帮助说明在网页生效，安卓需随下一次 APK 打包更新。此改动不涉及登录、存储、安全头或 App 壳；未做网页浏览器或安卓真机验收。
- 与计划的差异及风险：新增的 Free 用户说明使用百分比和滑动窗口语义，不显示后台点数；README 后台方案表保留点数。线上生效仍依赖轨 A SQL 迁移按计划执行，未执行线上迁移或发布。
