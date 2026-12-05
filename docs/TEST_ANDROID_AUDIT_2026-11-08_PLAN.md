# 测试审计与安卓同步（2026-11-08）

用户要求审计 StudyWAM、清理冗余过期测试，并把安卓同步到最新线上版本；不连接安卓手机。

## 基线与分工

主分支：`c14496b8997bc657fdf11ddcb1e8b80c996533d7`。GitHub 的生产构建检查成功：build `79da3da7-2c01-4507-a26b-6aef2e9bf74c`，Worker version `38afa023-094c-4f9a-be2b-e01cf655076b`，2026-11-07 23:07:14 台北。此记录证明该提交的生产构建成功；当前流量和公开前端开关另行核对，不猜测。

安卓：`android/local` 的 `a707e0423c57af6d297d457889f02cb27d753ce7`，0.7.2-preview / code 9，落后 main 156 个提交。

| 批次 | 执行者 | 工作分支 | 范围 |
|---|---|---|---|
| A | Codex 子任务，主任务审核验证 | `codex/test-cleanup-2026-11-08` | 测试合并与重复断言清理 |
| B | Codex 子任务，主任务审核打包 | `codex/android-sync-2026-11-08` | main 整合、安卓接线、0.8.0-preview / code 10 |

## A：测试清理

- `test/mobile-shell-layout.test.ts` 合入 active-session-layout；错题布局合入 wrong-book-route-render；图片尺寸测试合入 image-compression-pipeline。
- 只删除已有更强覆盖的重复断言。保留所有独立行为、旧安卓数据兼容、账号隔离、安全、计费和图形检查。
- 不改生产逻辑，不按文件年龄删测试，不添加一次性工作流。
- 验收：旧路径引用搜索、上述四文件与 keyboard-viewport 定向测试、typecheck:tests、diff 检查及与 main 的 merge-tree。
- 结果见 [测试清理记录](TEST_CLEANUP_2026-11-08_RESULT.md)。

## B：安卓同步

- 在独立副本真实整合 main，保留原生 API 路由、返回键、网络提示、更新卡和旧网页缓存退休启动页。
- 已被 main 删除的旧产品模块不能从安卓旧树复活。依赖与锁文件必须一致。
- 核查新的早期网页缓存注册入口，确保它不能接管 APK 内置资源。
- android:verify 改为明确的安卓定向范围；不隐式调用完整 verify。
- 使用现有签名身份和独立缓存构建；不生成替代升级证书，不把签名材料纳入 Git 或交付文件。
- 不连接手机、不调用付费模型、不修改线上数据库、生产开关、密钥或公开更新清单。发布检查清单仍适用于公开发布。
- 验收范围：android-navigation、android-update、android-publisher、abort-signals、frontend-auth-build-guard、vite-test-supabase-isolation、pwa-recovery、standalone-launch、i18n-copy、i18n-cjk-ratchet 与接线关联测试；分别做必要类型检查、android:web、原生单元测试、Lint、assemble 和 APK 身份/证书/资源验证。
- APK 为供用户下载的候选构建；没有实际登录与覆盖升级验收时，不更新公开升级清单。

## 执行与审核

开始时执行环境断开，先通过 GitHub 调查并建立清单；环境恢复后在可写目录建立隔离 clone，复用已有依赖与工具的独立副本，不修改原工作区。具体实现由两项子任务完成，主任务审核 diff、运行相关检查并完成提交/PR。

不跑完整 verify、全量测试或浏览器全站截图；不直接推送 main，不手动部署。
