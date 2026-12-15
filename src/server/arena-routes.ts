import express from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import { db } from '../db/index.ts';
import {
  arenaAchievements,
  arenaMissions,
  arenaProfiles,
  arenaReferrals,
  arenaShopPurchases,
  arenaXpLedger,
  groups,
  profiles,
} from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { generateContentWithFallback } from './ai-telemetry.ts';
import { createRateLimiter } from './platform-routes.ts';

function computeTier(xp: number): { tier: string; nextTier: string; minXp: number; maxXp: number; progressPct: number } {
  if (xp >= 10000) return { tier: 'Legend', nextTier: 'Max Legend', minXp: 10000, maxXp: 15000, progressPct: 100 };
  if (xp >= 5000) return { tier: 'Diamond', nextTier: 'Legend', minXp: 5000, maxXp: 10000, progressPct: Math.round(((xp - 5000) / 5000) * 100) };
  if (xp >= 2500) return { tier: 'Platinum', nextTier: 'Diamond', minXp: 2500, maxXp: 5000, progressPct: Math.round(((xp - 2500) / 2500) * 100) };
  if (xp >= 1200) return { tier: 'Gold', nextTier: 'Platinum', minXp: 1200, maxXp: 2500, progressPct: Math.round(((xp - 1200) / 1300) * 100) };
  if (xp >= 500) return { tier: 'Silver', nextTier: 'Gold', minXp: 500, maxXp: 1200, progressPct: Math.round(((xp - 500) / 700) * 100) };
  return { tier: 'Bronze', nextTier: 'Silver', minXp: 0, maxXp: 500, progressPct: Math.round((xp / 500) * 100) };
}

async function getOrCreateArenaProfile(userUid: string) {
  let [profile] = await db.select().from(arenaProfiles).where(eq(arenaProfiles.userUid, userUid)).limit(1);
  if (!profile) {
    const [created] = await db
      .insert(arenaProfiles)
      .values({
        userUid,
        arenaTier: 'Bronze',
        xp: 250,
        seasonPoints: 120,
        streak: 3,
        bestStreak: 7,
        equippedBadge: '🔥 First Spark',
        equippedTheme: 'Dark Obsidian',
      })
      .returning();
    profile = created;
  }
  const tierInfo = computeTier(profile.xp);
  if (profile.arenaTier !== tierInfo.tier) {
    await db.update(arenaProfiles).set({ arenaTier: tierInfo.tier, updatedAt: new Date() }).where(eq(arenaProfiles.userUid, userUid));
    profile.arenaTier = tierInfo.tier;
  }
  return { ...profile, tierInfo };
}

const SHOP_ITEMS = [
  { key: 'badge_legend', name: '👑 Legend Crown Badge', type: 'badge', cost: 1500, description: 'Exclusive crown badge for elite competitors' },
  { key: 'badge_diamond', name: '💎 Diamond Spark Badge', type: 'badge', cost: 800, description: 'Shining diamond badge for top grinders' },
  { key: 'theme_gold', name: '🟡 Gold Luxury Theme', type: 'theme', cost: 1200, description: 'Gold and obsidian dark mode palette' },
  { key: 'theme_cyber', name: '⚡ Neon Cyber Theme', type: 'theme', cost: 1000, description: 'Futuristic glowing cyan and navy theme' },
  { key: 'badge_veteran', name: '🛡️ Arena Veteran Badge', type: 'badge', cost: 400, description: 'Classic seasoned participant badge' },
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

      // Fetch real user profile & live DB metrics for wrapped2026
      const [userProfile] = await db.select().from(profiles).where(eq(profiles.uid, userUid)).limit(1);
      const [topGroupRow] = await db
        .select({ title: groups.title })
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
      const percentileNum = Math.max(1, Math.min(100, Math.ceil(((Number(rankStats?.higherUsers ?? 0) + 1) / totalArenaUsers) * 100)));

      res.json({
        ok: true,
        profile: {
          ...arena,
          displayName: userProfile?.displayName || 'Krish Competitor',
          photoUrl: userProfile?.photoUrl || null,
          email: userProfile?.email || '',
        },
        wrapped2026: {
          totalMessagesEstimated: arena.seasonPoints,
          favoriteGroup: topGroupRow?.title || 'No Active Group Yet',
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
          streak: arena.streak,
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
      const updates: Record<string, any> = { updatedAt: new Date() };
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
  app.get('/api/arena/radar', requireAuth, async (req: AuthRequest, res) => {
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
        rank: idx + 1,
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

  // 5. Daily and Weekly Missions
  app.get('/api/arena/missions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const todayKey = new Date().toISOString().slice(0, 10);

      const defaultMissions = [
        { key: 'daily_spark', label: 'Daily Spark', desc: 'Send 10 messages in verified groups', target: 10, reward: 50 },
        { key: 'streak_keeper', label: 'Streak Keeper', desc: 'Maintain a 3-day active streak', target: 3, reward: 100 },
        { key: 'weekly_grinder', label: 'Weekly Grinder', desc: 'Reach 100 total messages this week', target: 100, reward: 250 },
        { key: 'community_explorer', label: 'Community Explorer', desc: 'Participate in 2+ tracked groups', target: 2, reward: 150 },
        { key: 'weekly_chest', label: 'Weekly Arena Chest', desc: 'Complete all missions to unlock bonus XP', target: 4, reward: 500 },
      ];

      for (const dm of defaultMissions) {
        await db
          .insert(arenaMissions)
          .values({
            userUid,
            missionKey: dm.key,
            periodKey: todayKey,
            progress: 0,
            target: dm.target,
            completed: false,
            claimed: false,
          })
          .onConflictDoNothing();
      }

      const rows = await db.select().from(arenaMissions).where(and(eq(arenaMissions.userUid, userUid), eq(arenaMissions.periodKey, todayKey)));

      const mapped = defaultMissions.map((dm) => {
        const found = rows.find((r) => r.missionKey === dm.key);
        return {
          ...dm,
          progress: found?.progress ?? 0,
          completed: found?.completed ?? (found ? found.progress >= dm.target : false),
          claimed: found?.claimed ?? false,
        };
      });

      res.json({ ok: true, missions: mapped });
    } catch (err) {
      console.error('Missions load failed:', err);
      res.status(500).json({ error: 'Unable to load missions.' });
    }
  });

  // Claim Mission Reward
  app.post('/api/arena/missions/:key/claim', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const missionKey = req.params.key;
    const userUid = req.profile!.uid;
    const todayKey = new Date().toISOString().slice(0, 10);

    const rewardsMap: Record<string, number> = {
      daily_spark: 50,
      streak_keeper: 100,
      weekly_grinder: 250,
      community_explorer: 150,
      weekly_chest: 500,
    };

    const rewardXp = rewardsMap[missionKey];
    if (!rewardXp) {
      res.status(400).json({ error: 'Invalid mission key.' });
      return;
    }

    try {
      const [mission] = await db
        .select()
        .from(arenaMissions)
        .where(and(eq(arenaMissions.userUid, userUid), eq(arenaMissions.missionKey, missionKey), eq(arenaMissions.periodKey, todayKey)))
        .limit(1);

      if (!mission || mission.progress < mission.target) {
        res.status(400).json({ error: 'Mission target not yet reached.' });
        return;
      }
      if (mission.claimed) {
        res.status(400).json({ error: 'Mission reward already claimed.' });
        return;
      }

      // Mark claimed
      await db
        .update(arenaMissions)
        .set({ claimed: true, completed: true, updatedAt: new Date() })
        .where(eq(arenaMissions.id, mission.id));

      // Add XP transaction safely
      const arena = await getOrCreateArenaProfile(userUid);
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
        description: `Claimed reward for mission: ${missionKey}`,
      });

      res.json({ ok: true, rewardXp, newXp, newTier });
    } catch (err) {
      console.error('Mission claim failed:', err);
      res.status(500).json({ error: 'Unable to claim mission reward.' });
    }
  });

  // 6. Trophy Case / Achievements
  app.get('/api/arena/achievements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const list = [
        { key: 'first_spark', title: 'First Spark', desc: 'Accumulate 100 lifetime messages', target: 100 },
        { key: 'chatterbox', title: 'Chatterbox', desc: 'Reach 2,500 total messages', target: 2500 },
        { key: 'legend_voice', title: 'Legend Voice', desc: 'Reach 10,000 total messages', target: 10000 },
        { key: 'seven_day_flame', title: '7-Day Flame', desc: 'Maintain a 7-day active streak', target: 7 },
        { key: 'unstoppable_month', title: 'Unstoppable Month', desc: 'Maintain a 30-day streak', target: 30 },
        { key: 'group_champion', title: 'Group Champion', desc: 'Lead an active group leaderboard', target: 1 },
        { key: 'pool_backer', title: 'Pool Backer', desc: 'Support an eligible group pool', target: 1 },
        { key: 'community_builder', title: 'Community Builder', desc: 'Successfully refer a friend', target: 1 },
        { key: 'mission_hunter', title: 'Mission Hunter', desc: 'Accumulate 100 mission XP', target: 100 },
      ];

      for (const item of list) {
        await db
          .insert(arenaAchievements)
          .values({
            userUid,
            achievementKey: item.key,
            progress: 0,
            target: item.target,
            unlockedAt: null,
          })
          .onConflictDoNothing();
      }

      const rows = await db.select().from(arenaAchievements).where(eq(arenaAchievements.userUid, userUid));
      const mapped = list.map((item) => {
        const found = rows.find((r) => r.achievementKey === item.key);
        const progress = found?.progress ?? 0;
        const unlocked = progress >= item.target;
        return {
          ...item,
          progress,
          unlocked,
          unlockedAt: found?.unlockedAt ?? (unlocked ? new Date() : null),
        };
      });

      res.json({ ok: true, achievements: mapped });
    } catch (err) {
      console.error('Achievements load failed:', err);
      res.status(500).json({ error: 'Unable to load achievements.' });
    }
  });

  // 7. XP Vault and Rewards Shop
  app.get('/api/arena/shop', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userUid = req.profile!.uid;
      const arena = await getOrCreateArenaProfile(userUid);
      const purchases = await db.select().from(arenaShopPurchases).where(eq(arenaShopPurchases.userUid, userUid));
      const ledger = await db.select().from(arenaXpLedger).where(eq(arenaXpLedger.userUid, userUid)).orderBy(desc(arenaXpLedger.createdAt)).limit(20);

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

      const arena = await getOrCreateArenaProfile(userUid);
      if (arena.xp < item.cost) {
        res.status(400).json({ error: `Insufficient XP. You need ${item.cost} XP (Current: ${arena.xp} XP).` });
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

      // Deduct XP and record purchase
      const newXp = arena.xp - item.cost;
      await db.update(arenaProfiles).set({ xp: newXp, updatedAt: new Date() }).where(eq(arenaProfiles.userUid, userUid));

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

      res.json({ ok: true, newXp, item });
    } catch (err) {
      console.error('Shop purchase failed:', err);
      res.status(500).json({ error: 'Unable to complete purchase.' });
    }
  });

  // 8. Mini-Game Reward (/topgame or /hangman)
  app.post('/api/arena/game/play', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const schema = z.object({ gameType: z.enum(['topgame', 'hangman']), score: z.number().int().min(0).max(100) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid game score payload.' });
      return;
    }

    try {
      const userUid = req.profile!.uid;
      const earnedXp = Math.min(100, parsed.data.score * 5 + 25);

      const arena = await getOrCreateArenaProfile(userUid);
      const newXp = arena.xp + earnedXp;
      const newTier = computeTier(newXp).tier;

      await db.update(arenaProfiles).set({ xp: newXp, arenaTier: newTier, updatedAt: new Date() }).where(eq(arenaProfiles.userUid, userUid));

      await db.insert(arenaXpLedger).values({
        userUid,
        amount: earnedXp,
        source: 'game_reward',
        description: `Won arena mini-game session (${parsed.data.gameType})`,
      });

      res.json({ ok: true, earnedXp, newXp, newTier });
    } catch (err) {
      console.error('Game play reward failed:', err);
      res.status(500).json({ error: 'Unable to record game reward.' });
    }
  });

  // 9. AI Recap
  app.post('/api/arena/ai-recap', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const { response, model } = await generateContentWithFallback({
        ai,
        contents: 'Provide an energetic 3-sentence AI recap of the top Telegram group activity, praising active grinders and hyping up the competition for the current season.',
        channel: 'arena_recap',
        feature: 'season_recap',
        actorUid: req.user?.uid ?? null,
      });

      res.json({
        ok: true,
        model,
        recap: response.text || 'Group activity is thriving! Keep sending messages to claim the #1 leaderboard spot.',
      });
    } catch (err) {
      console.error('AI recap failed:', err);
      res.status(502).json({ error: 'AI recap service is currently unavailable.' });
    }
  });
}
