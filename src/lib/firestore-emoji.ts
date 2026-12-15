import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, firestoreDb, handleFirestoreError, OperationType } from './firebase';

export interface EmojiSlotSyncItem {
  slotKey: string;
  label: string;
  fallbackEmoji: string;
  customEmojiId: string | null;
  setName: string | null;
  fileId: string | null;
  isAnimated: boolean;
  isVideo: boolean;
  verifiedByTelegramApi: boolean;
}

export interface EmojiSystemSyncInput {
  customEmojiEnabled: boolean;
  fallbackMode: 'auto' | 'always_unicode';
  lastFallbackReason: string | null;
  slots: Record<string, EmojiSlotSyncItem>;
}

export interface StickerMediaSyncItem {
  mediaKey: string;
  mediaKind: 'static_sticker' | 'animated_sticker' | 'video_sticker' | 'animation';
  fileId: string;
  emoji: string;
  setName: string | null;
  isAnimated: boolean;
  isVideo: boolean;
  verifiedByTelegramApi: boolean;
}

export interface FirestoreEmojiConfigDoc {
  configDocId: string;
  customEmojiEnabled: boolean;
  fallbackMode: 'auto' | 'always_unicode';
  slotsCount: number;
  verifiedSlotsCount: number;
  lastFallbackReason: string;
  slots: Record<string, EmojiSlotSyncItem>;
}

export async function readFirestoreEmojiConfig(): Promise<FirestoreEmojiConfigDoc | null> {
  const path = 'emoji_configs/global';
  try {
    const snap = await getDoc(doc(firestoreDb, 'emoji_configs', 'global'));
    if (!snap.exists()) return null;
    const data = snap.data();
    let parsedSlots: Record<string, EmojiSlotSyncItem> = {};
    if (typeof data.slotsJson === 'string' && data.slotsJson.trim()) {
      try {
        parsedSlots = JSON.parse(data.slotsJson) as Record<string, EmojiSlotSyncItem>;
      } catch {
        parsedSlots = {};
      }
    }
    return {
      configDocId: String(data.configDocId || 'global'),
      customEmojiEnabled: Boolean(data.customEmojiEnabled),
      fallbackMode: data.fallbackMode === 'always_unicode' ? 'always_unicode' : 'auto',
      slotsCount: Number(data.slotsCount || 0),
      verifiedSlotsCount: Number(data.verifiedSlotsCount || 0),
      lastFallbackReason: String(data.lastFallbackReason || ''),
      slots: parsedSlots,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listFirestoreStickerConfigs(): Promise<StickerMediaSyncItem[]> {
  const path = 'sticker_media_configs';
  try {
    const snap = await getDocs(collection(firestoreDb, path));
    return snap.docs.map((d) => {
      const data = d.data();
      const kind = data.mediaKind;
      return {
        mediaKey: String(data.mediaKey || d.id),
        mediaKind:
          kind === 'animated_sticker' || kind === 'video_sticker' || kind === 'animation'
            ? kind
            : 'static_sticker',
        fileId: String(data.fileId || ''),
        emoji: String(data.emoji || '✨'),
        setName: data.setName ? String(data.setName) : null,
        isAnimated: Boolean(data.isAnimated),
        isVideo: Boolean(data.isVideo),
        verifiedByTelegramApi: Boolean(data.verifiedByTelegramApi),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function syncEmojiSystemToFirestore(params: {
  config: EmojiSystemSyncInput;
  stickers: StickerMediaSyncItem[];
}): Promise<{ syncedConfig: boolean; syncedStickers: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Sign in with a verified administrator account to sync Emoji & Sticker configuration to Firebase.');
  }

  const slotValues = Object.values(params.config.slots || {});
  const verifiedSlotsCount = slotValues.filter(
    (s) => Boolean(s.customEmojiId && s.verifiedByTelegramApi)
  ).length;
  const serializedSlots = JSON.stringify(params.config.slots || {}).slice(0, 15000);
  const cfgPath = 'emoji_configs/global';
  const cfgRef = doc(firestoreDb, 'emoji_configs', 'global');

  try {
    const existing = await getDoc(cfgRef);
    const basePayload = {
      configDocId: 'global',
      customEmojiEnabled: Boolean(params.config.customEmojiEnabled),
      fallbackMode: params.config.fallbackMode === 'always_unicode' ? 'always_unicode' : 'auto',
      slotsCount: slotValues.length,
      verifiedSlotsCount,
      slotsJson: serializedSlots,
      lastFallbackReason: String(params.config.lastFallbackReason || '').slice(0, 260),
      updatedByUid: uid,
      updatedAt: serverTimestamp(),
    };
    if (existing.exists()) {
      await updateDoc(cfgRef, basePayload);
    } else {
      await setDoc(cfgRef, {
        ...basePayload,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, cfgPath);
  }

  let syncedStickers = 0;
  for (const st of params.stickers) {
    const cleanKey = String(st.mediaKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .slice(0, 32);
    if (!cleanKey || !st.fileId || st.fileId.length < 8) continue;

    const stPath = `sticker_media_configs/${cleanKey}`;
    const stRef = doc(firestoreDb, 'sticker_media_configs', cleanKey);
    try {
      const existing = await getDoc(stRef);
      const payload = {
        mediaKey: cleanKey,
        mediaKind: st.mediaKind,
        fileId: String(st.fileId).slice(0, 256),
        emoji: String(st.emoji || '✨').slice(0, 16),
        setName: String(st.setName || '').slice(0, 64),
        isAnimated: Boolean(st.isAnimated),
        isVideo: Boolean(st.isVideo),
        verifiedByTelegramApi: Boolean(st.verifiedByTelegramApi),
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      };
      if (existing.exists()) {
        await updateDoc(stRef, payload);
      } else {
        await setDoc(stRef, {
          ...payload,
          createdAt: serverTimestamp(),
        });
      }
      syncedStickers += 1;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, stPath);
    }
  }

  return { syncedConfig: true, syncedStickers };
}

export async function deleteFirestoreStickerConfig(mediaKey: string): Promise<void> {
  const cleanKey = String(mediaKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 32);
  if (!cleanKey) return;
  const path = `sticker_media_configs/${cleanKey}`;
  try {
    await deleteDoc(doc(firestoreDb, 'sticker_media_configs', cleanKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
