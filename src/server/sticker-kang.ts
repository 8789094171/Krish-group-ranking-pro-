/**
 * KRISH GROUP RANKING PRO — Real Telegram Sticker Kang Engine
 * Implements /kang, /stickerid, /packinfo, /packclone, /addsticker, /delsticker, /renamepack, /kanghelp
 * and /api/stickers/* web studio routes using sharp (512x512 WebP) + official Telegram Bot API.
 */

import express, { type Express } from 'express';
import { desc, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { stickerPacks } from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import {
  addTelegramStickerToSet,
  createTelegramNewStickerSet,
  deleteTelegramStickerFromSet,
  downloadTelegramFileBuffer,
  getTelegramStickerSet,
  getVerifiedBotInfo,
  setTelegramStickerSetTitle,
  uploadTelegramStickerFile,
} from './telegram.ts';

export const STICKER_COMMAND_NAMES = new Set<string>([
  'kang',
  'stickerid',
  'packinfo',
  'packclone',
  'addsticker',
  'delsticker',
  'renamepack',
  'kanghelp',
]);

async function convertImageBufferToTelegramStickerWebp(input: Buffer): Promise<Buffer> {
  let quality = 90;
  let webp = await sharp(input)
    .resize(512, 512, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .webp({ quality })
    .toBuffer();

  // Telegram Bot API static stickers must be <= 512 KB
  while (webp.byteLength > 500 * 1024 && quality > 35) {
    quality -= 15;
    webp = await sharp(input)
      .resize(512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality })
      .toBuffer();
  }
  return webp;
}

function sanitizePackShortName(raw: string | undefined, botUsername: string, fallbackUserId: string): string {
  const suffix = `_by_${botUsername}`;
  let base = (raw || `krish_${fallbackUserId}`).trim().replace(/^https?:\/\/t\.me\/addstickers\//i, '');
  base = base.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_');
  if (!/^[a-zA-Z]/.test(base)) {
    base = `k_${base}`;
  }
  if (!base.toLowerCase().endsWith(suffix.toLowerCase())) {
    const maxBaseLen = Math.max(4, 64 - suffix.length);
    base = `${base.slice(0, maxBaseLen)}${suffix}`;
  }
  return base.slice(0, 64);
}

function extractPackNameInput(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/t\.me\/addstickers\//i, '')
    .split(/[?#\s]/)[0]
    .replace(/[^a-zA-Z0-9_]/g, '');
}

async function upsertLocalPackRecord(params: {
  packName: string;
  packTitle: string;
  packType?: string;
  ownerTelegramId: string;
  ownerUid?: string | null;
  botUsername: string;
  stickerCount: number;
  clonedFromPack?: string | null;
  lastError?: string | null;
}) {
  await db
    .insert(stickerPacks)
    .values({
      packName: params.packName,
      packTitle: params.packTitle,
      packType: params.packType || 'static',
      ownerTelegramId: params.ownerTelegramId,
      ownerUid: params.ownerUid ?? null,
      botUsername: params.botUsername,
      stickerCount: params.stickerCount,
      clonedFromPack: params.clonedFromPack ?? null,
      lastError: params.lastError ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: stickerPacks.packName,
      set: {
        packTitle: params.packTitle,
        stickerCount: params.stickerCount,
        lastError: params.lastError ?? null,
        updatedAt: new Date(),
      },
    });
}

async function kangSingleStickerIntoUserPack(params: {
  ownerTelegramId: string;
  ownerFirstName: string;
  ownerUid?: string | null;
  packShortName?: string;
  packTitle?: string;
  emoji: string;
  imageBuffer?: Buffer;
  directSticker?: {
    fileId: string;
    format: 'static' | 'animated' | 'video';
  };
}): Promise<{
  ok: true;
  packName: string;
  packTitle: string;
  createdNew: boolean;
  stickerCount: number;
} | {
  ok: false;
  error: string;
}> {
  const botInfo = await getVerifiedBotInfo();
  const botUsername = botInfo?.username;
  if (!botUsername) {
    return { ok: false, error: 'Verified bot username is unavailable from Telegram API.' };
  }

  let format: 'static' | 'animated' | 'video' = 'static';
  let fileIdOrUpload = '';

  if (params.imageBuffer) {
    const webp = await convertImageBufferToTelegramStickerWebp(params.imageBuffer);
    const up = await uploadTelegramStickerFile({
      userId: params.ownerTelegramId,
      stickerBuffer: webp,
      stickerFormat: 'static',
      filename: 'sticker.webp',
    });
    if (!up.ok) return { ok: false, error: up.error };
    fileIdOrUpload = up.fileId;
    format = 'static';
  } else if (params.directSticker) {
    format = params.directSticker.format;
    if (format === 'static') {
      const dl = await downloadTelegramFileBuffer(params.directSticker.fileId, 8 * 1024 * 1024);
      if (!dl.ok) return { ok: false, error: dl.error };
      const webp = await convertImageBufferToTelegramStickerWebp(dl.buffer);
      const up = await uploadTelegramStickerFile({
        userId: params.ownerTelegramId,
        stickerBuffer: webp,
        stickerFormat: 'static',
        filename: 'sticker.webp',
      });
      if (!up.ok) return { ok: false, error: up.error };
      fileIdOrUpload = up.fileId;
    } else {
      const dl = await downloadTelegramFileBuffer(params.directSticker.fileId, 8 * 1024 * 1024);
      if (!dl.ok) return { ok: false, error: dl.error };
      const up = await uploadTelegramStickerFile({
        userId: params.ownerTelegramId,
        stickerBuffer: dl.buffer,
        stickerFormat: format,
      });
      if (!up.ok) return { ok: false, error: up.error };
      fileIdOrUpload = up.fileId;
    }
  } else {
    return { ok: false, error: 'Provide an image buffer or Telegram sticker file.' };
  }

  const packName = sanitizePackShortName(
    params.packShortName || (format === 'static' ? undefined : `krish_${format}_${params.ownerTelegramId}`),
    botUsername,
    params.ownerTelegramId
  );
  const desiredTitle =
    params.packTitle?.trim().slice(0, 64) ||
    `${params.ownerFirstName.slice(0, 20)}'s Krish Pack`;

  const existingSet = await getTelegramStickerSet(packName);
  const emojiList = [params.emoji.trim() || '✨'];

  if (existingSet.ok) {
    const addRes = await addTelegramStickerToSet({
      userId: params.ownerTelegramId,
      name: packName,
      sticker: {
        sticker: fileIdOrUpload,
        format,
        emoji_list: emojiList,
      },
    });
    if (!addRes.ok) {
      return { ok: false, error: addRes.error };
    }
    const count = existingSet.stickerSet.stickers.length + 1;
    await upsertLocalPackRecord({
      packName,
      packTitle: existingSet.stickerSet.title,
      packType: format,
      ownerTelegramId: params.ownerTelegramId,
      ownerUid: params.ownerUid,
      botUsername,
      stickerCount: count,
    });
    return {
      ok: true,
      packName,
      packTitle: existingSet.stickerSet.title,
      createdNew: false,
      stickerCount: count,
    };
  }

  const createRes = await createTelegramNewStickerSet({
    userId: params.ownerTelegramId,
    name: packName,
    title: desiredTitle,
    stickers: [
      {
        sticker: fileIdOrUpload,
        format,
        emoji_list: emojiList,
      },
    ],
  });
  if (!createRes.ok) {
    return { ok: false, error: createRes.error };
  }

  await upsertLocalPackRecord({
    packName,
    packTitle: desiredTitle,
    packType: format,
    ownerTelegramId: params.ownerTelegramId,
    ownerUid: params.ownerUid,
    botUsername,
    stickerCount: 1,
  });

  return {
    ok: true,
    packName,
    packTitle: desiredTitle,
    createdNew: true,
    stickerCount: 1,
  };
}

export async function handleStickerBotCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ replyText: string; replyMarkup?: Record<string, unknown> }> {
  const from = params.message.from;
  const senderId = from?.id ? String(from.id) : '';
  const senderName = from?.first_name || 'User';
  const replyMsg = params.message.reply_to_message;

  if (params.command === 'kanghelp') {
    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: 'Sticker Kang & Pack Management Guide',
        statusBadge: '8 COMMANDS',
        lines: [
          '• <code>/kang [emoji]</code> — Reply to a sticker or image to add it to your pack',
          '• <code>/addsticker [pack] [emoji]</code> — Add replied image/sticker to a pack',
          '• <code>/stickerid</code> — Inspect file_id, unique ID, emoji & pack name of replied sticker',
          '• <code>/packinfo &lt;pack_name_or_link&gt;</code> — View sticker count & info',
          '• <code>/packclone &lt;source_pack&gt; [title]</code> — Clone up to 20 stickers into a new pack owned by you',
          '• <code>/delsticker</code> — Delete replied sticker from a bot-owned pack',
          '• <code>/renamepack &lt;pack_name&gt; &lt;new title&gt;</code> — Rename one of your bot-owned packs',
        ],
      }),
    };
  }

  if (params.command === 'stickerid') {
    const st = replyMsg?.sticker;
    if (!st) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Reply to a Sticker',
          lines: ['Reply to any Telegram sticker with <code>/stickerid</code> to inspect its IDs.'],
        }),
      };
    }
    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: 'Sticker Inspection',
        statusBadge: st.is_animated ? 'ANIMATED' : st.is_video ? 'VIDEO' : 'STATIC',
        lines: [
          `• Emoji: <b>${escapeHtml(st.emoji || '✨')}</b>`,
          `• Pack Name: ${st.set_name ? `<code>${escapeHtml(st.set_name)}</code>` : '<i>None</i>'}`,
          `• File ID: <code>${escapeHtml(st.file_id)}</code>`,
          st.file_unique_id ? `• Unique ID: <code>${escapeHtml(st.file_unique_id)}</code>` : '',
        ],
      }),
    };
  }

  if (params.command === 'packinfo') {
    const rawName = params.args[0] || replyMsg?.sticker?.set_name || '';
    const packName = extractPackNameInput(rawName);
    if (!packName) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Pack Name Required',
          lines: ['<b>Usage:</b> <code>/packinfo &lt;pack_shortname_or_link&gt;</code> or reply to a sticker.'],
        }),
      };
    }
    const res = await getTelegramStickerSet(packName);
    if (!res.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Sticker Pack Lookup Failed',
          lines: [`• Pack: <code>${escapeHtml(packName)}</code>`, `• Error: ${escapeHtml(res.error)}`],
        }),
      };
    }
    const set = res.stickerSet;
    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: set.title,
        statusBadge: set.sticker_type.toUpperCase(),
        lines: [
          `• Shortname: <code>${escapeHtml(set.name)}</code>`,
          `• Stickers Count: <b>${set.stickers.length}</b>`,
          `• Sample Emojis: ${escapeHtml(
            set.stickers
              .slice(0, 12)
              .map((s) => s.emoji || '✨')
              .join(' ')
          )}`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [[{ text: 'Open Sticker Pack', url: `https://t.me/addstickers/${set.name}` }]],
      },
    };
  }

  if (!senderId) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'User Identity Required',
        lines: ['Telegram user ID is required to own or modify sticker packs.'],
      }),
    };
  }

  if (params.command === 'renamepack') {
    if (params.args.length < 2) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Rename Pack Usage',
          lines: ['<b>Usage:</b> <code>/renamepack &lt;pack_shortname&gt; &lt;new title&gt;</code>'],
        }),
      };
    }
    const packName = extractPackNameInput(params.args[0]);
    const newTitle = params.rawArgsText.slice(params.args[0].length).trim().slice(0, 64);
    const [packRow] = await db
      .select()
      .from(stickerPacks)
      .where(eq(stickerPacks.packName, packName))
      .limit(1);
    const adminCheck = await isAuthorizedTelegramAdmin(from?.id, from?.username);
    if (packRow && packRow.ownerTelegramId !== senderId && !adminCheck.authorized) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Ownership Required',
          lines: ['Only the pack owner or platform administrator may rename this pack.'],
        }),
      };
    }
    const renameRes = await setTelegramStickerSetTitle(packName, newTitle);
    if (!renameRes.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Rename Failed',
          lines: [`• Pack: <code>${escapeHtml(packName)}</code>`, `• Error: ${escapeHtml(renameRes.error)}`],
        }),
      };
    }
    if (packRow) {
      await db
        .update(stickerPacks)
        .set({ packTitle: newTitle, updatedAt: new Date() })
        .where(eq(stickerPacks.id, packRow.id));
    }
    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: 'Sticker Pack Renamed',
        statusBadge: 'UPDATED',
        lines: [
          `• Pack: <code>${escapeHtml(packName)}</code>`,
          `• New Title: <b>${escapeHtml(newTitle)}</b>`,
        ],
      }),
    };
  }

  if (params.command === 'delsticker') {
    const st = replyMsg?.sticker;
    if (!st) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Reply to a Sticker',
          lines: ['Reply to a sticker created by this bot with <code>/delsticker</code>.'],
        }),
      };
    }
    if (st.set_name) {
      const [packRow] = await db
        .select()
        .from(stickerPacks)
        .where(eq(stickerPacks.packName, st.set_name))
        .limit(1);
      const adminCheck = await isAuthorizedTelegramAdmin(from?.id, from?.username);
      if (packRow && packRow.ownerTelegramId !== senderId && !adminCheck.authorized) {
        return {
          replyText: formatBotCard({
            theme: 'error',
            title: 'Ownership Required',
            lines: ['You can only delete stickers from your own packs.'],
          }),
        };
      }
    }
    const delRes = await deleteTelegramStickerFromSet(st.file_id);
    if (!delRes.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Delete Sticker Failed',
          lines: [`• Reason: ${escapeHtml(delRes.error)}`],
        }),
      };
    }
    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: 'Sticker Deleted from Pack',
        statusBadge: 'REMOVED',
        lines: [
          st.set_name ? `• Pack: <code>${escapeHtml(st.set_name)}</code>` : '',
          `• Removed File ID: <code>${escapeHtml(st.file_id.slice(0, 24))}…</code>`,
        ],
      }),
    };
  }

  if (params.command === 'packclone') {
    const srcName = extractPackNameInput(params.args[0] || replyMsg?.sticker?.set_name || '');
    if (!srcName) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Source Pack Required',
          lines: ['<b>Usage:</b> <code>/packclone &lt;source_pack_or_link&gt; [new title]</code>'],
        }),
      };
    }
    const srcRes = await getTelegramStickerSet(srcName);
    if (!srcRes.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Source Pack Not Found',
          lines: [`• Source: <code>${escapeHtml(srcName)}</code>`, `• Error: ${escapeHtml(srcRes.error)}`],
        }),
      };
    }
    const botInfo = await getVerifiedBotInfo();
    const botUsername = botInfo?.username;
    if (!botUsername) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Bot Username Unavailable',
          lines: ['Cannot determine bot username to suffix cloned pack.'],
        }),
      };
    }
    const customTitle = params.args.slice(1).join(' ').trim().slice(0, 64);
    const targetTitle = customTitle || `${srcRes.stickerSet.title.slice(0, 42)} (Clone)`;
    const targetPackName = sanitizePackShortName(
      `clone_${srcName.slice(0, 14)}_${senderId.slice(-5)}_${Date.now().toString(36).slice(-4)}`,
      botUsername,
      senderId
    );

    const sample = srcRes.stickerSet.stickers.slice(0, 15);
    let added = 0;
    let lastErr = '';

    for (let idx = 0; idx < sample.length; idx++) {
      const s = sample[idx];
      const fmt: 'static' | 'animated' | 'video' = s.is_animated
        ? 'animated'
        : s.is_video
        ? 'video'
        : 'static';
      const dl = await downloadTelegramFileBuffer(s.file_id, 6 * 1024 * 1024);
      if (!dl.ok) {
        lastErr = dl.error;
        continue;
      }
      const buf = fmt === 'static' ? await convertImageBufferToTelegramStickerWebp(dl.buffer) : dl.buffer;
      const up = await uploadTelegramStickerFile({
        userId: senderId,
        stickerBuffer: buf,
        stickerFormat: fmt,
      });
      if (!up.ok) {
        lastErr = up.error;
        continue;
      }
      if (added === 0) {
        const cr = await createTelegramNewStickerSet({
          userId: senderId,
          name: targetPackName,
          title: targetTitle,
          stickers: [{ sticker: up.fileId, format: fmt, emoji_list: [s.emoji || '✨'] }],
        });
        if (!cr.ok) {
          lastErr = cr.error;
          break;
        }
        added++;
      } else {
        const ad = await addTelegramStickerToSet({
          userId: senderId,
          name: targetPackName,
          sticker: { sticker: up.fileId, format: fmt, emoji_list: [s.emoji || '✨'] },
        });
        if (ad.ok) added++;
        else lastErr = ad.error;
      }
    }

    if (added === 0) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Pack Clone Failed',
          lines: [
            `• Source Pack: <code>${escapeHtml(srcName)}</code>`,
            `• Error: ${escapeHtml(lastErr || 'No stickers could be cloned.')}`,
          ],
        }),
      };
    }

    await upsertLocalPackRecord({
      packName: targetPackName,
      packTitle: targetTitle,
      packType: 'static',
      ownerTelegramId: senderId,
      botUsername,
      stickerCount: added,
      clonedFromPack: srcName,
    });

    return {
      replyText: formatBotCard({
        theme: 'sticker',
        title: `Pack Cloned Successfully`,
        statusBadge: `${added} STICKERS`,
        lines: [
          `• Title: <b>${escapeHtml(targetTitle)}</b>`,
          `• Cloned From: <code>${escapeHtml(srcName)}</code>`,
          `• Pack Name: <code>${escapeHtml(targetPackName)}</code>`,
          lastErr ? `• Note: ${escapeHtml(lastErr)}` : '',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [[{ text: 'Add Cloned Sticker Pack', url: `https://t.me/addstickers/${targetPackName}` }]],
      },
    };
  }

  // /kang or /addsticker
  const sourcePhoto = replyMsg?.photo?.length
    ? replyMsg.photo[replyMsg.photo.length - 1]
    : params.message.photo?.length
    ? params.message.photo[params.message.photo.length - 1]
    : null;
  const sourceSticker = replyMsg?.sticker;
  const sourceDoc = replyMsg?.document;

  if (!sourcePhoto && !sourceSticker && (!sourceDoc || !sourceDoc.mime_type?.startsWith('image/'))) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Reply to an Image or Sticker',
        lines: [
          `<b>Usage:</b> Reply to a photo, PNG/WEBP image document, or Telegram sticker with <code>/${params.command} [emoji]</code>.`,
        ],
      }),
    };
  }

  let explicitPackName: string | undefined;
  let emojiArg = '✨';
  if (params.command === 'addsticker' && params.args.length >= 1) {
    if (params.args[0].includes('_by_') || params.args[0].length > 4) {
      explicitPackName = params.args[0];
      if (params.args[1]) emojiArg = params.args[1];
    } else {
      emojiArg = params.args[0];
    }
  } else if (params.args[0]) {
    emojiArg = params.args[0];
  } else if (sourceSticker?.emoji) {
    emojiArg = sourceSticker.emoji;
  }

  let imageBuffer: Buffer | undefined;
  let directSticker: { fileId: string; format: 'static' | 'animated' | 'video' } | undefined;

  if (sourcePhoto) {
    const dl = await downloadTelegramFileBuffer(sourcePhoto.file_id, 8 * 1024 * 1024);
    if (!dl.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Download Failed',
          lines: [`• Error: ${escapeHtml(dl.error)}`],
        }),
      };
    }
    imageBuffer = dl.buffer;
  } else if (sourceDoc) {
    const dl = await downloadTelegramFileBuffer(sourceDoc.file_id, 8 * 1024 * 1024);
    if (!dl.ok) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Download Failed',
          lines: [`• Error: ${escapeHtml(dl.error)}`],
        }),
      };
    }
    imageBuffer = dl.buffer;
  } else if (sourceSticker) {
    directSticker = {
      fileId: sourceSticker.file_id,
      format: sourceSticker.is_animated
        ? 'animated'
        : sourceSticker.is_video
        ? 'video'
        : 'static',
    };
  }

  const res = await kangSingleStickerIntoUserPack({
    ownerTelegramId: senderId,
    ownerFirstName: senderName,
    packShortName: explicitPackName,
    emoji: emojiArg,
    imageBuffer,
    directSticker,
  });

  if (!res.ok) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Sticker Kang Failed',
        statusBadge: 'BOT API ERROR',
        lines: [
          `• Reason: ${escapeHtml(res.error)}`,
          '<i>Note: Telegram requires you to have started the bot in private DM at least once to own sticker packs.</i>',
        ],
      }),
    };
  }

  return {
    replyText: formatBotCard({
      theme: 'sticker',
      title: res.createdNew ? 'New Sticker Pack Created!' : 'Sticker Added to Your Pack!',
      statusBadge: `${res.stickerCount} STICKERS`,
      lines: [
        `• Pack Title: <b>${escapeHtml(res.packTitle)}</b>`,
        `• Pack Shortname: <code>${escapeHtml(res.packName)}</code>`,
        `• Emoji Assigned: <b>${escapeHtml(emojiArg)}</b>`,
      ],
    }),
    replyMarkup: {
      inline_keyboard: [[{ text: 'Open Sticker Pack', url: `https://t.me/addstickers/${res.packName}` }]],
    },
  };
}

export function registerStickerRoutes(app: Express) {
  app.get('/api/stickers', async (req: AuthRequest, res) => {
    try {
      const [rows, botInfo] = await Promise.all([
        db.select().from(stickerPacks).orderBy(desc(stickerPacks.updatedAt)).limit(50),
        getVerifiedBotInfo().catch(() => null),
      ]);
      const packs = req.profile?.role === 'admin'
        ? rows
        : req.profile?.uid
        ? rows.filter(
            (p) =>
              p.ownerUid === req.profile!.uid ||
              (req.profile!.telegramUserId && p.ownerTelegramId === req.profile!.telegramUserId)
          )
        : rows.slice(0, 20);

      res.json({
        botUsername: botInfo?.username || 'cchatfightbot',
        packs: packs.map((p) => ({
          id: p.id,
          packName: p.packName,
          packTitle: p.packTitle,
          packType: p.packType,
          ownerTelegramId: p.ownerTelegramId,
          botUsername: p.botUsername,
          stickerCount: p.stickerCount,
          clonedFromPack: p.clonedFromPack,
          lastError: p.lastError,
          createdAt: p.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('[Stickers] List error:', err);
      res.status(500).json({ error: 'Unable to load sticker packs.' });
    }
  });

  app.get('/api/stickers/inspect', async (req, res) => {
    const rawName = typeof req.query.name === 'string' ? req.query.name : '';
    const packName = extractPackNameInput(rawName);
    if (!packName) {
      res.status(400).json({ error: 'Provide a Telegram sticker pack shortname or t.me/addstickers link.' });
      return;
    }
    const result = await getTelegramStickerSet(packName);
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ stickerSet: result.stickerSet });
  });

  const kangUploadSchema = z.object({
    ownerTelegramId: z.string().regex(/^\d{5,20}$/),
    packShortName: z.string().trim().max(64).optional(),
    packTitle: z.string().trim().max(64).optional(),
    emoji: z.string().trim().max(16).optional(),
    imageBase64: z.string().min(16),
  });

  app.post(
    '/api/stickers/kang-upload',
    requireAuth,
    express.json({ limit: '15mb' }),
    async (req: AuthRequest, res) => {
      const parsed = kangUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid sticker upload payload.' });
        return;
      }

      const rawB64 = parsed.data.imageBase64.replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.byteLength === 0 || buf.byteLength > 8 * 1024 * 1024) {
        res.status(400).json({ error: 'Image must be non-empty and under 8 MB.' });
        return;
      }

      try {
        const result = await kangSingleStickerIntoUserPack({
          ownerTelegramId: parsed.data.ownerTelegramId,
          ownerFirstName: req.profile?.displayName || 'Krish',
          ownerUid: req.profile?.uid || null,
          packShortName: parsed.data.packShortName,
          packTitle: parsed.data.packTitle,
          emoji: parsed.data.emoji || '✨',
          imageBuffer: buf,
        });

        if (!result.ok) {
          res.status(400).json({ error: result.error });
          return;
        }

        res.status(201).json({
          packName: result.packName,
          packLink: `https://t.me/addstickers/${result.packName}`,
          message: result.createdNew
            ? `Created sticker pack "${result.packTitle}" on Telegram.`
            : `Added sticker to "${result.packTitle}" (${result.stickerCount} total).`,
        });
      } catch (err) {
        console.error('[Stickers] Kang upload error:', err);
        res.status(500).json({ error: 'Failed to process or upload sticker image.' });
      }
    }
  );

  app.patch('/api/stickers/:packName/title', requireAuth, async (req: AuthRequest, res) => {
    const packName = extractPackNameInput(req.params.packName || '');
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 64) : '';
    if (!packName || !title) {
      res.status(400).json({ error: 'Pack name and new title are required.' });
      return;
    }

    const [packRow] = await db
      .select()
      .from(stickerPacks)
      .where(eq(stickerPacks.packName, packName))
      .limit(1);

    if (
      req.profile?.role !== 'admin' &&
      packRow?.ownerUid &&
      packRow.ownerUid !== req.profile?.uid
    ) {
      res.status(403).json({ error: 'Only the pack creator or admin may rename this pack.' });
      return;
    }

    const apiRes = await setTelegramStickerSetTitle(packName, title);
    if (!apiRes.ok) {
      res.status(400).json({ error: apiRes.error });
      return;
    }

    if (packRow) {
      await db
        .update(stickerPacks)
        .set({ packTitle: title, updatedAt: new Date() })
        .where(eq(stickerPacks.id, packRow.id));
    }

    res.json({ ok: true });
  });

  app.delete('/api/stickers/sticker', requireAuth, async (req: AuthRequest, res) => {
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    if (!fileId) {
      res.status(400).json({ error: 'Sticker fileId is required.' });
      return;
    }
    const delRes = await deleteTelegramStickerFromSet(fileId);
    if (!delRes.ok) {
      res.status(400).json({ error: delRes.error });
      return;
    }
    res.json({ ok: true });
  });
}
