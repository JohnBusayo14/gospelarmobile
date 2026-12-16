// screens/RegisterScreen.jsx
// ─────────────────────────────────────────────────────────────────────────────
// Register with full name, email, password, confirm password.
// On success → saves session → navigates to HomeScreen.
// ─────────────────────────────────────────────────────────────────────────────

import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  KeyboardAvoidingView, ScrollView, useWindowDimensions,
  Animated, StatusBar, ActivityIndicator, Platform, Pressable, Alert,
} from 'react-native';
import { SafeAreaView }   from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import AsyncStorage       from '@react-native-async-storage/async-storage';
import LottieView         from 'lottie-react-native';
import { API_BASE_URL }   from '../services/api';
import { rememberPhotoState } from '../services/profilePhoto';
import { useTheme }       from '../context/ThemeContext';
import { useLanguage }    from '../context/LanguageContext';
import { getTokens, type, space, heroSize } from '../theme/tokens';
import { usePressScale } from '../hooks/useFluidAnim';
import { ICONS }      from '../components/icons';

const API    = API_BASE_URL;
const ACCENT = '#2563EB';

// ── InputField ────────────────────────────────────────────────────────────────
const InputField = ({ Icon, icon, label, placeholder, value, onChangeText, secure,
  keyboardType, autoCapitalize, tk, error, rightElement }) => {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ marginBottom: 16 }}>
      {!!label && <Text style={[inf.label, { color: tk.textSec }]}>{label}</Text>}
      <View style={[
        inf.wrap,
        { backgroundColor: tk.surface, borderColor: error ? '#EF4444' : focused ? ACCENT : tk.border },
      ]}>
        {Icon
          ? <View style={inf.iconBox}><Icon color={tk.textMuted} size={18} sw={2.25} /></View>
          : <Text style={inf.icon}>{icon}</Text>}
        <TextInput
          style={[inf.input, { color: tk.textPrimary }]}
          placeholder={placeholder}
          placeholderTextColor={tk.textMuted}
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={!!secure}
          keyboardType={keyboardType || 'default'}
          autoCapitalize={autoCapitalize || 'none'}
          autoCorrect={false}
          onFocus={() => setFocused(true)}
          onBlur={()  => setFocused(false)}
        />
        {rightElement}
      </View>
      {!!error && <Text style={inf.error}>{error}</Text>}
    </View>
  );
};
const inf = StyleSheet.create({
  label: { fontSize:12, fontWeight:'700', letterSpacing:0.5, marginBottom:8 },
  wrap:  { flexDirection:'row', alignItems:'center', borderRadius:14, borderWidth:1.5, paddingHorizontal:14, paddingVertical:13 },
  icon:    { fontSize:17, marginRight:10 },
  iconBox: { marginRight:10, alignItems:'center', justifyContent:'center' },
  input:   { flex:1, fontSize:15, fontWeight:'500', padding:0 },
  error: { fontSize:12, color:'#EF4444', marginTop:5, marginLeft:4, fontWeight:'600' },
});

// ── Password strength bar ─────────────────────────────────────────────────────
const StrengthBar = ({ password, t }) => {
  const checks = [
    password.length >= 6,
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ];
  const strength = checks.filter(Boolean).length;
  const labels   = ['', t('register_pw_weak', 'Weak'), t('register_pw_fair', 'Fair'), t('register_pw_good', 'Good'), t('register_pw_strong', 'Strong')];
  const colors   = ['#E5E7EB', '#EF4444', '#F59E0B', '#10B981', '#2563EB'];
  if (!password) return null;
  return (
    <View style={{ marginTop:-8, marginBottom:12 }}>
      <View style={{ flexDirection:'row', marginBottom:4 }}>
        {[1,2,3,4].map(i => (
          <View key={i} style={[sb.seg, { backgroundColor: i <= strength ? colors[strength] : '#E5E7EB' }]} />
        ))}
      </View>
      <Text style={[sb.lbl, { color: colors[strength] }]}>{labels[strength]}</Text>
    </View>
  );
};
const sb = StyleSheet.create({
  seg: { flex:1, height:4, borderRadius:2, marginRight:4 },
  lbl: { fontSize:11, fontWeight:'700' },
});

// ─────────────────────────────────────────────────────────────────────────────
export default function RegisterScreen({ navigation }) {
  const { isDark } = useTheme();
  const { t }      = useLanguage();
  const tk = useMemo(() => getTokens(isDark), [isDark]);
  const regBtn = usePressScale();
  const { width, height } = useWindowDimensions();
  const hero = heroSize(width, height);

  const [role,       setRole]       = useState('student');  // 'student' | 'teacher'
  const [fullName,   setFullName]   = useState('');
  const [email,      setEmail]      = useState('');
  const [password,   setPassword]   = useState('');
  const [confirm,    setConfirm]    = useState('');
  const [showPass,   setShowPass]   = useState(false);
  const [showConf,   setShowConf]   = useState(false);
  const [loading,    setLoading]    = useState(false);
  const [errors,     setErrors]     = useState({});
  const [churchCode, setChurchCode] = useState('');     // teachers only
  const [churchName, setChurchName] = useState('');     // resolved from code lookup
  const [churchChecking, setChurchChecking] = useState(false);

  // Entrance animation
  // Hold the parallel handle so unmount can stop it — prevents the recurring
  // "Cannot read property 'stopTracking' of undefined" crash when the user
  // navigates away (or registration succeeds) inside the 600ms window.
  const fadeAnim  = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;
  useEffect(() => {
    const handle = Animated.parallel([
      Animated.timing(fadeAnim,  { toValue:1, duration:600, useNativeDriver:false }),
      Animated.timing(slideAnim, { toValue:0, duration:500, useNativeDriver:false }),
    ]);
    handle.start();
    return () => { try { handle.stop(); } catch { /* already done */ } };
  }, []);

  const validate = () => {
    const e = {};
    if (!fullName.trim())           e.fullName = t('register_name_required', 'Full name is required.');
    if (!email.trim())              e.email    = t('login_email_required', 'Email is required.');
    else if (!/\S+@\S+\.\S+/.test(email)) e.email = t('login_email_invalid', 'Enter a valid email.');
    if (!password)                  e.password = t('login_password_required', 'Password is required.');
    else if (password.length < 6)   e.password = t('register_password_min', 'Password must be at least 6 characters.');
    if (!confirm)                   e.confirm  = t('register_confirm_required', 'Please confirm your password.');
    else if (confirm !== password)  e.confirm  = t('register_password_mismatch', 'Passwords do not match.');
    if (role === 'teacher') {
      if (!churchCode.trim())          e.churchCode = t('register_church_code_required', 'Church invite code is required for teachers.');
      else if (!churchName)            e.churchCode = t('register_church_code_invalid', 'Enter a valid church code, then wait for it to verify.');
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  // Live-look-up the church name when the teacher pastes a code. Debounced
  // by checking after a short pause; gives them instant feedback that the
  // code is valid (and shows the church name) before they submit.
  useEffect(() => {
    if (role !== 'teacher') return;
    const code = churchCode.trim().toUpperCase();
    if (code.length < 4) { setChurchName(''); return; }
    const handle = setTimeout(async () => {
      setChurchChecking(true);
      try {
        const r = await fetch(`${API}/api/church/by-code/${encodeURIComponent(code)}`);
        if (!r.ok) { setChurchName(''); return; }
        const d = await r.json();
        setChurchName(d.name || '');
      } catch { setChurchName(''); }
      finally { setChurchChecking(false); }
    }, 400);
    return () => clearTimeout(handle);
  }, [churchCode, role]);

  // Persist session and navigate forward. Used by both the happy path and the
  // recovery path (where we detect that a prior network-failed registration
  // actually succeeded server-side and silently sign the user in).
  const finishApprovedSession = async (data) => {
    await AsyncStorage.multiSet([
      ['userEmail', data.user.email],
      ['userToken', String(data.token || '')],
      ['userName',  data.user.full_name || ''],
      ['userRole',  data.user.role || 'student'],
    ]);
    // New accounts add a profile photo first (when the server asks for it).
    const needsPhoto = await rememberPhotoState(data);
    navigation.reset({ index: 0, routes: [{ name: needsPhoto ? 'ProfilePhoto' : 'Library' }] });
  };

  // Recovery: if registration's response was lost in transit but the account
  // was actually created, try to log in with the same credentials. Returns:
  //   { type: 'logged-in', data }  → token issued, sign them in
  //   { type: 'pending'  , data }  → teacher account exists but awaiting approval
  //   { type: 'failed' }            → credentials don't match an existing account
  const tryRecoverViaLogin = async (emailLc, pw) => {
    try {
      const controller = new AbortController();
      const timeoutId  = setTimeout(() => controller.abort(), 60_000);
      const res  = await fetch(`${API}/api/auth/login`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ email: emailLc, password: pw }),
        signal:  controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.token) return { type: 'logged-in', data };
      // Teacher pending approval — registration succeeded, just no token yet.
      if (res.status === 403 && (data.error === 'pending' || /approval/i.test(data.message || ''))) {
        return { type: 'pending', data };
      }
      return { type: 'failed', data };
    } catch {
      return { type: 'failed' };
    }
  };

  const handleRegister = async () => {
    if (!validate()) return;
    setLoading(true);

    const emailLc = email.trim().toLowerCase();
    const pw      = password;

    // Explicit 60s timeout so the request gives up at a known boundary
    // (matches the axios client's REQUEST_TIMEOUT_MS in services/api.js).
    // Without this, a slow backend cold-start can leave the request hanging
    // indefinitely while the user assumes the app is frozen.
    const controller = new AbortController();
    const timeoutId  = setTimeout(() => controller.abort(), 60_000);

    try {
      const res  = await fetch(`${API}/api/auth/register`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          email:       emailLc,
          password:    pw,
          full_name:   fullName.trim(),
          role,
          church_code: role === 'teacher' ? churchCode.trim().toUpperCase() : undefined,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        // Teacher pending — backend returns 201 with no token. Don't try to
        // persist an undefined token (AsyncStorage rejects); show the message
        // and bounce them back to Login so they can return once approved.
        if (data.pending || data.approval_status === 'pending' || !data.token) {
          Alert.alert(
            t('register_pending_title', 'Application submitted'),
            data.message || t('register_pending_msg',
              'Your account is awaiting approval. You will be able to sign in once your church admin approves it.'),
            [{ text: t('btn_ok', 'OK'), onPress: () => navigation.replace('Login') }],
          );
          return;
        }
        await finishApprovedSession(data);
        return;
      }

      // 409 — the email is already on file. This is often the *second tap*
      // after a network-failed first attempt that DID create the account.
      // If the user's credentials match the existing record, sign them in
      // silently. Otherwise it's a real "different person owns this email"
      // case and we tell them to sign in or use a different email.
      if (res.status === 409) {
        const rec = await tryRecoverViaLogin(emailLc, pw);
        if (rec.type === 'logged-in') { await finishApprovedSession(rec.data); return; }
        if (rec.type === 'pending') {
          Alert.alert(
            t('register_pending_title', 'Application submitted'),
            rec.data?.message || t('register_pending_msg',
              'Your account is awaiting approval. You will be able to sign in once your church admin approves it.'),
            [{ text: t('btn_ok', 'OK'), onPress: () => navigation.replace('Login') }],
          );
          return;
        }
        // Account truly belongs to someone else, or the password the user
        // re-typed differs from what they used originally.
        setErrors({ form: t('register_exists_signin',
          "An account with this email already exists. If it's yours, tap 'Sign In' below — or use a different email.") });
        return;
      }

      setErrors({ form: data.error || t('register_failed', 'Registration failed.') });
    } catch (e) {
      clearTimeout(timeoutId);
      // Network error, abort, or response-body read failure. The request MAY
      // have reached the server and created the account — try to confirm by
      // logging in with the same credentials before showing a network error.
      const rec = await tryRecoverViaLogin(emailLc, pw);
      if (rec.type === 'logged-in') { await finishApprovedSession(rec.data); return; }
      if (rec.type === 'pending') {
        Alert.alert(
          t('register_pending_title', 'Application submitted'),
          rec.data?.message || t('register_pending_msg',
            'Your account is awaiting approval. You will be able to sign in once your church admin approves it.'),
          [{ text: t('btn_ok', 'OK'), onPress: () => navigation.replace('Login') }],
        );
        return;
      }
      setErrors({ form: t('err_network', 'Network error. Please check your connection.') });
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: tk.bg }]} edges={['top','bottom']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={tk.bg} />
      <KeyboardAvoidingView style={{ flex:1 }} behavior={Platform.OS==='ios'?'padding':'height'}>
        <ScrollView
          contentContainerStyle={{ flexGrow:1 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* ── Hero (Lottie) ── */}
          <LinearGradient
            colors={isDark ? [tk.bg, tk.surface, tk.bg] : ['#ECFDF5','#D1FAE5','#FFFFFF']}
            style={s.hero}
          >
            <LottieView
              source={require('../assets/lottie/security.json')}
              autoPlay
              loop
              style={{ width: hero, height: hero }}
            />
            <Text style={[type.h2, s.heroTitle, { color: tk.textPrimary }]}>
              {t('register_title', 'Create account')}
            </Text>
            <Text style={[type.sub, s.heroSub, { color: tk.textSec }]}>
              {t('register_sub', "Join thousands learning God's word daily")}
            </Text>
          </LinearGradient>

          {/* ── Form ── */}
          <Animated.View style={[s.formWrap, { opacity: fadeAnim, transform:[{translateY:slideAnim}] }]}>
            <View style={[s.card, { backgroundColor: tk.bg, borderColor: tk.border }]}>

              {/* Form error */}
              {!!errors.form && (
                <View style={[
                  s.formError,
                  isDark && { backgroundColor: '#EF44441F', borderColor: '#EF444440' },
                ]}>
                  <ICONS.AlertTriangle color="#EF4444" size={16} sw={2.25} />
                  <Text style={[s.formErrorTxt, isDark && { color: '#FCA5A5' }]}>{errors.form}</Text>
                </View>
              )}

              {/* Role selector */}
              <Text style={{ fontSize:11, fontWeight:'800', letterSpacing:1.5, color:tk.textMuted, marginBottom:10 }}>{t('register_i_am_a', 'I AM A')}</Text>
              <View style={{ flexDirection:'row', marginBottom:20, gap:10 }}>
                {[{key:'student',Icon:ICONS.User,label:t('register_role_student','Student')},{key:'teacher',Icon:ICONS.Classes,label:t('register_role_teacher','Teacher')}].map(r => (
                  <TouchableOpacity
                    key={r.key}
                    onPress={() => setRole(r.key)}
                    activeOpacity={0.8}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: role===r.key }}
                    style={{
                      flex:1, borderRadius:14, borderWidth:2, paddingVertical:14, alignItems:'center',
                      backgroundColor: role===r.key ? ACCENT+'15' : tk.surface,
                      borderColor: role===r.key ? ACCENT : tk.border,
                    }}
                  >
                    <View style={{ marginBottom:6 }}>
                      <r.Icon color={role===r.key ? ACCENT : tk.textMuted} size={22} />
                    </View>
                    <Text style={{ fontSize:13, fontWeight:'800', letterSpacing:0.5, textTransform:'uppercase',
                      color: role===r.key ? ACCENT : tk.textSec }}>
                      {r.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <InputField
                Icon={ICONS.User}
                label={t('register_name_label', 'Full Name')}
                placeholder={t('register_name_placeholder', 'Your full name')}
                value={fullName}
                onChangeText={v => { setFullName(v); setErrors(e => ({...e, fullName:null, form:null})); }}
                autoCapitalize="words"
                tk={tk}
                error={errors.fullName}
              />
              {/* Teachers must register with a church invite code so all
                  data flows to the right church admin. Live-validates the
                  code and shows the church name as confirmation. */}
              {role === 'teacher' && (
                <>
                  <InputField
                    Icon={ICONS.Landmark}
                    label={t('register_church_code_label', 'Church Invite Code')}
                    placeholder="e.g. CRX42PHM"
                    value={churchCode}
                    onChangeText={v => {
                      setChurchCode(v.toUpperCase());
                      setErrors(e => ({ ...e, churchCode: null, form: null }));
                    }}
                    autoCapitalize="characters"
                    tk={tk}
                    error={errors.churchCode}
                  />
                  {/* Live confirmation row — shows what we matched */}
                  {!!churchCode.trim() && (() => {
                    const tint = churchName ? '#10B981' : '#EF4444';
                    const StatusIcon = churchChecking
                      ? ICONS.Hourglass
                      : churchName
                        ? ICONS.Check
                        : ICONS.X;
                    return (
                      <View style={{
                        marginTop: -8, marginBottom: 16, paddingHorizontal: 12, paddingVertical: 8,
                        borderRadius: 10, borderWidth: 1, flexDirection:'row', alignItems:'center', gap:8,
                        backgroundColor: churchName ? '#10B98114' : '#EF444414',
                        borderColor:     churchName ? '#10B98140' : '#EF444440',
                      }}>
                        <StatusIcon color={tint} size={14} sw={2.25} />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: tint, flex:1 }}>
                          {churchChecking ? 'Checking…'
                            : churchName    ? `Linked to ${churchName}`
                            :                 'Unknown church code — ask your church admin'}
                        </Text>
                      </View>
                    );
                  })()}
                </>
              )}
              <InputField
                Icon={ICONS.Mail}
                label={t('register_email_label', 'Email Address')}
                placeholder={t('register_email_placeholder', 'you@example.com')}
                value={email}
                onChangeText={v => { setEmail(v); setErrors(e => ({...e, email:null, form:null})); }}
                keyboardType="email-address"
                tk={tk}
                error={errors.email}
              />
              <InputField
                Icon={ICONS.Lock}
                label={t('register_password_label', 'Password')}
                placeholder={t('register_password_placeholder', 'Min. 6 characters')}
                value={password}
                onChangeText={v => { setPassword(v); setErrors(e => ({...e, password:null, form:null})); }}
                secure={!showPass}
                tk={tk}
                error={errors.password}
                rightElement={
                  <TouchableOpacity onPress={() => setShowPass(v=>!v)} activeOpacity={0.7} style={{ padding:4 }}>
                    {showPass
                      ? <ICONS.EyeOff color={tk.textMuted} size={18} sw={2.25} />
                      : <ICONS.Eye    color={tk.textMuted} size={18} sw={2.25} />}
                  </TouchableOpacity>
                }
              />
              <StrengthBar password={password} t={t} />

              <InputField
                Icon={ICONS.CheckCircle}
                label={t('register_confirm_label', 'Confirm Password')}
                placeholder={t('register_confirm_placeholder', 'Re-enter password')}
                value={confirm}
                onChangeText={v => { setConfirm(v); setErrors(e => ({...e, confirm:null})); }}
                secure={!showConf}
                tk={tk}
                error={errors.confirm}
                rightElement={
                  <TouchableOpacity onPress={() => setShowConf(v=>!v)} activeOpacity={0.7} style={{ padding:4 }}>
                    {showConf
                      ? <ICONS.EyeOff color={tk.textMuted} size={18} sw={2.25} />
                      : <ICONS.Eye    color={tk.textMuted} size={18} sw={2.25} />}
                  </TouchableOpacity>
                }
              />

              {/* Register button */}
              <Animated.View style={{ transform:[{ scale: regBtn.scale }] }}>
                <Pressable onPress={handleRegister} disabled={loading}
                  onPressIn={regBtn.onPressIn} onPressOut={regBtn.onPressOut}
                  style={s.btnWrap}>
                  <LinearGradient colors={['#10B981','#059669']} start={{x:0,y:0}} end={{x:1,y:0}} style={s.btn}>
                    {loading
                      ? <ActivityIndicator color="#fff" />
                      : <Text style={s.btnTxt}>{t('register_btn', 'Create Account  →')}</Text>
                    }
                  </LinearGradient>
                </Pressable>
              </Animated.View>

              {/* Divider */}
              <View style={s.divRow}>
                <View style={[s.div, { backgroundColor: tk.border }]} />
                <Text style={[s.divTxt, { color: tk.textMuted }]}>{t('login_or', 'or')}</Text>
                <View style={[s.div, { backgroundColor: tk.border }]} />
              </View>

              {/* Login link */}
              <TouchableOpacity onPress={() => navigation.navigate('Login')} activeOpacity={0.8} style={[s.secBtn, { borderColor: tk.border }]}>
                <Text style={[s.secBtnTxt, { color: tk.textPrimary }]}>
                  {t('register_have_account', 'Already have an account?')}  <Text style={{ color: ACCENT, fontWeight:'800' }}>{t('login_signin', 'Sign In')}</Text>
                </Text>
              </TouchableOpacity>
            </View>
          </Animated.View>

          <Text style={[s.footer, { color: tk.textMuted }]}>
            {t('login_footer', '© Gospelar Sunday School Department')}
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe:        { flex:1 },
  hero:        { alignItems:'center', justifyContent:'center', paddingTop:space.xl, paddingBottom:space['2xl'], paddingHorizontal:24 },
  heroTitle:   { marginTop:space.sm, textAlign:'center' },
  heroSub:     { marginTop:space.xs, textAlign:'center' },
  formWrap:    { paddingHorizontal:20, paddingBottom:16 },
  card:        { borderRadius:24, borderWidth:1, padding:24, shadowColor:'#000', shadowOffset:{width:0,height:2}, shadowOpacity:0.06, shadowRadius:12, elevation:3 },
  formError:   { flexDirection:'row', alignItems:'center', gap:8, backgroundColor:'#FEF2F2', borderRadius:12, padding:12, marginBottom:16, borderWidth:1, borderColor:'#FECACA' },
  formErrorTxt:{ flex:1, fontSize:13.5, color:'#DC2626', fontWeight:'600' },
  btnWrap:     { borderRadius:16, overflow:'hidden', marginBottom:16 },
  btn:         { paddingVertical:17, alignItems:'center', justifyContent:'center' },
  btnTxt:      { color:'#fff', fontSize:16, fontWeight:'900', letterSpacing:0.3 },
  divRow:      { flexDirection:'row', alignItems:'center', marginBottom:16 },
  div:         { flex:1, height:1 },
  divTxt:      { fontSize:13, marginHorizontal:12, fontWeight:'600' },
  secBtn:      { borderRadius:14, borderWidth:1.5, paddingVertical:15, alignItems:'center' },
  secBtnTxt:   { fontSize:14, fontWeight:'600' },
  footer:      { textAlign:'center', fontSize:11, paddingVertical:20 },
});