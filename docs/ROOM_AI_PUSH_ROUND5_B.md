# R5-B 实施记录

执行者 Codex，分支沿用 feat/room-ai-push-notify，只本地提交。

保留自动四场景，新增默认手动模式及 late-read-once / late-read-exhaust。时钟和 alarm 由按钮控制；发送与首次 alarm 分离，任务完成和通知分离；支持逐次读取、暂停收帧、恢复 hello、保留内存的刷新式 hello。注入真实 TransientStudyTaskError，交付预算与退避继续交给 RoomCore。生命周期 alarm 不允许按钮推进，避免耗尽后误清理房间。阶段依据归档和 alarm 区分交付耗尽与已交付。状态栏只读真实 RoomView DOM 的 thinking / 未知提示可见状态，不篡改产品 UI。文案中英两份，Vite 缓存迁至 /tmp。交付 acceptance/README.md 增补每阶段的操作、reads 和 UI 预期。

验证：node --experimental-strip-types --test test/room-mock.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts 通过；另逐文件使用 --test-isolation=none --test-reporter=tap 确认 room-mock 10项、i18n-copy 5项、i18n-cjk-ratchet 3项，共18项通过。git diff --check 通过。日志：交付目录 verification/round5/mock-tests.log、mock-detailed.log、mock-i18n-copy.log、mock-i18n-cjk.log。未运行完整 verify、全量测试、总 typecheck、构建、浏览器或截图。

差异与风险：手动断连采用暂停真实 mock socket 收帧，避免客户端自动重连的墙钟定时器跨越人工阶段；按钮和README明确区别。DOM观测按真实组件选择器和已翻译提示全文匹配；组件标记或文案生成方式改变时需同步。模拟hello是协议恢复而非浏览器刷新；真实刷新会丢内存。安卓影响：只修改开发夹具与文案，不改生产客户端；共享产品未知提示修复由R5-A负责，真机未验。没有外网调用、发布或数据库迁移。

主审收尾：手动模式预期改用独立双语按钮推进说明，自动模式才展示定时预期。交付README将原自动表明确为配置目标时间，并链接用户d26e40d4最终状态观察；本轮未新增浏览器运行。三份相关测试再次逐文件无隔离运行，18项通过。
