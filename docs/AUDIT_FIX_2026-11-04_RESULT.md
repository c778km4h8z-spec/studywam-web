# 2026-11-04 六项审计修复结果

后续验证更新（2026-11-05 台北）：用户追加授权完整 verify、PR、合并和部署。已修复完整检查暴露的基线样式/检查问题并补齐原始历史资源，最终 **5646/5646、四套类型检查和构建全部通过，实际退出 0**。以下“未跑完整 verify”的记录描述本文件最初交付时状态，现以 [完整验证结果](VERIFY_2026-11-05_RESULT.md) 为准。生产迁移、网页/安卓验收和 Cloudflare 登录仍未满足，尚未推送、开 PR、合并或部署；步骤见 [发布准备](AUDIT_RELEASE_2026-11-05.md)。

六项代码修复均完成。基线为 GitHub main `c27c866eb36d631be87e3bb6302c27ff4bd5e17c`。主审已整合 A/B/C/D 并独立复跑 25 个点名测试文件，**280/280 通过**；`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests` 与差异空白检查通过。

| 缺陷 | 修复后的行为 |
| --- | --- |
| F1 历史收藏覆盖新消息 | 收藏、改名在本机数据库事务内只改指定字段；保留最新正文、标题、归属及队友状态，进行中的回复仍能保存，删除记录不会复活 |
| F2 切账号后请求串用身份 | 每个 Notion 请求绑定发起账号；刷新和响应均检查，换账号、卸载、关闭面板取消旧请求 |
| F3 旧授权覆盖新连接 | 加密令牌身份、版本和租约共同保护刷新；正常轮换保持授权代际，重连更换代际，旧断开请求也不能删除新连接 |
| F4 导入重复或删后复活 | 每份预览的每个候选有持久凭证；D1 业务写与凭证同事务，部分失败可续，重复确认返回已处理结果 |
| F5 首次并发导出建多页 | 跨 Worker 持久串行；建页结果不明时停止盲建，页面立即显示可操作的恢复入口 |
| F6 导出限流超标 | 严格任意 600 秒最多三次，重连不重置，600 秒边界释放 |

补充保护：Supabase 记忆保留原功能；跨库重试依赖原有内容指纹和删除墓碑，已验证凭证丢失后删除再重试不复活。此场景的重试统计可能显示“跳过”，不会伪造原先的成功计数。导出结果不明时，需学生选择已创建页或明确确认没有创建，再继续；选择已有页的界面已写明后续导出会替换正文。

## 分批提交与复审

- A：`cbb2c323c4c004ddf0caf1a303fa6d336f9c6698`，历史原子字段更新；主审点名测试 44/44。
- B：`08d3cb1`，Notion 请求账号边界；主审第一轮点名测试 43/43，D 后续新增恢复场景并纳入最终 280 项。
- C：`e26fe89642b5c75f987dae8c6e3bfaec4947c1dc`，刷新连接身份保护；主审第一轮 59/59。
- D：`6f8ac1927c37414cca7e9cbdecae62acf55b5e95`，导入/导出凭证、恢复、严格窗口、旧断开请求保护；子任务 223/223，主审整合后全部复跑。

以上为本地工作提交，不是已推送的 GitHub 提交。各实现记录为 `AUDIT_FIX_2026-11-04_A.md` 至 `_D.md`。固定版本源码已按 Git 内容哈希核对；远端正式历史与本地重建历史分开，不可把重建的本地 main 直接推送。

主审看过全部关键差异，补充核对了真实事务与操作凭证一起提交、真正的外部调用前再检查授权代际、失败后恢复入口立即显示、恢复后链接更新、旧断开请求只撤销旧令牌和条件删除。所有原子任务均在独立工作树中完成；D 在等价 B/C 提交上实施，以 D 独有提交整合。最终源文件与 D 的对应文件逐字一致，且保留了 A 的历史修复；无未解决冲突。

## 迁移与发布限制

新增 `d1/0019_notion_operations.sql`：四张表、八条账号围栏触发器，保留原 0017/0018 不修改。已在本地 SQLite 检查重复执行、活跃授权代际不被替换、账号隔离、围栏、清理和旧额度保守过渡。

按项目 AGENTS.md 的“先迁移、后推送”以及网页/安卓验证要求，本轮**没有推送、开 PR、合并、部署、生产迁移、开关/密钥修改或真实模型调用**。完整实现保持本地，供授权后的发布流程使用。

上线前顺序：

1. 核对生产 Notion 前后端开关关闭，确认当前部署和备份/恢复点。
2. 经单独授权执行 0017、0018（若尚未执行）及 0019；核对四表、八触发器、主键/索引，以及已有连接代际回填。Notion 关闭期间迁移，旧 Worker 不维护新代际与严格窗口。
3. 完成网页及安卓实际验收后发布完整修复版本。F1/F2 涉及本机存储和会话生命周期，不能跳过安卓验收；安卓需重新打包。
4. 另经授权后启用 Notion，再用真实账号核对授权、搜索、读取、导入、导出与恢复。不把模拟接口通过当成真实 Notion 验收。

没有运行完整 `verify`、全量测试、生产构建、浏览器驱动、全站截图或安卓真机。现有网页/PWA 和 APK 的线上表现未独立核验。此次完成的是可审阅的代码修复和本地验证。

## 最终测试命令

```sh
node --experimental-strip-types --test \
  test/notion-client.test.ts test/notion-export.test.ts test/notion-import.test.ts \
  test/notion-oauth.test.ts test/notion-operations.test.ts \
  test/notion-owner-boundary.test.ts test/notion-recovery-ui.test.ts \
  test/notion-routes.test.ts test/notion-store.test.ts test/notion-teacher-tools.test.ts \
  test/notion-ui.test.ts test/learning-memory-d1-lifecycle.test.ts \
  test/account-lifecycle.test.js test/account-lifecycle-annotation-purge.test.ts \
  test/memory-import.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts \
  test/audit-history-images.test.ts test/history-metadata-patch.test.ts \
  test/history-continuation.test.ts test/history-persistence-order.test.ts \
  test/local-study-storage.test.js test/app-history-persistence.test.ts \
  test/oauth-auth-requests.test.ts test/notebook-study-bound-auth.test.ts
npm run typecheck:app
npm run typecheck:cloudflare
npm run typecheck:tests
git diff --check
```
