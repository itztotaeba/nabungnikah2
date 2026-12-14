import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { ensureRealtimeProbed, isRealtimeAvailable } from '../lib/realtime';
import { useSyncStore } from '../syncStore';
import { useToastStore } from '../toastStore';

/**
 * Hook untuk Supabase Realtime subscription
 * Mendengarkan perubahan data wedding_data secara real-time
 *
 * FIX: Menggunakan timestamp comparison untuk filter own updates
 *
 * FIX (WebSocket 401): Pada project Supabase lama (sebelum ~Maret 2025),
 * koneksi WebSocket ke /realtime/v1/websocket dapat selalu ditolak gateway
 * dengan HTTP 401 UNAUTHORIZED_INVALID_API_KEY — bahkan saat anon key valid
 * untuk REST/Auth. Akibatnya setiap subscribe() gagal dan console dibanjiri
 * error "WebSocket connection ... failed".
 *
 * Solusi:
 * 1. Probe realtime dilakukan SEKALI per sesi (lihat lib/realtime.ts).
 *    Jika realtime tidak tersedia, tidak ada lagi percobaan WebSocket —
 *    aplikasi beralih ke fallback polling REST berkala agar pembaruan
 *    dari pasangan tetap diterima.
 * 2. Fallback polling juga menutup kasus sinkronisasi tertunda bila
 *    WebSocket mati di tengah sesi.
 */
const POLL_INTERVAL_MS = 15000; // fallback polling tiap 15 detik

export function useRealtimeSync(weddingId: string | null, enabled: boolean = true) {
  const { syncFromCloud, lastSyncTimestamp } = useSyncStore();
  const { addToast } = useToastStore();
  const channelRef = useRef<any>(null);
  const [connected, setConnected] = useState(false);
  const [realtimeUsable, setRealtimeUsable] = useState<boolean>(() => isRealtimeAvailable());

  // Jalankan probe realtime sekali saat hook pertama dipakai
  useEffect(() => {
    if (!supabase || !enabled) return;
    let cancelled = false;
    ensureRealtimeProbed().then((ok) => {
      if (!cancelled) setRealtimeUsable(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // ===== Subscription Realtime (hanya jika realtime tersedia) =====
  useEffect(() => {
    if (!weddingId || !enabled || !supabase || !realtimeUsable) {
      return;
    }

    const channel = supabase
      .channel(`wedding-room-${weddingId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'wedding_data',
          filter: `id=eq.${weddingId}`,
        },
        async (payload) => {
          if (!payload || !payload.new) {
            console.warn('⚠️ Invalid realtime payload');
            return;
          }

          const payloadNew = payload.new as any;
          const remoteUpdatedAt = payloadNew?.updated_at;

          // FIX: Filter berdasarkan timestamp
          // Jika remote updated_at sama dengan lastSyncTimestamp kita, ini dari diri sendiri
          if (remoteUpdatedAt && remoteUpdatedAt === lastSyncTimestamp) {
            return;
          }

          // FIX: Threshold check - jika timestamp sangat dekat (dalam 5 detik), kemungkinan dari diri sendiri
          if (remoteUpdatedAt && lastSyncTimestamp) {
            const remoteTime = new Date(remoteUpdatedAt).getTime();
            const localTime = new Date(lastSyncTimestamp).getTime();
            const diff = Math.abs(remoteTime - localTime);

            if (diff < 5000) {
              console.log(`⏭️ Skipping recent update (${diff}ms < 5000ms threshold)`);
              return;
            }
          }

          // FIX: Check global sync state
          const syncState = (window as any).__SYNC_STATE__;
          if (syncState?.isSyncingFromCloud() || syncState?.isSyncingToCloud()) {
            console.log('⏭️ Skipping realtime update (sync in progress)');
            return;
          }

          // Process update dari user lain
          try {
            const success = await syncFromCloud(false);

            if (success) {
              addToast('Data diperbarui oleh pasangan Anda', 'info');
            }
          } catch (error) {
            console.error('❌ Error during realtime sync:', error);
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setConnected(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          // Realtime ternyata tidak bisa dipakai di sesi ini → matikan agar
          // tidak ada retry WebSocket berulang, aktifkan fallback polling.
          setConnected(false);
          setRealtimeUsable(false);
        } else {
          setConnected(false);
        }
      });

    channelRef.current = channel;

    return () => {
      if (channelRef.current && supabase) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
      setConnected(false);
    };
  }, [weddingId, enabled, realtimeUsable, syncFromCloud, addToast, lastSyncTimestamp]);

  // ===== Fallback: polling REST saat realtime tidak tersedia =====
  useEffect(() => {
    if (!weddingId || !enabled || !supabase || realtimeUsable) {
      return;
    }

    let cancelled = false;

    // Helper: bandingkan updated_at cloud vs lastSyncTimestamp lokal.
    // Hanya pull jika cloud lebih baru — mencegah toast palsu & overwrite
    // perubahan lokal yang belum terkirim ke cloud.
    const pollOnce = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if ((window as any).__SYNC_STATE__?.isSyncingToCloud?.()) return;
      const { lastSyncTimestamp: lst, syncFromCloud: pull } = useSyncStore.getState();
      try {
        const { data, error } = await supabase!
          .from('wedding_data')
          .select('updated_at')
          .eq('id', weddingId)
          .single();
        if (error || !data) return;
        const remoteTime = new Date(data.updated_at).getTime();
        const localTime = lst ? new Date(lst).getTime() : 0;
        // Selisih > 2 detik dianggap pembaruan nyata dari perangkat lain
        if (remoteTime - localTime > 2000) {
          const success = await pull(false);
          if (success && !cancelled) {
            addToast('Data diperbarui oleh pasangan Anda', 'info');
          }
        }
      } catch (error) {
        console.error('❌ Error during fallback polling:', error);
      }
    };

    // Poll langsung saat fallback aktif (jangan tunggu 15 dtk pertama)
    pollOnce();
    const interval = setInterval(pollOnce, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [weddingId, enabled, realtimeUsable, syncFromCloud, addToast]);

  return {
    isConnected: connected,
  };
}
