# AI 上下文与成本：任务 A

来源：用户提供的 `studywam-context-cost-handoff.md`（2026-10-18）。基线为最新 `main` 的 `82b28c8376a25601579bc1129040e221834b6eb1`，独立分支 `codex/context-prefix-cache-a`，目标分支只用 `main`。

## 范围与交付顺序

本批只做 A：固定提示词前移、重复规则合并、回归与修改前后对比。B（历史预算、摘要、图片与输出预算）和 C（队友归档与共享上下文）必须在 A 合并后从新的 main 开始；D 暂不实施。

交接单原要求提交前运行完整 `npm run verify`，本批已按该授权运行一次。用户随后明确同意「可以不 verify」，因此不再把本地完整 verify 通过作为提交前置条件，也不重复执行。真实模型调用、生产配置、密钥、数据库迁移、部署和合并不在本批执行范围。

## 实现

最终 system 顺序为：

1. 原有基础教学、语言、排版与画图协议。
2. 队友/老师的角色规则，或当前老师人设。
3. 本轮确实具备联网能力时的固定联网规则。
4. 本轮确实具备老师记忆工具时的固定工具说明。
5. 学习记忆记录。
6. 已授权并加载成功的笔记本上下文。

角色、语言、工具能力等条件不变时，修改记忆不会改变前四段。没有加入时间戳、随机数或请求 ID。记忆仍先读取，笔记本加载失败仍阻断回答，所有最终文本与工具定义仍在预扣前计入。没有改变工具权限、调用预算、模型、思考模式、max_tokens 或记忆可见范围。

记忆加载器增加可选 `toolRules` 字段，保留原 `text` 完整返回值。生产回答入口单独放置固定说明和记录；旧的注入加载器未返回新字段时继续使用原 `text`。同学继续只拿只读搜索说明和工具，关闭记忆工具时继续只带记录。

队友规则合并：

| 内容 | 保留位置与行为 |
|---|---|
| AI 身份与诚实边界 | `principles`：被问时承认 AI，不伪称真人或真实经历；保留不确定性与不得故意编错的约束 |
| 不向学生叙述工具或记忆读写 | `common`，适用于老师与同学；不在每个记忆角色段重复 |
| 通用画图时机、格式与不泄露答案 | 现有共享画图后缀，只注入一次 |
| 角色特有画图行为 | 老师保持简短、纠错优先于沉默；同学保留草图、标明不确定、不得完整解题、疑图求助等规则 |

这里只合并相同语义，不删掉角色差异、隐私边界、`mayPass` 或隐藏状态协议。移动角色规则后，将「上面的学习记忆」改成不依赖位置的表述。

## 离线数据

修改前在基线实现上先捕获五组请求；修改后使用相同夹具再次捕获，每组只有学生记忆内容变化。每个版本 10 次合成请求，实际经过回答 handler、记忆/笔记本渲染和供应商请求组装，网络与模型输出全部由替身接管。

| 入口 | system 字符数（前→后） | 输入 token 预扣上界（前→后） | 相同前缀字符占比（前→后） |
|---|---:|---:|---:|
| 做题 | 16,949 → 16,949 | 18,369 → 18,369 | 82.67% → 99.77% |
| 讲题 | 13,803 → 13,803 | 15,223 → 15,223 | 78.71% → 99.72% |
| 聊天 | 13,727 → 13,727 | 15,147 → 15,147 | 78.60% → 99.72% |
| 队友 | 30,752 → 30,731 | 31,105 → 31,084 | 30.41% → 99.87% |
| 老师 | 20,903 → 20,663 | 22,323 → 22,083 | 44.74% → 99.81% |

字符数按 JavaScript UTF-16 长度计算；输入 token 数沿用现有计费的保守字符上界，包含工具定义，**不是 DeepSeek tokenizer 的实测值**。联网会话的定义来自测试替身，数值不能当成线上典型请求成本。相同前缀是两次 system 的最长逐字相同前缀，**不是供应商缓存命中率，也不等于节省金额**。主要收益是把已有规则移进可复用前缀；角色去重仅少量减少总输入。

机器可读结果：[metrics.json](verification/context-prefix-a/metrics.json)。可复现命令（在仓库根目录；基线和候选使用同一份合成夹具）：

```bash
# 在修改生产代码前，基线实现上捕获。
node --experimental-strip-types scripts/perf/context-prefix-cache.ts capture /tmp/context-prefix-before.json
# 在候选实现上对比。
node --experimental-strip-types scripts/perf/context-prefix-cache.ts compare /tmp/context-prefix-before.json /tmp/context-prefix-metrics.json
```

脚本与 `test/support-system-prefix.ts` 可先复制到基线检出中运行，不需要创建 worktree。基线捕获只在 `/tmp` 保存合成文本；仓库中的报告只保存数值。

## 验证与实施记录

- 专项：`node --experimental-strip-types --test test/system-prefix-cache.test.ts test/memory-teacher.test.ts test/teammate-diagrams.test.ts test/learning-memory-injection.test.ts`，25/25 通过，无失败、跳过或取消。
- 新增 9 项回归包含五个入口各两种用户消息、记忆变化前的完整固定前缀逐字一致、笔记本顺序、中英文、空记录、关闭工具/画图/联网、识题阶段与去重后的行为边界。
- `npm run typecheck:cloudflare` 与 `npm run typecheck:tests` 通过。
- 完整 `npm run verify` 实际退出 1：资源密集组 12/12、普通组 3679/3679，合计 **3691/3691**，无失败、跳过或取消；四套 TypeScript 检查全部通过。生产构建被 `[frontend auth] VITE_SUPABASE_URL must be configured before building` 阻止，`VITE_SUPABASE_PUBLISHABLE_KEY` 也未绑定；不使用虚构凭据绕过检查。结构化结果与受验源码 SHA-256 见 [validation.json](verification/context-prefix-a/validation.json)，完整日志位于本机 `/tmp/studywam-context-prefix-a/verify.log`。
- 未改前端界面、SQL、`wrangler.jsonc`、Workers Builds 命令或生产 `WEB_SEARCH_ENABLED=true`。

## 真实验收与外部阻塞

以下项目尚未完成，不能由合成测试替代：

1. 在同模型、模式、角色、语言、工具能力和图片条件下，各取上线前后约 50 次请求。记录请求数、总输入 token、`cachedInputTokens`，计算 `sum(cachedInputTokens) / sum(inputTokens + cachedInputTokens + imageTokens)`；这里采用现有标准化用量字段，普通 `inputTokens` 已扣除缓存和图片。当前样本数前/后均为 0，比例待测。
2. 做题、讲题、聊天、队友、老师各 2 条真实质量抽查，比较正确性、引导、口吻、纠错图和该不该说话；目前只有请求/规则回归，没有实际模型质量结论。例题至少包括正负号错误、学生错误解释、连续聊天、队友应沉默、老师应纠正错图。
3. 补齐环境设置中的前端公开 Supabase 配置，完成构建。当前没有 DeepSeek 凭据，不新增或修改密钥、不发起付费调用。
4. GitHub REST 读取此前被代理 403 拒绝，但本次 `gh pr create` 已通过现有认证成功创建 [草稿 PR #61](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/61)。因此无须为本次交付等待网络草稿发布；没有把 REST 请求失败视为缺少 GitHub 凭据。

用户已明确取消完整 verify 作为本次提交的前置条件，按已有的 3691 项通过测试、四套类型检查及 diff 检查交付独立非 main 分支与 [PR 描述](verification/context-prefix-a/PR.md)，保留构建配置阻塞与未做真实模型验收的记录。已推送代码提交 `6cd05d0`，创建目标为 main 的 [草稿 PR #61](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/61)。交付时 main 新合入 PR #60，以普通合并同步 `3b08c1d` 并保留两份路线图记录，合入最新 main 后相关测试再次 25/25 通过，未重跑完整 verify。不强制推送；不合并 PR、不部署。

# 任务 B：做题和聊天的历史上限与摘要（分支 `claude/context-history-b-2026-10-18`，从合并 A 之后的 main `19063c4` 拉出）

## 做法

每轮发给模型的内容改为：**第一条题目原文 → 应用写的旧对话摘要 → 摘要之后的原文**。完整对话和历史记录不变，只改发出去的请求。

- 常量在 `shared/historySummary.ts`：最近原文 32,000 token（`RECENT_HISTORY_TOKEN_BUDGET`）；未摘要的部分再多出 16,000 token 才重新摘要（`HISTORY_SUMMARY_TRIGGER_TOKENS`）；第一条题目 6,000 token 以内一直原文保留（假设：学生最常回头问「最开始那题的条件」，原文比摘要可靠，而且它在最前面，缓存始终命中）。
- 摘要由新接口 `POST /api/context-summary` 生成：`deepseek-flash`、关思考、`max_tokens` 800，按实际 token 计费；失败或截断时整笔退回（与「回答截断退额度全退」一致），这一轮照旧按原文发送，不阻断提问。
- 摘要保存在本机（按账号、按会话，最多 100 个会话），只在旧内容又累积到阈值时才重做。两次摘要之间请求开头（题目 + 摘要）逐字不变，前缀缓存能继续命中。摘要覆盖的消息被删改时自动作废、回到原文。另一台设备第一次需要时自己生成一次（假设：摘要不上云，避免改动云端字段白名单）。
- 摘要提示词要求保留：题目和全部条件、学生卡在哪和错误点、已讲过的方法和结论、未完成的要求和学生偏好；合并上一次摘要，不再解题、不加建议。摘要以「应用说明」标签送给模型，不会被当成学生原话或写进学习记忆。
- 图片：确认了旧实现每轮都会把较早消息里的图片重新发送（`requestContentFor` 原样返回图片块）。现在只保留第一条题目和最近两条带图消息的图片，更早的换成一句文字说明（图片之后的回复里已经描述过它）。
- 输出上限按模式设置（`STUDY_MODE_MAX_OUTPUT_TOKENS`）：做题 64K、讲题 64K、聊天 48K，原来都是 384K。思考内容也算在内；识题、队友上限不变。
- 讲题检查（`src/explain/contextPlanner.ts`）的「不截断学生原文、装不下就分段」没有改动。

## 离线数据（`scripts/perf/history-context.ts`，结果见 `verification/context-history-b/metrics.json`）

合成 100 轮做题对话（每轮约 900 词），用规划用的 token 估算（不是 DeepSeek 实测）：

| 轮次 | 改前每轮历史 token | 改后 | 已做摘要次数 |
|---:|---:|---:|---:|
| 10 | 20,075 | 20,075 | 0 |
| 25 | 50,165 | 33,935 | 1 |
| 50 | 100,315 | 47,977 | 3 |
| 75 | 150,465 | 43,965 | 6 |
| 100 | 200,617 | 39,955 | 9 |

改后每轮稳定在约 3.4–4.8 万 token，不再随轮数增长；摘要每隔约 8 轮做一次。输出上限下调后，一次普通提问的预扣额度从约 17 降到 4（做题）/ 3（聊天）。

## 验证与实施记录

- 新增 `test/history-context.test.ts`（5 项：100 轮输入稳定且题目原文始终在、摘要不变时开头逐字相同、摘要失效回到原文、旧图片只留最近两条、送摘要的内容超长时只摘要放得下的部分）与 `test/context-summary-api.test.ts`（3 项：模型参数与结算、失败整笔退回、免费模式不预扣与非法请求拒绝）。
- 相关单元测试 1116 项（含路由表计数更新为 29）全部通过；`typecheck:app` / `tests` / `cloudflare` 通过；`git diff --check` 通过。按 AGENTS.md 没跑完整 `npm run verify`（交接单要求 verify，以项目规则为准，由 Cloudflare 构建执行）。
- 没有数据库迁移，不改密钥、`wrangler`、部署命令。

## 未完成（需要真实模型）

- 摘要后「我们最开始那道题的条件是什么」的真实回答抽查；第一条题目原文保留让这一问不依赖摘要质量，但摘要本身的质量仍需线上抽查。
- 上线前后缓存 token 占比（各约 50 次）。
- 64K / 48K 输出上限是否会让很长的推理被截断：上线后看 `ai_output_truncated` 是否增加，必要时调高常量。

# 任务 C：AI 队友、群聊、私信的上下文（分支 `claude/context-teammates-c-2026-10-18`）

**分支说明**：归档摘要复用任务 B 的 `/api/context-summary`，为避免写两份摘要接口，本分支包含 B 的提交（PR 目标仍是 `main`，不是叠在 B 的分支上）。请先合并 B（#62），之后本 PR 只剩 C 自己的改动。

## 做法

- 讨论区改成「已归档摘要 + 最近原文」（`src/teammates/discussionArchive.ts`）：未归档部分超过 90,000 字符时，把最旧的一批一次性归档，留下最近至少 8 条、约 24,000 字符的原文；两次归档之间请求开头保持不变。原来超出 50 万字符预算时每轮删一条最旧的消息，开头每轮都变；这个兜底仍保留，只在归档失败时起作用。
- 摘要接口加了 `teammates` 模式：消息带说话人名字，提示词要求保留谁讲了什么、谁错了或不确定、未解决的分歧；权限按聊天检查（私聊各套餐都可用，群聊仍按回合在服务端检查）。
- 请求 JSON 的字段顺序改为：大家共用的部分在前（participants、originalProblem、lesson、archivedDiscussion、discussion），再放这个角色自己的 botProfile、ownAptitude、ownGender、ownState，最后是本轮的细节。key 顺序固定。
- 归档按房间存本机（按账号，最多 100 个房间），一轮开始前生成一次，这一轮所有发言人共用；所覆盖的消息变了就不用。恢复中的回复不触发归档。
- 私信和群聊都经过同一个 `teammateInput`，没有拆成两套。
- 提示词只加一句说明 archivedDiscussion 是什么，角色口吻和「谁该说话」的规则不变。

## 离线数据（`scripts/perf/teammate-discussion.ts`，结果见 `verification/context-teammates-c/metrics.json`）

合成群聊从 170 条增长到 230 条（每条约 2,600 字符，故意让旧实现每轮都超预算），同一角色连续两轮的请求：

| | 改前 | 改后 |
|---|---:|---:|
| 两轮之间开头相同的字符占比（平均） | 14.7% | 77.8% |
| 每轮请求字符数（平均） | 476,687 | 57,017 |

开头相同占比是 user 内容的逐字公共前缀占比，不是供应商的缓存命中率；各角色 system 不同，不计入。消息较短的真实群聊归档更少，开头相同的比例会更高。

## 验证

- 新增 `test/teammate-discussion-archive.test.ts`（4 项：按批归档与阈值、共享部分在前且两位队友同一轮开头相同、200 条群聊开头相同比例明显提高且请求变小、归档内容带说话人名字）。
- 相关测试 163 项通过；三套类型检查通过；`git diff --check` 通过；没跑完整 verify。
- 未完成：真实模型下队友口吻与「谁该说话」的抽查、线上缓存命中率（需要付费调用，未执行）。
