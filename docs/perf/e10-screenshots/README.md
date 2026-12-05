# E10 完整应用本地验收 · 2026-09-19

使用真实 `src/main.tsx`、路由、桌面侧栏和移动底栏；在专用 `127.0.0.1:5198` 源上注入合成账号与可控 SSE。未连接真实模型、未使用真实学生内容。自动断言包含无横向溢出、正确日夜主题、内部标题/JSON 字段不出现在页面、生成时停止按钮可用、完成后显示最终 3/4 得分，浏览器未出现页面异常。

| 尺寸 | 日间 | 夜间 |
|---|---|---|
| 1280 × 844 流式中 | [截图](1280-day-streaming.png) | [截图](1280-night-streaming.png) |
| 1280 × 844 完成态 | [截图](1280-day-complete.png) | [截图](1280-night-complete.png) |
| 390 × 844 流式中 | [截图](390-day-streaming.png) | [截图](390-night-streaming.png) |
| 390 × 844 完成态 | [截图](390-day-complete.png) | [截图](390-night-complete.png) |

浏览器检查结果：`checks.json`。该验收覆盖本地浏览器显示与交互，不代表线上供应商、计费或手机真机验收。

复现：

```bash
node --experimental-strip-types test/browser/e10-app-server.ts
# 另一个终端
node --experimental-strip-types test/browser/e10-app-driver.ts
```

测试驱动在隔离的临时 Chrome profile 中打开完整应用，通过题面和讲解输入框发送请求，先保持流未结束进行截图，再发送 done 检查最终反馈。退出后删除测试浏览器 profile；截图只含合成题目。
