-- 学习档案、考试、学习任务（D1 / SQLite 方言），老师认识学生、替学生排计划用（docs/STUDENT_ECOSYSTEM_PLAN.md S2）。
-- 可重复执行；写在 0008 之后（围栏表 study_domain_account_fences 来自 0008，条件中止视图 study_batch_abort 来自 0004）。
-- 代码默认关闭：Worker 变量 STUDENT_PLAN_ENABLED 不是 "true" 时接口返回 404，这些表不会被访问。
--
-- 规则：
--  * D1 没有 RLS：每条查询都必须带 user_id（test/student-plan-store.test.ts 守住）。注销和封禁清理时整户删除。
--  * 科目存 id（chinese / math / ...），不存中文显示名；科目 id 的取值范围由 shared/studentPlan.ts 校验，这里只限长度，
--    以后新增科目不用重建表（SQLite 不能修改 CHECK）。
--  * 日期用 date() 往返比较：2026-02-30 这类不存在的日期、不是 YYYY-MM-DD 的写法都会被拒绝；
--    时间（HH:MM）同理，另外拒绝 SQLite 接受的 24:00。
--  * 上限（30 场未结束考试、300 条未完成任务）不在触发器里，由代码在同一个 batch 里用 study_batch_abort 守卫；
--    本迁移不重建 study_batch_abort_raise，守卫的原因写 'student_plan_limit'，会走触发器的 ELSE 分支（报 batch_abort）。
--  * student_profile.calendar_token_hash 给日历订阅（S9）预留，任何接口都不返回它。
--  * D1 的 LIKE/GLOB 模式不能超过 50 字节（见 0014）；这里的模式都很短。

-- 每人一行。学段仍存在账号的 user_metadata.learning_stage，这里只存学段内第几年（1-6）。
-- edited_by：字段名（接口里的驼峰名）→ 'user' 或 'ai'，记录最后一次是谁改的；学生改过的字段 AI 不能覆盖。
-- portrait：老师眼中的你（S8 写），学生能看、能改、能清空；清空时 portrait_disabled 置 1，之后 AI 不再写，
--   所以 portrait_disabled = 1 时 portrait 必为空。
CREATE TABLE IF NOT EXISTS student_profile (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0),
  grade_year INTEGER CHECK (grade_year IS NULL OR grade_year BETWEEN 1 AND 6),
  subjects TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(subjects) AND json_type(subjects) = 'array' AND length(subjects) <= 400),
  textbooks TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(textbooks) AND json_type(textbooks) = 'object' AND length(textbooks) <= 1500),
  region TEXT CHECK (region IS NULL OR length(region) BETWEEN 1 AND 40),
  weekly_minutes INTEGER CHECK (weekly_minutes IS NULL OR weekly_minutes BETWEEN 0 AND 10080),
  goal TEXT CHECK (goal IS NULL OR length(goal) BETWEEN 1 AND 200),
  worry_subject TEXT CHECK (worry_subject IS NULL OR length(worry_subject) BETWEEN 1 AND 32),
  worry_note TEXT CHECK (worry_note IS NULL OR length(worry_note) BETWEEN 1 AND 200),
  portrait TEXT CHECK (portrait IS NULL OR length(portrait) BETWEEN 1 AND 400),
  portrait_disabled INTEGER NOT NULL DEFAULT 0 CHECK (portrait_disabled IN (0, 1)),
  edited_by TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(edited_by) AND json_type(edited_by) = 'object' AND length(edited_by) <= 1000),
  calendar_token_hash TEXT CHECK (calendar_token_hash IS NULL OR length(calendar_token_hash) BETWEEN 1 AND 128),
  onboarded_at TEXT CHECK (onboarded_at IS NULL OR length(onboarded_at) BETWEEN 20 AND 32),
  created_at TEXT NOT NULL CHECK (length(created_at) BETWEEN 20 AND 32),
  updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 32),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK (portrait_disabled = 0 OR portrait IS NULL)
);

-- 考试。id 由服务端生成；每人最多 30 场未结束（status = 'upcoming'）的考试，由代码守卫。
CREATE TABLE IF NOT EXISTS study_exams (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  id TEXT NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80 AND length(trim(title)) > 0),
  subject TEXT CHECK (subject IS NULL OR length(subject) BETWEEN 1 AND 32),
  exam_date TEXT NOT NULL CHECK (length(exam_date) = 10 AND date(exam_date) IS exam_date),
  scope TEXT CHECK (scope IS NULL OR length(scope) BETWEEN 1 AND 300),
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'done', 'cancelled')),
  created_by TEXT NOT NULL CHECK (created_by IN ('user', 'ai')),
  created_at TEXT NOT NULL CHECK (length(created_at) BETWEEN 20 AND 32),
  updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 32),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS study_exams_user_status_date ON study_exams (user_id, status, exam_date);

-- 学习任务。每人最多 300 条未完成（status = 'open'），完成或跳过 90 天后由代码清掉。
-- 任务不写任何复习字段（nextReview / selfClaim 等），引用错题、卡片、书本只存 ID。
-- done_at 只在 status = 'done' 时有值；跳过的任务用 updated_at 判断显示期和清理期。
-- repeat 只给提醒（S9）用：'daily'，或 'weekly:' 加 1-7 的逗号列表（周一 = 1）。
CREATE TABLE IF NOT EXISTS study_tasks (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  id TEXT NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('study', 'homework', 'review', 'reminder')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120 AND length(trim(title)) > 0),
  subject TEXT CHECK (subject IS NULL OR length(subject) BETWEEN 1 AND 32),
  due_date TEXT NOT NULL CHECK (length(due_date) = 10 AND date(due_date) IS due_date),
  due_time TEXT CHECK (due_time IS NULL OR (length(due_time) = 5 AND due_time <= '23:59' AND time(due_time) IS due_time || ':00')),
  exam_id TEXT CHECK (exam_id IS NULL OR length(exam_id) BETWEEN 1 AND 256),
  notebook_id TEXT CHECK (notebook_id IS NULL OR length(notebook_id) BETWEEN 1 AND 256),
  section_id TEXT CHECK (section_id IS NULL OR length(section_id) BETWEEN 1 AND 256),
  repeat TEXT CHECK (repeat IS NULL OR repeat = 'daily'
    OR (repeat GLOB 'weekly:[1-7]*' AND length(repeat) BETWEEN 8 AND 20 AND substr(repeat, 8) NOT GLOB '*[^1-7,]*')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped')),
  done_at TEXT CHECK (done_at IS NULL OR length(done_at) BETWEEN 20 AND 32),
  created_by TEXT NOT NULL CHECK (created_by IN ('user', 'ai')),
  created_at TEXT NOT NULL CHECK (length(created_at) BETWEEN 20 AND 32),
  updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 32),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (user_id, id),
  CHECK ((status = 'done') = (done_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS study_tasks_user_status_due ON study_tasks (user_id, status, due_date);

-- 账号围栏（写法照 0013）：注销或封禁清理已经开始（study_domain_account_fences 里有记录）后，
-- 迟到的写入不能让这些行起死回生；清理走的 DELETE 不受影响。
CREATE TRIGGER IF NOT EXISTS student_profile_fence_insert BEFORE INSERT ON student_profile
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS student_profile_fence_update BEFORE UPDATE ON student_profile
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_exams_fence_insert BEFORE INSERT ON study_exams
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_exams_fence_update BEFORE UPDATE ON study_exams
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_tasks_fence_insert BEFORE INSERT ON study_tasks
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_tasks_fence_update BEFORE UPDATE ON study_tasks
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
