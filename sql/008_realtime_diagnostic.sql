-- =====================================================================
-- 008_realtime_diagnostic.sql
-- Diagnosa Supabase Realtime untuk NabungNikah (project: zurgxuakefvcfohznrht)
-- Cara pakai: paste SELURUHNYA ke Supabase Dashboard -> SQL Editor -> Run.
-- Hasilnya berupa beberapa tabel kecil, baca dari atas ke bawah.
-- =====================================================================

-- ---------------------------------------------------------------------
-- [1] IDENTITAS & VERSI PROJECT
--     Perhatikan kolom "realtime_version".
--     Jika project masih arsitektur lama, upgrade ke arsitektur baru
--     biasanya menyelesaikan masalah WebSocket 401.
-- ---------------------------------------------------------------------
select
  current_database()                                   as db_name,
  version()                                            as pg_version,
  (select extversion from pg_extension where extname = 'pgsodium')  as pgsodium,
  (select count(*) from pg_roles where rolname like 'supabase%')    as supabase_roles;

-- ---------------------------------------------------------------------
-- [2] STATUS EXTENSION REALTIME DI POSTGRES
--     Harap ada: realtime (schema), wal2json / pgoutput utk logical replication
-- ---------------------------------------------------------------------
select n.nspname as schema_name
from pg_namespace n
where n.nspname in ('realtime', 'supabase_functions', 'extensions');

select pubname,
       pubowner::regrole        as owner,
       puballtables             as all_tables,
       (select count(*) from pg_publication_tables t
         where t.pubname = p.pubname) as tables_count
from pg_publication p;

-- ---------------------------------------------------------------------
-- [3] TABEL YANG TERDAFTAR DI PUBLICATION "supabase_realtime"
--     ==> INI BIASA PENYEBAB UTAMA "perubahan data tidak live-sync":
--         wedding_data HARUS muncul di daftar ini.
--         Kalau kosong / tidak ada wedding_data -> jalankan bagian [7].
-- ---------------------------------------------------------------------
select schemaname, tablename
from pg_publication_tables
where pubname = 'supabase_realtime'
order by tablename;

-- ---------------------------------------------------------------------
-- [4] REPLICA IDENTITY wedding_data
--     Harus FULL supaya UPDATE/DELETE event terkirim lengkap ke klien.
--     Kalau bukan 'f' (full) -> jalankan bagian [7].
-- ---------------------------------------------------------------------
select c.relname as table_name,
       case c.relreplident
         when 'd' then 'default'
         when 'n' then 'nothing  <-- BAD'
         when 'f' then 'full     <-- OK'
         when 'i' then 'index'
       end as replica_identity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('wedding_data', 'wedding_members', 'profiles', 'avatars');

-- ---------------------------------------------------------------------
-- [5] ROW LEVEL SECURITY pada wedding_data
--     Realtime memfilter payload memakai RLS policy anon/authenticated.
--     Pastikan ada policy yang mengizinkan members membaca barisnya.
-- ---------------------------------------------------------------------
select schemaname, tablename, policyname, permissive, roles, cmd, qual
from pg_policies
where tablename in ('wedding_data', 'wedding_members')
order by tablename, policyname;

-- ---------------------------------------------------------------------
-- [6] CEK SANITASI: apakah ada trigger/error function realtime yang gagal
--     (kalau banyak error, WS bisa terputus berulang)
-- ---------------------------------------------------------------------
select relname as table_with_triggers, tgname as trigger_name
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal and n.nspname = 'public'
order by relname;

-- =====================================================================
-- [7] PERBAIKAN (jalankan HANYA bagian yang perlu, satu per satu)
-- =====================================================================

-- 7a. Aktifkan realtime untuk wedding_data (WAJIB untuk live sync):
-- ALTER PUBLICATION supabase_realtime ADD TABLE wedding_data;

-- 7b. Set replica identity FULL (agar payload UPDATE/DELETE lengkap):
-- ALTER TABLE public.wedding_data REPLICA IDENTITY FULL;

-- 7c. Verifikasi ulang hasil perbaikan:
-- select schemaname, tablename from pg_publication_tables
--  where pubname = 'supabase_realtime';

-- =====================================================================
-- CATATAN PENTING (tidak bisa diperbaiki lewat SQL Editor):
-- Error console Anda adalah:
--   WebSocket 'wss://zurgxuakefvcfohznrht.supabase.co/realtime/v1/websocket
--   ...apikey=<anon key>...' FAILED
-- Saya tes langsung ke server itu dan jawabannya HTTP 401
--   UNAUTHORIZED_INVALID_API_KEY  -> ditolak oleh GATEWAY Realtime,
--   SEBELUM request masuk ke Postgres. Artinya:
--
--   * Kalau bagian [3]/[4] di atas sudah benar, masalahnya BUKAN di SQL.
--   * Kemungkinan besar penyebabnya salah satu dari ini (cek di Dashboard):
--     1) Anon key yang di-bake ke bundle produksi (dist/index-*.js via
--        VITE_SUPABASE_ANON_KEY di Vercel) BUKAN anon key milik project
--        zurgxuakefvcfohznrht — mis. project pernah di-recreate/di-roll
--        key-nya tapi env var Vercel belum diperbarui.
--        Cek: Dashboard -> Settings -> API -> "publishable"/anon key,
--        bandingkan dengan nilai di Vercel Environment Variables.
--     2) Project lama (pre-archival) dengan Realtime legacy yang menolak
--        origin produksi -> solusinya upgrade project ke arsitektur baru
--        (Dashboard -> Settings -> General -> Upgrade reference) atau
--        buat project baru lalu update kedua env var di Vercel.
--     3) SMTP/project paused/quota Realtime habis (Dashboard -> Reports).
--
--   Setelah env key benar, redeploy Vercel (rebuild!) karena key tertanam
--   di bundle JS saat build.
-- =====================================================================
