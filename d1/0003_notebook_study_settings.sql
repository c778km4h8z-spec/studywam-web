-- 书本学习设置（D1 / SQLite 方言），对应 supabase_notebook_study.sql 的 notebook_study_settings
-- （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b）。可重复执行；需先执行 0002_study_records.sql。
-- 「书本是否有效」直接查同库的 study_records，检查与写入在同一条语句里完成（cloudflare/api/studyDomain/notebooks.ts）。
-- notebook_id 规则同 Postgres 的 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$；SQLite 没有正则，用 GLOB 和长度表达。
-- updated_at 是定宽 UTC 微秒字符串，最后写入者胜按字符串比较。

CREATE TABLE IF NOT EXISTS notebook_study_settings (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  notebook_id TEXT NOT NULL CHECK (
    length(notebook_id) BETWEEN 1 AND 256
    AND substr(notebook_id, 1, 1) GLOB '[A-Za-z0-9]'
    AND notebook_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  brief TEXT NOT NULL DEFAULT '' CHECK (length(brief) <= 500),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  PRIMARY KEY (user_id, notebook_id)
);
