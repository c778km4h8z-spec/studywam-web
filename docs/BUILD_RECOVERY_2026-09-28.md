# 2026-09-28 构建与付款维护排查

## 已确认的证据

- Cloudflare 构建 `a7113341-9cde-41a2-8594-356a2ab082e9` 对应 `9b1629a`。控制台下载的 158 行日志是截断页；只读 API 翻页后取得最终错误 `Build took too long and was timed out`，未进入部署。
- 最后的讲题保存测试耗时 5267.530408ms（5.27 秒），不是八分钟。第二次构建 `bb168266-82ea-440c-9e98-0e758f9f5650` 对应 `6fca957`，失败项改为同文件的复习评分测试，随后也被终止。日志查询 API 可返回 200，用户看到的控制台 `API Request Failed ... (undefined)` 不能单独作为构建失败原因。
- 同一 Node 24.18.0 在本机单独及 4 文件并发测试均通过；未拿到云端断言堆栈，因此不声称已经复现云端最初的测试异常。
- 线上维护日志只记录 `errorName: Error`。只读调用 `payment_orders_expiry_due(p_batch_size)` 返回 HTTP 404 / PGRST202：PostgREST 查不到此函数。没有执行实际订单过期、数据库迁移或修改生产配置。

## 本地修复

- Hook 测试使用独立 Vite 配置与临时缓存；关闭无关的页面依赖扫描、文件监听及生产认证初始化。初始化或加载失败都会清理服务、缓存与 mock 注册表，close 可重复调用。
- 错题测试在创建每个服务后立即注册清理；第二个服务初始化失败时，第一个也能关闭。
- 保留所有测试，使用 TAP 即时输出错误堆栈，加 5 分钟测试超时，避免失败后一直等到 Cloudflare 的构建上限。没有跳过校验或改变产品代码。
- 新增 `supabase_payment_expiry_query_hotfix.sql`，只补过期订单只读查询、service_role 权限与 schema cache 刷新。不要为此重跑旧 `supabase_payment_release_closure.sql`：旧文件会覆盖较新的权益判断函数。
- 新增 3 项测试：并发 loader 隔离、失败清理、SQL 的排序/上限/权限/可重复执行与现有权益函数不受影响。无页面改动，不涉及页面尺寸验收。

## 用户后续操作

1. 在 Supabase SQL Editor 执行 `supabase_payment_expiry_query_hotfix.sql`。脚本自身不会过期任何订单；恢复查询后，已有定时任务会按现有规则处理到期订单。
2. 核对 `select * from public.payment_orders_expiry_due(1);` 能成功执行；结果可以为空。
3. 用户推送本地提交；云端重跑后确认构建完成。若仍失败，TAP 日志会在失败处给出堆栈。不要把本地通过表述成云端已经修复。

本批未推送、未部署、未执行线上 SQL。这个 SQL 补丁是既有线上维护的修复，与本批纯测试代码发布无先后依赖；之前 Max 与注销功能的迁移依赖仍按各自计划执行。

验证：`npm run verify` 实际退出码 0，1587/1587 测试、四套类型检查与生产构建通过；`git diff --check` 通过。新增 3 项，没有删除测试。

## 补记：`fcff808` 云端构建失败（2026-09-28 晚）

- 现象：1590 项测试里 1589 项通过，唯一失败的是 `test/history-session-list.test.ts` 整个文件崩溃，报 `ENOTEMPTY: rmdir node_modules/.vite/deps`，同时反复出现 `Port 24678 is already in use`。与礼物改动无关，也不需要改 Supabase。
- 原因：几十个测试文件各自起 Vite 服务器做 SSR 渲染，并发 4 个，共用同一个依赖预构建目录。云端每次都是干净的 `node_modules`，几个进程同时预构建、互相删改同一目录；本机缓存已存在所以不复现。和 `PAPER_REDESIGN_PLAN.md` 记过的本地 ENOTEMPTY 是同一个问题。
- 修复：`vite.config.js` 在 `node --test` 子进程（`NODE_TEST_CONTEXT`）里关闭依赖发现（SSR 用不到），缓存目录按进程分开（`node_modules/.vite-test/<pid>`），并关闭 HMR 与它的 WebSocket。开发服务器和生产构建不受影响。
- 验证：清空缓存后并发跑 6 个 Vite 测试文件 32/32 通过，没有端口或预构建日志；`npm run verify` 退出码 0，1595/1595。
