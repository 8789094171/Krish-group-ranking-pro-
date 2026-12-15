/**
 * KRISH GROUP RANKING PRO — Virtual Pet, Botanical Garden & Interactive Category Hubs
 * Real PostgreSQL persistence via system_settings + tg_user_profiles integration.
 * Supports: /pet, /adopt, /feed, /playpet, /petprofile, /garden, /plant, /harvest
 * Plus interactive inline panels for FunVerse, Games, Metaverse, Virtual Pet & Rewards.
 */

import crypto from 'crypto';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groups, systemSettings, tgUserProfiles } from '../db/schema.ts';
import type { BroadcastCommandMessage as TelegramMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import {
  buildUnicodeProgressBar,
  DECORATIVE_SEPARATOR,
  escapeReplyHtml,
  formatKawaiiCard,
  formatKawaiiErrorCard,
  formatKawaiiSuccessCard,
  KAWAII_FOOTER,
  sanitizeTelegramErrorReason,
} from './bot-reply-formatter.ts';
import { awardUserCoinsAndXp, ensureTgUserProfile } from './bot-ultimate-economy.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  sendTelegramMessage,
} from './telegram.ts';

export const PET_GARDEN_COMMAND_NAMES = new Set<string>([
  'pet',
  'adopt',
  'feed',
  'playpet',
  'petprofile',
  'garden',
  'plant',
  'harvest',
]);

export interface VirtualPetRecord {
  userId: string;
  name: string;
  species: 'bear' | 'cat' | 'fox' | 'bunny' | 'dragon';
  level: number;
  xp: number;
  hunger: number; // 0-100 (100 = full)
  happiness: number; // 0-100
  bond: number; // 0-100
  feedCount: number;
  playCount: number;
  lastFedAt: string | null;
  lastPlayedAt: string | null;
  adoptedAt: string;
  updatedAt: string;
}

export interface GardenPlotSlot {
  slot: number; // 1-4
  cropKey: 'clover' | 'starberry' | 'moonlotus' | 'goldenrose';
  plantedAt: number;
  readyAt: number;
}

export interface VirtualGardenRecord {
  userId: string;
  plots: GardenPlotSlot[];
  harvestedCount: number;
  totalCoinsEarned: number;
  updatedAt: string;
}

const PET_SPECIES_META: Record<
  VirtualPetRecord['species'],
  { emoji: string; label: string; title: string }
> = {
  bear: { emoji: '🐻', label: 'Mocha Bear', title: 'Cuddly Guardian Bear' },
  cat: { emoji: '🐱', label: 'Starlight Neko', title: 'Celestial Star Cat' },
  fox: { emoji: '🦊', label: 'Velvet Kitsune', title: 'Neon Tail Kitsune' },
  bunny: { emoji: '🐰', label: 'Cloud Bunny', title: 'Sakura Cloud Hopper' },
  dragon: { emoji: '🐉', label: 'Crystal Drake', title: 'Royal Violet Dragon' },
};

const CROP_CATALOG: Record<
  GardenPlotSlot['cropKey'],
  { emoji: string; name: string; growSeconds: number; rewardCoins: number; rewardXp: number }
> = {
  clover: { emoji: '🍀', name: 'Lucky Clover', growSeconds: 30, rewardCoins: 35, rewardXp: 15 },
  starberry: { emoji: '🍓', name: 'Starberry', growSeconds: 60, rewardCoins: 60, rewardXp: 25 },
  moonlotus: { emoji: '🌸', name: 'Moon Lotus', growSeconds: 90, rewardCoins: 95, rewardXp: 35 },
  goldenrose: { emoji: '🌹', name: 'Golden Rose', growSeconds: 120, rewardCoins: 140, rewardXp: 50 },
};

const ACTION_COOLDOWN_MS = 30_000;

function petSettingKey(userId: string): string {
  return `pet_profile:${userId}`;
}

function gardenSettingKey(userId: string): string {
  return `garden_plot:${userId}`;
}

export async function getVirtualPet(userId: string): Promise<VirtualPetRecord | null> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, petSettingKey(userId)))
    .limit(1);
  if (!row || !row.settingValue || typeof row.settingValue !== 'object') {
    return null;
  }
  const raw = row.settingValue as Partial<VirtualPetRecord>;
  if (!raw.name || !raw.species || !PET_SPECIES_META[raw.species]) {
    return null;
  }
  return {
    userId,
    name: raw.name,
    species: raw.species,
    level: Number(raw.level) || 1,
    xp: Number(raw.xp) || 0,
    hunger: Math.min(100, Math.max(0, Number(raw.hunger ?? 80))),
    happiness: Math.min(100, Math.max(0, Number(raw.happiness ?? 85))),
    bond: Math.min(100, Math.max(0, Number(raw.bond ?? 10))),
    feedCount: Number(raw.feedCount) || 0,
    playCount: Number(raw.playCount) || 0,
    lastFedAt: raw.lastFedAt || null,
    lastPlayedAt: raw.lastPlayedAt || null,
    adoptedAt: raw.adoptedAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

async function saveVirtualPet(pet: VirtualPetRecord): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      settingKey: petSettingKey(pet.userId),
      settingValue: pet,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: pet,
        updatedAt: new Date(),
      },
    });
}

export async function getVirtualGarden(userId: string): Promise<VirtualGardenRecord> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, gardenSettingKey(userId)))
    .limit(1);
  if (!row || !row.settingValue || typeof row.settingValue !== 'object') {
    return {
      userId,
      plots: [],
      harvestedCount: 0,
      totalCoinsEarned: 0,
      updatedAt: new Date().toISOString(),
    };
  }
  const raw = row.settingValue as Partial<VirtualGardenRecord>;
  return {
    userId,
    plots: Array.isArray(raw.plots) ? raw.plots : [],
    harvestedCount: Number(raw.harvestedCount) || 0,
    totalCoinsEarned: Number(raw.totalCoinsEarned) || 0,
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

async function saveVirtualGarden(garden: VirtualGardenRecord): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      settingKey: gardenSettingKey(garden.userId),
      settingValue: garden,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: garden,
        updatedAt: new Date(),
      },
    });
}

function buildAdoptSelectionCard(userName: string): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const text = formatKawaiiCard({
    theme: 'games',
    headerLabel: '୨୧ VIRTUAL PET SANCTUARY ୨୧',
    title: `Choose Your Companion, ${userName}!`,
    statusBadge: 'READY TO ADOPT',
    lines: [
      'Adopt an adorable persistent virtual pet synced to your PostgreSQL profile.',
      '🐻 <b>bear</b> — Mocha Bear · Cozy &amp; loyal guardian',
      '🐱 <b>cat</b> — Starlight Neko · Celestial kawaii companion',
      '🦊 <b>fox</b> — Velvet Kitsune · Playful neon-tail fox',
      '🐰 <b>bunny</b> — Cloud Bunny · Sakura lucky hopper',
      '🐉 <b>dragon</b> — Crystal Drake · Royal violet dragon',
    ],
    nextAction: 'Tap a species button below OR run /adopt <species> <name> (e.g. /adopt cat Mochi)',
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🐻 Bear', callback_data: 'pet:adopt:bear' },
        { text: '🐱 Cat', callback_data: 'pet:adopt:cat' },
        { text: '🦊 Fox', callback_data: 'pet:adopt:fox' },
      ],
      [
        { text: '🐰 Bunny', callback_data: 'pet:adopt:bunny' },
        { text: '🐉 Dragon', callback_data: 'pet:adopt:dragon' },
      ],
      [
        { text: '🌱 My Garden', callback_data: 'menu_cat:garden' },
        { text: '୨୧ Start Menu', callback_data: 'start_view' },
      ],
    ],
  };
  return { text, replyMarkup };
}

export function buildPetProfilePanel(
  pet: VirtualPetRecord,
  ownerName: string
): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const meta = PET_SPECIES_META[pet.species];
  const nextGoal = pet.level * 100;
  const pct = Math.min(100, Math.round(((pet.xp % 100) / 100) * 100));

  const text = formatKawaiiCard({
    theme: 'games',
    headerLabel: '୨୧ VIRTUAL PET PANEL ୨୧',
    title: `${meta.emoji} ${pet.name} (${meta.label})`,
    statusBadge: `LV.${pet.level}`,
    lines: [
      `Owner: <b>${escapeReplyHtml(ownerName)}</b> · Companion: <i>${escapeReplyHtml(meta.title)}</i>`,
      `XP: <b>${pet.xp.toLocaleString()}</b> / ${nextGoal} · <code>${buildUnicodeProgressBar(pct, 10)}</code>`,
      `Hunger: <code>${buildUnicodeProgressBar(pet.hunger, 8)}</code>`,
      `Happiness: <code>${buildUnicodeProgressBar(pet.happiness, 8)}</code>`,
      `Bond Score: <b>${pet.bond}/100</b> ♡ · Treats Fed: <b>${pet.feedCount}</b> · Playtimes: <b>${pet.playCount}</b>`,
    ],
    footer: `Adopted on ${pet.adoptedAt.slice(0, 10)}`,
    nextAction: 'Use /feed, /playpet, or tap an action button below to earn Coins & XP!',
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🥕 Feed Pet (+15🪙)', callback_data: 'pet:feed' },
        { text: '🎾 Play (+20🪙)', callback_data: 'pet:play' },
      ],
      [
        { text: '📋 Pet Profile', callback_data: 'pet:profile' },
        { text: '🌱 Botanical Garden', callback_data: 'menu_cat:garden' },
      ],
      [
        { text: '୨୧ Back to Start', callback_data: 'start_view' },
        { text: 'Close', callback_data: 'kui:close' },
      ],
    ],
  };
  return { text, replyMarkup };
}

export function buildGardenPanel(
  garden: VirtualGardenRecord,
  ownerName: string
): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const now = Date.now();
  const slotLines: string[] = [];
  let readyCount = 0;

  for (let slotNum = 1; slotNum <= 4; slotNum++) {
    const slot = garden.plots.find((p) => p.slot === slotNum);
    if (!slot) {
      slotLines.push(`Plot #${slotNum}: <i>Empty soil — ready to plant!</i>`);
      continue;
    }
    const meta = CROP_CATALOG[slot.cropKey];
    const totalMs = Math.max(1000, slot.readyAt - slot.plantedAt);
    const elapsedMs = Math.max(0, now - slot.plantedAt);
    const pct = Math.min(100, Math.round((elapsedMs / totalMs) * 100));
    const secsLeft = Math.max(0, Math.ceil((slot.readyAt - now) / 1000));
    if (secsLeft === 0) {
      readyCount += 1;
      slotLines.push(
        `Plot #${slotNum}: ${meta.emoji} <b>${meta.name}</b> — <b>✨ READY TO HARVEST (+${meta.rewardCoins} 🪙)</b>`
      );
    } else {
      slotLines.push(
        `Plot #${slotNum}: ${meta.emoji} <b>${meta.name}</b> — <code>${buildUnicodeProgressBar(pct, 8)}</code> (${secsLeft}s left)`
      );
    }
  }

  const text = formatKawaiiCard({
    theme: 'games',
    headerLabel: '୨୧ BOTANICAL GARDEN ୨୧',
    title: `${ownerName}'s Magic Garden`,
    statusBadge: `${garden.plots.length}/4 PLOTS · ${readyCount} READY`,
    lines: [
      ...slotLines,
      `Lifetime Harvests: <b>${garden.harvestedCount}</b> · Garden Earnings: <b>${garden.totalCoinsEarned.toLocaleString()} 🪙</b>`,
    ],
    nextAction: 'Plant with /plant <clover|starberry|moonlotus|goldenrose> or tap buttons below!',
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🍀 Clover (30s)', callback_data: 'garden:plant:clover' },
        { text: '🍓 Starberry (60s)', callback_data: 'garden:plant:starberry' },
      ],
      [
        { text: '🌸 Moon Lotus (90s)', callback_data: 'garden:plant:moonlotus' },
        { text: '🌹 Golden Rose (120s)', callback_data: 'garden:plant:goldenrose' },
      ],
      [
        { text: `🌾 Harvest Ready (${readyCount})`, callback_data: 'garden:harvest' },
        { text: '🔄 Refresh', callback_data: 'menu_cat:garden' },
      ],
      [
        { text: '🐻 Virtual Pet', callback_data: 'menu_cat:pet' },
        { text: '୨୧ Start Menu', callback_data: 'start_view' },
      ],
    ],
  };

  return { text, replyMarkup };
}

async function performAdoptPet(params: {
  user: NonNullable<TelegramMessage['from']>;
  speciesInput?: string;
  customName?: string;
}): Promise<{ ok: true; pet: VirtualPetRecord; created: boolean } | { ok: false; reason: string; solution: string }> {
  const userId = String(params.user.id);
  const existing = await getVirtualPet(userId);
  const speciesRaw = (params.speciesInput || 'bear').toLowerCase().trim();
  const aliasMap: Record<string, VirtualPetRecord['species']> = {
    bear: 'bear',
    mocha: 'bear',
    cat: 'cat',
    neko: 'cat',
    kitty: 'cat',
    fox: 'fox',
    kitsune: 'fox',
    bunny: 'bunny',
    rabbit: 'bunny',
    dragon: 'dragon',
    drake: 'dragon',
  };
  const species = aliasMap[speciesRaw];
  if (!species) {
    return {
      ok: false,
      reason: `Unknown pet species "${params.speciesInput}".`,
      solution: 'Choose one of: bear, cat, fox, bunny, or dragon (example: /adopt cat Mochi).',
    };
  }

  const defaultName = PET_SPECIES_META[species].label.split(' ')[0];
  const cleanName = (params.customName || defaultName).replace(/\s+/g, ' ').trim().slice(0, 28);
  if (!cleanName) {
    return {
      ok: false,
      reason: 'Pet name cannot be empty.',
      solution: 'Use /adopt cat Mochi with a short name up to 28 characters.',
    };
  }

  await ensureTgUserProfile(params.user);
  const nowIso = new Date().toISOString();

  if (existing) {
    // Allow renaming or keeping existing pet cleanly without losing level/XP unless switching species explicitly
    const updated: VirtualPetRecord = {
      ...existing,
      species,
      name: params.customName ? cleanName : existing.name,
      updatedAt: nowIso,
    };
    await saveVirtualPet(updated);
    return { ok: true, pet: updated, created: false };
  }

  const createdPet: VirtualPetRecord = {
    userId,
    name: cleanName,
    species,
    level: 1,
    xp: 20,
    hunger: 90,
    happiness: 95,
    bond: 15,
    feedCount: 0,
    playCount: 0,
    lastFedAt: null,
    lastPlayedAt: null,
    adoptedAt: nowIso,
    updatedAt: nowIso,
  };
  await saveVirtualPet(createdPet);
  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: 50,
    xpDelta: 25,
    txKey: `pet_adopt_${userId}`,
    txType: 'pet_adopt',
    description: `Adopted ${PET_SPECIES_META[species].label} (${cleanName})`,
  });
  return { ok: true, pet: createdPet, created: true };
}

async function performFeedPet(params: {
  user: NonNullable<TelegramMessage['from']>;
  treatName?: string;
}): Promise<
  | { ok: true; pet: VirtualPetRecord; leveledUp: boolean }
  | { ok: false; reason: string; solution: string }
> {
  const userId = String(params.user.id);
  const pet = await getVirtualPet(userId);
  if (!pet) {
    return {
      ok: false,
      reason: 'You have not adopted a Virtual Pet yet.',
      solution: 'Adopt one first using /adopt cat Mochi or open /pet.',
    };
  }
  const nowMs = Date.now();
  if (pet.lastFedAt) {
    const elapsed = nowMs - new Date(pet.lastFedAt).getTime();
    if (elapsed < ACTION_COOLDOWN_MS) {
      const waitSec = Math.ceil((ACTION_COOLDOWN_MS - elapsed) / 1000);
      return {
        ok: false,
        reason: `${pet.name} is still enjoying their last treat!`,
        solution: `Wait ${waitSec}s before feeding again, or try /playpet.`,
      };
    }
  }

  const nextXp = pet.xp + 25;
  const nextLevel = Math.floor(nextXp / 100) + 1;
  const leveledUp = nextLevel > pet.level;
  const updated: VirtualPetRecord = {
    ...pet,
    xp: nextXp,
    level: nextLevel,
    hunger: Math.min(100, pet.hunger + 28),
    happiness: Math.min(100, pet.happiness + 12),
    bond: Math.min(100, pet.bond + 4),
    feedCount: pet.feedCount + 1,
    lastFedAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
  };

  await saveVirtualPet(updated);
  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: 15,
    xpDelta: 10,
    txKey: `pet_feed_${userId}_${updated.feedCount}_${Math.floor(nowMs / 1000)}`,
    txType: 'pet_care',
    description: `Fed virtual pet ${updated.name}${params.treatName ? ` (${params.treatName})` : ''}`,
  });
  return { ok: true, pet: updated, leveledUp };
}

async function performPlayPet(params: {
  user: NonNullable<TelegramMessage['from']>;
  activity?: string;
}): Promise<
  | { ok: true; pet: VirtualPetRecord; leveledUp: boolean }
  | { ok: false; reason: string; solution: string }
> {
  const userId = String(params.user.id);
  const pet = await getVirtualPet(userId);
  if (!pet) {
    return {
      ok: false,
      reason: 'You do not have an adopted Virtual Pet yet.',
      solution: 'Adopt one first using /adopt bear Barnaby or run /pet.',
    };
  }
  const nowMs = Date.now();
  if (pet.lastPlayedAt) {
    const elapsed = nowMs - new Date(pet.lastPlayedAt).getTime();
    if (elapsed < ACTION_COOLDOWN_MS) {
      const waitSec = Math.ceil((ACTION_COOLDOWN_MS - elapsed) / 1000);
      return {
        ok: false,
        reason: `${pet.name} is resting after playtime!`,
        solution: `Wait ${waitSec}s before playing again, or try /feed.`,
      };
    }
  }

  const nextXp = pet.xp + 30;
  const nextLevel = Math.floor(nextXp / 100) + 1;
  const leveledUp = nextLevel > pet.level;
  const updated: VirtualPetRecord = {
    ...pet,
    xp: nextXp,
    level: nextLevel,
    hunger: Math.max(10, pet.hunger - 6),
    happiness: Math.min(100, pet.happiness + 24),
    bond: Math.min(100, pet.bond + 6),
    playCount: pet.playCount + 1,
    lastPlayedAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
  };

  await saveVirtualPet(updated);
  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: 20,
    xpDelta: 15,
    txKey: `pet_play_${userId}_${updated.playCount}_${Math.floor(nowMs / 1000)}`,
    txType: 'pet_play',
    description: `Played with virtual pet ${updated.name}${params.activity ? ` (${params.activity})` : ''}`,
  });
  return { ok: true, pet: updated, leveledUp };
}

async function performPlantCrop(params: {
  userId: string;
  cropInput?: string;
}): Promise<
  | { ok: true; garden: VirtualGardenRecord; planted: GardenPlotSlot }
  | { ok: false; reason: string; solution: string }
> {
  const cropRaw = (params.cropInput || 'starberry').toLowerCase().replace(/\s+/g, '').trim();
  const cropKey = (
    cropRaw in CROP_CATALOG ? cropRaw : cropRaw === 'rose' ? 'goldenrose' : cropRaw === 'lotus' ? 'moonlotus' : ''
  ) as GardenPlotSlot['cropKey'] | '';

  if (!cropKey || !CROP_CATALOG[cropKey]) {
    return {
      ok: false,
      reason: `Unknown crop "${params.cropInput}".`,
      solution: 'Available seeds: clover, starberry, moonlotus, goldenrose.',
    };
  }

  const garden = await getVirtualGarden(params.userId);
  const usedSlots = new Set(garden.plots.map((p) => p.slot));
  const freeSlot = [1, 2, 3, 4].find((s) => !usedSlots.has(s));
  if (!freeSlot) {
    return {
      ok: false,
      reason: 'All 4 garden plots are currently occupied.',
      solution: 'Run /harvest when any crop finishes growing to free a plot.',
    };
  }

  const now = Date.now();
  const meta = CROP_CATALOG[cropKey];
  const slot: GardenPlotSlot = {
    slot: freeSlot,
    cropKey,
    plantedAt: now,
    readyAt: now + meta.growSeconds * 1000,
  };
  const updated: VirtualGardenRecord = {
    ...garden,
    plots: [...garden.plots, slot].sort((a, b) => a.slot - b.slot),
    updatedAt: new Date(now).toISOString(),
  };
  await saveVirtualGarden(updated);
  return { ok: true, garden: updated, planted: slot };
}

async function performHarvestGarden(params: {
  user: NonNullable<TelegramMessage['from']>;
}): Promise<
  | { ok: true; garden: VirtualGardenRecord; harvestedNames: string[]; coins: number; xp: number }
  | { ok: false; reason: string; solution: string }
> {
  const userId = String(params.user.id);
  const garden = await getVirtualGarden(userId);
  if (garden.plots.length === 0) {
    return {
      ok: false,
      reason: 'Your garden has no planted crops yet.',
      solution: 'Plant a seed first using /plant starberry or open /garden.',
    };
  }

  const now = Date.now();
  const ready = garden.plots.filter((p) => now >= p.readyAt);
  const remaining = garden.plots.filter((p) => now < p.readyAt);

  if (ready.length === 0) {
    const earliest = Math.min(...remaining.map((p) => p.readyAt));
    const waitSec = Math.max(1, Math.ceil((earliest - now) / 1000));
    return {
      ok: false,
      reason: 'None of your planted crops are ripe yet.',
      solution: `Earliest crop matures in ${waitSec}s — run /garden to check growth bars.`,
    };
  }

  let coins = 0;
  let xp = 0;
  const harvestedNames: string[] = [];
  for (const slot of ready) {
    const meta = CROP_CATALOG[slot.cropKey];
    coins += meta.rewardCoins;
    xp += meta.rewardXp;
    harvestedNames.push(`${meta.emoji} ${meta.name}`);
  }

  const updated: VirtualGardenRecord = {
    userId,
    plots: remaining,
    harvestedCount: garden.harvestedCount + ready.length,
    totalCoinsEarned: garden.totalCoinsEarned + coins,
    updatedAt: new Date(now).toISOString(),
  };

  await saveVirtualGarden(updated);
  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: coins,
    xpDelta: xp,
    txKey: `garden_harvest_${userId}_${updated.harvestedCount}_${Math.floor(now / 1000)}`,
    txType: 'garden_harvest',
    description: `Harvested ${ready.length} garden crop(s): ${harvestedNames.join(', ')}`,
  });

  return { ok: true, garden: updated, harvestedNames, coins, xp };
}

export async function handlePetGardenCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  if (!PET_GARDEN_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_pet_garden_command' };
  }

  const chatId = String(params.message.chat.id);
  const isGroup = params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const replyToMessageId = isGroup ? params.message.message_id : undefined;
  const from = params.message.from;

  const sendCard = async (text: string, replyMarkup?: Record<string, unknown>) => {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId,
      text,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok && !sent.chatInaccessible,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
      reason: sent.ok ? `pet_garden_${cmd}_ok` : `pet_garden_${cmd}_send_failed`,
    };
  };

  if (!from?.id) {
    return await sendCard(
      formatKawaiiErrorCard({
        commandName: cmd,
        reason: 'Could not identify your Telegram user account.',
        solution: 'Run this command from your user account.',
      })
    );
  }

  const userId = String(from.id);
  const ownerName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Member';

  try {
    if (cmd === 'pet' || cmd === 'petprofile') {
      const pet = await getVirtualPet(userId);
      if (!pet) {
        const panel = buildAdoptSelectionCard(ownerName);
        return await sendCard(panel.text, panel.replyMarkup);
      }
      const panel = buildPetProfilePanel(pet, ownerName);
      return await sendCard(panel.text, panel.replyMarkup);
    }

    if (cmd === 'adopt') {
      if (!params.rawArgsText.trim()) {
        const existing = await getVirtualPet(userId);
        if (existing) {
          const panel = buildPetProfilePanel(existing, ownerName);
          return await sendCard(panel.text, panel.replyMarkup);
        }
        const picker = buildAdoptSelectionCard(ownerName);
        return await sendCard(picker.text, picker.replyMarkup);
      }
      const res = await performAdoptPet({
        user: from,
        speciesInput: params.args[0],
        customName: params.args.slice(1).join(' '),
      });
      if (!res.ok) {
        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: res.reason,
            solution: res.solution,
            permission: 'Public (All Members)',
          })
        );
      }
      const meta = PET_SPECIES_META[res.pet.species];
      return await sendCard(
        formatKawaiiSuccessCard({
          title: res.created ? `${meta.emoji} New Virtual Pet Adopted!` : `${meta.emoji} Pet Companion Updated!`,
          action: res.created ? 'ADOPT_PET' : 'UPDATE_PET',
          details: [
            `Pet: <b>${escapeReplyHtml(res.pet.name)}</b> (${escapeReplyHtml(meta.label)})`,
            `Level: <b>Lv.${res.pet.level}</b> · Happiness: <b>${res.pet.happiness}%</b> · Bond: <b>${res.pet.bond}/100</b>`,
            res.created ? 'Welcome Gift: <b>+50 Coins</b> &amp; <b>+25 XP</b> credited!' : false,
          ],
          nextAction: 'Run /feed, /playpet, or /pet anytime to care for your pet!',
        }),
        buildPetProfilePanel(res.pet, ownerName).replyMarkup
      );
    }

    if (cmd === 'feed') {
      const res = await performFeedPet({ user: from, treatName: params.rawArgsText.trim() });
      if (!res.ok) {
        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: res.reason,
            solution: res.solution,
            permission: 'Public (All Members)',
          })
        );
      }
      const meta = PET_SPECIES_META[res.pet.species];
      return await sendCard(
        formatKawaiiSuccessCard({
          title: `${meta.emoji} ${res.pet.name} Enjoyed the Meal!`,
          action: 'FEED_PET',
          details: [
            `Hunger: <b>${res.pet.hunger}/100</b> · Happiness: <b>${res.pet.happiness}/100</b>`,
            `Pet Level: <b>Lv.${res.pet.level}</b>${res.leveledUp ? ' 🎉 LEVEL UP!' : ''} (${res.pet.xp} XP)`,
            'Care Reward: <b>+15 Coins</b> &amp; <b>+10 XP</b> added to your profile!',
          ],
          nextAction: 'Run /playpet or /garden to keep earning!',
        }),
        buildPetProfilePanel(res.pet, ownerName).replyMarkup
      );
    }

    if (cmd === 'playpet') {
      const res = await performPlayPet({ user: from, activity: params.rawArgsText.trim() });
      if (!res.ok) {
        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: res.reason,
            solution: res.solution,
            permission: 'Public (All Members)',
          })
        );
      }
      const meta = PET_SPECIES_META[res.pet.species];
      return await sendCard(
        formatKawaiiSuccessCard({
          title: `${meta.emoji} Playtime with ${res.pet.name}!`,
          action: 'PLAY_PET',
          details: [
            `Happiness: <b>${res.pet.happiness}/100</b> · Bond: <b>${res.pet.bond}/100</b> ♡`,
            `Pet Level: <b>Lv.${res.pet.level}</b>${res.leveledUp ? ' 🎉 LEVEL UP!' : ''} (${res.pet.xp} XP)`,
            'Play Reward: <b>+20 Coins</b> &amp; <b>+15 XP</b> added to your profile!',
          ],
          nextAction: 'Check /petprofile or visit /garden!',
        }),
        buildPetProfilePanel(res.pet, ownerName).replyMarkup
      );
    }

    if (cmd === 'garden') {
      const garden = await getVirtualGarden(userId);
      const panel = buildGardenPanel(garden, ownerName);
      return await sendCard(panel.text, panel.replyMarkup);
    }

    if (cmd === 'plant') {
      const res = await performPlantCrop({ userId, cropInput: params.args[0] });
      if (!res.ok) {
        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: res.reason,
            solution: res.solution,
            permission: 'Public (All Members)',
          })
        );
      }
      const cropMeta = CROP_CATALOG[res.planted.cropKey];
      return await sendCard(
        formatKawaiiSuccessCard({
          title: `${cropMeta.emoji} ${cropMeta.name} Planted!`,
          action: 'PLANT_SEED',
          details: [
            `Garden Plot: <b>Plot #${res.planted.slot} / 4</b>`,
            `Grow Time: <b>${cropMeta.growSeconds}s</b> · Harvest Value: <b>+${cropMeta.rewardCoins} 🪙</b> &amp; <b>+${cropMeta.rewardXp} XP</b>`,
          ],
          nextAction: 'Run /garden to watch growth or /harvest once ripe!',
        }),
        buildGardenPanel(res.garden, ownerName).replyMarkup
      );
    }

    if (cmd === 'harvest') {
      const res = await performHarvestGarden({ user: from });
      if (!res.ok) {
        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: res.reason,
            solution: res.solution,
            permission: 'Public (All Members)',
          })
        );
      }
      return await sendCard(
        formatKawaiiSuccessCard({
          title: '🌾 Garden Harvest Complete!',
          action: 'HARVEST',
          details: [
            `Crops Harvested: ${res.harvestedNames.join(', ')}`,
            `Reward Credited: <b>+${res.coins} Coins</b> &amp; <b>+${res.xp} XP</b>`,
            `Lifetime Harvests: <b>${res.garden.harvestedCount}</b>`,
          ],
          nextAction: 'Plant fresh seeds with /plant or visit /garden!',
        }),
        buildGardenPanel(res.garden, ownerName).replyMarkup
      );
    }

    return { handled: false, command: cmd, reason: 'unhandled_pet_garden' };
  } catch (err) {
    return await sendCard(
      formatKawaiiErrorCard({
        commandName: cmd,
        reason: sanitizeTelegramErrorReason(err),
        solution: 'Please try again in a moment.',
      })
    );
  }
}

export async function handlePetGardenAndMenuCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (
    !data.startsWith('pet:') &&
    !data.startsWith('garden:') &&
    !data.startsWith('menu_cat:')
  ) {
    return { handled: false, reason: 'not_pet_garden_or_menu_cat' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Menu button unavailable.', true).catch(() => {});
    return { handled: true, reason: 'missing_callback_message' };
  }

  const user = callback.from;
  const userId = String(user.id);
  const ownerName = [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Member';

  try {
    // 1. Virtual Pet interactive buttons
    if (data.startsWith('pet:')) {
      const parts = data.split(':');
      const action = parts[1];
      if (action === 'adopt' && parts[2]) {
        const res = await performAdoptPet({ user, speciesInput: parts[2] });
        if (!res.ok) {
          await answerTelegramCallbackQuery(callback.id, res.reason, true);
          return { handled: true, reason: 'pet_adopt_failed' };
        }
        const panel = buildPetProfilePanel(res.pet, ownerName);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, `Adopted ${res.pet.name}! ✧`);
        return { handled: true, reason: 'pet_adopted_cb' };
      }

      if (action === 'feed') {
        const res = await performFeedPet({ user });
        if (!res.ok) {
          await answerTelegramCallbackQuery(callback.id, res.reason, true);
          return { handled: true, reason: 'pet_feed_cooldown' };
        }
        const panel = buildPetProfilePanel(res.pet, ownerName);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, `Fed ${res.pet.name}! +15 Coins ♡`);
        return { handled: true, reason: 'pet_fed_cb' };
      }

      if (action === 'play') {
        const res = await performPlayPet({ user });
        if (!res.ok) {
          await answerTelegramCallbackQuery(callback.id, res.reason, true);
          return { handled: true, reason: 'pet_play_cooldown' };
        }
        const panel = buildPetProfilePanel(res.pet, ownerName);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, `Played with ${res.pet.name}! +20 Coins ✧`);
        return { handled: true, reason: 'pet_played_cb' };
      }

      const pet = await getVirtualPet(userId);
      const panel = pet ? buildPetProfilePanel(pet, ownerName) : buildAdoptSelectionCard(ownerName);
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Virtual Pet refreshed ♡');
      return { handled: true, reason: 'pet_profile_cb' };
    }

    // 2. Botanical Garden interactive buttons
    if (data.startsWith('garden:')) {
      const parts = data.split(':');
      const action = parts[1];
      if (action === 'plant' && parts[2]) {
        const res = await performPlantCrop({ userId, cropInput: parts[2] });
        if (!res.ok) {
          await answerTelegramCallbackQuery(callback.id, res.reason, true);
          return { handled: true, reason: 'garden_plant_error' };
        }
        const panel = buildGardenPanel(res.garden, ownerName);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, `Planted in Plot #${res.planted.slot}! 🌱`);
        return { handled: true, reason: 'garden_planted_cb' };
      }

      if (action === 'harvest') {
        const res = await performHarvestGarden({ user });
        if (!res.ok) {
          await answerTelegramCallbackQuery(callback.id, res.reason, true);
          return { handled: true, reason: 'garden_harvest_not_ready' };
        }
        const panel = buildGardenPanel(res.garden, ownerName);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(
          callback.id,
          `Harvested! +${res.coins} Coins & +${res.xp} XP 🌾`,
          true
        );
        return { handled: true, reason: 'garden_harvested_cb' };
      }

      const garden = await getVirtualGarden(userId);
      const panel = buildGardenPanel(garden, ownerName);
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Garden refreshed 🌱');
      return { handled: true, reason: 'garden_refreshed_cb' };
    }

    // 3. /start 8-Button Category Panels (menu_cat:*)
    const cat = data.slice('menu_cat:'.length);
    const prof = await ensureTgUserProfile(user);

    if (cat === 'pet') {
      const pet = await getVirtualPet(userId);
      const panel = pet ? buildPetProfilePanel(pet, ownerName) : buildAdoptSelectionCard(ownerName);
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Virtual Pet Hub loaded 🐻');
      return { handled: true, reason: 'menu_cat_pet' };
    }

    if (cat === 'garden') {
      const garden = await getVirtualGarden(userId);
      const panel = buildGardenPanel(garden, ownerName);
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Garden loaded 🌱');
      return { handled: true, reason: 'menu_cat_garden' };
    }

    if (cat === 'funverse') {
      const funPoints = (prof.coins || 0) + (prof.xp || 0);
      const text = formatKawaiiCard({
        theme: 'ai',
        headerLabel: '🚀 KRISH FUNVERSE HUB 🚀',
        title: `Welcome to FunVerse, ${ownerName}!`,
        statusBadge: `${funPoints.toLocaleString()} FUN PTS`,
        lines: [
          `Your Live FunVerse Score: <b>${funPoints.toLocaleString()} pts</b> (${prof.coins.toLocaleString()} Coins · ${prof.xp.toLocaleString()} XP)`,
          '🔮 <b>AI Companion &amp; Voice:</b> <code>/ai</code> · <code>/ask</code> · <code>/translate</code> · <code>/summarize</code> · <code>/chat</code>',
          '✨ <b>Fun &amp; Memes:</b> <code>/truth</code> · <code>/dare</code> · <code>/roast</code> · <code>/joke</code> · <code>/love</code> · <code>/ship</code> · <code>/fortune</code>',
          '💌 <b>Secret Whispers &amp; 8-Ball:</b> <code>/whisper</code> · <code>/8ball</code> · <code>/coin</code> · <code>/meme</code>',
        ],
        nextAction: 'Try /ai, /fortune, or tap a panel below!',
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🎮 Open Games', callback_data: 'menu_cat:games' },
              { text: '🐻 Virtual Pet', callback_data: 'menu_cat:pet' },
            ],
            [
              { text: '📖 AI Commands', callback_data: 'dir:cat:9:1' },
              { text: '✨ Fun Directory', callback_data: 'dir:cat:6:1' },
            ],
            [
              { text: '୨୧ Back to Start', callback_data: 'start_view' },
              { text: 'Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'FunVerse Hub loaded 🚀');
      return { handled: true, reason: 'menu_cat_funverse' };
    }

    if (cat === 'games') {
      const text = formatKawaiiCard({
        theme: 'games',
        headerLabel: '🎮 KRISH GAMES ARCADE 🎮',
        title: `Live Arcade & Word Challenges`,
        statusBadge: `LV.${prof.level} · ${prof.coins.toLocaleString()} 🪙`,
        lines: [
          '🧠 <b>Quiz &amp; Mind Games:</b> <code>/quiz</code> · <code>/trivia</code> · <code>/riddle</code> · <code>/dailychallenge</code>',
          '🔤 <b>Word &amp; Grid Puzzles:</b> <code>/wordgame</code> · <code>/wordchain</code> · <code>/wordle</code> · <code>/hangman</code>',
          '♟️ <b>Strategy &amp; Arena:</b> <code>/tictactoe</code> · <code>/connect4</code> · <code>/chess</code> · <code>/mines</code> · <code>/blackjack</code> · <code>/cricket</code>',
          '🏆 <b>Arcade Standings:</b> <code>/gameleaderboard</code> · <code>/gamestats</code>',
        ],
        nextAction: 'Type any game command in chat to start an interactive round!',
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🎯 All Games Directory', callback_data: 'dir:cat:7:1' },
              { text: '🎁 Rewards', callback_data: 'menu_cat:rewards' },
            ],
            [
              { text: '👑 Ranking', callback_data: 'kui:grprank' },
              { text: '୨୧ Back to Start', callback_data: 'start_view' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Games Arcade loaded 🎮');
      return { handled: true, reason: 'menu_cat_games' };
    }

    if (cat === 'metaverse') {
      const topGroups = await db
        .select({
          title: groups.title,
          score: groups.allTimeScore,
          rank: groups.allTimeRank,
          members: groups.memberCount,
        })
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(4);

      const groupLines =
        topGroups.length > 0
          ? topGroups.map(
              (g, idx) =>
                `#${g.rank || idx + 1} <b>${escapeReplyHtml(g.title)}</b> — <code>${Number(g.score).toFixed(1)} pts</code> (${g.members.toLocaleString()} members)`
            )
          : ['No active communities connected yet — add the bot to your group!'];

      const text = formatKawaiiCard({
        theme: 'group',
        headerLabel: '🏙️ KRISH METAVERSE HUB 🏙️',
        title: `Community Realm & Live Worlds`,
        statusBadge: `${topGroups.length} TOP WORLDS`,
        lines: [
          `Your Avatar: <b>${escapeReplyHtml(ownerName)}</b> · Level <b>${prof.level}</b> (${prof.xp.toLocaleString()} XP)`,
          ...groupLines,
        ],
        nextAction: 'Explore with /mygroups, /leaderboard, /groupinfo, or visit your Virtual Garden!',
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '👑 Group Ranking', callback_data: 'kui:grprank' },
              { text: '🌱 My Garden', callback_data: 'menu_cat:garden' },
            ],
            [
              { text: '🐻 Virtual Pet', callback_data: 'menu_cat:pet' },
              { text: '🏆 Global Board', callback_data: 'lb:a:10:1:' },
            ],
            [
              { text: '୨୧ Back to Start', callback_data: 'start_view' },
              { text: 'Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Metaverse Hub loaded 🏙️');
      return { handled: true, reason: 'menu_cat_metaverse' };
    }

    if (cat === 'rewards') {
      const funPoints = (prof.coins || 0) + (prof.xp || 0);
      const nextGoal = prof.level * 250;
      const pct = Math.min(100, Math.round(((prof.xp % 250) / 250) * 100));
      const text = [
        '<blockquote>',
        '╭━━━〔 🎁 REWARDS &amp; TREASURY 🎁 〕━━━╮',
        '',
        `♡ <b>${escapeReplyHtml(ownerName)}'s Rewards Vault</b>`,
        '',
        '╭─〔 ✧ LIVE BALANCES ✧ 〕',
        `│ ✧ Coins Balance: <b>${prof.coins.toLocaleString()} 🪙</b>`,
        `│ ✧ Level &amp; XP: <b>Lv.${prof.level}</b> (${prof.xp.toLocaleString()} / ${nextGoal} XP)`,
        `│ ✧ Progress: <code>${buildUnicodeProgressBar(pct, 10)}</code>`,
        `│ ✧ FunVerse Points: <b>${funPoints.toLocaleString()} pts</b>`,
        `│ ✧ Daily Streak: <b>${prof.streakDays}d</b> (Best: ${prof.bestStreak}d)`,
        `│ ✧ Reputation / Karma: <b>${prof.repPoints}</b> / <b>${prof.karmaPoints}</b>`,
        '╰──────────────',
        '',
        '✧ <i>Claim /dailybonus, /weeklybonus, feed /pet, or /harvest your garden!</i>',
        `╰${DECORATIVE_SEPARATOR}╯`,
        KAWAII_FOOTER,
        '</blockquote>',
      ].join('\n');

      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🎁 Claim Daily Bonus', callback_data: 'ue:daily' },
              { text: '🌱 Harvest Garden', callback_data: 'menu_cat:garden' },
            ],
            [
              { text: '🐻 Virtual Pet', callback_data: 'menu_cat:pet' },
              { text: '♡ My Profile', callback_data: 'kui:profile' },
            ],
            [
              { text: '୨୧ Back to Start', callback_data: 'start_view' },
              { text: 'Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Rewards Vault loaded 🎁');
      return { handled: true, reason: 'menu_cat_rewards' };
    }

    await answerTelegramCallbackQuery(callback.id, 'Section refreshed ♡');
    return { handled: true, reason: `menu_cat_${cat}` };
  } catch (err) {
    await answerTelegramCallbackQuery(callback.id, 'Action unavailable right now.', false).catch(() => {});
    const safeMsg = sanitizeTelegramErrorReason(err);
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: formatKawaiiErrorCard({
        reason: safeMsg,
        solution: 'Run /start or /help to reopen a fresh menu.',
      }),
    }).catch(() => {});
    return { handled: true, reason: 'pet_garden_callback_error' };
  }
}

export function getRandomPetFortuneSeed(): string {
  const fortunes = ['clover', 'starberry', 'moonlotus', 'goldenrose'];
  return fortunes[crypto.randomInt(0, fortunes.length)];
}
