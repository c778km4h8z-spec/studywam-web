# Jev 整页批改首过（2026-10-22）

产品决定：这一批做完后暂停 StudyWAM 功能开发，之后只做生产修复。

## 行为

- 开关是 Worker 变量 `JEV_BATCH_CHECK_ENABLED`。仓库里写成 `false`。只有值为 `true` 或 `1`，并且设置了 secret `TYPESAFE_API_KEY`，才走 Jev。
- 关闭、没有密钥、纯文字、历史 qwen 任务，或 Jev 任何失败：仍是原来的 deepseek 整页路径（medium、32,000、空输出不重试）。
- 打开时：每张图一次 `jev-preview` 请求，端点 `https://api.typesafe.ai/v1/systemone`，请求头带 `TypeSafe-Danger-Zone-Images: true`。不问参考答案。题号上限 12。
- 正确阈值 T 默认 `0.85`（`shared/batchCheckConfig.ts`）。可选变量 `JEV_BATCH_CHECK_THRESHOLD`，必须落在 (0.5, 1]，否则仍用 0.85。
- `p < 0.5` 记为确定错题；`0.5 ≤ p < T` 记为现有的 `image_affected`（界面里本来就和确定错题分开）。这一批不做第二次模型复查，也不另扣一次学生额度。
- 结算仍走提交时的 deepseek 预扣。Jev 返回的 input/output token 按现有账本结算；用量缺失时按 1+1 token 结算，避免把整段预扣输出打满。

## 运维

合并后默认仍是关。要打开时由运维自己做，代码和本 PR 都不改线上：

1. 设置 secret `TYPESAFE_API_KEY`（不要写进仓库或 wrangler.jsonc）。
2. 把变量 `JEV_BATCH_CHECK_ENABLED` 设为 `true`。
3. 不需要数据库迁移。

## 实施记录

- 接入点在 Cloudflare 队列消费者：`invokeBatchCheckFirstPass`。兼容层只把提交时的界面语言传进模型选项。
- 未改结果协议，未改界面。Jev 不转录题干，错题说明用「以原图为准」，点进去仍带原图。
- 已知取舍：不确定带没有第二次模型复查，而是放进现有的 `image_affected` 清单（文案仍是「没能完全看清」）。超过 12 题、或题号不是从 1 起的页，可能被看成没有这道题。
- 验证：`test/jev-batch-check.test.ts` 7/7，`test/batch-check-async.test.js` 42/42，`test/batch-check-reliability.test.ts` 5/5，`test/i18n-copy.test.ts` 5/5，`test/i18n-cjk-ratchet.test.ts` 3/3，`test/wrangler-production-parity.test.ts` 1/1。`npm run typecheck:cloudflare` 与 `npm run typecheck:tests` 通过，`git diff --check` 通过。未跑 `npm run verify`，未调用 Jev 或 DeepSeek，未部署。
