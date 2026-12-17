// context/SubscriptionContext.js
// ─────────────────────────────────────────────────────────────────────────────
// RULES:
//   1. Server (DB) is the ONLY source of truth
//   2. hasChecked=false until server responds at least once with current email
//   3. While hasChecked=false → Guard shows spinner (never shows blur/modal)
//   4. isSubscribed only updated AFTER server responds
//   5. Cache never grants NEW access. One exception: when the server can't be
//      reached, the last server-confirmed status for the SAME email is used
//      until its own expiry date, so paying users aren't locked out offline.
// ─────────────────────────────────────────────────────────────────────────────

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { SUBSCRIPTIONS_ENABLED, PREMIUM_ENABLED } from '../config/features';
import { PRIMARY_API } from '../services/apiFailover';
import { setAdFree } from '../services/ads';
import { getCachedAppConfig, fetchAppConfig } from '../services/appConfig';

// Configurable via EXPO_PUBLIC_API_BASE_URL. Defaults to api.gospelar.com;
// services/apiFailover.js falls back to api2.gospelar.com automatically.
// Override in frontend/.env for local development.
export const API_BASE_URL =
  (process.env.EXPO_PUBLIC_API_BASE_URL || PRIMARY_API)
    .replace(/\/$/, '');

// Render's free plan can take 30–60s to wake from sleep. Generous timeouts
// prevent first-call cold-starts from looking like network failures to users.
const STATUS_TIMEOUT_MS  = 60_000;   // routine subscription status check
const PAYMENT_TIMEOUT_MS = 90_000;   // verify-payment (Paystack + DB write)

const CACHE_EXPIRY_KEY = 'gofamint_sub_expiry';
const CACHE_ACTIVE_KEY = 'gofamint_sub_active';
const CACHE_EMAIL_KEY  = 'gofamint_sub_email';   // whose status the cache holds
// Books bought one by one (each with its own expiry) — kept apart from the
// Premium cache above, because buying a book does not make the user Premium.
const BOOKS_CACHE_KEY  = 'gofamint_books_cache';
const STALE_KEYS       = ['subscriptionExpiry', 'gofamint_sub_expiry_old'];

// Prices shown until the server answers (the server's price list always wins):
// Premium (no ads), each Sunday School age group, and each book.
const DEFAULT_PLANS = {
  single: { plan_id:'single', price_kobo: 50000,  days: 300 },
  all:    { plan_id:'all',    price_kobo: 100000, days: 300 },
  ss_children:     { plan_id:'ss_children',     price_kobo: 50000, days: 365 },
  ss_intermediate: { plan_id:'ss_intermediate', price_kobo: 50000, days: 365 },
  ss_youth:        { plan_id:'ss_youth',        price_kobo: 50000, days: 365 },
  ss_adult:        { plan_id:'ss_adult',        price_kobo: 50000, days: 365 },
  book_victory_month_prayer: { plan_id:'book_victory_month_prayer', price_kobo: 50000, days: 365 },
  book_teacher_manual:       { plan_id:'book_teacher_manual',       price_kobo: 50000, days: 365 },
};

// Marker stored once per email after we've asked the server to start that
// user's free trial. Prevents re-POSTing start-trial on every launch — the
// server is idempotent regardless, but this avoids a needless network call.
const TRIAL_REQUESTED_PREFIX = 'gofamint_trial_requested_';

const SubscriptionContext = createContext({
  isSubscribed:        false,
  // True while the active subscription is the promotional free month (vs a
  // paid plan). Drives the Library countdown banner copy.
  isTrial:             false,
  // True only when the user holds a real Sunday-School plan ('single' or
  // 'all') — used by SubscriptionGuard so a Victory-Month-only buyer can't
  // walk into the SS flow.
  hasSundaySchool:     false,
  sundaySchoolPaywall: false,
  isLoading:           true,
  hasChecked:          false,
  serverError:         false,
  expiryDate:          null,
  daysRemaining:       null,
  subscribedCategory:  null,
  planType:            'single',
  email:               null,
  plans:               DEFAULT_PLANS,
  subscribedBooks:     [],
  bookExpiries:        {},
  refreshPlans:        () => {},
  canAccessCategory:   () => false,
  ssCategories:        [],
  ssExpiry:            {},
  canAccessBook:       () => false,
  verifyPayment:       async () => ({ success: false }),
  recheck:             () => {},
});

// A Sunday-School plan is the only kind of subscription that grants access
// to category-gated screens. Book SKUs (plan_type starting with 'book_') do
// not. We bucket null/undefined/legacy values defensively.
const isSundaySchoolPlan = (planType) =>
  planType === 'single' || planType === 'all';

// Server's Sunday School picture (GET /api/subscription/status → sunday_school,
// backend services/sundaySchool.js): Sunday School is sold one age group at a
// time, and only accounts created after the admin switched it on have to pay.
//   { paywall, categories: ['adult', …], expiry: { adult: ISO, … } }
// null = server didn't send it (older backend) → legacy rules apply.
const SS_CACHE_KEY = 'sub_ss';
const normalizeSs = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const list = Array.isArray(raw.categories) ? raw.categories : [];
  const expiry = {};
  for (const c of list) if (c?.category) expiry[c.category] = c.expiry_date || null;
  return { paywall: raw.paywall === true, categories: Object.keys(expiry), expiry };
};

export const useSubscription = () => useContext(SubscriptionContext);

export const SubscriptionProvider = ({ children }) => {
  const [isSubscribed,        setIsSubscribed]        = useState(false);
  const [isTrial,             setIsTrial]             = useState(false);
  const [daysRemaining,       setDaysRemaining]       = useState(null);
  const [isLoading,           setIsLoading]           = useState(true);
  const [hasChecked,          setHasChecked]          = useState(false);
  const [serverError,         setServerError]         = useState(false);
  const [expiryDate,          setExpiryDate]          = useState(null);
  const [email,               setEmail]               = useState(null);
  const [subscribedCategory,  setSubscribedCategory]  = useState(null);
  const [planType,            setPlanType]            = useState('single');
  const [plans,               setPlans]               = useState(DEFAULT_PLANS);
  // Per-book SKUs (e.g. 'victory_month_prayer'). Coexists with subscribedCategory:
  // category gates Sunday-School age groups, books gates whole library entries.
  const [subscribedBooks,     setSubscribedBooks]     = useState([]);
  const [bookExpiries,        setBookExpiries]        = useState({});   // { bookId: expiry } for books bought one by one
  const [ssInfo,              setSsInfo]              = useState(null);
  const lastCheckedEmail = useRef(null);

  const saveSs = useCallback(async (em, info) => {
    setSsInfo(info);
    try {
      if (info && em) await AsyncStorage.setItem(SS_CACHE_KEY, JSON.stringify({ email: em, ...info }));
      else await AsyncStorage.removeItem(SS_CACHE_KEY);
    } catch {}
  }, []);
  const loadCachedSs = useCallback(async (em) => {
    try {
      const c = JSON.parse((await AsyncStorage.getItem(SS_CACHE_KEY)) || 'null');
      if (c && c.email === em) {
        const { email: _e, ...info } = c;
        setSsInfo(info);
      }
    } catch {}
  }, []);

  // ── Backend switch: Sunday School as a Premium book ───────────────────────
  // GET /api/app-config → { sunday_school_premium }. Admins flip it from the
  // dashboard; the last value is cached so it holds offline. Re-read whenever
  // the app comes back to the foreground.
  const [ssPremiumSwitch, setSsPremiumSwitch] = useState(false);
  useEffect(() => {
    let alive = true;
    const apply = (cfg) => { if (alive && cfg) setSsPremiumSwitch(cfg.sunday_school_premium === true); };
    getCachedAppConfig().then(apply).finally(() => fetchAppConfig().then(apply));
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') fetchAppConfig().then(apply);
    });
    return () => { alive = false; sub?.remove?.(); };
  }, []);
  // Sunday School is paywalled when the legacy build flag is on, or when the
  // backend switch makes it Premium.
  // Per user: the server says whether THIS account has to pay (accounts made
  // before the switch was turned on keep Sunday School free).
  const sundaySchoolPaywall = SUBSCRIPTIONS_ENABLED
    || (PREMIUM_ENABLED && ssPremiumSwitch && (ssInfo ? ssInfo.paywall : true));

  // ── Fetch admin-configured plan pricing ────────────────────────────────────
  const refreshPlans = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/subscription/plans`);
      if (!res.ok) return;
      const rows = await res.json();
      const map  = { ...DEFAULT_PLANS };
      for (const p of rows || []) {
        if (p?.plan_id) map[p.plan_id] = p;
      }
      setPlans(map);
      await AsyncStorage.setItem('sub_plans_cache', JSON.stringify(map));
    } catch { /* keep current/default plans on failure */ }
  }, []);

  // Load cached plans synchronously then refresh from server
  useEffect(() => {
    AsyncStorage.getItem('sub_plans_cache')
      .then(s => { if (s) { try { setPlans(JSON.parse(s)); } catch {} } })
      .finally(refreshPlans);
  }, [refreshPlans]);

  const calculateDaysRemaining = (expiry) => {
    if (!expiry) return null;
    const today = new Date();
    const exp   = new Date(expiry);
    const diffTime = exp - today;
    const diffDays  = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    return diffDays > 0 ? diffDays : 0;
  };

  // ── One-time free-trial activation ─────────────────────────────────────────
  // Asks the server to grant this email its 30-day all-access trial. The server
  // is the gate (idempotent, abuse-resistant); we only POST once per email per
  // device to avoid redundant calls. Safe to call before every status check —
  // it no-ops server-side for anyone who already used a trial or is paid.
  const maybeStartTrial = useCallback(async (em) => {
    if (!em) return;
    // Subscriptions are switched off: don't burn the user's one-time trial
    // while nothing is gated — it starts when the paywall is re-enabled.
    if (!SUBSCRIPTIONS_ENABLED) return;
    const flagKey = `${TRIAL_REQUESTED_PREFIX}${em.toLowerCase()}`;
    try {
      if (await AsyncStorage.getItem(flagKey)) return;
      const res = await fetch(`${API_BASE_URL}/api/subscription/start-trial`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ email: em }),
      });
      // Mark requested regardless of granted/already-used so we don't retry
      // forever; a real failure (network) leaves the flag unset to retry later.
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        await AsyncStorage.setItem(flagKey, '1');
        console.log('[Trial] start-trial →', data.reason || 'ok', '| granted:', data.granted);
      }
    } catch (e) {
      console.warn('[Trial] start-trial failed (will retry next launch):', e.message);
    }
  }, []);

  const checkSubscription = useCallback(async () => {
    setIsLoading(true);
    setServerError(false);

    try {
      // Clean up legacy stale keys
      for (const key of STALE_KEYS) {
        try { await AsyncStorage.removeItem(key); } catch {}
      }

      const em = await AsyncStorage.getItem('userEmail');
      setEmail(em);

      // Email changed since last check — mark as unchecked so Guard shows spinner
      if (em !== lastCheckedEmail.current) {
        setHasChecked(false);
        setIsSubscribed(false);
        setIsTrial(false);
        setExpiryDate(null);
        setDaysRemaining(null);
        setSubscribedCategory(null);
        setPlanType('single');
        setSubscribedBooks([]);
        setBookExpiries({});
        setSsInfo(null);
        await loadCachedSs(em);
      }

      if (!em) {
        setIsSubscribed(false);
        setIsTrial(false);
        setExpiryDate(null);
        setDaysRemaining(null);
        setHasChecked(true);
        setIsLoading(false);
        lastCheckedEmail.current = null;
        return;
      }

      // Ensure this user has been offered their free trial before we read
      // status, so a first-ever launch immediately reflects trial access.
      await maybeStartTrial(em);

      // ── Query the server (the DB is the ONLY gate) ─────────────────────────
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);

        const res = await fetch(
          `${API_BASE_URL}/api/subscription/status/${encodeURIComponent(em)}`,
          { signal: controller.signal }
        );
        clearTimeout(timer);

        if (res.ok) {
          const data   = await res.json();
          const active = data.active === true;
          const expiry = data.expiry_date || null;
          // Server returns a parsed array; defensive .filter handles legacy
          // shapes that might still send the raw comma-separated string.
          const books  = Array.isArray(data.subscribed_books)
            ? data.subscribed_books.filter(Boolean)
            : String(data.subscribed_books || '').split(',').map(s => s.trim()).filter(Boolean);

          console.log('[Sub] DB check → email:', em, '| active:', active, '| expiry:', expiry, '| books:', books);

          setIsSubscribed(active);
          setIsTrial(active && data.is_trial === true);
          setExpiryDate(active ? expiry : null);
          setDaysRemaining(active ? calculateDaysRemaining(expiry) : null);
          setSubscribedCategory(active ? (data.subscribed_category || 'adult') : null);
          setPlanType(active ? (data.plan_type || 'single') : 'single');
          // Per-book ownership survives even on category expiry — a user who
          // bought VMP once should keep access even if Sunday School expires.
          // (Same expiry_date today, but the design supports per-book TTLs later.)
          // Books are owned independently of Premium: the server returns every
          // book this account can open (bought one by one, or still covered by an
          // older all-access Premium), whether or not Premium is active.
          const expiries = data.book_expiries && typeof data.book_expiries === 'object' ? data.book_expiries : {};
          setSubscribedBooks(books);
          setBookExpiries(expiries);
          AsyncStorage.setItem(BOOKS_CACHE_KEY, JSON.stringify({ email: em, books, expiries })).catch(() => {});
          await saveSs(em, normalizeSs(data.sunday_school));

          // Cache for offline category-lock display (never grants server-side access)
          if (active) {
            await AsyncStorage.setItem('sub_category',  data.subscribed_category || 'all');
            await AsyncStorage.setItem('sub_plan_type', data.plan_type            || 'single');
            await AsyncStorage.setItem('sub_books',     JSON.stringify(books));
          } else {
            await AsyncStorage.multiRemove(['sub_category', 'sub_plan_type', 'sub_books']);
          }
          lastCheckedEmail.current = em;

          if (active && expiry) {
            await AsyncStorage.setItem(CACHE_EXPIRY_KEY, expiry);
            await AsyncStorage.setItem(CACHE_ACTIVE_KEY, '1');
            await AsyncStorage.setItem(CACHE_EMAIL_KEY, em);
          } else {
            await AsyncStorage.removeItem(CACHE_EXPIRY_KEY);
            await AsyncStorage.removeItem(CACHE_ACTIVE_KEY);
            await AsyncStorage.removeItem(CACHE_EMAIL_KEY);
          }
        } else {
          console.warn('[Sub] Server returned status', res.status);
          setIsSubscribed(false);
          setDaysRemaining(null);
          lastCheckedEmail.current = em;
        }
      } catch (netErr) {
        console.warn('[Sub] Network error:', netErr.message);
        setServerError(true);
        // Server unreachable (offline, slow network, cold start). Fall back to
        // the last SERVER-CONFIRMED active status for this same email, bounded
        // by its own expiry — otherwise a paying user on a bad connection is
        // bounced to the Victory paywall and shown ads. The cache is written
        // only after a successful status check or payment verify.
        try {
          const kv = Object.fromEntries(await AsyncStorage.multiGet([
            CACHE_EMAIL_KEY, CACHE_ACTIVE_KEY, CACHE_EXPIRY_KEY,
            'sub_plan_type', 'sub_category', 'sub_books',
          ]));
          const exp = kv[CACHE_EXPIRY_KEY];
          if (kv[CACHE_EMAIL_KEY] === em && kv[CACHE_ACTIVE_KEY] === '1' && exp && new Date(exp) > new Date()) {
            let books = [];
            try { books = JSON.parse(kv.sub_books || '[]'); } catch {}
            setIsSubscribed(true);
            setExpiryDate(exp);
            setDaysRemaining(calculateDaysRemaining(exp));
            setPlanType(kv.sub_plan_type || 'single');
            setSubscribedCategory(kv.sub_category || null);
            setSubscribedBooks(Array.isArray(books) ? books : []);
          }
        } catch { /* no usable cache — stay as-is */ }
        // Books bought one by one still open offline until their own expiry.
        try {
          const cached = JSON.parse((await AsyncStorage.getItem(BOOKS_CACHE_KEY)) || 'null');
          if (cached && cached.email === em && Array.isArray(cached.books)) {
            const live = cached.books.filter((b) => cached.expiries?.[b] && new Date(cached.expiries[b]) > new Date());
            if (live.length) {
              setSubscribedBooks((cur) => Array.from(new Set([...cur, ...live])));
              setBookExpiries(cached.expiries || {});
            }
          }
        } catch { /* ignore a corrupt cache */ }
        await loadCachedSs(em);
        lastCheckedEmail.current = em;
      }

    } catch (e) {
      console.error('[Sub] Unexpected error:', e.message);
      setIsSubscribed(false);
      setDaysRemaining(null);
    } finally {
      setHasChecked(true);
      setIsLoading(false);
    }
  }, [saveSs, loadCachedSs]);

  // Load cached sub data on mount so lock UI shows instantly (before server responds)
  useEffect(() => {
    const loadCache = async () => {
      try {
        const [cat, pt, booksRaw] = await Promise.all([
          AsyncStorage.getItem('sub_category'),
          AsyncStorage.getItem('sub_plan_type'),
          AsyncStorage.getItem('sub_books'),
        ]);
        if (cat) setSubscribedCategory(cat);
        if (pt)  setPlanType(pt);
        if (booksRaw) {
          try {
            const arr = JSON.parse(booksRaw);
            if (Array.isArray(arr)) setSubscribedBooks(arr);
          } catch {}
        }
      } catch {}
    };
    loadCache();
    AsyncStorage.getItem('userEmail').then((em) => { if (em) loadCachedSs(em); }).catch(() => {});
    checkSubscription();
  }, [checkSubscription, loadCachedSs]);

  // ── Session enforcement ────────────────────────────────────────────────────
  // Runs: (a) immediately on mount
  //       (b) every 5 s while the app is open
  //       (c) whenever the app returns to the foreground
  //
  // If the DB token no longer matches (another device logged in with force=true),
  // we clear storage, reset all subscription state, and trigger the global
  // force-logout which resets navigation to the Login screen.
  useEffect(() => {
    let pollingInterval = null;
    let isRunning       = false;

    const validateSession = async () => {
      if (isRunning) return;
      isRunning = true;

      try {
        const token = await AsyncStorage.getItem('userToken');
        const em    = await AsyncStorage.getItem('userEmail');

        if (!token || !em) return;

        const response = await fetch(`${API_BASE_URL}/api/auth/validate-session`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ email: em, token }),
        });

        const data = await response.json();

        if (data.valid === false) {
          console.log('[Session] Token invalidated for', em, '— reason:', data.reason);

          if (pollingInterval) { clearInterval(pollingInterval); pollingInterval = null; }

          await AsyncStorage.multiRemove([
            'userToken', 'userEmail', 'userName', 'userRole',
            'gofamint_sub_expiry', 'gofamint_sub_active', 'isSubscribed',
            'sub_books', SS_CACHE_KEY,
          ]);
          setSsInfo(null);

          setIsSubscribed(false);
          setIsTrial(false);
          setHasChecked(false);
          setExpiryDate(null);
          setDaysRemaining(null);
          setSubscribedCategory(null);
          setPlanType('single');
          setSubscribedBooks([]);
        setBookExpiries({});
          setEmail(null);
          lastCheckedEmail.current = null;

          if (global.__gofamintForceLogout) {
            global.__gofamintForceLogout();
          }
        }
      } catch (err) {
        console.warn('[Session] Validation network error:', err.message);
      } finally {
        isRunning = false;
      }
    };

    validateSession();
    pollingInterval = setInterval(validateSession, 5_000);

    const appStateSub = AppState.addEventListener('change', state => {
      if (state === 'active') validateSession();
    });

    return () => {
      clearInterval(pollingInterval);
      appStateSub.remove();
    };
  }, []);

  // ── Payment verification ───────────────────────────────────────────────────
  // Accepts either a category SKU (Sunday School single/all plans) OR a book
  // SKU (Victory Month Prayer etc.). When `bookId` is provided, the server
  // appends to subscribed_books instead of overwriting subscribed_category.
  const verifyPayment = useCallback(async (reference, userEmail, category = 'all', bookId = null) => {
    try {
      console.log('[Sub] Verifying:', reference, 'for', userEmail, '| category:', category, '| book:', bookId);

      const controller = new AbortController();
      const timer      = setTimeout(() => controller.abort(), PAYMENT_TIMEOUT_MS);

      const body = { reference, email: userEmail, category };
      if (bookId) body.book_id = bookId;

      const res = await fetch(`${API_BASE_URL}/api/verify-payment`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
        signal:  controller.signal,
      });
      clearTimeout(timer);

      const data   = await res.json();
      const ok     = data.success === true || data.status === 'success';
      const expiry = data.expiry_date || data.data?.expiry_date || null;

      // Bubble the structured error code/detail up to the caller so the
      // UI can show the actual reason ("Paystack rejected our credentials",
      // "Email mismatch", etc.) instead of a generic toast.
      if (!ok) {
        console.warn('[Sub] verify failed:', data.code, '|', data.message, '|', data.detail);
        return {
          success: false,
          code:    data.code || 'verify_failed',
          message: data.message || 'Payment could not be verified.',
          detail:  data.detail || null,
          // Provider-side status ('abandoned', 'ongoing', …) so the checkout
          // can tell an abandoned attempt from a bank transfer still in flight.
          txnStatus: data.txn_status || null,
        };
      }

      // One book bought on its own: only that book is added. It does not make
      // the user Premium (ads stay) and does not touch Sunday School.
      if (ok && data.kind === 'book') {
        const books = Array.isArray(data.subscribed_books)
          ? data.subscribed_books.filter(Boolean)
          : [...new Set([...subscribedBooks, data.book_id || bookId].filter(Boolean))];
        const expiries = data.book_expiries && typeof data.book_expiries === 'object' ? data.book_expiries : bookExpiries;
        setSubscribedBooks(books);
        setBookExpiries(expiries);
        setHasChecked(true);
        setServerError(false);
        await AsyncStorage.setItem(BOOKS_CACHE_KEY, JSON.stringify({ email: userEmail, books, expiries })).catch(() => {});
        console.log('[Sub] ✅ Book unlocked:', data.book_id, '| until:', data.expiry_date);
        return { success: true, kind: 'book', bookId: data.book_id || bookId, expiry: data.expiry_date };
      }

      // One Sunday School age group: only the age-group list changes — it is
      // not Premium (ads stay, Premium books stay locked).
      if (ok && data.kind === 'sunday_school') {
        await saveSs(userEmail, normalizeSs(data.sunday_school));
        setHasChecked(true);
        setServerError(false);
        console.log('[Sub] ✅ Sunday School age group unlocked:', data.ss_category, '| until:', data.ss_expiry);
        return { success: true, kind: 'sunday_school', category: data.ss_category, expiry: data.ss_expiry };
      }

      if (ok) {
        const newPlanType = data.plan_type            || (category === 'all' ? 'all' : 'single');
        const newCategory = data.subscribed_category  || category;
        const newBooks    = Array.isArray(data.subscribed_books)
          ? data.subscribed_books.filter(Boolean)
          : (bookId ? [...new Set([...subscribedBooks, bookId])] : subscribedBooks);

        setIsSubscribed(true);
        // A real payment is never a trial — clears the trial banner immediately.
        setIsTrial(false);
        setHasChecked(true);
        setExpiryDate(expiry);
        setDaysRemaining(calculateDaysRemaining(expiry));
        setSubscribedCategory(newCategory);
        setPlanType(newPlanType);
        setSubscribedBooks(newBooks);
        setEmail(userEmail);
        setServerError(false);
        lastCheckedEmail.current = userEmail;

        await AsyncStorage.setItem('sub_category',    newCategory);
        await AsyncStorage.setItem('sub_plan_type',   newPlanType);
        await AsyncStorage.setItem('sub_books',       JSON.stringify(newBooks));
        await AsyncStorage.setItem('userEmail',       userEmail);
        if (expiry) {
          await AsyncStorage.setItem(CACHE_EXPIRY_KEY, expiry);
          await AsyncStorage.setItem(CACHE_ACTIVE_KEY, '1');
          await AsyncStorage.setItem(CACHE_EMAIL_KEY, userEmail);
        }
        console.log('[Sub] ✅ Activated | cat:', newCategory, '| plan:', newPlanType, '| books:', newBooks, '| until:', expiry);
        return { success: true };
      }
      // Unreachable — the !ok early-return above handles the failure path.
      return { success: false, message: 'Payment could not be verified.' };

    } catch (e) {
      console.error('[Sub] verifyPayment error:', e.name, e.message);
      if (e.name === 'AbortError')
        return { success: false, message: 'Connection timed out. Please try again.' };
      return { success: false, message: `Network error: ${e.message}` };
    }
  }, [subscribedBooks, bookExpiries, saveSs]);

  // ── Synchronous category access check (uses in-memory state) ──────────────
  // For a server-authoritative check use /api/subscription/can-access/:email/:catId.
  // Importantly: a per-book purchase (plan_type='book_*') must NOT grant
  // Sunday-School category access — historically a brand-new book-only buyer
  // ended up with subscribed_category='adult' because of a DB column default,
  // so we double-gate on plan_type here.
  const canAccessCategory = (categoryId) => {
    if (!sundaySchoolPaywall) return true;
    // Each age group is bought on its own; Premium doesn't include them.
    if (ssInfo) return ssInfo.categories.includes(categoryId);
    if (!isSubscribed) return false;
    if (!isSundaySchoolPlan(planType)) return false;
    if (planType === 'all' || subscribedCategory === 'all') return true;
    return subscribedCategory === categoryId;
  };

  // Derived: true iff the user holds a Sunday-School plan that's currently
  // active. SubscriptionGuard reads this to decide whether to let the user
  // into HomeScreen / Lessons / Devotional, etc.
  const hasSundaySchool = !sundaySchoolPaywall
    || (ssInfo ? ssInfo.categories.length > 0 : (isSubscribed && isSundaySchoolPlan(planType)));

  // ── Synchronous per-book access check ─────────────────────────────────────
  // Empty/undefined bookId → true (caller didn't specify a book; nothing to gate).
  // Server-authoritative variant: GET /api/subscription/can-access-book/:email/:bookId
  const canAccessBook = (bookId) => {
    if (!bookId) return true;
    // Paid books are bought one at a time (independent of Premium and of the
    // legacy Sunday-School paywall, which stays off).
    if (!PREMIUM_ENABLED) return true;
    // 'all' wildcard (free trial / older all-access Premium) unlocks every book.
    if (subscribedBooks.includes('all')) return true;
    return subscribedBooks.includes(String(bookId).toLowerCase());
  };

  // ── Premium (freemium model) ─────────────────────────────────────────────
  // Any active paid plan makes the user Premium → no ads. Premium does NOT
  // unlock books any more — each book is bought on its own (canAccessBook).
  const isPremium = PREMIUM_ENABLED && isSubscribed;

  // Tell the ad service once the server has answered. A network error keeps
  // the last known value (cached inside the ad service) instead of flipping a
  // paying user back to ads.
  useEffect(() => {
    if (!hasChecked || serverError) return;
    setAdFree(isPremium);
  }, [hasChecked, serverError, isPremium]);

  return (
    <SubscriptionContext.Provider value={{
      subscriptionsEnabled: SUBSCRIPTIONS_ENABLED,
      // True while Sunday School needs a plan (legacy flag or backend switch).
      sundaySchoolPaywall,
      premiumEnabled:       PREMIUM_ENABLED,
      isPremium,
      isSubscribed,
      isTrial: SUBSCRIPTIONS_ENABLED && isTrial,
      hasSundaySchool,
      isLoading,
      hasChecked,
      serverError,
      expiryDate,
      daysRemaining,
      subscribedCategory,
      planType,
      email,
      plans,
      subscribedBooks,
      bookExpiries,
      refreshPlans,
      canAccessCategory,
      ssCategories: ssInfo?.categories || [],
      ssExpiry:     ssInfo?.expiry || {},
      canAccessBook,
      verifyPayment,
      recheck: checkSubscription,
    }}>
      {children}
    </SubscriptionContext.Provider>
  );
};