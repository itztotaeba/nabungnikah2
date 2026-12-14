-- =====================================================================
-- 009: FIX RLS wedding_data — penyebab error 403 "Failed to fetch" saat
-- Sync to Cloud (upsert).
--
-- Masalah: upsert = INSERT + UPDATE dalam satu perintah PostgREST.
--   - Policy INSERT lama hanya mengizinkan user_id = auth.uid() (owner).
--   - Pasangan (member non-owner) yang menekan "Sync to Cloud" akan ditolak
--     policy INSERT -> 403 Forbidden, seluruh sync gagal.
--   - Policy UPDATE lama juga tidak punya WITH CHECK untuk member.
-- Fix: INSERT diizinkan untuk SEMUA member wedding; UPDATE diberi WITH CHECK.
-- Jalankan sekali di Supabase Dashboard -> SQL Editor.
-- =====================================================================

-- 1) INSERT: siapa pun yang terdaftar sebagai member wedding ini boleh
--    membuat baris data (bukan hanya pemilik user_id).
DROP POLICY IF EXISTS "Owner can insert wedding data" ON wedding_data;
DROP POLICY IF EXISTS "Members can insert wedding data" ON wedding_data;
CREATE POLICY "Members can insert wedding data"
  ON wedding_data FOR INSERT
  WITH CHECK (
    -- owner dari baris itu sendiri, ATAU
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM wedding_members wm
      WHERE wm.wedding_id = wedding_data.id
        AND wm.user_id = auth.uid()
    )
  );

-- 2) UPDATE: USING (baris lama) + WITH CHECK (baris baru) untuk semua member.
DROP POLICY IF EXISTS "Members can update wedding data" ON wedding_data;
CREATE POLICY "Members can update wedding data"
  ON wedding_data FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM wedding_members wm
      WHERE wm.wedding_id = wedding_data.id
        AND wm.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM wedding_members wm
      WHERE wm.wedding_id = wedding_data.id
        AND wm.user_id = auth.uid()
    )
  );

-- 3) Verifikasi hasil
SELECT schemaname, tablename, policyname, cmd
FROM pg_policies
WHERE tablename = 'wedding_data'
ORDER BY cmd;

-- 4) Pastikan wedding_data ada di publication realtime & replica identity FULL
SELECT t.relname, t.relreplident
FROM pg_class t
JOIN pg_publication_tables pt ON pt.tabid = t.oid
WHERE pt.pubname = 'supabase_realtime' AND t.relname = 'wedding_data';
-- Jika kosong, jalankan:
--   ALTER PUBLICATION supabase_realtime ADD TABLE wedding_data;
--   ALTER TABLE public.wedding_data REPLICA IDENTITY FULL;
