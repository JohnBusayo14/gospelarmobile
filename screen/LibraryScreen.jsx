// screens/LibraryScreen.jsx
// ─────────────────────────────────────────────────────────────────────────────
// The post-auth launcher screen. Lists every book in the catalog as a featured
// hero card on top + a 2-column grid below. Tap behavior depends on state:
//
//   • subscribed (or book.requiresSubscription === false) → navigate to homepage
//   • locked, requiresSubscription                         → BookPaywallScreen
//   • available === false                                  → "Coming Soon" alert
//
// Featured book = first BOOK entry with available === true. Everything else
// falls into the grid below. This lets us promote Sunday School today and
// flip the order later (e.g. push Victory Month Prayer as the seasonal
// flagship) by reordering frontend/data/books.js — no screen code change.
// ─────────────────────────────────────────────────────────────────────────────

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  Dimensions, StatusBar, ImageBackground, Animated, Alert,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage      from '@react-native-async-storage/async-storage';
import { useTheme }      from '../context/ThemeContext';
import { useLanguage }   from '../context/LanguageContext';
import { useSubscription } from '../context/SubscriptionContext';
import { PREMIUM_ENABLED } from '../config/features';
import { getTokens, PALETTE } from '../theme/tokens';
import { useScreenEntry, useStaggerEntry } from '../hooks/useFluidAnim';
import { LinearGradient } from 'expo-linear-gradient';
import { BOOKS } from '../data/books';
import { fetchBooks } from '../services/api';
import { ICONS } from '../components/icons';
import AdSlot from '../components/ads/AdSlot';
import HouseAdCard from '../components/HouseAdCard';
import { useUnreadCount } from '../services/inbox';

// Normalize a row from /api/books into the shape the cards already render.
// Falls back to the matching local BOOKS entry for image assets (require())
// since the DB only stores absolute URLs and our placeholder books haven't
// shipped real CDN-hosted covers yet.
function normalizeBook(row) {
  // Case-insensitive slug match: the books table sometimes has a slug like
  // 'Victory_Month_Prayer' or hyphen-style 'victory-month-prayer' that
  // doesn't byte-match the lowercase local id. Without this the fallback
  // lookup misses, requiresSubscription defaults to false, and a paid book
  // (e.g. Victory Month Prayer) appears unlocked to Sunday-School-only
  // subscribers. The card shows "Available" and the tap leaks into the
  // gated screen before BookGuard catches it.
  const slug = String(row.slug || row.id || '').toLowerCase();
  const fallback = BOOKS.find((b) => String(b.id).toLowerCase() === slug) || {};
  // Fail-closed: if we can't find a local config for this row, assume the
  // book requires a subscription. Only an explicit `false` in local BOOKS
  // (e.g. the legacy Sunday-School entry) bypasses the gate.
  const requiresSubscription = typeof fallback.requiresSubscription === 'boolean'
    ? fallback.requiresSubscription
    : true;
  return {
    id:                  slug || fallback.id,
    title:               row.title || fallback.title,
    subtitle:            row.subtitle || fallback.subtitle,
    description:         row.description || fallback.description,
    cover:               fallback.cover,                       // local require() if we have one
    cover_image_url:     row.cover_image_url || null,          // remote URL if seeded
    cover_emoji:         row.cover_emoji || fallback.cover_emoji || '📖',
    accent:              row.accent_color || fallback.accent || PALETTE.blue,
    available:           row.available !== false,
    requiresSubscription,
    pricing:             fallback.pricing || null,
    route:               row.route_screen === 'BookReader' ? 'BookReader' : (row.route_screen || fallback.route || 'HomeScreen'),
    routeParams:         row.route_screen === 'BookReader'
                           ? { bookSlug: slug, bookTitle: row.title, accent: row.accent_color }
                           : (fallback.routeParams || undefined),
    entries_count:       parseInt(row.entries_count || 0, 10),
  };
}

const { width } = Dimensions.get('window');
const GUTTER      = 20;
const COL_GAP     = 14;
const CARD_WIDTH  = (width - GUTTER * 2 - COL_GAP) / 2;
const CARD_HEIGHT = CARD_WIDTH * 1.35;

const BLUE       = PALETTE.blue;
const BLUE_LIGHT = '#EFF6FF';


// Resolve the visual + tap state for a card. Pure function so it can be
// tested independently of the React tree if we ever want to.
//   returns { state: 'subscribed' | 'locked' | 'coming_soon' | 'open',
//             pillTxt, pillBg, pillFg, showLock }
function resolveCardState(book, canAccessBook, t, ss) {
  if (book.available === false) {
    return {
      state: 'coming_soon',
      pillTxt: t('lib_coming_soon', 'Coming Soon'),
      pillBg:  '#F59E0B',
      pillFg:  '#fff',
      showLock: false,
    };
  }
  // Sunday School made Premium from the backend (sunday_school_premium).
  if (book.route === 'HomeScreen' && ss?.paywall) {
    return ss.has
      ? { state: 'subscribed', pillTxt: t('lib_unlocked', 'Unlocked'), pillBg: '#10B981', pillFg: '#fff', showLock: false }
      : { state: 'locked', pillTxt: t('lib_premium', 'Premium'), pillBg: book.accent, pillFg: '#fff', showLock: true };
  }
  if (book.requiresSubscription && PREMIUM_ENABLED) {
    if (canAccessBook(book.id)) {
      return {
        state: 'subscribed',
        pillTxt: t('lib_unlocked', 'Unlocked'),
        pillBg:  '#10B981',
        pillFg:  '#fff',
        showLock: false,
      };
    }
    // Premium books are unlocked by the single Premium plan, not sold one by one.
    return {
      state: 'locked',
      pillTxt: t('lib_premium', 'Premium'),
      pillBg:  book.accent,
      pillFg:  '#fff',
      showLock: true,
    };
  }
  return {
    state: 'open',
    pillTxt: t('lib_available', 'Available'),
    pillBg:  '#10B981',
    pillFg:  '#fff',
    showLock: false,
  };
}

// ── Free-trial countdown banner ───────────────────────────────────────────────
// Shown only while the user's active subscription is the promotional free
// month. Counts down the days left and routes to the Subscribe screen so they
// can convert before access lapses. Colour escalates as the deadline nears.
const TrialCountdownBanner = ({ daysRemaining, onSubscribe, t }) => {
  const days = Math.max(0, Number(daysRemaining) || 0);
  // Urgency tiers: calm blue early, amber in the final week, red on the last
  // couple of days so the reminder gets visually louder as time runs out.
  const tier = days <= 2 ? 'urgent' : days <= 7 ? 'soon' : 'calm';
  const accent = tier === 'urgent' ? '#DC2626' : tier === 'soon' ? '#F59E0B' : BLUE;

  const headline = days === 0
    ? t('trial_last_day', 'Last day of your free month')
    : days === 1
      ? t('trial_one_day', '1 day left of your free month')
      : t('trial_days_left', '{{n}} days left of your free month').replace('{{n}}', String(days));

  return (
    <View style={{ paddingHorizontal: GUTTER, marginBottom: 16 }}>
      <View style={[s.trialBanner, { backgroundColor: accent + '14', borderColor: accent + '40' }]}>
        <View style={[s.trialIcon, { backgroundColor: accent }]}>
          <Text style={s.trialIconTxt}>{days}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.trialTitle, { color: accent }]} numberOfLines={1}>{headline}</Text>
          <Text style={[s.trialSub, { color: accent + 'CC' }]} numberOfLines={2}>
            {t('trial_sub', 'Enjoy full access to every book. Subscribe to keep it after your trial ends.')}
          </Text>
        </View>
        <TouchableOpacity
          onPress={onSubscribe}
          activeOpacity={0.85}
          style={[s.trialCta, { backgroundColor: accent }]}
          accessibilityRole="button"
          accessibilityLabel={t('trial_subscribe', 'Subscribe')}
        >
          <Text style={s.trialCtaTxt}>{t('trial_subscribe', 'Subscribe')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

// ── Featured hero card (full width, 2:1 ratio) ────────────────────────────────
const FeaturedCard = ({ book, onPress, t, locked }) => {
  const { fade, translateY } = useStaggerEntry(0);
  if (!book) return null;

  // Pick whichever cover source is available; fall back to the book's accent
  // colour so we never render a broken image area.
  const Inner = () => (
    <View style={s.featuredInner}>
      <View style={s.featuredBadge}>
        <Text style={s.featuredBadgeTxt}>
          {locked ? `🔒 ${String(t('lib_premium', 'Premium')).toUpperCase()}` : t('lib_featured', 'FEATURED')}
        </Text>
      </View>
      <View>
        <Text style={s.featuredTitle} numberOfLines={2}>{book.title}</Text>
        <Text style={s.featuredSubtitle} numberOfLines={1}>{book.subtitle}</Text>
        <View style={[s.featuredCta, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
          <Text style={s.featuredCtaTxt}>{t('lib_open_book', 'Open book')}</Text>
          <ICONS.ArrowRight color="#fff" size={14} sw={2.5} />
        </View>
      </View>
    </View>
  );
  const source = book.cover_image_url ? { uri: book.cover_image_url } : book.cover;

  return (
    <Animated.View style={{ opacity: fade, transform: [{ translateY }], paddingHorizontal: GUTTER, marginBottom: 18 }}>
      <TouchableOpacity onPress={() => onPress(book)} activeOpacity={0.88} style={s.featuredCard}>
        {source ? (
          <ImageBackground source={source} style={s.featuredImg} imageStyle={s.featuredImgRadius}>
            <View style={[s.featuredTint, { backgroundColor: book.accent + 'B0' }]} />
            <Inner />
          </ImageBackground>
        ) : (
          // No image at all — solid accent background with the book's emoji glyph.
          <View style={[s.featuredImg, s.featuredImgRadius, { backgroundColor: book.accent }]}>
            <Text style={s.featuredEmoji}>{book.cover_emoji || '📖'}</Text>
            <Inner />
          </View>
        )}
      </TouchableOpacity>
    </Animated.View>
  );
};

// ── Grid card ─────────────────────────────────────────────────────────────────
const BookCard = ({ book, index, onPress, tk, isDark, t, canAccessBook, ss }) => {
  const { fade, translateY } = useStaggerEntry(index + 1);
  const cardState = resolveCardState(book, canAccessBook, t, ss);
  const dim       = cardState.state === 'coming_soon';

  return (
    <Animated.View style={{ opacity: fade, transform: [{ translateY }], width: CARD_WIDTH }}>
      <TouchableOpacity
        onPress={() => onPress(book)}
        activeOpacity={0.85}
        style={[
          s.card,
          { backgroundColor: tk.surface, borderColor: tk.border, opacity: dim ? 0.78 : 1 },
        ]}
      >
        {/* Cover image with accent gradient overlay */}
        <View style={[s.cover, { backgroundColor: book.accent + '22' }]}>
          {book.cover_image_url ? (
            // Remote URL from /api/books — admin-uploaded cover.
            <ImageBackground source={{ uri: book.cover_image_url }} style={s.coverImg} imageStyle={s.coverImgRadius}>
              <View style={[s.coverTint, { backgroundColor: book.accent + (dim ? 'AA' : '55') }]} />
              {cardState.showLock && (
                <View style={s.lockChip}><ICONS.Lock color="#fff" size={14} sw={2.4} /></View>
              )}
            </ImageBackground>
          ) : book.cover ? (
            // Bundled require()'d image (used for the legacy local entries).
            <ImageBackground source={book.cover} style={s.coverImg} imageStyle={s.coverImgRadius}>
              <View style={[s.coverTint, { backgroundColor: book.accent + (dim ? 'AA' : '55') }]} />
              {cardState.showLock && (
                <View style={s.lockChip}><ICONS.Lock color="#fff" size={14} sw={2.4} /></View>
              )}
            </ImageBackground>
          ) : (
            // No cover at all — render the book's emoji glyph on its accent tint.
            <View style={[s.coverImg, s.coverImgRadius, { backgroundColor: book.accent, justifyContent: 'center', alignItems: 'center' }]}>
              <Text style={s.coverEmoji}>{book.cover_emoji || '📖'}</Text>
              {cardState.showLock && (
                <View style={s.lockChip}><ICONS.Lock color="#fff" size={14} sw={2.4} /></View>
              )}
            </View>
          )}

          {/* Status pill — top-right corner */}
          <View style={[s.pill, { backgroundColor: cardState.pillBg }]}>
            <Text style={[s.pillTxt, { color: cardState.pillFg }]}>{cardState.pillTxt}</Text>
          </View>
        </View>

        {/* Title + subtitle */}
        <View style={s.cardBody}>
          <Text style={[s.title, { color: tk.textPrimary }]} numberOfLines={2}>
            {book.title}
          </Text>
          <Text style={[s.subtitle, { color: tk.textMuted }]} numberOfLines={1}>
            {book.subtitle}
          </Text>
        </View>
      </TouchableOpacity>
    </Animated.View>
  );
};

// ── Main screen ───────────────────────────────────────────────────────────────
export default function LibraryScreen({ navigation, route }) {
  const { isDark } = useTheme();
  const { t }      = useLanguage();
  const { canAccessBook, isSubscribed, isTrial, daysRemaining, sundaySchoolPaywall, hasSundaySchool } = useSubscription();
  const ss = { paywall: !!sundaySchoolPaywall, has: !!hasSundaySchool };
  const unreadCount = useUnreadCount();
  const tk = useMemo(() => getTokens(isDark), [isDark]);
  const { fade, translateY } = useScreenEntry();

  // Ref so the brand-mark tap can scroll the page back to the top. Avoids any
  // navigation-side-effect on tap, which was the crash vector reported as
  // "[stopTracking of undefined]" when the logo was wired to navigate or reset.
  const scrollRef = useRef(null);
  const scrollToTop = () => {
    scrollRef.current?.scrollTo?.({ y: 0, animated: true });
  };

  // Catalog comes from the server. cacheFirst means we render the cached list
  // instantly offline; if there's no cache (first launch, no network) we
  // still fall back to the bundled BOOKS array so the user sees something.
  const [catalog, setCatalog] = useState(BOOKS);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    fetchBooks()
      .then((rows) => {
        if (cancelled) return;
        // The bundled BOOKS stay the catalogue (they carry the pricing and
        // gating rules). The server only adds day-by-day BookReader books
        // we don't already ship — its other rows are stale duplicates
        // ('sunday-school', 'victory-month-2026', …) that would otherwise
        // replace the right cards.
        const norm = (v) => String(v || '').toLowerCase().replace(/-/g, '_');
        const known = new Set(BOOKS.map((b) => norm(b.id)));
        const extra = (Array.isArray(rows) ? rows : [])
          .filter((r) => r.route_screen === 'BookReader' && !known.has(norm(r.slug)))
          .map(normalizeBook);
        setCatalog(extra.length ? [...BOOKS, ...extra] : BOOKS);
      })
      .catch(() => { /* keep BOOKS fallback */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // Featured book = first AVAILABLE book in the catalog. Everything else
  // (including coming-soon entries) goes in the grid.
  const featured = useMemo(() => catalog.find((b) => b.available !== false), [catalog]);
  const others   = useMemo(() => catalog.filter((b) => b !== featured), [catalog, featured]);

  const handleOpen = async (book) => {
    // Coming-soon — same legacy behavior
    if (book.available === false) {
      Alert.alert(
        book.title,
        book.description,
        [
          {
            text: t('lib_notify_me', 'Notify me'),
            onPress: async () => {
              try { await AsyncStorage.setItem(`book_interest_${book.id}`, '1'); } catch {}
            },
          },
          { text: t('btn_ok', 'OK'), style: 'cancel' },
        ],
      );
      return;
    }
    // Per-book paywall (Victory Month etc.) — preview + Subscribe
    if (book.requiresSubscription && !canAccessBook(book.id)) {
      navigation.navigate('BookPaywall', { bookId: book.id });
      return;
    }
    // Sunday School path: gated by canAccessCategory under the hood. If the
    // user has no general subscription yet, route them straight to the
    // Subscribe page (with a back arrow) instead of bouncing through the
    // HomeScreen + SubscriptionGuard ping-pong.
    if (sundaySchoolPaywall && book.route === 'HomeScreen' && !hasSundaySchool) {
      navigation.navigate('PaymentScreen', { fromLibrary: true });
      return;
    }
    // Open — either no subscription required, or the user already owns it.
    navigation.navigate(book.route, book.routeParams);
  };

  // A tapped push notification (new / updated book) lands here with
  // { openBook: slug }: open that book once the catalogue has loaded, through
  // handleOpen so paywalls and per-book routing still apply.
  const openBookSlug = route?.params?.openBook;
  useEffect(() => {
    if (!openBookSlug || loading) return;
    navigation.setParams({ openBook: undefined });
    const norm = (v) => String(v || '').toLowerCase().replace(/-/g, '_');
    const book = catalog.find((b) => norm(b.id) === norm(openBookSlug) || norm(b.slug) === norm(openBookSlug));
    if (book && book.available !== false) handleOpen(book);
  }, [openBookSlug, loading, catalog]);

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: tk.bg }]} edges={['top']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={tk.bg} />

      <Animated.ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
        style={{ opacity: fade, transform: [{ translateY }] }}
      >
        {/* TOP BAR — brand on the left taps to scroll back to top (safe,
            in-screen action that has no navigation side-effects). */}
        <View style={[s.topbar, { backgroundColor: tk.bg }]}>
          <TouchableOpacity
            onPress={scrollToTop}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Scroll to top"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <View style={[s.brandMark, { backgroundColor: BLUE }]}>
              <Text style={s.brandMarkTxt}>G</Text>
            </View>
            <View>
              <Text style={[s.brand,    { color: tk.textPrimary }]}>Gospelar</Text>
              <Text style={[s.brandSub, { color: tk.textMuted   }]}>
                {t('lib_library_caps', 'LIBRARY')}
              </Text>
            </View>
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              onPress={() => navigation.navigate('Notifications')}
              activeOpacity={0.75}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={unreadCount
                ? t('notif_unread_a11y', 'Notifications, {n} unread').replace('{n}', String(unreadCount))
                : t('notifications', 'Notifications')}
              style={[s.iconBtn, { backgroundColor: tk.surfaceEl }]}
            >
              <ICONS.Bell color={tk.textPrimary} size={18} sw={2.25} />
              {unreadCount > 0 && (
                <View style={[s.bellBadge, { borderColor: tk.bg }]}>
                  <Text style={s.bellBadgeTxt}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => navigation.navigate('Settings')}
              activeOpacity={0.75}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={t('settings', 'Settings')}
              style={[s.iconBtn, { backgroundColor: tk.surfaceEl }]}
            >
              <ICONS.Settings color={tk.textPrimary} size={18} sw={2.25} />
            </TouchableOpacity>
          </View>
        </View>

        {/* COMPACT HERO — just a welcome line; the screen leads with action,
            not a wall of copy. */}
        <View style={s.heroCompact}>
          <Text style={[s.heroLabel, { color: BLUE }]}>
            {t('lib_eyebrow', 'YOUR LIBRARY')}
          </Text>
          <Text style={[s.heroTitleCompact, { color: tk.textPrimary }]}>
            {t('lib_title_short', 'Welcome')}
          </Text>
        </View>

        {/* FIND A CHURCH — public directory with location filter + Google Maps */}
        <TouchableOpacity
          onPress={() => navigation.navigate('ChurchDirectory')}
          activeOpacity={0.85}
          accessibilityRole="button"
          style={{ flexDirection:'row', alignItems:'center', gap:12, marginHorizontal:20, marginBottom:14, padding:14, borderRadius:16, backgroundColor: tk.surfaceEl }}
        >
          <View style={{ width:40, height:40, borderRadius:12, backgroundColor: BLUE + '18', alignItems:'center', justifyContent:'center' }}>
            <ICONS.Landmark color={BLUE} size={20} sw={2} />
          </View>
          <View style={{ flex:1 }}>
            <Text style={{ fontSize:15, fontWeight:'800', color: tk.textPrimary }}>{t('dir_title', 'Find a Church')}</Text>
            <Text style={{ fontSize:12, color: tk.textMuted, marginTop:1 }}>{t('dir_entry_sub', 'Browse registered churches by location')}</Text>
          </View>
          <ICONS.ChevronRight color={tk.textMuted} size={18} sw={2.25} />
        </TouchableOpacity>

        {/* VIDEO LIBRARY — published Sunday School videos for every signed-in
            user; admins reach upload/manage from inside the library. */}
        <TouchableOpacity
          onPress={() => navigation.navigate('VideoLibrary')}
          activeOpacity={0.85}
          accessibilityRole="button"
          style={{ flexDirection:'row', alignItems:'center', gap:12, marginHorizontal:20, marginBottom:14, padding:14, borderRadius:16, backgroundColor: tk.surfaceEl }}
        >
          <View style={{ width:40, height:40, borderRadius:12, backgroundColor: BLUE + '18', alignItems:'center', justifyContent:'center' }}>
            <ICONS.Video color={BLUE} size={20} sw={2} />
          </View>
          <View style={{ flex:1 }}>
            <Text style={{ fontSize:15, fontWeight:'800', color: tk.textPrimary }}>{t('vid_library_title', 'Video Library')}</Text>
            <Text style={{ fontSize:12, color: tk.textMuted, marginTop:1 }}>{t('vid_entry_sub', 'Watch Bible stories, lessons and worship')}</Text>
          </View>
          <ICONS.ChevronRight color={tk.textMuted} size={18} sw={2.25} />
        </TouchableOpacity>

        {/* Gospelar's own announcement card (inline, dismissible — not a popup) */}
        <HouseAdCard tk={tk} />

        {/* FREE-TRIAL COUNTDOWN — only while on the promotional free month */}
        {isTrial && (
          <TrialCountdownBanner
            daysRemaining={daysRemaining}
            onSubscribe={() => navigation.navigate('PaymentScreen', { fromLibrary: true })}
            t={t}
          />
        )}

        {/* SECTION DIVIDER — Books section header */}
        <View style={s.sectionDivider}>
          <Text style={[s.sectionTitle, { color: tk.textPrimary }]}>
            {t('lib_books_section', 'Books')}
          </Text>
          <Text style={[s.sectionSub, { color: tk.textMuted }]}>
            {t('lib_sub', 'Tap any cover to open. New books arrive every quarter.')}
          </Text>
        </View>

        {/* FEATURED */}
        <FeaturedCard
          book={featured}
          onPress={handleOpen}
          t={t}
          locked={!!featured && resolveCardState(featured, canAccessBook, t, ss).state === 'locked'}
        />

        {/* AD — between the featured book and the grid */}
        <AdSlot dark={isDark} />

        {/* GRID HEADER */}
        {others.length > 0 && (
          <View style={s.gridHead}>
            <Text style={[s.gridHeadTitle, { color: tk.textPrimary }]}>
              {t('lib_more_books', 'More books')}
            </Text>
            <Text style={[s.gridHeadCount, { color: tk.textMuted }]}>
              {others.length} {others.length === 1 ? t('lib_book', 'book') : t('lib_books', 'books')}
            </Text>
          </View>
        )}

        {/* GRID */}
        <View style={s.grid}>
          {others.map((book, i) => (
            <BookCard
              key={book.id}
              book={book}
              index={i}
              onPress={handleOpen}
              tk={tk}
              isDark={isDark}
              t={t}
              canAccessBook={canAccessBook}
              ss={ss}
            />
          ))}
        </View>

        {/* AD — end of the shelf */}
        <AdSlot dark={isDark} />

        <View style={s.footer}>
          <Text style={[s.footerTxt, { color: tk.textMuted }]}>
            {t('lib_footer', '© Gospelar Sunday School Department')}
          </Text>
          <Text style={[s.footerLink, { color: BLUE }]}>www.gospelar.com</Text>
        </View>
      </Animated.ScrollView>
    </SafeAreaView>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  safe: { flex: 1 },

  // Topbar
  topbar: {
    flexDirection:    'row',
    alignItems:       'center',
    justifyContent:   'space-between',
    paddingHorizontal: GUTTER,
    paddingTop:        8,
    paddingBottom:     14,
  },
  brandMark: {
    width: 38, height: 38, borderRadius: 10,
    justifyContent: 'center', alignItems: 'center',
  },
  brandMarkTxt: { color:'#fff', fontWeight:'900', fontSize:18, letterSpacing:-0.4 },
  brand:        { fontSize:16, fontWeight:'900', letterSpacing:-0.3 },
  brandSub:     { fontSize:9.5, fontWeight:'800', letterSpacing:2, marginTop:2 },
  iconBtn:      { width:40, height:40, borderRadius:20, justifyContent:'center', alignItems:'center' },
  bellBadge:    { position:'absolute', top:-3, right:-3, minWidth:18, height:18, borderRadius:9, paddingHorizontal:4,
                  backgroundColor:'#EF4444', borderWidth:2, alignItems:'center', justifyContent:'center' },
  bellBadgeTxt: { color:'#fff', fontSize:9.5, fontWeight:'900' },

  // Hero
  hero:       { paddingHorizontal: GUTTER, paddingTop: 14, paddingBottom: 22 },
  heroLabel:  { fontSize:10.5, fontWeight:'900', letterSpacing:2, marginBottom:8 },
  heroTitle:  { fontSize:30, fontWeight:'900', letterSpacing:-1, lineHeight:36, marginBottom:8 },
  heroSub:    { fontSize:14, lineHeight:20, fontWeight:'500', maxWidth:300 },

  // Compact hero — used when audio rooms get top billing
  heroCompact:      { paddingHorizontal: GUTTER, paddingTop: 6, paddingBottom: 16 },
  heroTitleCompact: { fontSize: 24, fontWeight: '900', letterSpacing: -0.6, lineHeight: 28, marginTop: 4 },

  // Books section divider (between Audio Rooms and the featured book)
  sectionDivider: {
    paddingHorizontal: GUTTER,
    paddingTop: 6, paddingBottom: 14,
  },
  sectionTitle: { fontSize: 20, fontWeight: '900', letterSpacing: -0.5, marginBottom: 4 },
  sectionSub:   { fontSize: 13, fontWeight: '500', lineHeight: 18 },

  // Free-trial countdown banner
  trialBanner: {
    flexDirection: 'row', alignItems: 'center',
    borderRadius: 16, borderWidth: 1,
    paddingVertical: 12, paddingHorizontal: 14, gap: 12,
  },
  trialIcon: {
    width: 44, height: 44, borderRadius: 12,
    justifyContent: 'center', alignItems: 'center',
  },
  trialIconTxt: { color: '#fff', fontSize: 18, fontWeight: '900', letterSpacing: -0.5 },
  trialTitle:   { fontSize: 14, fontWeight: '900', letterSpacing: -0.2, marginBottom: 2 },
  trialSub:     { fontSize: 11.5, fontWeight: '600', lineHeight: 15 },
  trialCta: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10,
  },
  trialCtaTxt: { color: '#fff', fontSize: 12.5, fontWeight: '900', letterSpacing: 0.2 },

  // Featured card
  featuredCard: {
    borderRadius: 22, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.14, shadowRadius: 18, elevation: 6,
  },
  featuredImg: { aspectRatio: 16/9, justifyContent: 'flex-end' },
  featuredImgRadius: { borderRadius: 22 },
  featuredTint:{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  featuredInner: { padding: 22, justifyContent: 'space-between', flex: 1 },
  featuredBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.22)',
    paddingHorizontal: 10, paddingVertical: 5,
    borderRadius: 999,
  },
  featuredBadgeTxt: { color: '#fff', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  featuredTitle:    { color: '#fff', fontSize: 26, fontWeight: '900', letterSpacing: -0.6, lineHeight: 30, marginBottom: 4 },
  featuredSubtitle: { color: 'rgba(255,255,255,0.92)', fontSize: 13, fontWeight: '700', marginBottom: 14 },
  featuredCta: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.18)',
    paddingHorizontal: 14, paddingVertical: 9,
    borderRadius: 12,
  },
  featuredCtaTxt: { color: '#fff', fontSize: 13, fontWeight: '900', letterSpacing: 0.3 },

  // Grid header
  gridHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: GUTTER, marginBottom: 12, marginTop: 4,
  },
  gridHeadTitle: { fontSize: 16, fontWeight: '900', letterSpacing: -0.3 },
  gridHeadCount: { fontSize: 12, fontWeight: '700' },

  // Grid
  grid: {
    flexDirection: 'row',
    flexWrap:      'wrap',
    paddingHorizontal: GUTTER,
    gap:           COL_GAP,
  },

  // Card
  card: {
    borderRadius:  18,
    borderWidth:   1,
    overflow:      'hidden',
    marginBottom:  COL_GAP,
    shadowColor:   '#000',
    shadowOffset:  { width: 0, height: 3 },
    shadowOpacity: 0.07,
    shadowRadius:  12,
    elevation:     3,
  },
  cover: {
    width:  CARD_WIDTH,
    height: CARD_HEIGHT * 0.62,
    position: 'relative',
  },
  coverImg:       { flex: 1 },
  coverImgRadius: { borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  coverTint:      { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  coverGlyph:     { fontSize: 30, color: '#FFFFFFDD' },
  // Big emoji used when a book has no cover image (uses cover_emoji from API).
  coverEmoji:     { fontSize: 56, color: '#fff' },
  featuredEmoji:  { fontSize: 110, color: '#FFFFFF22', position: 'absolute', right: 18, top: 14 },

  // Lock chip overlay (top-left of locked card)
  lockChip: {
    position: 'absolute', top: 10, left: 10,
    width: 30, height: 30, borderRadius: 15,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center', alignItems: 'center',
  },
  lockChipTxt: { color: '#fff', fontSize: 14 },

  // Status pill (top-right of card)
  pill: {
    position: 'absolute', top: 10, right: 10,
    paddingHorizontal: 9, paddingVertical: 4,
    borderRadius: 999,
  },
  pillTxt: { fontWeight: '900', fontSize: 9.5, letterSpacing: 0.5 },

  cardBody: { padding: 14 },
  title:    { fontSize: 14, fontWeight: '800', letterSpacing: -0.2, lineHeight: 18, marginBottom: 4 },
  subtitle: { fontSize: 11.5, fontWeight: '600' },

  // Footer
  footer:    { alignItems:'center', marginTop: 18, paddingHorizontal: GUTTER, gap: 4 },
  footerTxt: { fontSize: 11, fontWeight: '500' },
  footerLink:{ fontSize: 12, fontWeight: '700' },
});
