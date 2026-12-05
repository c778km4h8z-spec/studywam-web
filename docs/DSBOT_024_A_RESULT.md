# DS-Bot 0.2.4 A：长消息折叠实施记录

2026-10-30；执行者 Codex；分支 `codex/dsbot-fold`。

## 实现

- 新建 `shared/messageFold.ts`，参考 Fei2411/DS-Bot v0.2.4 `src/client/fold.js`（上游提交 `f823773b07ec6ca29d60b31c31af30218a68000d`，Apache-2.0），以 TypeScript 改写阈值与预览规则。来源注释已随模块保留；第三方来源与许可总登记由主 agent 统一更新。
- 学生消息、群聊及队友消息超过 1,500 个 UTF-16 单元或 25 行时，显示前十行、最多约 600 个单元的可展开预览；普通老师私聊回复只在超过 20,000 个单元时折叠。预览优先停在完整行。
- 新建 `FoldableMessage` 及随组件导入的样式、中英文 copy，接入 `WorkingLineTranscript` 和 `TeammateChat` 的实际正文路径。按钮提供 `aria-expanded`、`aria-controls`，其文案排除在逐句引用候选之外。
- 仅处理展示，保留完整源消息、历史、引用来源及复制逻辑；附件、搜索状态、工具与消息附属控件留在原位置。展开恢复完整图示与学生原文批注、分数。
- 当前生成中的老师回复与队友流式预览保持全文；完成、停止或恢复后的静态正文适用折叠。转录切换会话时重置展开状态，正文变化时重新计算预览。

## 安全切点与计划差异

- 不沿用上游补闭合 Markdown 的办法，不生成额外结尾符号。代码围栏、行内代码、四类 LaTeX 定界符及图示块内的切点回退到结构起点；开头即为长结构且找不到有用前缀时保留全文，符合计划允许的暂不折叠回退。
- 通过 `Intl.Segmenter` 保留完整表情、旗帜、组合音标和 ZWJ 序列；旧 WebView 缺少该能力时保留全文。
- 保留前导空白的原始偏移，因此已保存图示的位置不会因预览移位。预览以外的图示在展开后恢复。
- 原 `latex-rendering` 测试读取旧的内联源码位置，已把两处检查更新为折叠组件回调到 MathText 的实际链路，保留原来的公式渲染断言。

## 验证

实际执行：

```sh
node --experimental-strip-types --test test/message-fold.test.ts test/transcript-behavior.test.ts test/teammates-group.test.ts test/teammate-diagrams.test.ts test/latex-rendering.test.ts
npm run typecheck:app
/usr/bin/git diff --check
```

定向测试 **52/52 通过**，无跳过；其中 message-fold 17 项、transcript-behavior 11 项、teammates-group 13 项、teammate-diagrams 5 项、latex-rendering 6 项。覆盖边界、空白、中文与复杂表情、代码与公式、按钮展开收起、流式/停止/恢复、会话切换、附件、图示和批注恢复。应用类型检查和 diff 空白检查通过。

未运行完整 verify、全量测试、构建或浏览器；未调用付费模型、生产数据或修改生产配置；无数据库迁移。仅本地提交，不推送、开 PR 或合并。

## 安卓影响与风险

网页和安卓共用这组展示组件，安卓需要下次打包才会带上。本批不增加持久化存储或外部依赖。浏览器 1280/390、日夜模式及安卓 WebView 的实际排版、滚动和读屏操作尚未验收；本次自动测试只能证明代码与 DOM 行为。无法找到安全切点或缺少 Segmenter 的消息保持全文，可能不获得长正文的渲染节省。与 E 批次重叠的 `TeammateChat.tsx` 由主 agent 合并并复验。
