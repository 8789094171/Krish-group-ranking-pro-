import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, firestoreDb, handleFirestoreError, OperationType } from './firebase';

export interface VerifiedGroupSyncInput {
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: string;
  memberCount: number;
  botStatus: string;
  isActive: boolean;
  isVerified: boolean;
}

export interface FirestoreVerifiedGroupRecord {
  docId: string;
  telegramChatId: string;
  title: string;
  username: string;
  chatType: 'group' | 'supergroup';
  memberCount: number;
  botStatus: string;
  isActive: boolean;
  isVerified: boolean;
}

const VALID_BOT_STATUSES = new Set([
  'creator',
  'administrator',
  'member',
  'restricted',
  'left',
  'kicked',
]);

export function buildVerifiedGroupDocId(telegramChatId: string): string {
  const sanitized = telegramChatId.replace(/[^0-9]/g, '').slice(0, 30);
  return `tg_${sanitized || '0'}`;
}

export async function listFirestoreVerifiedGroups(): Promise<FirestoreVerifiedGroupRecord[]> {
  const path = 'verified_groups';
  try {
    const q = query(collection(firestoreDb, path), where('isVerified', '==', true));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        docId: d.id,
        telegramChatId: String(data.telegramChatId || ''),
        title: String(data.title || ''),
        username: String(data.username || ''),
        chatType: data.chatType === 'group' ? 'group' : 'supergroup',
        memberCount: Number(data.memberCount || 0),
        botStatus: String(data.botStatus || 'member'),
        isActive: Boolean(data.isActive),
        isVerified: Boolean(data.isVerified),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function syncVerifiedGroupsToFirestore(
  groupList: VerifiedGroupSyncInput[]
): Promise<{ syncedCount: number; createdCount: number; updatedCount: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Sign in with a verified administrator account to sync verified groups to Firebase Firestore.');
  }

  let createdCount = 0;
  let updatedCount = 0;

  for (const g of groupList) {
    const cleanChatId = String(g.telegramChatId || '').trim();
    if (!/^-?[0-9]{2,30}$/.test(cleanChatId)) continue;

    const docId = buildVerifiedGroupDocId(cleanChatId);
    const path = `verified_groups/${docId}`;
    const ref = doc(firestoreDb, 'verified_groups', docId);

    const safeTitle = String(g.title || `Group ${cleanChatId}`).trim().slice(0, 256) || `Group ${cleanChatId}`;
    const safeUsername = String(g.username || '').replace(/^@/, '').trim().slice(0, 64);
    const safeChatType: 'group' | 'supergroup' = g.chatType === 'group' ? 'group' : 'supergroup';
    const safeMemberCount = Math.max(0, Math.min(10_000_000, Math.trunc(Number(g.memberCount) || 0)));
    const safeBotStatus = VALID_BOT_STATUSES.has(g.botStatus) ? g.botStatus : 'member';

    try {
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        await updateDoc(ref, {
          title: safeTitle,
          username: safeUsername,
          chatType: safeChatType,
          memberCount: safeMemberCount,
          botStatus: safeBotStatus,
          isActive: Boolean(g.isActive),
          isVerified: Boolean(g.isVerified),
          syncedByUid: uid,
          updatedAt: serverTimestamp(),
        });
        updatedCount += 1;
      } else {
        await setDoc(ref, {
          telegramChatId: cleanChatId,
          title: safeTitle,
          username: safeUsername,
          chatType: safeChatType,
          memberCount: safeMemberCount,
          botStatus: safeBotStatus,
          isActive: Boolean(g.isActive),
          isVerified: Boolean(g.isVerified),
          syncedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        createdCount += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  return {
    syncedCount: createdCount + updatedCount,
    createdCount,
    updatedCount,
  };
}
