# W11 验收记录 — 三主入口整合

日期：2026-09-14。基于 HEAD `f20d742` 的未提交工作区。**状态：三主入口与内部发现路径通过代码／路由渲染检查；真实登录账户、后台任务、权限变化与真机验收仍未完成。**

## 本包交付

- `PRIMARY_NAV_ITEMS` 现在只包含“做题／复习／我的”；桌面侧边栏和手机 Dock 继续从同一份 route config 渲染，并新增复习到期数量徽标。
- 做题首屏保留“引导做题／查找错题／聊天”三种入口；聊天是做题内部可达模式，不重复占用 Dock。做题会话、图片、批量检查与后台任务仍由 App runtime 持有，切页不随 route 卸载。
- 复习页提供统一错题／卡片队列、错题本／学习卡片管理、报告入口；复习评分、删除、重试和权限边界复用 W07 控制器。
- 我的页继续提供账户、订阅、备份、历史和报告；上下文页面的 canonical path、aliases、路由门禁与高亮规则没有删除。
- 聊天、讲题检查、错题本、学习卡片改为 hidden route，不意味着删除能力；S5、复习项、错题项、报告和账户页仍提供可见的进入动作。

## T17 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 三主入口 | `PRIMARY_NAV_ITEMS === [solve, review, mine]`；桌面和移动真实 SSR 渲染一致 | `nav-tabs.test.js`、`app-shell-nav-a11y.test.ts` |
| 做题内部发现 | 首屏真实渲染做题、查找错题和聊天入口；`SolveRoute` 将聊天回调接到 `/chat` | `solve-route-render.test.ts`、`SolveRoute.tsx` |
| 复习到期提示 | `reviewModel.executableDueItems.length` 作为 Dock／sidebar badge；locked 项不计数 | W07 view-model tests + App wiring |
| 复习到报告 | 复习标题区显示“查看报告”，回调进入 `/reports` | `ReviewQueuePage.tsx`、review route props |
| 我的内部入口 | 历史、报告、备份、订阅仍由账户页的真实回调进入 | `MyPage.jsx`、route props |
| hidden route 保全 | chat、explain、log、cards 仍有独立 canonical path 和既有 aliases／feature gate | `nav-tabs.test.js`、`routeConfig.ts` |
| 导航高亮／权益 | 三主入口使用统一 `isAccountAreaTab`；entitlement 未就绪时主入口按现有 disabled 语义处理 | `app-shell-nav-a11y.test.ts` |

## 自动化证据

- `node --experimental-strip-types --test test/nav-tabs.test.js test/app-shell-nav-a11y.test.ts test/solve-route-render.test.ts test/review-queue-view-model.test.ts test/reports-route-render.test.ts`：20/20 通过。
- W08 的上下文入口浏览器夹具、W07 的复习队列夹具和 W09 的管理面路由渲染继续作为内部功能的独立证据；本包没有用主导航断言替代它们。
- 执行时 Vite 的 `Port 24678 is already in use` 与 SSR `useLayoutEffect` 提示均为测试基础设施／服务端渲染提示；本轮断言退出码为 0。

## 未完成与回滚

- T17 仍需真实登录账户验证：切页期间的在途请求／后台任务、返回／前进／刷新、各 feature 失权、账号切换及真实存储恢复；合成 callback 不能替代这些验收。
- 复习、报告和上下文讲题尚未完成真实 provider／401／403／云图片／真机验证；原先 W03–W10 的未决项继续有效。
- 如需回滚，可恢复旧常驻 tab 的 UI 配置而保留 hidden route、三类内部入口与新增本地字段；不撤销复习评分或已有管理操作。
- 本包未提交、未推送、未部署。

## 下一步

进入 W12 支持面与设计稿之外界面收口，再实现 W13 的一次性新设备恢复提示；最后按 W14 统一跑代码、路由、浏览器矩阵与真实环境门槛清单。

## 2026-09-14 审计修复订正

- 三主入口的 active state 已统一由 `primaryTabForRoute` 计算：`chat` 归做题、`explain/log/cards` 归复习、账户子页归我的；管理页不高亮任何主入口。不是通过继续暴露 hidden route 或复制多个 tab 判断来修复。
- `router-navigation.test.ts`、`app-shell-nav-a11y.test.ts` 和 `router-host.test.js` 已补深链、未知路由、账户子页和 admin 边界的行为断言；当前实现仍保留内部功能可达路径。
- 合成路由／组件测试通过，但真实账户的在途请求、刷新／前进后退、失权和跨标签接管仍未验收。
