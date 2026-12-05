# W12 验收记录 — 支持面与设计稿之外的界面

日期：2026-09-14。基于 HEAD `f20d742` 的未提交工作区。**状态：支持面真实组件挂载与静态交互入口通过；真实账户、支付 provider、离线 PWA 与真机验收仍未完成。**

## 本包交付

- 我的页继续提供账户、订阅、备份、历史、报告、反馈和退出入口；三主入口收束没有移除账户管理能力。
- 备份页继续显示本地导出／导入、云端状态、隐私边界和错题本图片的独立权限说明；手动恢复仍由用户明确触发。
- 订阅页保留 Free／Plus／Pro／Max 的真实产品标签与既有权益说明；本包没有改价格、订单状态、支付流程或开放新的付费能力。
- 登录／异常入口在服务未配置或暂时不可用时仍渲染可操作的状态，不退化成白屏；表单标签和错误恢复仍由现有 AuthScreen 负责。

## F10–F13 与 T18 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 我的页入口 | 账户、订阅、备份、历史、报告、反馈、退出均在真实组件中出现 | `support-surface-render.test.ts` |
| 备份与隐私 | 本地导入／导出和云端说明可达；云备份文字范围与错题本图片独立边界保留 | `support-surface-render.test.ts`、既有 cloud/image boundary tests |
| 订阅权益 | Free／Plus／Pro／Max 标签和既有权益内容继续渲染；没有新增下单旁路 | `support-surface-render.test.ts`、`SubscriptionPage.jsx` |
| 登录／异常 | 配置或未配置账号服务时都显示登录／服务异常的可恢复表面 | `support-surface-render.test.ts`、既有 auth tests |
| 账户切换 | 页面仍通过现有 AuthProvider 与 App runtime 持有账号状态；本包未引入跨账号本地数据合并 | 组件挂载证据；真实账户切换仍待测 |

## 自动化证据

- `node --experimental-strip-types --test test/support-surface-render.test.ts`：4/4 通过。
- 测试使用真实 `MyPage`、`BackupPage`、`SubscriptionPage` 和 `AuthScreen` 组件进行渲染，不以设计稿或静态字符串替代；`npm run typecheck` 的四套检查在 W13 接线后继续通过。
- `node --experimental-strip-types test/browser/support-surfaces-driver.ts`：桌面／手机 × 日／夜四组通过；我的、备份导出、订阅方案切换和登录／异常首屏均实际挂载并交互，四组 `scrollWidth` 均未超过 viewport。
- 本包未改变生产价格、支付、权益或云数据；未提交、未推送、未部署。

## 未完成与回滚

- T18 仍需授权登录态下的真实权益响应、支付 provider、账号切换、备份导入失败／重试、离线状态、PWA standalone 和 iOS／Android／平板真机检查。
- 如需回滚，可隐藏新增说明或恢复旧布局；不删除订单、账户、备份文件或本地学习记录。

## 下一步

进入 W13 新设备提示与手动恢复验收；随后按 W14 统一执行全量测试、生产构建、差异检查和浏览器矩阵，并整理未测环境清单。
