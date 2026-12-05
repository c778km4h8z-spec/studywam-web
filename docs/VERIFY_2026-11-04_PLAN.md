# 完整 verify 发布补漏

用户授权完整 verify、开 PR、合并、部署。执行本批不修改生产开关或密钥；迁移与双端验收仍按既有发布条件核对。

首轮完整单元测试发现：缺失的固定版本本地文件/历史 Git 对象、三份基线界面检查失败。原始文件只从固定远端哈希补全；不得靠移除测试消除环境失败。

1. verify-ui 子任务：修正 src/memory/memory.css 的字面量圆角为既有设计变量；核对 test/latex-rendering.test.ts 对 NotionImportPanel 按钮内联事件的误判，以正确识别 JSX 表达式或实际渲染链断言修复，保持正文经 MathText 的约束。文件限这两个与必要定向测试。测试 design-tokens、latex-rendering、notion-ui、notion-owner-boundary；typecheck:app。记录 docs/VERIFY_2026-11-04_UI.md。
2. verify-router 子任务：检查 test/router-navigation.test.ts 与 src/app/AppShell.tsx 当前真实导航语义，若旧选择器失效则更新测试以检查正确的选中入口和落地页，不删除导航/别名行为断言；若产品回归需报告而不悄悄改测试。测试 router-navigation、router-host、desktop-layout、home-rail-nav-reset、notion-ui（存在的相关项）；typecheck:tests。记录 docs/VERIFY_2026-11-04_ROUTER.md。

两子任务各自工作树、本地一次提交；不 push/PR/合并，不运行完整 verify、全量测试、构建或浏览器。主审补全环境、合入后复跑完整 verify，准备发布前核对迁移、会话和双端证据。主审不得把预检缺文件当产品缺陷，不改冻结历史测试来绕过真实旧版本兼容检查。

补充范围（2026-11-05 台北）：设计变量测试逐个停止，修复 memory.css 后才暴露 notion.css 的同类字面圆角。verify-ui 同时修正 `src/notion/notion.css` 的卡片、提示、确认框、候选行和标签圆角，分别使用既有纸面/拥有物变量，不增加主题变量。LaTeX 扫描实际误判为按钮文案 `copy.back` 与卡片 `back` 字段同名，按真实 JSX 正文与文案导入来源判断；不以文件名豁免。
