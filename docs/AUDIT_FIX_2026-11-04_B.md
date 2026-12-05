# F2：Notion 客户端账号绑定

执行者：Codex 子任务 client_fix。分支：codex/audit-f2-owner。基线：d5c92e2（远端 c27c866e 源码的本地准备基线）。

## 行为

- NotionRequestOptions 必须带发起账号 ownerId 与 isCurrent。全部接口共用 actorBoundSession，401 刷新前后核对用户身份；未知或不同用户的令牌不能重试。403 保持业务错误。
- 发请求前、收到响应后、解析响应正文后检查账号与取消信号。旧账号的页面结果不能传给新账号。
- useNotionConnection 每个账号生命周期有自己的取消控制器；卸载、换账号时取消旧请求。React StrictMode 的 effect 重建会生成新的可用控制器。
- connect 跳转、导出 URL、状态刷新和错误提示都在检查当前生命周期后执行。同账号 token 轮换不销毁生命周期，不清除导入预览。
- 内联导入面板叠加自己的卸载取消信号，关闭面板即可取消搜索、预览、确认；不影响父卡片的正常请求。
- 配合 D 批次加入 exportNeedsRecovery 状态解析及 recoverNotionExport(input, options)，恢复请求同样走账号绑定路径。恢复组件与卡片挂载由 D 批次交付。

## 验证

```sh
node --experimental-strip-types --test test/notion-ui.test.ts test/notion-owner-boundary.test.ts test/oauth-auth-requests.test.ts test/notebook-study-bound-auth.test.ts
npm run typecheck:app
git diff --check
```

43/43 通过，app 类型检查、diff 空白检查通过。新行为测试 15 项：全部 8 个接口拒绝异账号或未知账号刷新、切账号发生在刷新前后、正常同账号重试、403 不刷新、解析期间账号失效、预先取消、StrictMode、卸载、迟到 401、导入预览在 token 轮换后保留与关闭取消。使用真实请求函数、React hook 和导入组件；网络为本地替身。

没有跑完整 verify、全量测试、构建、浏览器或真机，没有远端操作。

## 安卓影响

网页与安卓打包代码共用这些账号和取消逻辑。安卓需下一次打包才会得到修复；尚未做网页真实浏览器与安卓全新安装/覆盖安装验收，按 AGENTS.md 在这些验收完成前不发布本批。

无数据库迁移、生产开关、密钥或付费模型调用。
