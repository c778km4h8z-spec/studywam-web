-- StudyWAM：Pro / Max / 永久权益 / 管理员的错题图片私有云空间。
-- 图片只通过 Netlify 服务端使用 service_role 访问；浏览器没有 Storage policy。
-- 可重复执行，不改写现有错题、历史或本地图片。
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'wrong-book-images',
  'wrong-book-images',
  false,
  921600,
  array['image/jpeg']::text[]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 明确移除可能由人工试验留下的直连策略。实际上传、下载和删除都由服务端鉴权。
drop policy if exists wrong_book_images_select_own on storage.objects;
drop policy if exists wrong_book_images_insert_own on storage.objects;
drop policy if exists wrong_book_images_update_own on storage.objects;
drop policy if exists wrong_book_images_delete_own on storage.objects;

commit;
