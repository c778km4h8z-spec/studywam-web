# W02 验收记录 — 稳定消息与轮次身份

对应 `DELIVERY_PLAN.md` W02。目标是让消息在创建时获得本地身份，并让 Working Line 的 turn 锚定到业务消息，而不是数组下标。

## 已完成

- 做题、聊天、讲题和历史恢复路径均保留／生成消息 `id`。
- 做题 opener 在尚无 AI 提问时锚定学生题目 id；收到 AI 提问后保持自己的独立 turn。
- 做题的普通轮次锚定 AI 提问 id，学生补答不会使 turn 更换 id。
- 聊天轮次锚定学生消息 id。
- 讲题检查在发起一次业务检查时创建学生基础消息 id，在成功收到检查结果后创建助手基础消息 id；
  重复覆盖保存沿用同一对 id，App 只负责调用历史写入，不再在保存层回写身份。
- 重复／导入冲突的消息 id 在转录渲染层得到确定性的 `:duplicate-N` UI 后缀；第一次出现的
  turn 锚点保持不变，避免重复 React key 和锚点碰撞。
- 旧历史缺少 id 时使用确定性的 `legacy:<session>:<index>` 回退标识；它不被当作新证据。
- 历史云端摘要仍不外传完整消息与本地消息 id。
- Working Line 恢复阅读位置时不把任意历史 id 插入 CSS selector，改为静态属性查询后比较属性值。
- 重做页底部操作区与对话框共用 `760px` 内容列约束，桌面端不再越过正文左边界，手机端随列宽收缩。

## 自动化证据

- `node --experimental-strip-types --test test/working-line.test.ts test/explain-session-history.test.ts test/message-id.test.ts test/desktop-layout.test.ts`
  → 78 tests / 78 pass / 0 fail；退出码 0。
- `npm run typecheck:app` → pass。
- 新增重复消息 id 稳定性断言、讲题基础消息身份归属断言，以及重做操作区桌面布局断言。
- `git diff --check` → pass。

> 注：这里的 78 是本次 W02 定向集合，不是仓库全量测试数；全量 `npm run verify` 需在本包和后续
> 工作包改动收敛后再次运行。它也不替代真实登录态、真机和真实模型链路验收。

## 尚未声称完成

- W03 本地字段出站过滤与备份合并策略尚未开始；本记录不把它提前纳入。
- 真实设备、网络重连、跨设备导入仍属于后续验收。
- 旧记录的 legacy id 只是渲染与兼容锚点，不具备节点证据资格。

## 变更边界

本包没有新增数据库字段，也没有改变服务器取消请求、计费或同步行为；只补足消息／UI turn 身份链路，
并修正重做页操作区的布局约束。`baseMessageIds` 仍是运行期的历史重建身份，不是新的云端字段。
