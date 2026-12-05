# 原有修复、批注公式与动效的独立发布分支

用户于 2026-10-03 04:52 UTC 确认：准备只含原有修复、批注公式和动效、不含新学习写回、不需要本次数据库更新的独立版本，重新测试并保留完整代码；本轮不推送。

## 分支与核实基线

- 发布分支：`release/annotation-motion-2026-10-03`。
- 独立 worktree：`~/Documents/Codex/2026-10-02/task-3/studywam-release`。
- 基线：`2827654ed3d87c51f67a9409732e949f75a71203`。本轮 GitHub 连接器实际解析远端 `main` 得到此 SHA；本地对象已存在。先前本地跟踪引用未被当作远端证据。
- Git 直连抓取先遇到沙箱 DNS 失败，放行后遇到本机 HTTPS 凭据不可用。没有补装工具、新增凭据或扩大权限；改用已经连接的 GitHub 只读能力确认 SHA。不能声称 `git fetch` 成功。
- 原仓库 `~/Documents/Codex/Claude code/StudyWAM` 的完整 `main` 保持 `e2a5345bb3f17c3792d06af4188ac91592b82ec5`，工作树干净；既有三个 backup 引用保留。未 reset、checkout 或合并改写原 `main`。
- 实际已部署 Worker 版本未在本轮核实。GitHub `main` 的 SHA 是代码基线证据，不代替生产运行验证。

## 组合范围

按依赖顺序选择六个提交；这是独立组合，测试结果以本文件新记录为准。

| 原提交 | 发布分支提交 | 内容 |
|---|---|---|
| `a668a9f` | `f193734` | 节点批注可修改、取消与恢复；历史及后续上下文保留；流取消与失联退出 |
| `d4f1f43` | `032cdef` | 橙色批注、右侧轨迹及编辑预览安全 MathText；旧裸公式兼容；英文提示与历史语言保留 |
| `ac6b420` | `a359e09` | 统一动效变量、按下反馈与主题过渡 |
| `0b06deb` | `be58c24` | 页面、弹窗与菜单进出场、焦点释放 |
| `cb9429b` | `0d3ae9d` | 对话首次淡入、等待交接、阅读锚点 |
| `7c33ff6` | `64f55e3` | 复习播放器与列表动效；评分、删除立即写入原有存储 |

冲突仅在 `docs/ROADMAP.md` 与四批动效对 `CLOUD_CONTINUATION_2026-10-02.md` 的历史进展更新。保留批注记录，排除描述 F12 新写回已完成的云端续作文档；动效实施记录仍完整保留于 `MOTION_PLAN.md`。`WorkingLineTranscript.tsx` 自动合并后经逐文件核对，公式和动效两部分都保留，与完整 main 的对应组件一致。

排除 `e50f38a` 的审核调研、`0371a19` 的三个新学习写工具与迁移、混合 SQL/OAuth/技能改动 `5a65593`，以及写回门禁 `e2a5345`。完整 main 中的这些工作未删除。

这不是“新写回默认关闭版”：本分支没有 `save_wrong_question`、`create_flashcard`、`record_stuck_point` 的实现或注册，没有 `LearningWriteService`、新写回门禁、对应 copy、插件 0.3.0 或三个新 SQL 文件。它继续提供基线既有的 11 个 MCP 工具，其中原有两个对话存档工具仍可按原权限使用。

## 数据库、配置与旧 MCP

对基线执行逐文件 diff，确认 `cloudflare/api/mcp/`、`plugins/`、OAuth 授权 UI/copy、MCP scope 与文案、`cloudflare/api/types.ts`、全部 `supabase_*.sql`、`wrangler.jsonc`、`package.json` 与 lockfile 完全未变。生产代码、技能及构建脚本检索未出现新表 `study_mcp_learning_writes`、RPC `write_mcp_learning_state`、三个新工具名或新门禁变量。

原生 Worker 回归使用旧 SQL 的本地 PGlite 数据库，新增明确断言新表与新 RPC 都不存在。接着实际完成初始化、技能及完整资源扫描、11 工具发现、中英标题、旧对话三轮文字/图片存档、独立本地 R2 读回、学习状态读、权限/账号隔离等既有流程；三个缓存新工具名均被 SDK 作为未知工具拒绝。假出站服务只允许旧表和旧 RPC，任何新数据库请求都会失败。

本分支不需要执行 `supabase_mcp_learning_writes.sql`、preflight 或 verify，也不需要新增 `STUDY_MCP_LEARNING_WRITES_MODE` / `USER_IDS`、OAuth scope、key 或授权。保留既有 `STUDY_MCP_ENABLED` 与旧 MCP 配置，不为这次发布停用旧 MCP。它仍依赖基线原有数据库与配置；未检查生产数据库、备份、真实配置或线上健康情况，不能据本地验证保证生产所有路径正常。

识题 → 讲题仍为原有两阶段设计。没有新增延迟埋点或模型调用；此前旧日志诊断与缺口见 `ANNOTATION_MATH_FIX_2026-10-02.md`，不把本地假流时长当作实际 provider 耗时。

## 本轮重新验收

最终结果与真实退出码保存于 `verification/annotation-motion-release-2026-10-03/verify-results.json`；全量日志与旧 MCP 日志随本轮证据保存。最终 `npm run verify`、旧 MCP 专项与 `git diff --check` 均真实退出 0。

- 完整 `npm run verify`：1640/1640，0 失败/取消/跳过，四套 TypeScript 配置与生产构建，真实退出 0。只使用公开合成配置：`VITE_SUPABASE_URL=https://local-verification.invalid`、`VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_verification_only`。构建仍有既有大 chunk 提示。
- 旧 MCP 专项：22 项；包括新增缺失新表/RPC、未知工具名断言。没有真实 Supabase、R2、宿主或付费 provider 请求。
- 批注公式：1280/390 × 日/夜 × 中/英 8 组，真实上标坐标、三个原表达式与正负号、正确富文本嵌套、无横向溢出、桌面侧栏及移动底栏；8 组历史重开与切语言均 0 次模型请求。上下标、分数、根号、恶意 HTML、不可信命令、不完整公式和 120 字边界由真实 MathText 回归覆盖。
- 原有节点/流修复：相同 8 组，取消/恢复、在途思考切换、失联退出、不自动二次生成与后续低强度发送。只有本地验收把失联期限压缩到 500ms，产品仍为 60 秒。
- 主题、弹窗/导航、对话动效：各 8 组中英日夜宽窄完整应用。焦点归还、退出即 inert、重开取消卸载、菜单/Esc、一级导航、主题 320ms 与按钮 120ms、首次淡入及持续流式元素身份、减少动态效果通过。
- 复习及列表：各 4 组英文日夜宽窄完整流程；混合复习、暂停恢复、存储失败重试、重复评分一次、连续卡片未提前揭晓、移动评分在 Dock 上方、删除与新建立即存储；中文主要界面通过上述 8 组主题/弹窗验收，全量业务及 copy 测试保持通过。未声称复习/列表完整流程也跑了中文 4 组。
- 阅读位置：实际可见同一轮次在追加、展开、收起、底部跟随及向上阅读中的锚点漂移 0px。
- 抽查 12 张新截图，覆盖中英日夜、桌面/移动批注与弹窗、对话、移动评分及桌面列表；没有把旧批次截图当作本轮证据。全部新截图、JSON 与退出码另存于本轮目录。

验收环境处理：首次沙箱 verify 的两项本地 Worker 监听因 EPERM 失败；放行本地监听后全量通过。首次 UI 因 worktree 的依赖软链接被 Vite 拒绝字体访问而失败；改为复制已安装依赖（未下载/安装）并使用独立验收缓存，保持上标断言后全套通过。新增回归第一次预期了 JSON-RPC 顶层错误，实际 SDK 返回 `result.isError`，按真实 SDK 合约纠正测试后专项通过。并行验收期间，既有 5 秒假 app-server 握手用例失败；独立复测通过，停验收服务后串行完整 verify 1640/1640、类型与构建通过、真实退出 0。不能仅据此确认失败由负载引起；未改该测试期限或相关实现。失败日志仍留在本机，证据目录记录经过。

桌面模拟不代替 iOS/Android/PWA、相机、语音、安全区或真实模型正常使用验收。实际线上连接与模型语言遵循、当前延迟阶段仍未测。本轮没有生产 SQL、配置、备份、安装工具、付费调用、推送或部署。

## 用户后续发布流程（本轮没有执行）

所有发布由用户执行。不得从保留完整开发内容的本地 `main` 推送，也不得把完整 main 合并到本发布分支。

1. 在独立 worktree 中确认干净状态及本轮交付的最终 HEAD，审阅与 `2827654` 的差异。使用现有 GitHub 凭据重新只读 fetch 远端 main；若抓取失败，停止发布，不用旧 tracking 引用替代。
2. 远端仍须为本轮基线 `2827654ed3d87c51f67a9409732e949f75a71203`，且是发布 HEAD 的祖先。若远端已有新提交，停止；在新的本地发布分支整合那些实际改动并重新验证，不 reset 原 main、不 force push。
3. 用户明确决定发布后，使用完整、显式的**发布分支 → 远端 main** refspec。下面为流程示例，先把 `release_expected_head` 替换为本轮交付的完整 SHA；不要填原仓库 main 的 SHA，也不要自动执行。

   ```sh
   cd '~/Documents/Codex/2026-10-02/task-3/studywam-release'
   release_ref='refs/heads/release/annotation-motion-2026-10-03'
   release_expected_head='<本轮交付的完整 HEAD>'
   release_base='2827654ed3d87c51f67a9409732e949f75a71203'
   release_remote='https://github.com/c778km4h8z-spec/math-study-companion-6.git'
   test -z "$(git status --porcelain)" || exit 1
   test "$(git rev-parse "$release_ref")" = "$release_expected_head" || exit 1
   git fetch --no-tags "$release_remote" refs/heads/main || exit 1
   test "$(git rev-parse FETCH_HEAD)" = "$release_base" || exit 1
   git merge-base --is-ancestor FETCH_HEAD "$release_expected_head" || exit 1
   git diff --check "$release_base" "$release_expected_head" || exit 1
   # 以下单行是用户本人决定发布时执行的动作；远端有并发更新会被普通非强制推送拒绝。
   git push "$release_remote" "$release_ref:refs/heads/main"
   ```

   隔离仓库的 `origin` 指向原本机仓库，故示例显式使用 GitHub URL，不能用不加区分的 `git push origin main`。此 refspec 不移动原仓库本地 main，也不带入新写回提交；远端 main 更新会自动构建并部署。
4. 用户核对 GitHub 提交、Cloudflare 构建结果和实际 Worker 版本，再按真实正常使用场景验收批注、动效、旧 MCP；按 AGENTS 补录部署 SHA、版本和时间。若构建/上线异常，先收集证据、另行决定处理；本轮不预授权生产回滚。

完整 main 后续再发布前，须单独解决新写回迁移、生产配置与真实宿主验收门槛；独立发布这支内容不等于授权那些动作。
