import express from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createPool, db } from '../db/index.ts';
import {
  arenaAchievements,
  arenaMissions,
  arenaProfiles,
  arenaReferrals,
  arenaShopPurchases,
  arenaXpLedger,
  groups,
  profiles,
  tgSeasons,
} from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import {
  buildVerifiedAiInsightsReport,
  getEcosystemControls,
} from './ecosystem-pro-engine.ts';
import { createRateLimiter } from './platform-routes.ts';

function computeTier(xp: number): {
  tier: string;
  nextTier: string;
  minXp: number;
  maxXp: number;
  progressPct: number;
} {
  if (xp >= 10000)
    return { tier: 'Legend', nextTier: 'Max Legend', minXp: 10000, maxXp: 15000, progressPct: 100 };
  if (xp >= 5000)
    return {
      tier: 'Diamond',
      nextTier: 'Legend',
      minXp: 5000,
      maxXp: 10000,
      progressPct: Math.round(((xp - 5000) / 5000) * 100),
    };
  if (xp >= 2500)
    return {
      tier: 'Platinum',
      nextTier: 'Diamond',
      minXp: 2500,
      maxXp: 5000,
      progressPct: Math.round(((xp - 2500) / 2500) * 100),
    };
  if (xp >= 1200)
    return {
      tier: 'Gold',
      nextTier: 'Platinum',
      minXp: 1200,
      maxXp: 2500,
      progressPct: Math.round(((xp - 1200) / 1300) * 100),
    };
  if (xp >= 500)
    return {
      tier: 'Silver',
      nextTier: 'Gold',
      minXp: 500,
      maxXp: 1200,
      progressPct: Math.round(((xp - 500) / 700) * 100),
    };
  return {
    tier: 'Bronze',
    nextTier: 'Silver',
    minXp: 0,
    maxXp: 500,
    progressPct: Math.round((xp / 500) * 100),
  };
}

interface LinkedTelegramStats {
  telegramUserId: string | null;
  coins: number;
  tgXp: number;
  streakDays: number;
  bestStreak: number;
  todayMsgs: number;
  weekMsgs: number;
  totalMsgs: number;
  groupsCount: number;
  globalRank: number | null;
  streakFreezes: number;
  isTopGroupLeader: boolean;
  hasPoolContribution: boolean;
}

async function getLinkedTelegramStats(userUid: string): Promise<LinkedTelegramStats> {
  const [userProfile] = await db.select().from(profiles).where(eq(profiles.uid, userUid)).limit(1);
  const tgId = userProfile?.telegramUserId?.trim() || null;

  if (!tgId) {
    return {
      telegramUserId: null,
      coins: 0,
      tgXp: 0,
      streakDays: 0,
      bestStreak: 0,
      todayMsgs: 0,
      weekMsgs: 0,
      totalMsgs: 0,
      groupsCount: 0,
      globalRank: null,
      streakFreezes: 0,
      isTopGroupLeader: false,
      hasPoolContribution: false,
    };
  }

  const pool = createPool();
  const [tpRes, msgAggRes, recentRes, rewardStateRes, rankRes, txCheckRes] = await Promise.all([
    pool.query<{ xp: number; coins: number; streak_days: number; best_streak: number }>(
      `SELECT xp, coins, streak_days, best_streak FROM tg_user_profiles WHERE telegram_user_id = $1 LIMIT 1`,
      [tgId]
    ),
    pool.query<{ total_msgs: number; groups_cnt: number }>(
      `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs, COUNT(DISTINCT group_id)::int AS groups_cnt
       FROM group_user_stats WHERE telegram_user_id = $1`,
      [tgId]
    ),
    pool.query<{ today_msgs: number; week_msgs: number }>(
      `SELECT COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC'))::int AS today_msgs,
              COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS week_msgs
       FROM retained_messages WHERE sender_telegram_id = $1 AND is_deleted = FALSE`,
      [tgId]
    ),
    pool
      .query<{ streak_freezes: number }>(
        `SELECT streak_freezes FROM user_arena_rewards_state WHERE telegram_user_id = $1 LIMIT 1`,
        [tgId]
      )
      .catch(() => ({ rows: [] })),
    pool.query<{ pos: number }>(
      `SELECT pos FROM (
         SELECT telegram_user_id, ROW_NUMBER() OVER (ORDER BY xp DESC, coins DESC)::int AS pos
         FROM tg_user_profiles
       ) r WHERE telegram_user_id = $1`,
      [tgId]
    ),
    pool
      .query<{ pool_cnt: number; champ_cnt: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM tg_economy_transactions WHERE telegram_user_id = $1 AND tx_type = 'group_pool_contribute') AS pool_cnt,
           (SELECT COUNT(*)::int FROM (
              SELECT DISTINCT ON (group_id) telegram_user_id
              FROM group_user_stats
              ORDER BY group_id, messages_count DESC
            ) leaders WHERE leaders.telegram_user_id = $1) AS champ_cnt`,
        [tgId]
      )
      .catch(() => ({ rows: [{ pool_cnt: 0, champ_cnt: 0 }] })),
  ]);

  const tp = tpRes.rows[0];
  return {
    telegramUserId: tgId,
    coins: Number(tp?.coins ?? 0),
    tgXp: Number(tp?.xp ?? 0),
    streakDays: Number(tp?.streak_days ?? 0),
    bestStreak: Math.max(Number(tp?.best_streak ?? 0), Number(tp?.streak_days ?? 0)),
    todayMsgs: Number(recentRes.rows[0]?.today_msgs ?? 0),
    weekMsgs: Number(recentRes.rows[0]?.week_msgs ?? 0),
    totalMsgs: Number(msgAggRes.rows[0]?.total_msgs ?? 0),
    groupsCount: Number(msgAggRes.rows[0]?.groups_cnt ?? 0),
    globalRank: rankRes.rows[0]?.pos ?? null,
    streakFreezes: Number(rewardStateRes.rows[0]?.streak_freezes ?? 0),
    isTopGroupLeader: Number(txCheckRes.rows[0]?.champ_cnt ?? 0) > 0,
    hasPoolContribution: Number(txCheckRes.rows[0]?.pool_cnt ?? 0) > 0,
  };
}

async function getOrCreateArenaProfile(userUid: string) {
  let [profile] = await db
    .select()
    .from(arenaProfiles)
    .where(eq(arenaProfiles.userUid, userUid))
    .limit(1);

  const tgStats = await getLinkedTelegramStats(userUid);

  if (!profile) {
    // Initialize with real linked Telegram stats (or honest 0 defaults if not linked — never fake numbers)
    const startXp = Math.max(0, tgStats.tgXp);
    const startStreak = Math.max(0, tgStats.streakDays);
    const startBest = Math.max(0, tgStats.bestStreak);
    const startTier = computeTier(startXp).tier;

    const [created] = await db
      .insert(arenaProfiles)
      .values({
        userUid,
        arenaTier: startTier,
        xp: startXp,
        seasonPoints: tgStats.totalMsgs,
        streak: startStreak,
        bestStreak: startBest,
        equippedBadge: 'First Spark',
        equippedTheme: 'Dark Obsidian',
      })
      .returning();
    profile = created;
  } else if (tgStats.telegramUserId) {
    // Keep XP/streak synced non-destructively when Telegram stats advance
    const syncedXp = Math.max(profile.xp, tgStats.tgXp);
    const syncedStreak = Math.max(profile.streak, tgStats.streakDays);
    const syncedBest = Math.max(profile.bestStreak, tgStats.bestStreak);
    const syncedPoints = Math.max(profile.seasonPoints, tgStats.totalMsgs);
    if (
      syncedXp !== profile.xp ||
      syncedStreak !== profile.streak ||
      syncedBest !== profile.bestStreak ||
      syncedPoints !== profile.seasonPoints
    ) {
      const [updated] = await db
        .update(arenaProfiles)
        .set({
          xp: syncedXp,
          streak: syncedStreak,
          bestStreak: syncedBest,
          seasonPoints: syncedPoints,
          updatedAt: new Date(),
        })
        .where(eq(arenaProfiles.userUid, userUid))
        .returning();
      if (updated) profile = updated;
    }
  }

  const tierInfo = computeTier(profile.xp);
  if (profile.arenaTier !== tierInfo.tier) {
    await db
      .update(arenaProfiles)
      .set({ arenaTier: tierInfo.tier, updatedAt: new Date() })
      .where(eq(arenaProfiles.userUid, userUid));
    profile.arenaTier = tierInfo.tier;
  }
  return { ...profile, tierInfo, tgStats };
}

const SHOP_ITEMS = [
  {
    key: 'badge_legend',
    name: 'Legend Crown Badge',
    type: 'badge',
    cost: 1500,
    description: 'Exclusive crown badge for elite competitors',
  },
  {
    key: 'badge_diamond',
    name: 'Diamond Spark Badge',
    type: 'badge',
    cost: 800,
    description: 'Shining diamond badge for top grinders',
  },
  {
    key: 'theme_gold',
    name: 'Gold Luxury Theme',
    type: 'theme',
    cost: 1200,
    description: 'Gold and obsidian dark mode palette',
  },
  {
    key: 'theme_cyber',
    name: 'Neon Cyber Theme',
    type: 'theme',
    cost: 1000,
    description: 'Futuristic glowing cyan and navy theme',
  },
  {
    key: 'badge_veteran',
    name: 'Arena Veteran Badge',
    type: 'badge',
    cost: 400,
    description: 'Classic seasoned participant badge',
  },
];

export function registerArenaRoutes(app: express.Express) {
  const mutationLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'arena_mutation',
  });

  // 1. Get Arena Profile & Stats
  app.get('/api/arena/profile', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const controls = await getEcosystemControls();

      const [userProfile] = await db.select().from(profiles).where(eq(profiles.uid, userUid)).limit(1);
      const [topGroupRow] = await db
        .select({ id: groups.id, title: groups.title })
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(1);
      const [unlockedBadges] = await db
        .select({ cnt: sql<number>`COUNT(*) FILTER (WHERE unlocked_at IS NOT NULL)::int` })
        .from(arenaAchievements)
        .where(eq(arenaAchievements.userUid, userUid));
      const [rankStats] = await db
        .select({
          totalUsers: sql<number>`COUNT(*)::int`,
          higherUsers: sql<number>`COUNT(*) FILTER (WHERE xp > ${arena.xp})::int`,
        })
        .from(arenaProfiles);
      const totalArenaUsers = Math.max(1, Number(rankStats?.totalUsers ?? 1));
      const percentileNum = Math.max(
        1,
        Math.min(100, Math.ceil(((Number(rankStats?.higherUsers ?? 0) + 1) / totalArenaUsers) * 100))
      );

      res.json({
        ok: true,
        arenaEnabled: controls.features.krishArena,
        profile: {
          ...arena,
          coins: arena.tgStats.coins,
          telegramUserId: arena.tgStats.telegramUserId,
          globalRank: arena.tgStats.globalRank,
          streakFreezes: arena.tgStats.streakFreezes,
          displayName: userProfile?.displayName || 'Krish Competitor',
          photoUrl: userProfile?.photoUrl || null,
          email: userProfile?.email || '',
        },
        wrapped2026: {
          totalMessagesRecorded: arena.tgStats.totalMsgs || arena.seasonPoints,
          favoriteGroup: topGroupRow?.title || 'No Active Group Yet',
          favoriteGroupId: topGroupRow?.id ?? null,
          peakMonth: new Date().toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
          rankPercentile: `Top ${percentileNum}%`,
          badgeCount: Number(unlockedBadges?.cnt ?? 0),
        },
      });
    } catch (err) {
      console.error('Arena profile load failed:', err);
      res.status(500).json({ error: 'Unable to load Arena profile.' });
    }
  });

  // 2. Public Profile
  app.get('/api/arena/public/:uid', async (req, res) => {
    try {
      const uid = req.params.uid;
      const [targetUser] = await db.select().from(profiles).where(eq(profiles.uid, uid)).limit(1);
      if (!targetUser) {
        res.status(404).json({ error: 'Competitor profile not found.' });
        return;
      }
      const arena = await getOrCreateArenaProfile(uid);
      res.json({
        ok: true,
        profile: {
          displayName: targetUser.displayName,
          photoUrl: targetUser.photoUrl,
          arenaTier: arena.arenaTier,
          xp: arena.xp,
          coins: arena.tgStats.coins,
          streak: arena.streak,
          bestStreak: arena.bestStreak,
          equippedBadge: arena.equippedBadge,
          equippedTheme: arena.equippedTheme,
          tierInfo: arena.tierInfo,
        },
      });
    } catch (err) {
      console.error('Public profile load failed:', err);
      res.status(500).json({ error: 'Unable to load public profile.' });
    }
  });

  // 3. Customize Profile
  app.post('/api/arena/profile/customize', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const schema = z.object({
      equippedBadge: z.string().min(2).max(64).optional(),
      equippedTheme: z.string().min(2).max(64).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customization.' });
      return;
    }
    try {
      const userUid = req.profile!.uid;
      await getOrCreateArenaProfile(userUid);
      const updates: { equippedBadge?: string; equippedTheme?: string; updatedAt: Date } = {
        updatedAt: new Date(),
      };
      if (parsed.data.equippedBadge) updates.equippedBadge = parsed.data.equippedBadge;
      if (parsed.data.equippedTheme) updates.equippedTheme = parsed.data.equippedTheme;

      await db.update(arenaProfiles).set(updates).where(eq(arenaProfiles.userUid, userUid));
      const arena = await getOrCreateArenaProfile(userUid);
      res.json({ ok: true, profile: arena });
    } catch (err) {
      console.error('Customize profile failed:', err);
      res.status(500).json({ error: 'Unable to save profile customization.' });
    }
  });

  // 4. On Your Radar (Group Activity)
  app.get('/api/arena/radar', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const verifiedGroups = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(10);

      const radarGroups = verifiedGroups.map((g, idx) => ({
        id: g.id,
        title: g.title,
        username: g.username,
        telegramChatId: g.telegramChatId,
        memberCount: g.memberCount,
        allTimeScore: Number(g.allTimeScore),
        rank: g.allTimeRank ?? idx + 1,
        rankDelta: g.previousAllTimeRank && g.allTimeRank ? g.previousAllTimeRank - g.allTimeRank : 0,
        isAdmin: g.botStatus === 'administrator',
        dailyGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
        progressPct: Math.min(100, Math.round((Number(g.allTimeScore) / 2500) * 100)),
      }));

      res.json({ ok: true, groups: radarGroups });
    } catch (err) {
      console.error('Radar groups failed:', err);
      res.status(500).json({ error: 'Unable to load group radar.' });
    }
  });

  // 5. Daily and Weekly Missions (Dynamic Admin-Configurable + Real Progress Sync)
  app.get('/api/arena/missions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const todayKey = new Date().toISOString().slice(0, 10);
      const controls = await getEcosystemControls();
      const tgStats = await getLinkedTelegramStats(userUid);
      const arena = await getOrCreateArenaProfile(userUid);

      const missionConfigs = controls.missions.filter((m) => m.enabled);

      // Compute real live progress for each mission key
      const progressByKey: Record<string, number> = {
        daily_spark: tgStats.todayMsgs,
        streak_keeper: Math.max(tgStats.streakDays, arena.streak),
        weekly_grinder: tgStats.weekMsgs,
        community_explorer: tgStats.groupsCount,
        weekly_chest: tgStats.totalMsgs,
      };

      for (const dm of missionConfigs) {
        const liveProgress = Math.max(0, Math.round(progressByKey[dm.key] ?? 0));
        await db
          .insert(arenaMissions)
          .values({
            userUid,
            missionKey: dm.key,
            periodKey: todayKey,
            progress: liveProgress,
            target: dm.target,
            completed: liveProgress >= dm.target,
            claimed: false,
          })
          .onConflictDoUpdate({
            target: [arenaMissions.userUid, arenaMissions.missionKey, arenaMissions.periodKey],
            set: {
              target: dm.target,
              progress: sql`GREATEST(${arenaMissions.progress}, ${liveProgress})`,
              completed: sql`(${arenaMissions.progress} >= ${dm.target} OR ${liveProgress} >= ${dm.target})`,
              updatedAt: new Date(),
            },
          });
      }

      const rows = await db
        .select()
        .from(arenaMissions)
        .where(and(eq(arenaMissions.userUid, userUid), eq(arenaMissions.periodKey, todayKey)));

      const mapped = missionConfigs.map((dm) => {
        const found = rows.find((r) => r.missionKey === dm.key);
        const progress = found?.progress ?? (progressByKey[dm.key] ?? 0);
        return {
          key: dm.key,
          label: dm.label,
          desc: dm.desc,
          target: dm.target,
          reward: dm.rewardXp,
          rewardCoins: dm.rewardCoins,
          progress,
          completed: found?.completed ?? progress >= dm.target,
          claimed: found?.claimed ?? false,
        };
      });

      res.json({
        ok: true,
        linkedTelegram: Boolean(tgStats.telegramUserId),
        missions: mapped,
      });
    } catch (err) {
      console.error('Missions load failed:', err);
      res.status(500).json({ error: 'Unable to load missions.' });
    }
  });

  // Claim Mission Reward (Atomic Anti-Duplicate Claim + Dynamic Admin Rewards)
  app.post('/api/arena/missions/:key/claim', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const missionKey = req.params.key;
    const userUid = req.profile!.uid;
    const todayKey = new Date().toISOString().slice(0, 10);

    try {
      const controls = await getEcosystemControls();
      const cfg = controls.missions.find((m) => m.key === missionKey && m.enabled);
      if (!cfg) {
        res.status(400).json({ error: 'Mission is unavailable or disabled.' });
        return;
      }

      // Atomic conditional claim guard prevents duplicate claims under race conditions
      const claimedRows = await db
        .update(arenaMissions)
        .set({ claimed: true, completed: true, updatedAt: new Date() })
        .where(
          and(
            eq(arenaMissions.userUid, userUid),
            eq(arenaMissions.missionKey, missionKey),
            eq(arenaMissions.periodKey, todayKey),
            eq(arenaMissions.claimed, false),
            sql`${arenaMissions.progress} >= ${arenaMissions.target}`
          )
        )
        .returning();

      if (claimedRows.length === 0) {
        const [existing] = await db
          .select()
          .from(arenaMissions)
          .where(
            and(
              eq(arenaMissions.userUid, userUid),
              eq(arenaMissions.missionKey, missionKey),
              eq(arenaMissions.periodKey, todayKey)
            )
          )
          .limit(1);
        res.status(400).json({
          error: existing?.claimed
            ? 'Mission reward already claimed today.'
            : 'Mission target not yet reached.',
        });
        return;
      }

      const arena = await getOrCreateArenaProfile(userUid);
      const rewardXp = cfg.rewardXp;
      const newXp = arena.xp + rewardXp;
      const newTier = computeTier(newXp).tier;

      await db
        .update(arenaProfiles)
        .set({ xp: newXp, arenaTier: newTier, updatedAt: new Date() })
        .where(eq(arenaProfiles.userUid, userUid));

      await db.insert(arenaXpLedger).values({
        userUid,
        amount: rewardXp,
        source: 'mission_claim',
        description: `Claimed reward for mission: ${cfg.label}`,
      });

      res.json({ ok: true, rewardXp, rewardCoins: cfg.rewardCoins, newXp, newTier });
    } catch (err) {
      console.error('Mission claim failed:', err);
      res.status(500).json({ error: 'Unable to claim mission reward.' });
    }
  });

  // 6. Trophy Case / Achievements (Synced with Real Telegram & Arena Stats)
  app.get('/api/arena/achievements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const tgStats = arena.tgStats;

      const [refCountRes, ledgerXpRes] = await Promise.all([
        db
          .select({ cnt: sql<number>`COUNT(*)::int` })
          .from(arenaReferrals)
          .where(eq(arenaReferrals.referrerUid, userUid)),
        db
          .select({
            missionXp: sql<number>`COALESCE(SUM(amount) FILTER (WHERE source = 'mission_claim'), 0)::int`,
          })
          .from(arenaXpLedger)
          .where(eq(arenaXpLedger.userUid, userUid)),
      ]);

      const referrals = Number(refCountRes[0]?.cnt ?? 0);
      const missionXp = Number(ledgerXpRes[0]?.missionXp ?? 0);

      const list = [
        {
          key: 'first_spark',
          title: 'First Spark',
          desc: 'Accumulate 100 lifetime messages',
          target: 100,
          live: tgStats.totalMsgs,
        },
        {
          key: 'chatterbox',
          title: 'Chatterbox',
          desc: 'Reach 2,500 total messages',
          target: 2500,
          live: tgStats.totalMsgs,
        },
        {
          key: 'legend_voice',
          title: 'Legend Voice',
          desc: 'Reach 10,000 total messages',
          target: 10000,
          live: tgStats.totalMsgs,
        },
        {
          key: 'seven_day_flame',
          title: '7-Day Flame',
          desc: 'Maintain a 7-day active streak',
          target: 7,
          live: Math.max(arena.bestStreak, tgStats.bestStreak),
        },
        {
          key: 'unstoppable_month',
          title: 'Unstoppable Month',
          desc: 'Maintain a 30-day streak',
          target: 30,
          live: Math.max(arena.bestStreak, tgStats.bestStreak),
        },
        {
          key: 'group_champion',
          title: 'Group Champion',
          desc: 'Lead an active group leaderboard',
          target: 1,
          live: tgStats.isTopGroupLeader ? 1 : 0,
        },
        {
          key: 'pool_backer',
          title: 'Pool Backer',
          desc: 'Support an eligible group pool',
          target: 1,
          live: tgStats.hasPoolContribution ? 1 : 0,
        },
        {
          key: 'community_builder',
          title: 'Community Builder',
          desc: 'Successfully refer a friend',
          target: 1,
          live: referrals,
        },
        {
          key: 'mission_hunter',
          title: 'Mission Hunter',
          desc: 'Accumulate 100 mission XP',
          target: 100,
          live: missionXp,
        },
      ];

      for (const item of list) {
        const unlockedNow = item.live >= item.target;
        await db
          .insert(arenaAchievements)
          .values({
            userUid,
            achievementKey: item.key,
            progress: Math.min(item.target, item.live),
            target: item.target,
            unlockedAt: unlockedNow ? new Date() : null,
          })
          .onConflictDoUpdate({
            target: [arenaAchievements.userUid, arenaAchievements.achievementKey],
            set: {
              progress: sql`GREATEST(${arenaAchievements.progress}, ${Math.min(item.target, item.live)})`,
              unlockedAt: unlockedNow
                ? sql`COALESCE(${arenaAchievements.unlockedAt}, NOW())`
                : arenaAchievements.unlockedAt,
            },
          });
      }

      const rows = await db
        .select()
        .from(arenaAchievements)
        .where(eq(arenaAchievements.userUid, userUid));
      const mapped = list.map((item) => {
        const found = rows.find((r) => r.achievementKey === item.key);
        const progress = found?.progress ?? Math.min(item.target, item.live);
        const unlocked = progress >= item.target;
        return {
          key: item.key,
          title: item.title,
          desc: item.desc,
          target: item.target,
          progress,
          unlocked,
          unlockedAt: found?.unlockedAt ?? null,
        };
      });

      res.json({ ok: true, achievements: mapped });
    } catch (err) {
      console.error('Achievements load failed:', err);
      res.status(500).json({ error: 'Unable to load achievements.' });
    }
  });

  // 7. Live Rivals Comparison (±2 rank neighbors from real PostgreSQL)
  app.get('/api/arena/rivals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const pool = createPool();

      if (arena.tgStats.telegramUserId) {
        const neighbors = await pool.query<{
          telegram_user_id: string;
          first_name: string | null;
          username: string | null;
          xp: number;
          level: number;
          coins: number;
          pos: number;
        }>(
          `WITH ranked AS (
             SELECT telegram_user_id, first_name, username, xp, level, coins,
                    ROW_NUMBER() OVER (ORDER BY xp DESC, coins DESC)::int AS pos
             FROM tg_user_profiles
           ),
           me AS (SELECT pos FROM ranked WHERE telegram_user_id = $1)
           SELECT r.* FROM ranked r, me
           WHERE r.pos BETWEEN GREATEST(1, me.pos - 2) AND me.pos + 2
           ORDER BY r.pos ASC`,
          [arena.tgStats.telegramUserId]
        );
        if (neighbors.rows.length > 0) {
          res.json({
            ok: true,
            source: 'telegram_global',
            myXp: arena.xp,
            rivals: neighbors.rows.map((r) => ({
              rank: Number(r.pos),
              id: r.telegram_user_id,
              displayName: r.first_name || (r.username ? `@${r.username}` : `User ${r.telegram_user_id}`),
              username: r.username,
              xp: Number(r.xp),
              level: Number(r.level),
              isSelf: r.telegram_user_id === arena.tgStats.telegramUserId,
              xpGap: Number(r.xp) - arena.tgStats.tgXp,
            })),
          });
          return;
        }
      }

      const arenaNeighbors = await pool.query<{
        user_uid: string;
        display_name: string;
        xp: number;
        arena_tier: string;
        pos: number;
      }>(
        `WITH ranked AS (
           SELECT ap.user_uid, COALESCE(NULLIF(p.display_name, ''), 'Competitor') AS display_name,
                  ap.xp, ap.arena_tier,
                  ROW_NUMBER() OVER (ORDER BY ap.xp DESC, ap.season_points DESC)::int AS pos
           FROM arena_profiles ap
           LEFT JOIN profiles p ON p.uid = ap.user_uid
         ),
         me AS (SELECT pos FROM ranked WHERE user_uid = $1)
         SELECT r.* FROM ranked r, me
         WHERE r.pos BETWEEN GREATEST(1, me.pos - 2) AND me.pos + 2
         ORDER BY r.pos ASC`,
        [userUid]
      );

      res.json({
        ok: true,
        source: 'arena_network',
        myXp: arena.xp,
        rivals: arenaNeighbors.rows.map((r) => ({
          rank: Number(r.pos),
          id: r.user_uid,
          displayName: r.display_name,
          username: null,
          xp: Number(r.xp),
          level: Math.floor(Number(r.xp) / 250) + 1,
          isSelf: r.user_uid === userUid,
          xpGap: Number(r.xp) - arena.xp,
        })),
      });
    } catch (err) {
      console.error('Arena rivals failed:', err);
      res.status(500).json({ error: 'Unable to load rivals.' });
    }
  });

  // 8. Competitive Seasons List
  app.get('/api/arena/seasons', async (_req, res) => {
    try {
      const seasonsList = await db
        .select()
        .from(tgSeasons)
        .orderBy(desc(tgSeasons.seasonNumber))
        .limit(12);
      res.json({
        ok: true,
        seasons: seasonsList.map((s) => ({
          id: s.id,
          seasonNumber: s.seasonNumber,
          title: s.title,
          status: s.status,
          startedAt: s.startedAt,
          endedAt: s.endedAt,
          hallOfFame: s.hallOfFameJson ?? [],
        })),
      });
    } catch (err) {
      console.error('Arena seasons load failed:', err);
      res.status(500).json({ error: 'Unable to load competitive seasons.' });
    }
  });

  // 9. Streak Protection Purchase / Rescue
  app.post('/api/arena/streak-freeze', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const schema = z.object({ action: z.enum(['buy', 'rescue']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Action must be "buy" or "rescue".' });
      return;
    }
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const tgId = arena.tgStats.telegramUserId;
      if (!tgId) {
        res.status(400).json({
          error: 'Link your Telegram ID in Profile Settings or run /streakfreeze in Telegram first.',
        });
        return;
      }

      const pool = createPool();
      const controls = await getEcosystemControls();
      const todayKey = new Date().toISOString().slice(0, 10);

      await pool.query(
        `INSERT INTO user_arena_rewards_state (telegram_user_id, streak_freezes, referral_code)
         VALUES ($1, 1, $2) ON CONFLICT (telegram_user_id) DO NOTHING`,
        [tgId, `KRISH${tgId.slice(-6)}`]
      );

      if (parsed.data.action === 'buy') {
        const cost = controls.rewards.streakFreezeCoinCost;
        const coinUpd = await pool.query<{ coins: number }>(
          `UPDATE tg_user_profiles SET coins = coins - $2, updated_at = NOW()
           WHERE telegram_user_id = $1 AND coins >= $2
           RETURNING coins`,
          [tgId, cost]
        );
        if (coinUpd.rows.length === 0) {
          res.status(400).json({ error: `Insufficient Telegram coins. Need ${cost} coins.` });
          return;
        }
        const st = await pool.query<{ streak_freezes: number }>(
          `UPDATE user_arena_rewards_state SET streak_freezes = streak_freezes + 1, updated_at = NOW()
           WHERE telegram_user_id = $1 RETURNING streak_freezes`,
          [tgId]
        );
        res.json({
          ok: true,
          streakFreezes: Number(st.rows[0]?.streak_freezes ?? 1),
          coins: Number(coinUpd.rows[0].coins),
        });
        return;
      }

      const freezeUpd = await pool.query<{ streak_freezes: number }>(
        `UPDATE user_arena_rewards_state
         SET streak_freezes = streak_freezes - 1, last_streak_rescue_date = $2, updated_at = NOW()
         WHERE telegram_user_id = $1
           AND streak_freezes > 0
           AND (last_streak_rescue_date IS NULL OR last_streak_rescue_date <> $2)
         RETURNING streak_freezes`,
        [tgId, todayKey]
      );
      if (freezeUpd.rows.length === 0) {
        res.status(400).json({
          error: 'Either no Streak Freezes remain or you already rescued your streak today.',
        });
        return;
      }
      const restored = Math.max(1, arena.streak);
      await pool.query(
        `UPDATE tg_user_profiles SET streak_days = GREATEST(streak_days, 1), last_daily_date = $2, updated_at = NOW()
         WHERE telegram_user_id = $1`,
        [tgId, todayKey]
      );
      res.json({
        ok: true,
        streakFreezes: Number(freezeUpd.rows[0].streak_freezes),
        restoredStreak: restored,
      });
    } catch (err) {
      console.error('Streak freeze action failed:', err);
      res.status(500).json({ error: 'Unable to process Streak Protection action.' });
    }
  });

  // 10. XP Vault and Rewards Shop
  app.get('/api/arena/shop', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const purchases = await db
        .select()
        .from(arenaShopPurchases)
        .where(eq(arenaShopPurchases.userUid, userUid));
      const ledger = await db
        .select()
        .from(arenaXpLedger)
        .where(eq(arenaXpLedger.userUid, userUid))
        .orderBy(desc(arenaXpLedger.createdAt))
        .limit(20);

      const items = SHOP_ITEMS.map((item) => ({
        ...item,
        purchased: purchases.some((p) => p.itemKey === item.key),
      }));

      res.json({
        ok: true,
        xp: arena.xp,
        items,
        purchases,
        ledger,
      });
    } catch (err) {
      console.error('Shop load failed:', err);
      res.status(500).json({ error: 'Unable to load rewards shop.' });
    }
  });

  app.post('/api/arena/shop/buy', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const schema = z.object({ itemKey: z.string().min(2).max(64) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid shop item key.' });
      return;
    }

    try {
      const userUid = req.profile!.uid;
      const item = SHOP_ITEMS.find((i) => i.key === parsed.data.itemKey);
      if (!item) {
        res.status(404).json({ error: 'Shop item not found.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(arenaShopPurchases)
        .where(and(eq(arenaShopPurchases.userUid, userUid), eq(arenaShopPurchases.itemKey, item.key)))
        .limit(1);

      if (existing) {
        res.status(400).json({ error: 'You already own this reward item.' });
        return;
      }

      // Atomic conditional XP deduction
      const updatedProfiles = await db
        .update(arenaProfiles)
        .set({ xp: sql`${arenaProfiles.xp} - ${item.cost}`, updatedAt: new Date() })
        .where(and(eq(arenaProfiles.userUid, userUid), sql`${arenaProfiles.xp} >= ${item.cost}`))
        .returning();

      if (updatedProfiles.length === 0) {
        const arena = await getOrCreateArenaProfile(userUid);
        res
          .status(400)
          .json({ error: `Insufficient XP. You need ${item.cost} XP (Current: ${arena.xp} XP).` });
        return;
      }

      await db.insert(arenaShopPurchases).values({
        userUid,
        itemKey: item.key,
        itemType: item.type,
        costXp: item.cost,
      });

      await db.insert(arenaXpLedger).values({
        userUid,
        amount: -item.cost,
        source: 'shop_purchase',
        description: `Purchased reward: ${item.name}`,
      });

      res.json({ ok: true, newXp: updatedProfiles[0].xp, item });
    } catch (err) {
      console.error('Shop purchase failed:', err);
      res.status(500).json({ error: 'Unable to complete purchase.' });
    }
  });

  // 11. Arena Game Reward (/topgame or /hangman)
  app.post('/api/arena/game/play', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const schema = z.object({
      gameType: z.enum(['topgame', 'hangman']),
      score: z.number().int().min(0).max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid game score payload.' });
      return;
    }

    try {
      const userUid = req.profile!.uid;
      const controls = await getEcosystemControls();
      const earnedXp = Math.min(120, parsed.data.score * 5 + controls.rewards.gameBaseXp);

      const arena = await getOrCreateArenaProfile(userUid);
      const newXp = arena.xp + earnedXp;
      const newTier = computeTier(newXp).tier;

      await db
        .update(arenaProfiles)
        .set({ xp: newXp, arenaTier: newTier, updatedAt: new Date() })
        .where(eq(arenaProfiles.userUid, userUid));

      await db.insert(arenaXpLedger).values({
        userUid,
        amount: earnedXp,
        source: 'game_reward',
        description: `Won arena session (${parsed.data.gameType})`,
      });

      res.json({ ok: true, earnedXp, newXp, newTier });
    } catch (err) {
      console.error('Game play reward failed:', err);
      res.status(500).json({ error: 'Unable to record game reward.' });
    }
  });

  // 12. DB-Grounded AI Season Recap (Respects Admin AI Controls & Quotas)
  app.post('/api/arena/ai-recap', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const report = await buildVerifiedAiInsightsReport({
        telegramUserId: arena.tgStats.telegramUserId,
        generateNarrative: true,
        actorUid: req.user?.uid ?? userUid,
      });

      res.json({
        ok: true,
        model: report.model || 'verified-db-engine',
        source: report.source,
        quota: report.quota,
        recap: report.narrative,
        insights: report.insights,
      });
    } catch (err) {
      console.error('AI recap failed:', err);
      res.status(502).json({ error: 'AI recap service is currently unavailable.' });
    }
  });
}
