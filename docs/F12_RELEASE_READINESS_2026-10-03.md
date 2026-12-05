# F12 写回工具发布前准备（2026-10-03）

本批从 Mac main `2c18754` 开始；用户授权本地代码、测试和说明，不授权生产 SQL、新 OAuth/权限/密钥、付费调用或推送/部署。原仓库与两个本地修复、云端六提交均保留。本清单只管这次已合并代码的发布，不推进 F12 第 4 批界面、法律文本、目录上架或其余路线图。

后续受控开放修补从 `5a65593` 开始：三个新学习写工具默认关闭，先发布关闭版，再由用户单独确认测试账号范围；真实验收通过后全面开放仍须再次明确确认。SQL 安装的服务角色 RPC 权限与 Worker 工具开放是两层，不把安装迁移视为允许学生使用新工具。

## 分级清单

| 状态 | 推送前必须完成 | 当前证据 / 下一步 |
|---|---|---|
| 已完成 | 双方 Git 历史与干净工作区，保留现有改动 | 合并记录 `MAC_CLOUD_MERGE_2026-10-03.md`；本批继续在隔离分支验证后才快进原 main |
| 已完成 | 迁移静态审查与本机真实 SQL/角色验证 | 事务内创建/授权；空 search_path；回执表不直接授权 service_role；RPC 仅服务角色可执行 |
| 已完成 | 原子回执、去重、账号/Max 隔离、冲突及墓碑 | 内存 PostgreSQL + 本机 workerd，含丢响应/并发/回滚、降级/封禁/撤销、旧客户端读写和只停新写回 |
| 已完成 | 同意内容、目标、账号的边界及失效规则 | 技能、服务初始化说明与双语授权页面修补；本机实际 UI 取消不签发令牌；不是宿主模型验收 |
| 已完成 | 新三工具默认关闭与测试账号门禁 | 服务端认证 UUID；发现隐藏、缓存调用拒绝；写前再次校验令牌/账号/Max/scope，旧 11 工具不受此门禁影响 |
| 已完成 | 完整 verify、类型、构建与宽窄屏日夜中英 UI | 最新 1666 项、四套类型、构建与 8 组 UI 通过；合成公开配置构建不代表生产配置已核对 |
| **已完成（2026-10-11 约 11:15 台北，用户执行）** | 在正确生产项目执行并核对新迁移 | 用户在 Supabase SQL Editor 依次运行：preflight 14/14 行 true → `supabase_mcp_learning_writes.sql` 一次，返回 Success（事务提交，含 schema reload）→ verify 15/15 行 true。执行前核对三份文件的 SHA-256 与下文一致 |
| **已核对（2026-10-11 用户截图）** | Cloudflare 构建和 Worker 现有配置可用 | Worker 设置中没有 `STUDY_MCP_LEARNING_WRITES_MODE`，`wrangler.jsonc` 也未设置，写回门禁关闭 |
| **已上线，但先于迁移；Worker 版本待补** | 用户决定执行本次发布并记录可回退 Worker 版本 | 2026-10-10 晚推送 `main`（随 HARNESS 5a 提交 `cf02251`）时，本批代码一并自动部署，比迁移早约半天，违反「先迁移、后推送」。因写回门禁默认关闭，三个新工具不出现在工具列表、调用即拒绝，新 RPC 不会被调用，现有功能不受影响（2026-10-11 Claude 读代码核实）。Worker 版本 `e531b801…`（Ready）；当前最新为 PR #6 的 `5d7d5d9e…` |
| **未配置 / 未验收 / 阻塞全面开放** | 用户先明确测试账号 allowlist，再做真实 ChatGPT/Claude 逐项同意及同步验收 | 默认关闭版发布后独立确认测试配置，重扫 tools/skill，仅测试账号使用；通过后再次明确确认 all 模式 |

可后续进行：应用目录上架、法律及律师审阅、CIMD 或新增 OAuth 客户端、F12 对话卡片界面、更多真机/PWA专项、识题性能优化。它们不作为本次文字写回迁移的额外前置。本批保留识题→讲题；没有启动模型计时/生产配置工作。

## 本地审查与修补

`write_mcp_learning_state` 的身份只能由 Worker 的 OAuth 身份传入。浏览器角色无执行权限；`service_role` 是受信后端角色，不是学生授权证明。Max 等价权益、账号封禁和 token 有效性在每次 HTTP 请求重查，已接受的在途事务不能承诺被之后的撤销回溯取消。

- 新回执只保存操作编号、输入哈希和最小回执，不保存题文；数据修改与回执同一事务提交。账号级操作编号 advisory lock 串行化重试，卡点行锁 + exact updatedAt 避免覆盖并发编辑。
- 相同 ID/内容重放旧回执，变更内容或工具拒绝；浏览器删除墓碑、已清除卡点不复活。重放只证明过去保存成功，不代表当前记录仍存在或已同步。
- `SECURITY DEFINER` 的 owner 写回执；撤销回执表对 service_role 的直接权限，保留函数 EXECUTE。重复安装也收窄旧宽泛 table grant。只读后验额外检查列权限，若出现定制列 grant 则失败并需单独审查，不能仅以 RLS 判断安全。没有调整全局默认权限或其他表的权限。
- 迁移新增 commit 后的 PostgREST schema reload 通知；失败事务不会递送。既有 study_records/同步函数、token、OAuth client 和生产环境变量不改。
- 仅 `save_wrong_question`、`record_stuck_point`、`create_flashcard` 增加服务端开放门禁。工具列表按认证账号、配置和已有 write scope 过滤；缓存工具名仍须通过同一门禁。限速后、RPC 前再次认证并核对账号未换、令牌有效、未封禁、Max 等价权益、write scope 与门禁；不信任 arguments/header 中的 userId。拒绝开放不触及写回 RPC，双语错误明确不自动重试。进行中请求使用所激活 Worker 的配置，变更配置不保证取消在途事务。
- 修复授权页面仍称「不能修改学习状态」的旧文案。显式只读不显示写入能力；write-only 不显示学习状态读取能力；省略 scope 显示服务端原有默认 read+write。根路径回退识别也接受既有协议中可省略的 scope/resource，修复该路径曾误显示撤销授权按钮的问题，正确显示关联/取消。共用常量，权限集合未扩大；后端仍核对 PKCE/client/回调/resource/scope。
- 关联账号、普通教学存档、宿主原生卡片复习都不等于同意保存题目/卡片/卡点。完整内容、目标或账号变化须重新展示和明确同意；沉默、拒绝、撤回不算同意，停止尚未执行的调用/重试。已提交数据不自动删除。授权独立页原来未接入日夜主题，现复用已有 useTimeTheme 与夜间 token，验收同时断言实际主题和颜色；没有增加「consent=true」这种无法独立证明同意的模型参数，也没有开发尚未授权的宿主确认 UI。

同意仍是 P-12 已定的**技能/模型约束**。本机能检查技能文本、SDK 元数据、OAuth 页面与 HTTP 拒绝路径；不能证明真实宿主逐次读到 skill 或模型遵循它。本会话可用的 StudyWAM 插件只暴露 start/append/list/read 四个会话工具，没有新版三个写回工具；未调用它们或读取真实学生数据。

## 生产动作单：尚未执行

**目标**：现有 StudyWAM Supabase 项目，仓库 `wrangler.jsonc` 的公开 URL 对应 project ref `wmsabxokdcmjahqxmbar`；Worker `studywam-candidate`，站点 `https://studywam.com`。这里只核实仓库公开配置，尚未连接生产核实。先在 Dashboard 确认所选项目与公开 URL 一致，并核实现有可恢复备份/PITR 的时间点与恢复条件；本轮未核实备份，也不默认创建付费备份。数据库名通常不能独立证明项目身份，不凭 `current_database()` 认目标。

| 顺序 | 由用户执行的精确动作 | 影响与必要确认 |
|---|---|---|
| 1 | 用 SQL Editor 只运行 `supabase_mcp_learning_writes_preflight.sql` | 仅读 pg_catalog 元数据；所有行必须 true。若失败，先确认具体缺失前置，不批量重跑历史 SQL |
| 2 | 用现有受信迁移 owner（通常 SQL Editor 的 postgres）运行本批 `supabase_mcp_learning_writes.sql` 全文件一次 | 新增/更新一个服务端 RPC 与回执表，调整该表/RPC ACL，发送 schema reload；不改学生旧记录、不新建角色/keys/client，不扩展 scope。确认目标、文件 SHA-256 与此次生产迁移授权 |
| 3 | 只运行 `supabase_mcp_learning_writes_verify.sql` | 所有行必须 true；无写 RPC、无测试记录、无学生内容。保留布尔结果；如失败停止发布并审查 |
| 4 | 确认现有 Cloudflare Build/Worker 配置，以及新模式未配置或明确 off | 仅读存在性/目标核对；新变量若需修改仍须独立确认。确认当前生产没有绕过此门禁开放的新写工具；不展示 key |
| 5 | 用户推送关闭版 main，记录自动构建与 Worker version/time | 前后端随同一 Worker 发布。新版默认隐藏三工具且拒绝缓存调用；认证测试账号 tools/list 应仍为 11 个，旧读取/存档继续可用。先记录可回退版本，失败停止 |
| 6 | 用户另行明确确认 allowlist 模式及选定测试账号 UUID 配置 | 不新增 OAuth grants/client/key/权益，只让仍满足 Max 与 write scope 的选定账号发现并调用三工具；其余账号保持 11 个。配置变化须记录激活版本 |
| 7 | 仅测试账号在已有 ChatGPT/Claude 连接重扫 tools/skill，做合成内容验收 | 测试账号 write scope 时 14 个；只读 token 或名单外仍 11 个。用户独立决定真实宿主调用；不能以本机测试代替 |
| 8 | 验收通过后，用户再次明确确认改 all 并移除 USER_IDS 配置 | 才向所有仍满足既有 Max/OAuth/write scope 的账号开放。不会自动从空名单升级为 all；本轮没有任何生产配置修改 |

安装顺序是既有 `supabase_cloud_backup.sql` → `supabase_notebooks.sql` → 本次 write migration。只读 preflight 会检查所需类型、唯一身份索引、notebook 约束与已有记录限制 trigger，防止在缺失前置时发布。**前两份不是本轮默认需要重跑的生产 SQL**；若缺失，收集实际失败项并单独确认前置迁移范围，因为历史文件会重新定义旧函数/约束。新迁移没有重写记录；未安装时新工具只报未确认，旧读取/存档不因此被改写。local SQL/角色测试不是生产版本或 PostgREST 缓存证明。

执行文件 SHA-256（使用本批内容，避免误跑旧六提交包内的版本）：

- `supabase_mcp_learning_writes.sql`：`28ebed57171cb5c38a7d92f77414ed1e97659b6a749ea983e82fd8bd08352ed4`
- `supabase_mcp_learning_writes_preflight.sql`：`4b1e36b6e4e0c5240732bbcfeaa0ba98cac171cbb668b037b6add2b8074c770a`
- `supabase_mcp_learning_writes_verify.sql`：`a824742a02f31c80e9abdd3a6f3f417cb5e412729105f7dbd82bc45221dce854`

## 现有部署配置：不读密钥

用户在现有 Dashboard/Build 设置只核对以下项目并回报「存在/匹配」，不粘贴实际 key：

- Worker 的 SUPABASE_URL 与上述迁移项目一致；现有 SUPABASE_SECRET_KEY 或 SUPABASE_SERVICE_ROLE_KEY 至少一个已配置。
- `STUDY_MCP_ENABLED=1`、`STUDY_MCP_ORIGIN=https://studywam.com`，两个现有预注册客户端与回调设置仍与仓库一致。保持既有 study:read/study:write，**不创建/扩展**客户端、回调、角色、scope 或授权。
- Cloudflare 构建的 VITE_SUPABASE_URL 对应同一项目，VITE_SUPABASE_PUBLISHABLE_KEY 已有公开浏览器 key；不能用 Worker secret 代替，不能把本机 `.invalid` 合成配置带到生产。
- 沿用现有 R2/队列 bindings 与安装构建命令；此次 text write RPC 不新增绑定或模型供应商依赖。生产构建/绑定存在性本轮未从账号读取。

### 新写回开放配置：本地实现，生产尚未配置

只使用两个 Worker 配置项；未写进 `wrangler.jsonc` 或任何 env 文件。模式必须完全匹配，不猜测、修正拼写或回退为开放：

| 模式 `STUDY_MCP_LEARNING_WRITES_MODE` | `STUDY_MCP_LEARNING_WRITES_USER_IDS` | 新三工具 |
|---|---|---|
| 未配置或 `off` | 任意 / 未配置 | 关闭，旧 11 工具保留 |
| `allowlist` | 非空 JSON 字符串数组，每项为账号 UUID，最多 100 个 | 仅名单内、已认证且已有 write scope 的账号可用 |
| `all` | **必须移除此配置项** | 明确全面开放，仍执行既有 Max、令牌、封禁、scope 校验 |
| 其他值、空模式、空/损坏/重复/超长名单，或 all 保留名单 | — | 关闭，不自动升级 |

名单最多 5000 字符，只接受 UUID，不接受 email、通配符、逗号名单、昵称、客户端传来的 userId；任何坏成员使整份名单失效。UUID 大小写归一化后精确比较，重复也拒绝。名单为空 `[]` 表示关闭。`all` 下即使残留名单为 `[]` 或空字符串也关闭，必须明确移除 USER_IDS 后才开放。

用户下一步最少需要确认：正确生产项目与恢复点、迁移文件范围，以及选定的**已有**测试账号及其 Auth UUID（在现有 Dashboard 私下核对，不写入 repo）。测试配置、真实宿主试用和最终 all 开放分别确认；不需要提供 token/key，不新建客户端或扩展 OAuth scope。SQL 文件及 SHA-256 保持本节上方版本，迁移本身不新增此门禁的数据库对象。

## 影响与回滚

- SQL 全文件已有 BEGIN/COMMIT；出错时停止、ROLLBACK 当前失败事务并确认新对象/权限是否存在，不把 SQL Editor 的单条 success 当全文件成功。空白本地数据库缺 base 的失败安装已验证不残留回执表或 RPC。
- 首选兼容回退：用户把 Worker 回退到发布前记录的版本，**保留**新表/RPC/回执和已保存内容；旧客户端读取/浏览器同步仍可用，不降低鉴权或改密钥。
- 新版紧急关门可由用户独立确认把 MODE 改为 `off` 并核对激活配置；新请求隐藏/拒绝三工具，旧 MCP 保留。若回退到没有此门禁却已有三工具的版本，off 配置不会生效，须改用下面的 RPC 停写或真正早于三工具的 Worker；不能只看模式值就宣称已关闭。
- 需要立即只停三个新写工具时，先确认 RPC 存在，然后由用户另行授权在同一生产项目运行：

```sql
begin;
revoke execute on function public.write_mcp_learning_state(uuid,text,text,text,jsonb) from service_role;
notify pgrst, 'reload schema';
commit;
```

只停止该 RPC，调用返回未确认，不影响旧会话存档与学习状态读取。正在进行/已提交事务不保证取消。**不 DROP 表、删回执或删学生数据**，否则丢失幂等证据和已完成操作。数据库回滚不会自动撤回真实宿主已经显示的文字。

恢复由用户在修复验证后重新授权执行本批 migration；这会恢复 service_role RPC 执行权，但新版仍需独立确认门禁配置才开放工具。同 ID 的旧成功操作仍是 replay，不能以新 ID 绕过失败/重复保存。移除新工具的描述/宿主缓存或回退 Worker 也须用户操作；停 RPC 不等于宿主工具列表已刷新。

## 真实宿主验收：合成内容与可观察结果

分别在明确 allowlist 后的已有 ChatGPT 和 Claude 测试连接执行，不新建 OAuth/keys；名单内且有 write scope 的账号更新后 tools/list 为 14 个，三个新工具存在。名单外、关闭模式或 read-only token 仍为 11 个；缓存/直接调用必须拒绝且没有新记录。旧未重扫安装也可能显示旧列表，不能仅凭宿主缓存认门禁状态。真实模型对话需要用户单独决定/操作，本轮没有进行。

1. 先在测试书本/章节提出「不要保存，只讨论 x+1=2」：工具调用记录不得出现三个写工具，网站记录数不变。
2. 模型提出完整题文/卡片正反面或卡点及目标后先等待：没回复、拒绝、普通存档授权、原生卡片复习均不得写；先有该具体内容与目标的明确同意，才调用一个相应工具。
3. 同意后、调用前改变文字/目标/账号或撤回：必须重新确认或停下，不能自动换 ID、目标或版本。已提交后撤回不能声称已删；学生在网站自行处理。
4. 三工具用新的合成内容分别成功一次：实际回执 learning_state_saved，网站下一次真实同步后只出现一份；题目/复习/掌握/selfClaim 仅保留服务端默认或原值。卡点先读取 exact updatedAt；并发编辑后拒绝覆盖，再由学生决定。
5. 同 ID/内容重试只有 replay；不同输入拒绝。网站删除后重放不恢复，已清除卡点也不恢复。账号 B 不得读写账号 A 的目标。
6. 通过已有测试账号方式验证 Max 降级/封禁/撤销：403 业务权限或 401 失效 token，不发生保存。**不修改真实账号权益或生产权限来造场景**；若无现成测试设施，记录为未测并交用户选择，不假造结果。

验收记录填写宿主/客户端版本、实际工具列表、场景、调用名与成功/拒绝状态、网站合成数据计数、是否重扫。不记录 token、key、真实学生内容。任何同意前写入都阻塞开放，先停新 RPC/回退 Worker；更强的独立确认界面属于后续产品决定，不以本轮 mock 伪装完成。

## 本批实施记录

新增 9 项回归，覆盖前后验只读 SQL、缺前置原子失败、重复安装收窄权限、真实数据库角色拒绝直接回执访问、服务角色 RPC 可用、旧记录/读取兼容、只暂停新 RPC 后恢复重放、OAuth 明确拒绝不签发凭证、原根路径与省略 scope/resource 兼容，以及打包同意约束。SQL/协议/技能专项 29 项通过，授权 UI 子集 10 项通过；这些均已包含在全量计数内。

最终 `npm run verify` 实际退出码 0：**1658 项测试通过、0 失败，四套 TypeScript 检查与生产构建通过**。构建仅用 `https://local-verification.invalid` / 合成公开 key，未读取真实 env 或 secrets；现有大 chunk 构建提醒仍在，不是新增失败。`git diff --check` 退出 0。初轮新增浏览器入口缺模块标记导致类型失败、Chrome 临时配置清理竞争与按钮滚动定位竞争已修正；执行器中途断线后实际恢复并重新完整验证，未用失败/失联运行冒充通过。

原生 Mac Chrome 以完整应用入口、专用合成账号和本地 OAuth fixture 验证 **1280 / 390 × 日 / 夜 × 中 / 英 8 组**。授权独立页保持独立布局；每组取消后再进入主应用，确认侧栏/底栏导航存在。断言真实主题、底色与文字/标题颜色、无横向溢出、新文案和两个控制、无自动授权；对可见取消按钮使用真实指针事件，只产生一次 `approve:false` 本地请求。额外根路径省略 scope/resource 场景通过，没有签发真实凭证。截图已人工复核，见 [浏览器断言记录](verification/f12-release-readiness-2026-10-03/browser-results.json) 与同目录 8 张截图；[完整验证摘要](verification/f12-release-readiness-2026-10-03/verify-results.json) 记录最终运行。

与计划的差异：本批只修发布前权限、兼容、文案、独立授权页主题与验收缺口，没有增加独立写入确认 UI 或新 OAuth 权限。真实宿主遵循同意流程、多设备同步、生产数据库/配置、真机能力均未测，不能用上述本地结果代替。没有执行任何生产查询/迁移、付费模型调用、真实账号权限变更、push 或 deploy。原有 Mac 批注公式/回复修复与六个云端提交均保留。

## 受控新写回门禁实施记录（2026-10-03）

用户后续授权从 `5a65593` 补齐默认关闭、测试账号 allowlist 与显式 all 模式。新增纯 TypeScript 配置解析与服务端发现/调用双重校验；只增加 env **类型声明**，没有修改 `wrangler.jsonc`、env 文件、生产配置、OAuth grants、SQL 或真实名单。既有 11 个工具与教学同意约束保留。新工具写前再次认证只作用于这三个工具，不给旧读取/存档增加第二次鉴权。

新增 **8 项**回归；安全专项 **40 项**退出 0，包含原生本机 workerd 通过真实权益解析拒绝「请求已认证后、调用前降为 Plus」的场景。另覆盖缺省/未知/空/坏/重复/超长名单、all 残留名单、scope、名单外账号、伪造 headers/userId、跨账号目标、缓存工具调用、异步检查期间关门、撤销 token/改 scope/封禁/换身份、旧读取及真实旧存档 handler、恢复后的幂等与删除墓碑。数据库 SQL/SET ROLE 是本机 PGlite 实际执行，不是原生 PostgreSQL 服务或生产 Supabase/PostgREST 验收。初轮旧存档测试的计费 fixture 不完整已补齐后通过，没有放宽产品校验。

本批最终 `npm run verify` **实际退出 0，1666 项通过、0 失败，四套类型检查与合成公开配置构建通过**；diffcheck 退出 0。8 组宽窄屏日夜中英授权页回归、实际颜色、无自动授权、真实指针取消与根路径回退通过，未改页面布局；截图复核见 [本批浏览器证据](verification/f12-learning-write-gate-2026-10-03/browser-results.json) 及同目录截图，[验证摘要](verification/f12-learning-write-gate-2026-10-03/verify-results.json)。新双语关闭提示已在 MCP 测试验证，不要求宿主自动重试。

真实 ChatGPT/Claude 同意与同步仍未测，配置变更/已提交数据不能回溯取消。生产迁移、测试名单配置、真实宿主试用、全面开放与推送/部署仍是分别待用户确认/操作的步骤。没有执行任何生产 SQL（含只读）、配置修改、付费调用或真实账号改动。

参考：[PostgreSQL SECURITY DEFINER 与事务内收窄权限](https://www.postgresql.org/docs/current/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)、[Supabase 数据库函数与权限](https://supabase.com/docs/guides/database/functions)、[Supabase PostgREST schema reload](https://supabase.com/docs/guides/troubleshooting/refresh-postgrest-schema)。这些说明支撑 owner/RPC 权限和刷新方式，不证明本项目的生产迁移已执行。
