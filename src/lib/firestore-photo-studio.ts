import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, firestoreDb, handleFirestoreError, OperationType } from './firebase';

export interface FirestorePhotoFavoriteInput {
  photoId: string;
  provider: 'pexels' | 'unsplash' | 'pixabay';
  title: string;
  photographer: string;
  imageUrl: string;
  thumbUrl: string;
  sourcePageUrl: string;
  category: string;
  width: number;
  height: number;
}

export interface FirestorePhotoFavoriteRecord extends FirestorePhotoFavoriteInput {
  docId: string;
  ownerUid: string;
}

export interface FirestorePhotoHistoryInput {
  query: string;
  category: string;
  provider: string;
  resultCount: number;
}

export interface FirestorePhotoHistoryRecord extends FirestorePhotoHistoryInput {
  docId: string;
  ownerUid: string;
}

export interface FirestorePhotoGalleryInput {
  query: string;
  category: string;
  provider: string;
  page: number;
  currentIndex: number;
  items: unknown[];
}

export interface FirestorePhotoStudioConfigInput {
  defaultProvider: 'auto' | 'pexels' | 'unsplash' | 'pixabay';
  safeSearchOnly: boolean;
  defaultWatermarkText: string;
  rateLimitPerMinute: number;
  maxFileSizeMb: number;
}

export interface FirestoreGroupPhotoConfigInput {
  telegramChatId: string;
  welcomePhotoFileId: string;
  welcomePhotoCaption: string;
  logoFileId: string;
  history: unknown[];
  isPublic?: boolean;
}

function sanitizeDocKey(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return cleaned || fallback;
}

function getVerifiedUid(): string | null {
  const user = auth.currentUser;
  if (!user || !user.uid || !user.emailVerified) return null;
  return user.uid;
}

export async function syncPhotoFavoriteToFirestore(
  input: FirestorePhotoFavoriteInput
): Promise<string | null> {
  const uid = getVerifiedUid();
  if (!uid) return null;
  const docId = sanitizeDocKey(`${uid}_fav_${input.photoId}`);
  const path = `photo_favorites/${docId}`;
  try {
    const existingSnap = await getDoc(doc(firestoreDb, 'photo_favorites', docId));
    const createdAtValue = existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp();
    await setDoc(doc(firestoreDb, 'photo_favorites', docId), {
      ownerUid: uid,
      photoId: input.photoId.slice(0, 96),
      provider: input.provider,
      title: (input.title || 'Stock Photo').slice(0, 160),
      photographer: (input.photographer || 'Creator').slice(0, 128),
      imageUrl: input.imageUrl.slice(0, 512),
      thumbUrl: input.thumbUrl.slice(0, 512),
      sourcePageUrl: input.sourcePageUrl.slice(0, 512),
      category: (input.category || 'all').slice(0, 40),
      width: Math.max(0, Math.round(input.width || 0)),
      height: Math.max(0, Math.round(input.height || 0)),
      createdAt: createdAtValue,
      updatedAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return null;
  }
}

export async function removePhotoFavoriteFromFirestore(photoId: string): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const docId = sanitizeDocKey(`${uid}_fav_${photoId}`);
  const path = `photo_favorites/${docId}`;
  try {
    await deleteDoc(doc(firestoreDb, 'photo_favorites', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listFirestorePhotoFavorites(): Promise<FirestorePhotoFavoriteRecord[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'photo_favorites';
  try {
    const q = query(collection(firestoreDb, path), where('ownerUid', '==', uid), limit(60));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const prov = data.provider === 'unsplash' || data.provider === 'pixabay' ? data.provider : 'pexels';
      return {
        docId: d.id,
        ownerUid: String(data.ownerUid || uid),
        photoId: String(data.photoId || ''),
        provider: prov,
        title: String(data.title || 'Stock Photo'),
        photographer: String(data.photographer || 'Creator'),
        imageUrl: String(data.imageUrl || ''),
        thumbUrl: String(data.thumbUrl || ''),
        sourcePageUrl: String(data.sourcePageUrl || ''),
        category: String(data.category || 'all'),
        width: Number(data.width || 0),
        height: Number(data.height || 0),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return [];
  }
}

export async function recordPhotoSearchHistoryToFirestore(
  input: FirestorePhotoHistoryInput
): Promise<string | null> {
  const uid = getVerifiedUid();
  if (!uid) return null;
  const docId = sanitizeDocKey(`${uid}_hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `photo_search_history/${docId}`;
  try {
    await setDoc(doc(firestoreDb, 'photo_search_history', docId), {
      ownerUid: uid,
      query: input.query.trim().slice(0, 160),
      category: (input.category || 'all').slice(0, 40),
      provider: (input.provider || 'all').slice(0, 32),
      resultCount: Math.max(0, Math.round(input.resultCount || 0)),
      createdAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
    return null;
  }
}

export async function syncPhotoGallerySessionToFirestore(
  input: FirestorePhotoGalleryInput
): Promise<string | null> {
  const uid = getVerifiedUid();
  if (!uid) return null;
  const docId = sanitizeDocKey(`${uid}_active_gallery`);
  const path = `photo_gallery_items/${docId}`;
  try {
    const existingSnap = await getDoc(doc(firestoreDb, 'photo_gallery_items', docId));
    const createdAtValue = existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp();
    await setDoc(doc(firestoreDb, 'photo_gallery_items', docId), {
      ownerUid: uid,
      query: (input.query || '').slice(0, 160),
      category: (input.category || 'all').slice(0, 40),
      provider: (input.provider || 'all').slice(0, 32),
      page: Math.max(1, Math.round(input.page || 1)),
      currentIndex: Math.max(0, Math.round(input.currentIndex || 0)),
      itemsJson: JSON.stringify(input.items || []).slice(0, 19500),
      createdAt: createdAtValue,
      updatedAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return null;
  }
}

export async function syncPhotoStudioConfigToFirestore(
  input: FirestorePhotoStudioConfigInput
): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const configDocId = 'default';
  const path = `photo_studio_configs/${configDocId}`;
  try {
    const existingSnap = await getDoc(doc(firestoreDb, 'photo_studio_configs', configDocId));
    const createdAtValue = existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp();
    await setDoc(doc(firestoreDb, 'photo_studio_configs', configDocId), {
      configKey: configDocId,
      defaultProvider: input.defaultProvider,
      safeSearchOnly: Boolean(input.safeSearchOnly),
      defaultWatermarkText: input.defaultWatermarkText.trim().slice(0, 80) || 'KRISH GROUP RANKING PRO',
      rateLimitPerMinute: Math.min(120, Math.max(5, Math.round(input.rateLimitPerMinute || 24))),
      maxFileSizeMb: Math.min(20, Math.max(2, Math.round(input.maxFileSizeMb || 12))),
      updatedByUid: uid,
      createdAt: createdAtValue,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncGroupPhotoConfigToFirestore(
  input: FirestoreGroupPhotoConfigInput
): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const digits = input.telegramChatId.replace(/[^0-9]/g, '');
  if (!digits) return;
  const groupDocId = sanitizeDocKey(`tg_${digits}`);
  const path = `group_photo_configs/${groupDocId}`;
  try {
    const parentSnap = await getDoc(doc(firestoreDb, 'verified_groups', groupDocId));
    if (!parentSnap.exists()) return;
    const existingSnap = await getDoc(doc(firestoreDb, 'group_photo_configs', groupDocId));
    const createdAtValue = existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp();
    await setDoc(doc(firestoreDb, 'group_photo_configs', groupDocId), {
      groupDocId,
      telegramChatId: input.telegramChatId.trim(),
      welcomePhotoFileId: (input.welcomePhotoFileId || '').slice(0, 256),
      welcomePhotoCaption: (input.welcomePhotoCaption || '').slice(0, 400),
      logoFileId: (input.logoFileId || '').slice(0, 256),
      historyJson: JSON.stringify(input.history || []).slice(0, 14500),
      isPublic: Boolean(input.isPublic ?? true),
      syncedByUid: uid,
      createdAt: createdAtValue,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
