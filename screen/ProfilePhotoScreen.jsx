// screen/ProfilePhotoScreen.jsx
// ─────────────────────────────────────────────────────────────────────────────
// Required step after sign-up: the user adds a profile photo (camera or
// gallery, square crop) before using the app. The photo becomes their
// profile picture (Profile, Settings). No skip and no back — the only ways
// out are uploading a photo or signing out. SplashScreen sends the user back
// here until an upload succeeds (services/profilePhoto.js → NEEDS_PHOTO_KEY).
// ─────────────────────────────────────────────────────────────────────────────

import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, Image, TouchableOpacity, StyleSheet, StatusBar, ActivityIndicator,
  BackHandler, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../context/LanguageContext';
import { getTokens } from '../theme/tokens';
import { ICONS } from '../components/icons';
import { pickPhoto, uploadPhoto, NEEDS_PHOTO_KEY } from '../services/profilePhoto';

const BLUE = '#1A56DB';
const RED  = '#EF4444';

export default function ProfilePhotoScreen({ navigation }) {
  const { isDark } = useTheme();
  const { t }      = useLanguage();
  const tk         = useMemo(() => getTokens(isDark), [isDark]);

  const [name, setName]       = useState('');
  const [photo, setPhoto]     = useState(null);   // { uri, dataUrl }
  const [busy, setBusy]       = useState(false);
  const [error, setError]     = useState('');

  useEffect(() => {
    AsyncStorage.getItem('userName').then((n) => setName((n || '').split(' ')[0])).catch(() => {});
  }, []);

  // No hardware back: the photo is required.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  const choose = async (source) => {
    setError('');
    try {
      const r = await pickPhoto(source);
      if (r.canceled) return;
      if (r.error === 'permission') {
        setError(t('photo_camera_denied', 'Camera access was not allowed. Choose a photo from your gallery instead.'));
        return;
      }
      if (r.error) {
        setError(t('photo_read_failed', 'Could not read that photo. Please try another one.'));
        return;
      }
      setPhoto(r);
    } catch (e) {
      setError(t('photo_read_failed', 'Could not read that photo. Please try another one.'));
    }
  };

  const save = async () => {
    if (!photo || busy) return;
    setBusy(true);
    setError('');
    const r = await uploadPhoto(photo.dataUrl);
    setBusy(false);
    if (!r.ok) {
      setError(r.message || t('photo_upload_failed', 'Could not upload your photo. Please try again.'));
      return;
    }
    navigation.reset({ index: 0, routes: [{ name: 'Library' }] });
  };

  const signOut = () => {
    Alert.alert(
      t('sign_out', 'Sign Out'),
      t('photo_signout_msg', 'You can add your photo the next time you sign in.'),
      [
        { text: t('btn_cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('sign_out', 'Sign Out'), style: 'destructive',
          onPress: async () => {
            await AsyncStorage.multiRemove(['userEmail', 'userToken', NEEDS_PHOTO_KEY]).catch(() => {});
            navigation.reset({ index: 0, routes: [{ name: 'Login' }] });
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: tk.bg }]} edges={['top', 'bottom']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={tk.bg} />

      <View style={s.body}>
        <Text style={[s.step, { color: BLUE }]}>{t('photo_step', 'Last step')}</Text>
        <Text style={[s.title, { color: tk.textPrimary }]}>
          {name
            ? t('photo_title_named', 'Add your photo, {name}').replace('{name}', name)
            : t('photo_title', 'Add your profile photo')}
        </Text>
        <Text style={[s.sub, { color: tk.textSec }]}>
          {t('photo_sub', 'Your photo is your profile picture, so your teacher and class can recognise you. You need to add one to continue.')}
        </Text>

        <TouchableOpacity
          onPress={() => choose('library')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('photo_choose', 'Choose from gallery')}
          style={[s.circle, { borderColor: photo ? BLUE : tk.border, backgroundColor: tk.surface }]}
        >
          {photo
            ? <Image source={{ uri: photo.uri }} style={s.photo} />
            : <ICONS.User color={tk.textMuted} size={64} sw={1.5} />}
          <View style={[s.badge, { backgroundColor: BLUE, borderColor: tk.bg }]}>
            <ICONS.Camera color="#fff" size={16} sw={2.25} />
          </View>
        </TouchableOpacity>

        <View style={s.row}>
          <TouchableOpacity
            onPress={() => choose('camera')}
            activeOpacity={0.85}
            style={[s.secondary, { borderColor: tk.border, backgroundColor: tk.surface }]}
          >
            <ICONS.Camera color={BLUE} size={18} sw={2.25} />
            <Text style={[s.secondaryTxt, { color: tk.textPrimary }]}>{t('photo_take', 'Take a photo')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => choose('library')}
            activeOpacity={0.85}
            style={[s.secondary, { borderColor: tk.border, backgroundColor: tk.surface }]}
          >
            <ICONS.Image color={BLUE} size={18} sw={2.25} />
            <Text style={[s.secondaryTxt, { color: tk.textPrimary }]}>{t('photo_gallery', 'Gallery')}</Text>
          </TouchableOpacity>
        </View>

        {!!error && <Text style={[s.error, { color: RED }]}>{error}</Text>}
      </View>

      <View style={[s.footer, { borderTopColor: tk.border }]}>
        <TouchableOpacity
          onPress={save}
          disabled={!photo || busy}
          activeOpacity={0.9}
          accessibilityRole="button"
          accessibilityState={{ disabled: !photo || busy }}
          style={[s.primary, { backgroundColor: BLUE, opacity: !photo || busy ? 0.45 : 1 }]}
        >
          {busy
            ? <ActivityIndicator color="#fff" />
            : <Text style={s.primaryTxt}>{photo ? t('photo_continue', 'Use this photo') : t('photo_pick_first', 'Add a photo to continue')}</Text>}
        </TouchableOpacity>
        <TouchableOpacity onPress={signOut} hitSlop={10} style={{ alignSelf: 'center', marginTop: 14 }}>
          <Text style={[s.link, { color: tk.textMuted }]}>{t('sign_out', 'Sign Out')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const SIZE = 168;
const s = StyleSheet.create({
  safe:         { flex: 1 },
  body:         { flex: 1, paddingHorizontal: 24, paddingTop: 40, alignItems: 'center' },
  step:         { fontSize: 12, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title:        { fontSize: 24, fontWeight: '900', letterSpacing: -0.4, textAlign: 'center' },
  sub:          { fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 8, maxWidth: 330 },
  circle:       { width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 2, marginTop: 32,
                  alignItems: 'center', justifyContent: 'center' },
  photo:        { width: SIZE - 8, height: SIZE - 8, borderRadius: (SIZE - 8) / 2 },
  badge:        { position: 'absolute', right: 8, bottom: 8, width: 38, height: 38, borderRadius: 19,
                  borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  row:          { flexDirection: 'row', gap: 12, marginTop: 28 },
  secondary:    { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 14,
                  paddingHorizontal: 16, paddingVertical: 12 },
  secondaryTxt: { fontSize: 14, fontWeight: '700' },
  error:        { fontSize: 13, fontWeight: '600', textAlign: 'center', marginTop: 18, maxWidth: 320 },
  footer:       { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 12, borderTopWidth: 1 },
  primary:      { borderRadius: 16, paddingVertical: 16, alignItems: 'center', justifyContent: 'center' },
  primaryTxt:   { color: '#fff', fontSize: 16, fontWeight: '800' },
  link:         { fontSize: 13, fontWeight: '700' },
});
