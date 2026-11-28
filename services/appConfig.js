// services/appConfig.js
// ─────────────────────────────────────────────────────────────────────────────
// Backend switches for the app: GET /api/app-config (backend routes/appConfig.js).
//
//   sunday_school_premium — true → the Sunday School Manual (every age group,
//                           Android and iPhone) needs the Premium plan.
//
// The last answer is saved so the setting holds offline and on the next cold
// start before the network answers. Unknown / never fetched → Sunday School
// stays free. (force_ota is read separately by components/UpdateGate.jsx.)
// ─────────────────────────────────────────────────────────────────────────────
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_HOSTS, activeApiHost } from './apiFailover';

const CACHE_KEY  = 'app_config_cache';
const TIMEOUT_MS = 6000;

const DEFAULTS = { sunday_school_premium: false };

function pick(cfg) {
  return { sunday_school_premium: cfg?.sunday_school_premium === true };
}

const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
]);

// Last saved config (or the defaults).
export async function getCachedAppConfig() {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    return raw ? pick(JSON.parse(raw)) : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

// Fresh config from the server, saved for next time. Returns null when no
// host answered — callers keep whatever they already have.
export async function fetchAppConfig() {
  const hosts = [activeApiHost(), ...API_HOSTS].filter((h, i, a) => h && a.indexOf(h) === i);
  for (const host of hosts) {
    try {
      const res = await withTimeout(fetch(`${host}/api/app-config`), TIMEOUT_MS);
      if (!res.ok) continue;
      const cfg = pick(await res.json());
      AsyncStorage.setItem(CACHE_KEY, JSON.stringify(cfg)).catch(() => {});
      return cfg;
    } catch {}
  }
  return null;
}
