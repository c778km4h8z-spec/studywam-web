# Free / Pro 额度改版（轨 A）

2026-10-24，唯一产品规格为 Albert 本轮任务清单。基点 `7cda22bd`。

## 决定与调查

- Free 从 30 天额度改为任意连续 5 小时最多 20 点；新增逐笔事件表，refresh/consume/refund 共用行锁与窗口合计。过期事件不计入，退款须避免产生可跨窗滥用的负余额。
- Pro（内部 max）新购/新礼为 3000，30 天与 4990 分不变；旧 plus/pro 到期逻辑不变。保留已有购买记录的额度。
- `supabase_max_gift.sql` 覆盖 refresh/consume；新迁移必须在其后，并保留礼物排队/暂停/恢复逻辑。Auth bootstrap 也必须创建 Free 20。
- 仅修改额度、刷新及中英文说明。features、模型、图片、云同步、补充包、轨 B 不动。
- 合并前需先在 Supabase 执行 `supabase_free_sliding_window_v1.sql`；本轮不执行线上 SQL、不 push、不 PR、不合并、不部署。

## 分工与验收

| 批次 | 执行者 | 分支 | 文件与规则 | 验收 |
| --- | --- | --- | --- | --- |
| A SQL | Codex 子 agent（中档） | codex/quota-track-a-sql | 新迁移；subscription-billing-v3/max-gift-sql/community-database 等迁移链与 SQL 测试；不得改 TS catalog/copy | 20 临界、5h 滑出、权重、退款、topup、旧周期不恢复、Max 礼 3000、rerun |
| B catalog/copy | Codex 子 agent（低档） | codex/quota-track-a-copy | shared/billing.ts、maxLearningInsights.ts、相关 catalog/礼物/百分比测试、src/copy/{subscription,help,account}.ts、README；不改 SQL 测试 | catalog Free20/Max3000、洞察跟 catalog、中英文滑动窗语义，门控/价格不变 |
| C 读取实时窗 | Codex 子 agent（中档） | codex/quota-track-a-read | cloudflare/compat/_lib/effective-entitlement.ts 及相关测试；账号查询需按当前窗口刷新 | 用尽后事件滑出即能显示/授权剩余额度，不依赖下一次扣费 |
| 审核交付 | 主 Codex | codex/quota-rebalance-free-sliding-pro-3000 | 审核关键 diff、指定测试、ROADMAP、完成报告 | 本地中文提交；未上线 |

## 每批测试范围

Node PATH `/workspace/tools/node-v22.20.0-linux-x64/bin`。
A：`node --experimental-strip-types --no-warnings --test test/subscription-billing-v3.test.js test/max-gift-sql.test.ts`；若更新 community 链，追加 `test/community-database.test.js`。新增测试为 TS。保留既有业务断言。
B：同样 Node 参数，点名 `test/billing.test.js test/usage-percentage.test.js test/account-usage.test.js test/max-gift.test.ts test/max-gift-api.test.ts test/effective-entitlement.test.js test/i18n-copy.test.ts`；洞察相关测试按引用追加。
最终：`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。
禁止完整 verify、全部 test/*、总 typecheck、构建、浏览器。子 agent 不嵌套派活，不 push/PR，先回报由主 agent 审核合并。

## 实施记录

实现已本地完成，主 agent 审核目录、门控差异、SQL 行锁、事件/账本关联、实时额度查询、退款和迁移链；`git merge-tree --write-tree origin/main HEAD` 确认可干净合入当前本地 origin/main（未联网更新远端）。最终测试与提交见交付报告 `/workspace/quota-rebalance-codex-done.md`。

整合验证：11 份目录/文案/查询测试 63/63，3 份查询/云备份/学习任务回归 54/54，4 份 PGlite 计费/礼物/社区/滑动窗测试 25/25，共 142/142；`typecheck:app`、`typecheck:tests`、`git diff --check` 均通过。未运行完整 verify。迁移前先按 SQL 实施记录预检并排空旧 Free 在途预扣；脚本对无事件关联的旧预扣报错并整笔回滚，避免无法退款。

分批记录：[SQL](QUOTA_TRACK_A_SQL_RECORD.md)、[目录与文案](QUOTA_TRACK_A_COPY_RECORD.md)、[实时查询](QUOTA_TRACK_A_READ_RECORD.md)。所有实现均由 Codex 子 agent 完成，主 agent 复核并整合。测试期间发现旧 mock 缺少投影 RPC，已补齐且保留原权限/云备份业务断言；新测试桩的类型转换已修复。联网搜索扣费率保持不变，注释说明沿用旧规则。

安卓影响：共用服务端额度在迁移上线后同时作用于网页和安卓；客户端说明随下一次 APK 打包更新。本轮不涉及登录、存储、安全头或 App 壳；未做网页浏览器/安卓真机验收。未运行完整 verify、构建或浏览器；未 push、未开 PR、未合并、未部署，未执行线上 SQL。
