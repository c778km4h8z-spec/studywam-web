# 摘要云同步修复：迁移与发布核对

本清单属于独立 B 修复，实施范围见 [CLOUD_SYNC_FIX_PLAN](./CLOUD_SYNC_FIX_PLAN.md)。所有 SQL 核对语句均为只读；本次只在本地 PGlite 验证，没有连接或修改生产数据库。执行迁移、合并 main、部署、修改生产开关等仍需用户独立授权。

## 固定迁移文件

- 文件：[`supabase_cloud_backup_cas.sql`](../supabase_cloud_backup_cas.sql)
- SHA256：`1bb61f2a63af4b24628b1d886b26df9e1d52a1939699bf4a3c66fad6cc790ef4`
- 本地核对：`sha256sum supabase_cloud_backup_cas.sql`
- 依赖：基础 `supabase_cloud_backup.sql`、浏览器写权限封闭 `supabase_cloud_backup_service_boundary.sql`、类型扩展 `supabase_notebooks.sql` 必须已完成；本次未核实线上执行状态。新文件只增加索引及两个函数，不执行函数、不重写用户数据。
- 本地幂等证据：`test/cloud-backup-cas-sql.test.ts` 的 `migration repeats without changing rows or grants; only service_role executes the invoker RPC`，真实 SQL 重复执行后已插入记录 snapshot 不变，两个 RPC 仍 invoker/空 search_path，只有 service_role 可 EXECUTE。该文件共 23/23 通过；PGlite 单连接不证明生产多连接锁竞争或索引构建负载。

## Preflight：先运行只读目录检查

以下脚本可整体复制到 SQL Editor；`BEGIN ... READ ONLY` 与末尾 `ROLLBACK` 不写 schema 或数据。结果仅含结构/权限，不查询题目正文或密钥。若基础表、notebook 类型约束、服务端权限或现有保护缺失，先核对既有迁移，不直接把新 RPC 当修复所有缺口。

```sql
begin transaction read only;

-- 两张基础表应存在且 RLS=true。authenticated 可 SELECT，三项写权限=false；
-- anon 四项权限=false；service_role 四项权限=true。
with wanted_tables(table_name) as (
  values ('public.study_records'), ('public.study_backup_sync_state')
), wanted_roles(role_name) as (
  values ('anon'), ('authenticated'), ('service_role')
)
select w.table_name, c.oid is not null as present, c.relrowsecurity as rls_enabled,
       r.role_name, pr.oid is not null as role_present, pr.rolbypassrls,
       case when c.oid is not null and pr.oid is not null then has_table_privilege(pr.oid,c.oid,'SELECT') end as can_select,
       case when c.oid is not null and pr.oid is not null then has_table_privilege(pr.oid,c.oid,'INSERT') end as can_insert,
       case when c.oid is not null and pr.oid is not null then has_table_privilege(pr.oid,c.oid,'UPDATE') end as can_update,
       case when c.oid is not null and pr.oid is not null then has_table_privilege(pr.oid,c.oid,'DELETE') end as can_delete
from wanted_tables w cross join wanted_roles r
left join pg_catalog.pg_class c on c.oid=to_regclass(w.table_name)
left join pg_catalog.pg_roles pr on pr.rolname=r.role_name
order by w.table_name,r.role_name;

-- Worker 读取的字段/类型：id,user_id uuid；payload jsonb；时间为 timestamptz。
select c.relname as table_name,a.attname as column_name,
       pg_catalog.format_type(a.atttypid,a.atttypmod) as data_type,a.attnotnull as not_null
from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid=c.oid
where c.oid in (to_regclass('public.study_records'),to_regclass('public.study_backup_sync_state'))
  and a.attnum>0 and not a.attisdropped
order by c.relname,a.attnum;

-- 应有主键/FK及 validated 的 study_records_record_type_check，允许
-- mistake/flashcard/history/notebook。不得只有前三种。
select con.conname,con.contype,con.convalidated,
       pg_catalog.pg_get_constraintdef(con.oid) as definition
from pg_catalog.pg_constraint con
where con.conrelid in (to_regclass('public.study_records'),to_regclass('public.study_backup_sync_state'))
order by con.conrelid,con.conname;

-- user_local 应 valid/ready/unique，字段(user_id,record_type,local_id)。
-- user_updated 保持既有字段。迁移前 user_id_cursor 可不存在；如同名已存在，
-- 必须核对其为(user_id,id)，否则 IF NOT EXISTS 不会纠正错误定义。
select ci.relname as index_name,i.indisvalid,i.indisready,i.indisunique,
       pg_catalog.pg_get_indexdef(i.indexrelid) as definition
from pg_catalog.pg_index i join pg_catalog.pg_class ci on ci.oid=i.indexrelid
where i.indrelid=to_regclass('public.study_records')
order by ci.relname;

-- 非内部 study_records_enforce_limits 必须启用，BEFORE INSERT OR UPDATE，
-- 执行 public.enforce_study_record_limits()；原函数限制100 KiB/5000并保护身份。
select t.tgname,t.tgenabled,pg_catalog.pg_get_triggerdef(t.oid) as definition,
       t.tgfoid::regprocedure as trigger_function,p.prosecdef,p.proconfig
from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid=t.tgfoid
where t.tgrelid=to_regclass('public.study_records') and not t.tgisinternal
order by t.tgname;
select pg_catalog.pg_get_functiondef(to_regprocedure('public.enforce_study_record_limits()')) as limit_function_definition;

-- 至少有 authenticated SELECT own 的 auth.uid()=user_id policy；
-- 旧写 policy 可存在，但浏览器表写 grant 必须仍关闭。
select schemaname,tablename,policyname,roles,cmd,qual,with_check
from pg_catalog.pg_policies
where schemaname='public' and tablename in ('study_records','study_backup_sync_state')
order by tablename,policyname;

rollback;
```

正常生产 `service_role` 需能绕过 RLS，且具备 public schema USAGE；新 RPC 为 invoker，不应通过把它改成 definer 来绕过权限错误。若角色/基础表缺失，目录查询会显示 absent/null，不会尝试创建。

## Postflight：核对新增对象与实际授权

先再次运行上面的 Preflight 全部查询，核对基础表/权限/约束/trigger 未被改坏。再运行以下只读脚本。函数是否存在、名字和参数正确要分别检查；缺失 RPC 时新 Worker 会 503 保 pending，没有无条件 upsert fallback。

```sql
begin transaction read only;

with required(signature) as (
  values ('public.study_backup_compare_and_set(uuid,text,text,jsonb,jsonb)'),
         ('public.study_backup_prune_history(uuid,timestamptz)')
), functions as (
  select signature,to_regprocedure(signature)::oid as function_oid from required
)
select f.signature,f.function_oid is not null as present,
       pg_catalog.pg_get_function_identity_arguments(p.oid) as arguments,
       pg_catalog.pg_get_function_result(p.oid) as result_type,
       p.prosecdef as security_definer,p.proconfig,
       case when p.oid is not null then has_function_privilege('service_role',p.oid,'EXECUTE') end as service_role_execute,
       case when p.oid is not null then has_function_privilege('anon',p.oid,'EXECUTE') end as anon_execute,
       case when p.oid is not null then has_function_privilege('authenticated',p.oid,'EXECUTE') end as authenticated_execute,
       exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
              where acl.grantee=0 and acl.privilege_type='EXECUTE') as public_execute
from functions f left join pg_catalog.pg_proc p on p.oid=f.function_oid
order by f.signature;

-- 两行应 present=true；返回类型分别jsonb/integer；security_definer=false，
-- proconfig={search_path=""}；service_role_execute=true，其余三个false。
-- 下列定义核对两函数都用 study-backup:<user> 同账户事务锁，CAS完整字段，
-- prune当前排名+完整快照条件，并保留毫秒严格较晚的墓碑时间。
select signature,pg_catalog.pg_get_functiondef(to_regprocedure(signature)) as definition
from (values ('public.study_backup_compare_and_set(uuid,text,text,jsonb,jsonb)'),
             ('public.study_backup_prune_history(uuid,timestamptz)')) required(signature);

select has_schema_privilege('service_role','public','USAGE') as service_role_public_usage;

-- 应恰好有 valid/ready 的(user_id,id)索引；索引存在不代表定义/状态正确。
select ci.relname as index_name,i.indisvalid,i.indisready,i.indisunique,
       pg_catalog.pg_get_indexdef(i.indexrelid) as definition
from pg_catalog.pg_index i join pg_catalog.pg_class ci on ci.oid=i.indexrelid
where i.indrelid=to_regclass('public.study_records') and ci.relname='study_records_user_id_cursor';

rollback;
```

这两段 SQL **不会调用 CAS 或 prune**。已经在本地内存 PGlite 对基础 schema 执行 Preflight，再加载本次 SQL 后执行 Preflight/Postflight，语法、两函数权限/RLS/表写 grant/游标索引核对通过，结果见 [release-catalog-check.json](./verification/cloud-sync-fix/release-catalog-check.json)。只读权限/目录正确不能证明真实 Worker 请求通过：Supabase REST schema cache、实际 service-role 连接、运行版本仍需获授权的发布验收；本次不执行真实写探针，也不查询用户正文。

## 部署与排空旧版本

1. 记录已批准的迁移 SHA256、PR/提交、执行者和时间；生产迁移成功与 Postflight 通过后，才进入代码发布。Draft PR 可推送，不代表迁移已执行。
2. 用户执行合并 main 会自动部署；没有本轮部署授权不得合并。发布者记录 Worker Version History 的版本/流量比例和前端 asset SHA，分别核对服务与 bundle。新流量已到新版本不能证明旧在途请求已完成。
3. 旧 Worker 使用普通 upsert，不遵守新 account CAS；它在新事务提交后仍可能覆盖。用实际发布平台的版本/请求元数据核对旧版本 cloud-backup 请求开始/完成、长请求与失败重试，确认旧在途已排空后，才把竞争修复列为生产通过。无法取得排空证据时明确保留该窗口，不用固定等待秒数或一次 202/200 冒充排空。
4. PWA/旧浏览器需加载新 bundle。存储仍 schema v2，只保证旧 reader 不新增清空 pending/墓碑；旧 JS 的 late ACK 和三次永久化不会被服务端 RPC自动修好。不要以清空浏览器全部存储的方式更新，因为那会删除本地待同步内容。
5. 核对 Worker 运行套餐/子请求配置、200 条批量与持续 full pull 的延迟/负载。只读目录检查、PGlite 和 mock不替代这些生产容量证据。不要在这一步创建新资源或改变生产开关以掩盖问题。

## 回滚时保护 pending

- 回滚代码可保留附加 CAS/prune 函数和新索引。不要删表、恢复旧库快照、重写逻辑时间、剥 P4 字段或清 pending/ack/墓碑/重试 marker。
- 若回滚 Worker 到旧实现，CAS竞争保护会退回旧行为；若回滚前端到旧缓存，三次失败永久化/旧ACK也会返回。即使 schema v2 可读，也不得把回滚描述为仍满足本次完整可靠性验收。
- 保留用户本机原始记录与队列。再次加载修复 bundle 后，重复同记录通过 existing merge/CAS确认，不创建新的模型任务，不对 P4 pending operation 换 hash或身份。用户未授权的生产写入/删数据不能作为回滚动作。
- 旧请求/损坏回执/RPC不可用时应 pending+503；只有逐条已识别验证/容量失败为 permanent。未知旧 permanent 不自动救回，需要用户选择手动重试或修正记录；不得批量伪装成功。

## 可复用本地组合候选验收

本分支保留 `test/browser/cloud-sync-fix-app-server.ts`、`cloud-sync-fix-app-bootstrap.ts` 与 `cloud-sync-fix-driver.ts`。API doubles只服务 `127.0.0.1:5198`，Vite 使用独立 `/tmp` cache，synthetic auth没有真实凭证。fixture 阻止外域及生成调用，模拟 cloud-backup/只读列表；真实应用、队列与 IndexedDB 恢复逻辑运行。SQL tests只运行本地 PGlite，未迁移生产。

A 合并候选另保留 `test/browser/background-recovery-*` fixture/driver。在 **A+B 合并候选 checkout** 可以保存并复用以下串行命令：

```bash
# 每条命令检查实际退出码；失败即停止，不把失败截图当通过。
npm run verify
git diff --check

# 下面两个driver按顺序运行，分别使用自己的本地origin/cache。
# Playwright路径可换成验证机器的实际安装路径；Chrome也可覆盖。
STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium STUDYWAM_SCREENSHOTS=/tmp/studywam-combined-background node --experimental-strip-types test/browser/background-recovery-driver.ts
STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium STUDYWAM_SCREENSHOTS=/tmp/studywam-combined-sync node --experimental-strip-types test/browser/cloud-sync-fix-driver.ts
```

此处“组合候选”只指 A/B 源码同时存在并各自冒烟，**不等于同一回合 generation→完整 P4→摘要云写入闭环，也不是七项功能全部完成后的组合云验收**。当前没有这样的统一 flow driver，后续父线程可在所有任务完成后复用上述 fixtures整合；应另加同一任务/账号/job/operation链路的断网、结束进程、重入、删除与晚结果、旧PWA和多设备场景。需要新测试/真实云操作时另按授权范围执行，不能拿分离 mock或单独PR通过替代。

## 本次已验证与发布未验证

ROOT 对精确冻结 B 源码执行 `VITE_SUPABASE_URL=https://synthetic-acceptance.supabase.invalid VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic_acceptance_not_a_credential npm run verify`：实际 exit0，**2431/2431**，四套 TypeScript 检查与生产构建 exit0。`git diff --check` exit0。日志已存 [verify-final.log](./verification/cloud-sync-fix/verify-final.log)，命令/退出码及冻结源码哈希在 [verify-result.json](./verification/cloud-sync-fix/verify-result.json)。浏览器四组日/夜、1280/390通过，Books 1、cache.notebook=1、total=4及生命周期/网络恢复元数据见 [browser-results.json](./verification/cloud-sync-fix/browser-results.json)。

生产SQL未执行；未merge/deploy、未真实付费调用或操作生产开关/资源。真实多连接Postgres、三平台真机、旧版本排空与七项功能组合云验收尚未完成。
