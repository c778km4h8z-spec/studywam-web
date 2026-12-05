# 审计修复发布准备（2026-11-05 台北）

本次执行范围更新：用户在完整 verify 通过后，明确要求“直接开 PR 合并”“只要代码”，取消登录、迁移执行、手动部署和上线核验工作。本次按最新指令提交并合并代码；以下迁移、开关与双端验收作为尚未完成的上线待办保留，不宣称已完成。main 的既有自动构建仍可能由合并触发，本次不修改触发器。此决定覆盖下文原定的暂不推送/合并安排，仅适用于本批代码。

范围：六项审计修复，加完整 verify 暴露的圆角设计变量、公式正文扫描和主页菜单导航测试补漏。基线为远端 main `c27c866eb36d631be87e3bb6302c27ff4bd5e17c`。完整验证结果另见 `VERIFY_2026-11-05_RESULT.md`。

## 当前发布条件

用户本次已授权完整 verify、开 PR、合并和部署。本文件列明尚未满足的独立条件，不把本地验证当成生产验收。

- `d1/0019_notion_operations.sql` 是运行依赖，生产执行状态尚未核实。0017/0018 若缺失也必须先执行。按 AGENTS.md：线上迁移每次单独授权，先迁移后推送；本轮尚未执行，依赖代码保持本地。
- Notion 前后端开关当前实际值尚未核实，仓库默认关闭。本次未修改开关、密钥或付费调用。迁移和旧/新 Worker 混跑期间必须维持关闭；若线上已开，关闭需要另行明确授权。
- F1/F2 涉及本机存储和请求会话生命周期，AGENTS.md 要求网页与安卓都验收后发布。当前没有可用的安卓真机/模拟器，也未重新打包 APK。现有 APK 不会随网页部署获得前端修复。
- 当前 Cloudflare CLI 未登录。用户完成 Google 设备确认后，Cloudflare 返回“Unable to sign in. Try again or use your email and password.”，控制台登录未成功。没有读取生产数据库或 Worker 版本；没有反复重试登录。

## 可审阅的迁移流程（未执行）

目标 D1：`studywam-candidate-study`，绑定 `STUDY_DB`，数据库 ID `YOUR_D1_DATABASE_ID`。

前置只读核对：生产 Notion 的两个开关关闭、最近恢复点可用、`study_domain_account_fences` 表存在。迁移仅新增表/索引/触发器，兼容旧 Worker；不删除现有数据。不输出 access/refresh 密文或用户 ID。

```sh
npx wrangler d1 execute studywam-candidate-study --remote --command="SELECT name,type FROM sqlite_schema WHERE name='study_domain_account_fences' OR name LIKE 'notion_%' ORDER BY type,name;"
```

取得本次线上迁移明确授权后，补上缺失的 0017、0018，再执行 0019：

```sh
npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0017_notion_connections.sql
npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0018_notion_export_throttle.sql
npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0019_notion_operations.sql
```

三份脚本均可重复执行。0019 对旧导出额度做保守过渡，近期导出用户可能需等十分钟；不会额外放行额度。现有连接的授权代际只在缺失时回填，重复执行不更换现有值。

执行后只读核对（结构、数量和缺失计数，无个人内容）：

```sql
SELECT name, type FROM sqlite_schema
WHERE name IN ('notion_connection_epochs','notion_import_receipts','notion_export_operations','notion_export_window','notion_export_window_at')
   OR name GLOB 'notion_connection_epochs_fence_*'
   OR name GLOB 'notion_import_receipts_fence_*'
   OR name GLOB 'notion_export_operations_fence_*'
   OR name GLOB 'notion_export_window_fence_*'
ORDER BY type,name;
PRAGMA table_info(notion_import_receipts);
PRAGMA table_info(notion_export_operations);
PRAGMA table_info(notion_export_window);
SELECT COUNT(*) AS missing_active_epochs FROM notion_connections c
LEFT JOIN notion_connection_epochs e ON e.user_id=c.user_id
WHERE e.user_id IS NULL AND NOT EXISTS
 (SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=c.user_id);
```

预期：四张新表、一个时间索引、八条新围栏触发器；复合主键与脚本一致；`missing_active_epochs=0`。不以表名存在代替完整结构核对。

## 双端验收与上线

网页在完整应用内检查收藏/改名期间继续回复、换账号与退出、迟到请求不串身份、恢复入口和菜单返回。生产 Notion 开关不为验收擅自开启；相关真实授权需另行授权后在合适环境验证。

安卓按 `docs/RELEASE_CHECKLIST.md` 验证新装登录、覆盖升级后会话与记录、收发消息、彻底关闭再打开及十分钟后会话。账号/密码不进入代码或验收报告。

条件满足后，重新检查远端 main，保留完整远端文件树，只创建修复差异分支；核对无冲突、开 PR、主审后 squash 合并。main 触发 Workers Builds，核对构建成功、对应合并提交的 Worker 版本 100% 和网页登录，再补部署记录。不把 GitHub 合并成功当作 Worker 上线成功。

回退需保留上述新增表并维持 Notion 关闭；不能通过删表回退。实际旧 Worker 版本必须先从已登录控制台取得，不能猜测版本号。
