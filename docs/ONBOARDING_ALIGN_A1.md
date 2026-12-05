# 引导对齐 A1（2026-10-24）

用户已选择 A1；本清单与本次任务验收清单为实施依据，只做认识层文案、empty 和帮助结构，与额度改版及轨 B 分开。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| A1 | Codex 子任务实现、主 agent 审核 | `codex/onboarding-align-teacher-teammates` | 实现、主 agent 审核与定向验证完成，本地提交交付 |

## 调查与决定

- 基线 `8cbc71f17131ea2b424bd9eff10cb0e29feabf3d`，工作区起始干净。
- `OnboardingDialog` 除读取四步 copy，还在第二步硬编码节点列表；必须删除此节点展示，保持分页、跳过、焦点、完成标记不变。
- `HelpPage` 用固定 `SECTION_IDS` 渲染目录与章节，新增 `teacherTeammates`、`multiplayer`；登录状态下两节沿现有模式链接 `/teammates`，记忆链接保留。
- `TeammatePanel` 已渲染 `addFirstHint`；检查队友首页空名单是否也需要简短说明。仅在没有文案落点时最小添加段落。
- 联机只解释当前行为：真人同学带队友、房主老师在场、邀请码加入；不暗示每位成员均有独立老师进房间。

## 文件、规则与验收

1. `src/copy/onboarding.ts`：中英四步「做题方法 → 老师是谁 → 队友是什么 → 开做」。同一位老师、共用记忆/人设、参考学习阶段；队友是陪练而非老师，Free 1 个一对一、Pro 多位与群聊，完成后到队友添加；末步保留返回/题目/重开说明并轻提示记忆入口。首轮无联机、房间、邀请码及复习整步。
2. `src/help/OnboardingDialog.tsx`：仅去掉旧节点区与无用导入；不改 provider/storage。
3. `src/copy/help.ts`、`src/help/HelpPage.tsx`：新增老师与队友、联机章节和登录链接；节点说明移入 study，复习保留原节；不动套餐数字。
4. `src/copy/teammates.ts`、必要时 `src/copy/teammatesPage.ts` / `src/teammates/TeammatesPage.tsx`：空态解释队友与老师区别及套餐，保留添加主 CTA，不强推联机。
5. `src/copy/multiplayer.ts`：intro/noRooms 说明认识同学后一起练，真人联机不同于队友页 AI 群聊；不改流程。
6. `test/help-onboarding-ui.test.ts`、`test/help-route.test.ts`：更新旧节点/section 断言，覆盖四步新契约、无联机、记忆轻提示、登录/匿名链接边界；不删原有焦点/存储业务断言。

## 本次交付的测试范围

- PATH：`/workspace/tools/node-v22.20.0-linux-x64/bin:$PATH`。
- `npm run typecheck:app`、`npm run typecheck:tests`。
- 用户指定：`npx vitest run test/help-onboarding-ui.test.ts test/help-onboarding-storage.test.ts test/help-route.test.ts`。仓库测试使用 node:test，若该命令与现有依赖/runner 不兼容，记录原始结果并用 `node --experimental-strip-types --test` 跑同三份文件。
- 搜索旧路径/节点引用；仅把确实受修改影响的测试加入定向范围。
- `git diff --check`；禁止完整 verify、全部测试、构建和浏览器。
- 本批只本地中文提交；禁止 push、PR、merge、部署。网页/安卓共享文案，安卓需下次打包；本批不改会话、存储或安全策略。

## 实施记录

2026-10-24，Codex 子任务实现：首轮四步改为做题方法、老师是谁、队友是什么、开做；删除引导节点图示，节点解释移至帮助页做题章节。帮助增加老师与队友、真人联机两节，登录后链接队友页，原记忆链接保留。队友空名单新增 AI 陪练与老师区别、Free / Pro 说明；联机空房间显示真人练习说明。同步更新中英文及相关 DOM / 路由 / 浏览器驱动旧断言；未改套餐额度、provider、存储、开关或轨 B。

主 agent 中途审核后补齐做题 / 讲题 / 队友页的同一老师入口、末步渐进记忆与精确查看位置、私聊空态 `addFirstHint`、`noRooms` 自身的真人与 AI 区别，以及帮助页认识同学后的联机时机。Free / Pro 命名统一；首轮逐步检查无联机 / 房间 / 邀请码，新增 copy registry 英文契约断言。

定向验证：最终 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。用户指定的 `npx vitest run` 因仓库没有 Vitest 且离线缓存无安装包报 `ENOTCACHED`；未安装依赖，改用 `node --experimental-strip-types --test` 跑指定三文件，最终 31/31 通过。未运行完整 verify、构建、浏览器或全部测试。安卓影响：网页和安卓共享本次文案与页面，安卓需下次打包才带入；未做真机验证。差异：队友页用独立 `emptyMates` 放在队友标题下，保留原 `needMates` 的建群提示；联机列表仅在空数组状态渲染原 `noRooms` 键。主 agent 已审核 diff、实际文案落点及登录链接边界，收尾补齐 `addFirstHint` 的 Free / Pro 说明，并复验三文件 31/31、app/tests 类型检查通过；本批本地提交交付，未推送、未建 PR、未合并、未部署。保留现有房间读取失败退为空数组的行为，因此失败时仍可能出现空态；未改网络错误处理。
