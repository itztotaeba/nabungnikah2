import { supabase } from './supabase';

/**
 * Deteksi apakah Supabase Realtime (WebSocket) tersedia dan dapat diandalkan.
 *
 * Konteks: project Supabase lama (sebelum ~Maret 2025, contoh:
 * "zurgxuakefvcfohznrht") menolak koneksi WebSocket ke /realtime/v1/websocket
 * dari origin produksi dengan HTTP 401/500 — bahkan dengan anon key yang valid
 * untuk REST/Auth. Akibatnya setiap subscribe() gagal ("WebSocket connection
 * ... failed") berulang-ulang dan console dibanjiri error.
 *
 * FIX PENTING (v2): probe TIDAK BOLEH memakai client supabase utama, karena
 * supabase-js membuka satu koneksi WebSocket bersama untuk semua channel —
 * begitu WS itu pecah (ditolak gateway), seluruh percobaan berikutnya
 * (termasuk subscribe wedding-room asli) ikut gagal dan memunculkan banyak
 * error di console. Solusi: probe membuka WebSocket MENTAH sendiri
 * (sekali per sesi). Jika handshake ditolak/ditolak timeout, realtime
 * ditandai tidak tersedia dan aplikasi beralih ke polling REST — TANPA pernah
 * menyentuh client utama. Client utama baru dipakai subscribe realtime jika
 * handshake mentah terbukti berhasil.
 */

type Availability = 'unknown' | 'available' | 'unavailable';

let availability: Availability = 'unknown';
let probePromise: Promise<boolean> | null = null;

const PROBE_TIMEOUT_MS = 8000;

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
        'Auto-sync via REST tetap berjalan; pembaruan pasangan diterima lewat polling berkala. ' +
        'Untuk mengaktifkan Live Sync penuh: upgrade project Supabase ke arsitektur baru ' +
        '(Dashboard → Settings → Infrastructure) atau izinkan origin produksi di Realtime.'
    );
  }
}

function buildProbeUrl(): string | null {
  if (!supabase) return null;
  try {
    // @ts-ignore - akses internal untuk mengambil url + key tanpa membuat WS client
    const opts = (supabase as any).realtime?.connectionConfig
      ?? (supabase as any).realtime?.conn
      ?? {};
    const url: string | undefined = opts.url;
    const apikey: string | undefined = opts.apiKey;
    if (url && apikey) {
      return `${url}/websocket?apikey=${apikey}&vsn=2.0.0`;
    }
  } catch {
    /* fallback di bawah */
  }
  return null;
}

/**
 * Probe sekali per sesi dengan WebSocket MENTAH (bukan lewat client utama).
 * Sukses = handshake HTTP upgrade berhasil (readyState OPEN).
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
    let ws: WebSocket | null = null;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onerror = null;
          ws.close();
        } catch {
          /* noop */
        }
      }
      if (ok) {
        availability = 'available';
      } else {
        markUnavailable('handshake WebSocket realtime ditolak server');
      }
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);

    const probeUrl = buildProbeUrl();
    if (!probeUrl) {
      finish(false);
      return;
    }

    try {
      ws = new WebSocket(probeUrl);
      ws.onopen = () => finish(true);
      ws.onerror = () => finish(false);
    } catch {
      finish(false);
    }
  });

  return probePromise;
}
