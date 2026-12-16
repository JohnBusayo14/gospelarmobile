// services/profilePhoto.js
// ─────────────────────────────────────────────────────────────────────────────
// Profile picture: pick (camera or gallery, square crop) and upload
// (PUT /api/me/photo with the session token). The server answers with
// photo_path — prefix with API_BASE_URL to show it (photoUri).
//
// New accounts must add a photo before using the app: when sign-up / sign-in
// says needs_photo, NEEDS_PHOTO_KEY is set and SplashScreen keeps routing to
// ProfilePhotoScreen until an upload succeeds.
// ─────────────────────────────────────────────────────────────────────────────

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { API_BASE_URL } from './api';

export const NEEDS_PHOTO_KEY = 'needsProfilePhoto';
export const PHOTO_PATH_KEY  = 'userPhotoPath';

const PICK_OPTS = {
  mediaTypes: ImagePicker.MediaTypeOptions.Images,
  allowsEditing: true,
  aspect: [1, 1],
  quality: 0.4,
  base64: true,
};

export const photoUri = (photoPath) => (photoPath ? `${API_BASE_URL}${photoPath}` : null);

// → { uri, dataUrl } | { canceled: true } | { error: 'permission' | 'read' }
export async function pickPhoto(source = 'library') {
  let result;
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync().catch(() => ({ granted: false }));
    if (!perm.granted) return { error: 'permission' };
    result = await ImagePicker.launchCameraAsync({
      ...PICK_OPTS,
      cameraType: ImagePicker.CameraType.front,
    });
  } else {
    // The system photo picker needs no gallery permission.
    result = await ImagePicker.launchImageLibraryAsync(PICK_OPTS);
  }
  if (result.canceled || !result.assets?.length) return { canceled: true };
  const a = result.assets[0];
  if (!a.base64) return { error: 'read' };
  const mime = /png$/i.test(a.mimeType || a.uri || '') ? 'image/png' : 'image/jpeg';
  return { uri: a.uri, dataUrl: `data:${mime};base64,${a.base64}` };
}

// → { ok: true, photoPath } | { ok: false, message }
export async function uploadPhoto(dataUrl) {
  const token = await AsyncStorage.getItem('userToken');
  if (!token) return { ok: false, message: 'Please sign in again.' };
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90_000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/me/photo`, {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body:    JSON.stringify({ photo_base64: dataUrl }),
      signal:  ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.photo_path) return { ok: false, message: data.error || `Upload failed (${res.status}).` };
    await AsyncStorage.multiSet([[PHOTO_PATH_KEY, data.photo_path]]);
    await AsyncStorage.removeItem(NEEDS_PHOTO_KEY);
    return { ok: true, photoPath: data.photo_path };
  } catch (e) {
    return { ok: false, message: e?.name === 'AbortError' ? 'The upload timed out.' : 'Network error.' };
  } finally {
    clearTimeout(timer);
  }
}

// After sign-up / sign-in: remember whether this account still owes a photo.
export async function rememberPhotoState(authResponse) {
  const needs = authResponse?.needs_photo === true;
  try {
    if (needs) await AsyncStorage.setItem(NEEDS_PHOTO_KEY, '1');
    else await AsyncStorage.removeItem(NEEDS_PHOTO_KEY);
    if (authResponse?.photo_path) await AsyncStorage.setItem(PHOTO_PATH_KEY, authResponse.photo_path);
    else await AsyncStorage.removeItem(PHOTO_PATH_KEY);
  } catch {}
  return needs;
}
