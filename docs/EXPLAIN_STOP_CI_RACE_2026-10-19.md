# Explain Stop 恢复 CI 时序排查

范围：用户指定 `test/explain-format-recovery.test.ts` 的 `restoring a pending supplement`，不提交、不推送。

## 调查与实施清单

- 读取 `src/explain/useExplainSession.ts` 的 stop/resume/recovery 和 `src/ai/replyRecoveryStorage.ts`、`src/ai/durableStudyReply.ts` 的取消路径。
- 已接收任务的 Stop 异步写 tombstone；检查请求结束不代表取消回执完成。resume 按读取时的精确身份回执设置 retryable；恢复微任务不直接设置 retryable，但可能启动同一任务的观察。durableStudyReply 在任何重新接收前检查 stopped，取消不是新生成授权。
- 仅修改上述测试：第四次请求 Stop 后，等待可见的 `recoveryCopy.stoppedAfterStart` 确认取消完成，再取历史快照并恢复。保留原 retryable 和 provider 调用次数断言。
- 验收：暂时延迟 `stopReplyRecovery` 在 candidate 分支写入前的路径，原测试应在目标断言失败；等待可见回执后同延迟应通过；移除延迟后再通过。若证据不符，重新判断产品问题。

## 本批验证范围

仅运行用户指定命令（Node 24 PATH 和五个 VITE 开关设 false）：
`node --experimental-strip-types --test --test-name-pattern="restoring a pending supplement" test/explain-format-recovery.test.ts`

禁止完整 verify、其他测试、typecheck、构建、浏览器、提交和推送。

## 实施记录

2026-10-19：第四次 Stop 后，`await checking` 只等待交付结束，不代表异步取消回执已写入。为复现时仅对第四次 Stop 延迟 tombstone 写入 100ms，原测试在 `retryable` 断言复现 `true !== false`（Node 报告位置为第576行；临时 catch 写出的堆栈确认目标断言）。在 `await checking` 后等待 `h.api.error === recoveryCopy.stoppedAfterStart` 后，同延迟测试通过；移除延迟、全局开关和临时 catch 后再次通过。保留原有断言并新增回执等待。指定测试命令三次结果：延迟基线失败（1/0，目标断言），延迟加修复通过（1/1），移除延迟后通过（1/1）；`git diff --check` 通过。未跑其他测试、完整 verify、类型检查、构建或浏览器；未提交、未推送。
