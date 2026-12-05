# Workers Builds 验证与测试修复

2026-10-30，用户指定任务；只改测试、验证脚本与文档，不改业务代码，不提交或推送。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| B1 | Codex 子 agent，主 agent 审核与收尾 | `fix/builds-autodeploy-tests` | 修改及定向验证完成 |

## B1 清单

- 追加修复（用户要求）：`test/symphony.test.ts` 最后一次有效配置用 `300000`，使文件长度与 `20000` 不同；增加最终 interval 断言。连续单跑该文件 10 次，再跑 `npm run typecheck:symphony`。同步本文件与 ROADMAP 的过时状态，不改用户手工更新的 AGENTS.md。
- `test/cloud-backup-cas-sql.test.ts`：PGlite 会话固定 UTC，保留 JSONB 时间戳微秒精度断言；在主机 UTC / Asia/Taipei 下均通过。
- `test/support-surface-render.test.ts`：设置页学习档案入口按现有功能开关设计断言，注明 `53394fbb` / PR #179 的依据。该提交明确新增设置区入口，`docs/STUDENT_ECOSYSTEM_PLAN.md` S3 实施记录也已记载。
- `package.json`：新增 `verify:deploy`，仅执行 `npm run typecheck && npm run build`。
- `AGENTS.md`：用户已手工更新 Workers Builds 规则，并撤回合并条件里的完整 verify 要求；本轮保持原样。
- `docs/ROADMAP.md`：在「现在在哪」记录本次修复和 Builds 构建命令已更新，历史记录保留。

## 验收范围

分别使用 `TZ=Asia/Taipei` 和 `TZ=UTC`，各自单独运行：

- `node --experimental-strip-types --test test/cloud-backup-cas-sql.test.ts`
- `node --experimental-strip-types --test test/support-surface-render.test.ts`

然后运行 `npm run typecheck` 和 `git diff --check`。追加运行 `test/ai-gateway.test.ts`；Symphony 测试文件连续单跑 10 次后运行 `npm run typecheck:symphony`。本轮不重跑完整 verify、构建或浏览器；不碰密钥、`.codex-briefs/` 或 `wrangler.release.generated.json`。

## 实施记录

- CAS 测试初始化时固定数据库会话为 UTC，原有微秒精度断言保留。页面测试显式开启学习档案功能开关，改为断言入口存在，注释写明 `53394fbb`（PR #179）的依据。
- 新增精确脚本 `verify:deploy`。Builds 构建命令已由主 agent 通过 Cloudflare API 改为 `npm run verify:deploy`（用户提供的完成状态），ROADMAP 同步记录。业务代码未改，网页与安卓运行行为不变，无迁移。
- 四条单独测试命令：`TZ=Asia/Taipei` / `TZ=UTC` 各自运行 CAS 文件 23/23、页面文件 5/5，全部退出 0。页面 SSR 有 useLayoutEffect 警告，未导致失败。
- `ai-gateway.test.ts` 的测试参数类型错误已修复：使用局部 `qwenOptions`，新增断言验证测试 key 确实传入 Authorization；未改业务代码或类型声明。该文件 29/29、`npm run typecheck` 四套检查均退出 0。
- 用户本地完整 verify 暴露 Symphony 配置重载测试不稳定：两次有效配置文件大小相同且可能共享 mtime，导致最后一次重载未被识别。测试末次 interval 改为 `300000`，与此前 `20000` 的内容长度不同，并断言新 interval 已生效。`node --experimental-strip-types --test test/symphony.test.ts` 连续 10 次每次 8/8、全部退出 0；随后 `npm run typecheck:symphony` 退出 0。
- `git diff --check` 退出 0。本轮未重跑完整 verify、构建或浏览器，不宣称完整 verify 已通过；未提交或推送。用户手工修改的 AGENTS.md 保持原样。

## 本地完整 verify（主 agent，Builds 同款环境变量，TZ=Asia/Taipei）

- 第 1 次：5059/5060，仅 symphony 重载测试失败（随后已修）。
- 第 2 次：仅 `test/teacher-homework-tool.test.ts:832`（H4b，单条耗时约 46 秒，依赖计时）在全量并发下失败一次；该文件单独连跑 3 次 43/43 通过。属于已在 main 上的计时敏感测试，本次不改，留待后续处理。
