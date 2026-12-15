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
import { buildVerifiedGroupDocId } from './firestore-groups';

export interface GroupLinkMirrorPayload {
  group: {
    telegramChatId: string;
    title: string;
    username: string | null;
    chatType: string;
    memberCount: number;
    botStatus: string;
    isActive: boolean;
    isVerified: boolean;
  };
  links: Array<{
    linkHash: string;
    telegramChatId: string;
    groupTitle: string;
    inviteLink: string;
    name: string;
    creatorTelegramId: string;
    creatorName: string;
    isPrimary: boolean;
    isCustom: boolean;
    isPrivate: boolean;
    createsJoinRequest: boolean;
    memberLimit: number;
    usageCount: number;
    status: 'active' | 'revoked' | 'expired';
  }>;
  statistics: {
    telegramChatId: string;
    groupTitle: string;
    totalMembers: number;
    activeLinks: number;
    totalInvites: number;
    todayInvites: number;
    weeklyInvites: number;
    monthlyInvites: number;
    spamBlocked: number;
  };
  referralPoints: Array<{
    telegramChatId: string;
    telegramUserId: string;
    displayName: string;
    username: string;
    points: number;
    validInvites: number;
    dailyInvites: number;
    weeklyInvites: number;
    monthlyInvites: number;
  }>;
  recentTracking: Array<{
    dedupKey: string;
    telegramChatId: string;
    inviteLinkHash: string;
    linkName: string;
    inviterTelegramId: string;
    inviterName: string;
    invitedUserId: string;
    invitedName: string;
    isDuplicateOrSpam: boolean;
    pointsAwarded: number;
  }>;
  recentLogs: Array<{
    id: number;
    telegramChatId: string;
    action: string;
    actorTelegramId: string;
    actorName: string;
    summary: string;
  }>;
}

function sanitizeDocId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'doc';
}

export async function syncGroupLinksBundleToFirestore(
  bundle: GroupLinkMirrorPayload
): Promise<{ syncedCollections: number; syncedDocs: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Sign in with an administrator account to sync Group Link data to Firebase.');
  }

  const groupDocId = buildVerifiedGroupDocId(bundle.group.telegramChatId);
  const groupRef = doc(firestoreDb, 'verified_groups', groupDocId);
  let syncedDocs = 0;

  try {
    const groupSnap = await getDoc(groupRef);
    const safeChatType: 'group' | 'supergroup' =
      bundle.group.chatType === 'group' ? 'group' : 'supergroup';
    const validBotStatuses = new Set(['creator', 'administrator', 'member', 'restricted', 'left', 'kicked']);
    const safeBotStatus = validBotStatuses.has(bundle.group.botStatus)
      ? bundle.group.botStatus
      : 'member';

    if (groupSnap.exists()) {
      await updateDoc(groupRef, {
        title: bundle.group.title.slice(0, 256) || `Group ${bundle.group.telegramChatId}`,
        username: (bundle.group.username || '').replace(/^@/, '').slice(0, 64),
        chatType: safeChatType,
        memberCount: Math.max(0, Math.trunc(bundle.group.memberCount || 0)),
        botStatus: safeBotStatus,
        isActive: Boolean(bundle.group.isActive),
        isVerified: Boolean(bundle.group.isVerified),
        syncedByUid: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(groupRef, {
        telegramChatId: bundle.group.telegramChatId,
        title: bundle.group.title.slice(0, 256) || `Group ${bundle.group.telegramChatId}`,
        username: (bundle.group.username || '').replace(/^@/, '').slice(0, 64),
        chatType: safeChatType,
        memberCount: Math.max(0, Math.trunc(bundle.group.memberCount || 0)),
        botStatus: safeBotStatus,
        isActive: Boolean(bundle.group.isActive),
        isVerified: Boolean(bundle.group.isVerified),
        syncedByUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    syncedDocs += 1;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `verified_groups/${groupDocId}`);
  }

  // 1. group_links
  for (const link of bundle.links.slice(0, 25)) {
    const linkDocId = sanitizeDocId(`${groupDocId}_${link.linkHash}`);
    const ref = doc(firestoreDb, 'group_links', linkDocId);
    try {
      const snap = await getDoc(ref);
      const safeStatus =
        link.status === 'revoked' || link.status === 'expired' ? link.status : 'active';
      if (snap.exists()) {
        await updateDoc(ref, {
          groupTitle: link.groupTitle.slice(0, 256) || bundle.group.title.slice(0, 256),
          inviteLink: link.inviteLink.slice(0, 256),
          name: link.name.slice(0, 64),
          isPrimary: Boolean(link.isPrimary),
          isPrivate: Boolean(link.isPrivate),
          createsJoinRequest: Boolean(link.createsJoinRequest),
          memberLimit: Math.max(0, Math.min(1_000_000, Math.trunc(link.memberLimit || 0))),
          usageCount: Math.max(0, Math.trunc(link.usageCount || 0)),
          status: safeStatus,
          syncedByUid: uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          groupDocId,
          telegramChatId: bundle.group.telegramChatId,
          groupTitle: link.groupTitle.slice(0, 256) || bundle.group.title.slice(0, 256),
          inviteLink: link.inviteLink.slice(0, 256),
          linkHash: sanitizeDocId(link.linkHash).slice(0, 64),
          name: link.name.slice(0, 64),
          creatorTelegramId: String(link.creatorTelegramId || '').slice(0, 32),
          creatorName: String(link.creatorName || 'Admin').slice(0, 128),
          isPrimary: Boolean(link.isPrimary),
          isCustom: Boolean(link.isCustom),
          isPrivate: Boolean(link.isPrivate),
          createsJoinRequest: Boolean(link.createsJoinRequest),
          memberLimit: Math.max(0, Math.min(1_000_000, Math.trunc(link.memberLimit || 0))),
          usageCount: Math.max(0, Math.trunc(link.usageCount || 0)),
          status: safeStatus,
          syncedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      syncedDocs += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `group_links/${linkDocId}`);
    }
  }

  // 2. invite_statistics
  const statDocId = sanitizeDocId(`${groupDocId}_summary`);
  try {
    const statRef = doc(firestoreDb, 'invite_statistics', statDocId);
    const snap = await getDoc(statRef);
    const s = bundle.statistics;
    if (snap.exists()) {
      await updateDoc(statRef, {
        groupTitle: s.groupTitle.slice(0, 256) || bundle.group.title.slice(0, 256),
        totalMembers: Math.max(0, Math.trunc(s.totalMembers || 0)),
        activeLinks: Math.max(0, Math.trunc(s.activeLinks || 0)),
        totalInvites: Math.max(0, Math.trunc(s.totalInvites || 0)),
        todayInvites: Math.max(0, Math.trunc(s.todayInvites || 0)),
        weeklyInvites: Math.max(0, Math.trunc(s.weeklyInvites || 0)),
        monthlyInvites: Math.max(0, Math.trunc(s.monthlyInvites || 0)),
        spamBlocked: Math.max(0, Math.trunc(s.spamBlocked || 0)),
        isPublicStats: true,
        syncedByUid: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(statRef, {
        groupDocId,
        telegramChatId: bundle.group.telegramChatId,
        groupTitle: s.groupTitle.slice(0, 256) || bundle.group.title.slice(0, 256),
        totalMembers: Math.max(0, Math.trunc(s.totalMembers || 0)),
        activeLinks: Math.max(0, Math.trunc(s.activeLinks || 0)),
        totalInvites: Math.max(0, Math.trunc(s.totalInvites || 0)),
        todayInvites: Math.max(0, Math.trunc(s.todayInvites || 0)),
        weeklyInvites: Math.max(0, Math.trunc(s.weeklyInvites || 0)),
        monthlyInvites: Math.max(0, Math.trunc(s.monthlyInvites || 0)),
        spamBlocked: Math.max(0, Math.trunc(s.spamBlocked || 0)),
        isPublicStats: true,
        syncedByUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    syncedDocs += 1;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invite_statistics/${statDocId}`);
  }

  // 3. referral_points
  for (const r of bundle.referralPoints.slice(0, 25)) {
    const refDocId = sanitizeDocId(`${groupDocId}_u_${r.telegramUserId}`);
    const ref = doc(firestoreDb, 'referral_points', refDocId);
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          displayName: r.displayName.slice(0, 128) || r.telegramUserId,
          username: (r.username || '').slice(0, 64),
          points: Math.max(0, Math.trunc(r.points || 0)),
          validInvites: Math.max(0, Math.trunc(r.validInvites || 0)),
          dailyInvites: Math.max(0, Math.trunc(r.dailyInvites || 0)),
          weeklyInvites: Math.max(0, Math.trunc(r.weeklyInvites || 0)),
          monthlyInvites: Math.max(0, Math.trunc(r.monthlyInvites || 0)),
          isPublicLeaderboard: true,
          syncedByUid: uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          groupDocId,
          telegramChatId: bundle.group.telegramChatId,
          telegramUserId: String(r.telegramUserId).slice(0, 32),
          displayName: r.displayName.slice(0, 128) || r.telegramUserId,
          username: (r.username || '').slice(0, 64),
          points: Math.max(0, Math.trunc(r.points || 0)),
          validInvites: Math.max(0, Math.trunc(r.validInvites || 0)),
          dailyInvites: Math.max(0, Math.trunc(r.dailyInvites || 0)),
          weeklyInvites: Math.max(0, Math.trunc(r.weeklyInvites || 0)),
          monthlyInvites: Math.max(0, Math.trunc(r.monthlyInvites || 0)),
          isPublicLeaderboard: true,
          syncedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      syncedDocs += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `referral_points/${refDocId}`);
    }
  }

  // 4. invite_tracking
  for (const tr of bundle.recentTracking.slice(0, 20)) {
    const trDocId = sanitizeDocId(`trk_${tr.dedupKey}`);
    const ref = doc(firestoreDb, 'invite_tracking', trDocId);
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          linkName: tr.linkName.slice(0, 64),
          isDuplicateOrSpam: Boolean(tr.isDuplicateOrSpam),
          pointsAwarded: Math.max(0, Math.min(1000, Math.trunc(tr.pointsAwarded || 0))),
          syncedByUid: uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          groupDocId,
          telegramChatId: bundle.group.telegramChatId,
          inviteLinkHash: String(tr.inviteLinkHash || 'unknown').slice(0, 64),
          linkName: tr.linkName.slice(0, 64),
          inviterTelegramId: String(tr.inviterTelegramId || '').slice(0, 32),
          inviterName: String(tr.inviterName || 'Unknown').slice(0, 128),
          invitedUserId: String(tr.invitedUserId || '0').slice(0, 32),
          invitedName: String(tr.invitedName || 'Member').slice(0, 128),
          isDuplicateOrSpam: Boolean(tr.isDuplicateOrSpam),
          pointsAwarded: Math.max(0, Math.min(1000, Math.trunc(tr.pointsAwarded || 0))),
          syncedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      syncedDocs += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `invite_tracking/${trDocId}`);
    }
  }

  // 5. link_activity_logs (append-only; skip if already exists)
  for (const log of bundle.recentLogs.slice(0, 20)) {
    const logDocId = sanitizeDocId(`${groupDocId}_log_${log.id}`);
    const ref = doc(firestoreDb, 'link_activity_logs', logDocId);
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          groupDocId,
          telegramChatId: bundle.group.telegramChatId,
          action: String(log.action || 'link_event').slice(0, 64),
          actorTelegramId: String(log.actorTelegramId || '').slice(0, 32),
          actorName: String(log.actorName || 'System').slice(0, 128),
          summary: String(log.summary || log.action || 'Activity logged').slice(0, 256),
          syncedByUid: uid,
          createdAt: serverTimestamp(),
        });
        syncedDocs += 1;
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `link_activity_logs/${logDocId}`);
    }
  }

  return { syncedCollections: 5, syncedDocs };
}

export async function fetchGroupLinksStatsFromFirestore(telegramChatId: string): Promise<{
  totalInvites: number;
  todayInvites: number;
  weeklyInvites: number;
  monthlyInvites: number;
  activeLinks: number;
} | null> {
  const path = 'invite_statistics';
  try {
    const q = query(
      collection(firestoreDb, path),
      where('telegramChatId', '==', String(telegramChatId)),
      where('isPublicStats', '==', true)
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const d = snap.docs[0].data();
    return {
      totalInvites: Number(d.totalInvites || 0),
      todayInvites: Number(d.todayInvites || 0),
      weeklyInvites: Number(d.weeklyInvites || 0),
      monthlyInvites: Number(d.monthlyInvites || 0),
      activeLinks: Number(d.activeLinks || 0),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}
