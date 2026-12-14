import { supabase } from './supabase';

/**
 * Deteksi apakah Supabase Realtime (WebSocket) tersedia dan dapat diandalkan.
 *
 * Konteks: pada project Supabase lama (sebelum ~Maret 2025, contoh: project
 * "zurgxuakefvcfohznrht") koneksi WebSocket ke /realtime/v1/websocket bisa
 * ditolak oleh gateway dengan HTTP 401 UNAUTHORIZED_INVALID_API_KEY — bahkan
 * dengan anon key yang valid untuk REST/Auth. Akibatnya setiap percobaan
 * subscribe() selalu gagal ("WebSocket connection ... failed") dan indikator
 * Live Sync selamanya "Offline".
 *
 * Strategi:
 * - Jika halaman dimuat dari localhost → realtime dianggap tersedia
 *   (project lama biasanya masih mengizinkan WS dari dev environment).
 * - Di production → lakukan probe sekali (subscribe + tunggu TIMED_OUT /
 *   CHANNEL_ERROR) untuk memutuskan apakah realtime layak dipakai.
 *   Hasil probe di-cache per sesi agar tidak ada percobaan WebSocket
 *   berulang yang membanjiri console.
 */

type Availability = 'unknown' | 'available' | 'unavailable';

let availability: Availability = 'unknown';
let probePromise: Promise<boolean> | null = null;

const PROBE_TIMEOUT_MS = 6000;

export function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function isRealtimeAvailable(): boolean {
  // Belum diketahui → anggap tersedia dulu (optimistic), hasil probe menyusul.
  return availability !== 'unavailable';
}

function markUnavailable(reason: string) {
  if (availability !== 'unavailable') {
    availability = 'unavailable';
    console.warn(
      `ℹ️ Supabase Realtime dinonaktifkan (${reason}). ` +
        'Auto-sync via REST tetap berjalan; pembaruan realtime digantikan polling berkala. ' +
        'Untuk mengaktifkan lagi: upgrade project Supabase ke arsitektur baru atau ' +
        'pastikan Realtime mengizinkan koneksi dari origin produksi.'
    );
  }
}

/**
 * Probe sekali: coba buka channel realtime. Jika status TIMED_OUT atau
 * CHANNEL_ERROR tercapai sebelum CONNECTED, realtime dianggap tidak
 * tersedia untuk environment ini.
 */
export function ensureRealtimeProbed(): Promise<boolean> {
  if (!supabase) return Promise.resolve(false);
  if (isLocalhost()) {
    availability = 'available';
    return Promise.resolve(true);
  }
  if (availability === 'available') return Promise.resolve(true);
  if (availability === 'unavailable') return Promise.resolve(false);
  if (probePromise) return probePromise;

  probePromise = new Promise<boolean>((resolve) => {
    let settled = false;
    let channel: any = null;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (channel && supabase) {
        try {
          supabase.removeChannel(channel);
        } catch {
          /* noop */
        }
      }
      if (ok) {
        availability = 'available';
      } else {
        markUnavailable('probe: WebSocket realtime ditolak/timed out');
      }
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);

    try {
      const client = supabase!;
      channel = client.channel('__realtime_probe__').subscribe((status: string) => {
        if (status === 'SUBSCRIBED' || status === 'CONNECTED') {
          finish(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          finish(false);
        }
      });
    } catch {
      finish(false);
    }
  });

  return probePromise;
}
