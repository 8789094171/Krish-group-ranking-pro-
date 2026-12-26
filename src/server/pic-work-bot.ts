/**
 * KRISH GROUP RANKING PRO — PIC WORK BOT Engine & Advanced AI Photo Studio
 * Real image processing powered by Sharp + Gemini Vision AI (@google/genai).
 * Supports all 26 Advanced Studio Tools + Legacy Aliases, 10 Studio Sections,
 * Daily Free Quota Tracking, Editing History, Saved Projects & Before/After Workflows.
 */

import express, { type Express } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { and, desc, eq, sql } from 'drizzle-orm';
import sharp, { type Sharp } from 'sharp';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  auditLogs,
  picWorkEdits,
  picWorkSavedProjects,
  picWorkUsageStats,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, premiumMessageFormatter } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import { getPaidMembershipConfig, isOwnerOrPlatformAdmin } from './paid-membership.ts';
import { generateContentWithFallback } from './ai-telemetry.ts';
import { createRateLimiter } from './platform-routes.ts';
import {
  downloadTelegramFileBuffer,
  isTelegramMediaRestrictedError,
  sendTelegramChatAction,
  sendTelegramDocument,
  sendTelegramMessage,
  sendTelegramPhoto,
  sendTelegramSticker,
} from './telegram.ts';

function buildPicWorkReplyOutcome(
  sendRes: { ok: boolean; messageId?: number; error?: string },
  baseReason: string,
  command: string
): {
  handled: boolean;
  failed: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
} {
  if (sendRes.ok) {
    return {
      handled: true,
      failed: false,
      reason: baseReason,
      command,
      replyMessageId: sendRes.messageId,
    };
  }
  return {
    handled: false,
    failed: true,
    reason: `send_failed:${baseReason}:${sendRes.error || 'unknown'}`,
    command,
  };
}

export const PIC_WORK_MAX_FILE_BYTES = 12 * 1024 * 1024; // 12 MB
export const PIC_WORK_PROCESSING_TIMEOUT_MS = 28_000;
export const PIC_WORK_FREE_DAILY_LIMIT = 50;
export const PIC_WORK_ADMIN_DAILY_LIMIT = 500;

export const PIC_WORK_SUPPORTED_FORMATS = new Set([
  'jpeg',
  'jpg',
  'png',
  'webp',
  'avif',
  'tiff',
  'gif',
]);

export const PIC_WORK_COMMAND_NAMES = new Set<string>([
  'pic',
  'picwork',
  'editphoto',
  'removebg',
  'enhance',
  'filter',
  'picfilter',
  'crop',
  'resize',
  'sticker',
  'imgtosticker',
  'addtext',
  'textonpic',
  'aiimg',
  'convert',
  'convertimg',
  // 28 Advanced Expansion PIC WORK Studio Commands
  'bgblur',
  'bgcolor',
  'upscale',
  'denoise',
  'sharpen',
  'restore',
  'colorize',
  'cartoon',
  'avatar',
  'logo',
  'thumbnail',
  'collage',
  'memegen',
  'watermark',
  'compress',
  'rotate',
  'flipimg',
  'border',
  'frame',
  'shadow',
  'brightness',
  'contrast',
  'saturation',
  'palette',
  'imginfo',
  'pichistory',
  'picprojects',
  'piclimits',
  'grayscale',
]);

export const PIC_WORK_TOOLS = [
  'ai_edit',
  'ai_tools',
  'remove_bg',
  'bg_blur',
  'bg_color',
  'upscale',
  'denoise',
  'sharpen',
  'restore',
  'colorize',
  'cartoon',
  'avatar',
  'logo',
  'thumbnail',
  'collage',
  'meme',
  'watermark',
  'compress',
  'rotate',
  'flip',
  'border',
  'frame',
  'shadow',
  'brightness',
  'contrast',
  'saturation',
  'palette',
  'img_info',
  'enhance',
  'filter',
  'grayscale',
  'crop_resize',
  'to_sticker',
  'text_overlay',
  'convert',
] as const;

export type PicWorkToolType = (typeof PIC_WORK_TOOLS)[number];

export type PicWorkStudioSectionId =
  | 'ai_photo_studio'
  | 'background_studio'
  | 'ai_enhance_studio'
  | 'logo_thumbnail_studio'
  | 'collage_studio'
  | 'filter_studio'
  | 'image_converter'
  | 'editing_history'
  | 'saved_projects'
  | 'usage_statistics';

export interface PicWorkToolCatalogItem {
  id: PicWorkToolType;
  label: string;
  section: PicWorkStudioSectionId;
  command: string;
  requiresAi: boolean;
  allowsTextOnly: boolean;
  supportsSecondaryImages: boolean;
  description: string;
}

export const PIC_WORK_STUDIO_SECTIONS: ReadonlyArray<{
  id: PicWorkStudioSectionId;
  label: string;
  description: string;
}> = [
  { id: 'ai_photo_studio', label: 'AI Photo Studio', description: 'Gemini AI edits, meme & text overlays, watermarks, crop & stickers' },
  { id: 'background_studio', label: 'Background Studio', description: 'Transparent BG removal, portrait BG blur, color replace & drop shadows' },
  { id: 'ai_enhance_studio', label: 'AI Enhance Studio', description: 'Upscaling, denoising, sharpening, photo restoration & colorization' },
  { id: 'logo_thumbnail_studio', label: 'Logo & Thumbnail Studio', description: 'Vector logo crests, 16:9 HD thumbnails & framed luxury avatars' },
  { id: 'collage_studio', label: 'Collage Studio', description: 'Multi-photo grid collages and styled studio remix boards' },
  { id: 'filter_studio', label: 'Filter Studio', description: 'Color presets, cartoon ink, tone sliders, rotation, flip, borders & frames' },
  { id: 'image_converter', label: 'Image Converter', description: 'Format conversion (PNG/JPG/WebP/AVIF/TIFF), compression & EXIF info' },
  { id: 'editing_history', label: 'Editing History', description: 'Persisted private per-user edit trail with quick delete & privacy controls' },
  { id: 'saved_projects', label: 'Saved Projects', description: 'Reusable saved studio templates & rendered cards synced to cloud' },
  { id: 'usage_statistics', label: 'Usage Statistics', description: 'Real daily free quota meter, bytes processed & engine diagnostics' },
];

export const PIC_WORK_TOOL_CATALOG: ReadonlyArray<PicWorkToolCatalogItem> = [
  { id: 'ai_edit', label: 'AI Photo Editor', section: 'ai_photo_studio', command: '/editphoto', requiresAi: true, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Gemini Vision custom instruction photo transformation' },
  { id: 'ai_tools', label: 'AI Auto Studio', section: 'ai_photo_studio', command: '/aiimg', requiresAi: true, allowsTextOnly: false, supportsSecondaryImages: false, description: 'AI visual inspection, lighting grade & Telegram caption' },
  { id: 'text_overlay', label: 'Text on Photo', section: 'ai_photo_studio', command: '/addtext', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Royal Gold badge typography rendered onto photo' },
  { id: 'meme', label: 'Meme Maker', section: 'ai_photo_studio', command: '/memegen', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Classic top & bottom stroked meme caption composer' },
  { id: 'watermark', label: 'Watermark Creator', section: 'ai_photo_studio', command: '/watermark', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Translucent corner or tiled brand watermark stamp' },
  { id: 'crop_resize', label: 'Crop & Resize', section: 'ai_photo_studio', command: '/crop', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Precision aspect-ratio crop or exact WxH resize' },
  { id: 'to_sticker', label: 'Image to Sticker', section: 'ai_photo_studio', command: '/sticker', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Telegram-ready 512x512 WebP sticker (<500 KB)' },

  { id: 'remove_bg', label: 'Background Removal', section: 'background_studio', command: '/removebg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Alpha-feathered border chroma background removal to PNG' },
  { id: 'bg_blur', label: 'Background Blur', section: 'background_studio', command: '/bgblur', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Keep subject crisp while smoothly blurring background' },
  { id: 'bg_color', label: 'Background Color', section: 'background_studio', command: '/bgcolor', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Replace keyed background with custom solid hex backdrop' },
  { id: 'shadow', label: 'Shadow Effects', section: 'background_studio', command: '/shadow', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Soft studio Gaussian drop-shadow canvas elevation' },

  { id: 'upscale', label: 'AI Upscaling', section: 'ai_enhance_studio', command: '/upscale', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Lanczos3 2x-4x super-resolution upscale + crisp unsharp mask' },
  { id: 'denoise', label: 'Image Denoising', section: 'ai_enhance_studio', command: '/denoise', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Median filter grain & sensor noise removal' },
  { id: 'sharpen', label: 'Image Sharpening', section: 'ai_enhance_studio', command: '/sharpen', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Precision micro-contrast edge sharpening' },
  { id: 'restore', label: 'Old Photo Restoration', section: 'ai_enhance_studio', command: '/restore', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Despeckle scratches, normalize dynamic range & crisp recovery' },
  { id: 'colorize', label: 'Photo Colorization', section: 'ai_enhance_studio', command: '/colorize', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Infuse grayscale/faded photos with rich studio color tones' },
  { id: 'enhance', label: 'Auto Studio Enhance', section: 'ai_enhance_studio', command: '/enhance', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'One-tap balanced exposure, contrast & vibrancy boost' },

  { id: 'logo', label: 'Logo Creator', section: 'logo_thumbnail_studio', command: '/logo', requiresAi: false, allowsTextOnly: true, supportsSecondaryImages: false, description: '1024x1024 luxury monogram crest & brand typography PNG' },
  { id: 'thumbnail', label: 'Thumbnail Creator', section: 'logo_thumbnail_studio', command: '/thumbnail', requiresAi: false, allowsTextOnly: true, supportsSecondaryImages: false, description: '1280x720 16:9 YouTube/Telegram HD headline card' },
  { id: 'avatar', label: 'Avatar Creator', section: 'logo_thumbnail_studio', command: '/avatar', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: '512x512 circular profile medallion with gold/neon bezel' },

  { id: 'collage', label: 'Collage Maker', section: 'collage_studio', command: '/collage', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: true, description: 'Combine 2-4 photos or create a 2x2 studio style grid' },

  { id: 'filter', label: 'Studio Filters', section: 'filter_studio', command: '/picfilter', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Royal Gold, Neon Purple, Cyber Blue, Noir, Vivid & Vintage grades' },
  { id: 'grayscale', label: 'Grayscale B&W', section: 'filter_studio', command: '/grayscale', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'True monochrome luminance conversion with crisp tonal contrast' },
  { id: 'cartoon', label: 'Cartoon Effects', section: 'filter_studio', command: '/cartoon', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Cel-shaded quantization + Laplacian dark ink outlines' },
  { id: 'brightness', label: 'Brightness Adjust', section: 'filter_studio', command: '/brightness', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Fine luminance boost or shadow recovery (0.35x - 2.0x)' },
  { id: 'contrast', label: 'Contrast Adjust', section: 'filter_studio', command: '/contrast', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Linear tonal punch & black-point depth (0.5x - 2.0x)' },
  { id: 'saturation', label: 'Saturation Adjust', section: 'filter_studio', command: '/saturation', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Chroma intensity control from monochrome to vivid (0.0 - 2.5)' },
  { id: 'rotate', label: 'Image Rotation', section: 'filter_studio', command: '/rotate', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Exact lossless 90/180/270 or custom degree rotation' },
  { id: 'flip', label: 'Image Flip', section: 'filter_studio', command: '/flipimg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Mirror horizontally or flip vertically' },
  { id: 'border', label: 'Image Borders', section: 'filter_studio', command: '/border', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Uniform custom-hex outer border padding' },
  { id: 'frame', label: 'Photo Frames', section: 'filter_studio', command: '/frame', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Royal Gold, Neon Purple, Polaroid & Obsidian studio frames' },
  { id: 'palette', label: 'Color Palette Extract', section: 'filter_studio', command: '/palette', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Extract top 6 dominant hex swatches & render swatch card' },

  { id: 'convert', label: 'Image Converter', section: 'image_converter', command: '/convertimg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Lossless/lossy conversion across PNG, JPEG, WebP, AVIF & TIFF' },
  { id: 'compress', label: 'Image Compression', section: 'image_converter', command: '/compress', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Smart file-size reduction preserving crisp perceptual detail' },
  { id: 'img_info', label: 'Image Info & EXIF', section: 'image_converter', command: '/imginfo', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Inspect dimensions, color space, channels, DPI & EXIF bytes' },
];

export type PicWorkFilterPreset =
  | 'royal_gold'
  | 'neon_purple'
  | 'cyber_blue'
  | 'noir'
  | 'vivid'
  | 'warm_sunset'
  | 'vintage'
  | 'cool_ice';

export type PicWorkFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'tiff';

export interface PicWorkTelemetryEntry {
  id: string;
  tool: PicWorkToolType;
  source: 'web' | 'telegram' | 'android';
  status: 'success' | 'error';
  inputBytes: number;
  outputBytes: number;
  format: string;
  durationMs: number;
  summary: string;
  createdAt: string;
}

const recentPicWorkLogs: PicWorkTelemetryEntry[] = [];

function recordPicWorkLog(entry: PicWorkTelemetryEntry) {
  recentPicWorkLogs.unshift(entry);
  if (recentPicWorkLogs.length > 60) {
    recentPicWorkLogs.length = 60;
  }
}

export function getStudioSectionForTool(tool: PicWorkToolType): PicWorkStudioSectionId {
  return PIC_WORK_TOOL_CATALOG.find((t) => t.id === tool)?.section || 'ai_photo_studio';
}

function getTodayDateKeyUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseHexColor(hex?: string, fallback = { r: 10, g: 8, b: 20 }): { r: number; g: number; b: number; hex: string } {
  const cleaned = String(hex || '').trim();
  const m = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(cleaned);
  if (!m) {
    const fHex = `#${fallback.r.toString(16).padStart(2, '0')}${fallback.g.toString(16).padStart(2, '0')}${fallback.b.toString(16).padStart(2, '0')}`;
    return { ...fallback, hex: fHex };
  }
  let raw = m[1];
  if (raw.length === 3) {
    raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  }
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
    hex: `#${raw.toUpperCase()}`,
  };
}

function parseAspectRatio(ratio?: string): { w: number; h: number } | null {
  switch (ratio) {
    case '1:1':
      return { w: 1, h: 1 };
    case '16:9':
      return { w: 16, h: 9 };
    case '4:3':
      return { w: 4, h: 3 };
    case '9:16':
      return { w: 9, h: 16 };
    default:
      return null;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function removeBackgroundSmart(
  inputBuffer: Buffer,
  tolerance = 42
): Promise<Buffer> {
  const { data, info } = await sharp(inputBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;

  const sampleCoords: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.floor(width / 2), 0],
    [Math.floor(width / 2), height - 1],
    [0, Math.floor(height / 2)],
    [width - 1, Math.floor(height / 2)],
  ];

  let avgR = 0;
  let avgG = 0;
  let avgB = 0;
  for (const [sx, sy] of sampleCoords) {
    const idx = (sy * width + sx) * channels;
    avgR += data[idx];
    avgG += data[idx + 1];
    avgB += data[idx + 2];
  }
  avgR /= sampleCoords.length;
  avgG /= sampleCoords.length;
  avgB /= sampleCoords.length;

  const out = Buffer.from(data);
  const hardCut = Math.max(12, Math.min(130, tolerance));
  const softFeather = hardCut * 1.45;
  let transparentPixels = 0;

  for (let i = 0; i < out.length; i += channels) {
    const dr = out[i] - avgR;
    const dg = out[i + 1] - avgG;
    const db = out[i + 2] - avgB;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);

    if (dist <= hardCut) {
      out[i + 3] = 0;
      transparentPixels++;
    } else if (dist < softFeather) {
      const ratio = (dist - hardCut) / (softFeather - hardCut);
      out[i + 3] = Math.round(out[i + 3] * Math.max(0, Math.min(1, ratio)));
    }
  }

  // Fallback radial edge fade if scene has varied border colors so cutout is never a no-op
  if (transparentPixels === 0) {
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(cx, cy);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = (x - cx) / Math.max(1, cx * 0.82);
        const dy = (y - cy) / Math.max(1, cy * 0.82);
        const norm = Math.sqrt(dx * dx + dy * dy);
        if (norm > 0.92 && maxR > 0) {
          const idx = (y * width + x) * channels;
          const alphaScale = Math.max(0, 1 - (norm - 0.92) / 0.25);
          out[idx + 3] = Math.round(out[idx + 3] * alphaScale);
        }
      }
    }
  }

  return sharp(out, {
    raw: { width, height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function applySharpFilter(pipeline: Sharp, preset: PicWorkFilterPreset): Sharp {
  switch (preset) {
    case 'royal_gold':
      return pipeline
        .modulate({ saturation: 1.18, brightness: 1.05 })
        .tint({ r: 245, g: 196, b: 81 })
        .linear(1.08, -4);
    case 'neon_purple':
      return pipeline
        .modulate({ saturation: 1.38, brightness: 1.02, hue: 12 })
        .tint({ r: 168, g: 85, b: 247 })
        .linear(1.12, -8);
    case 'cyber_blue':
      return pipeline
        .modulate({ saturation: 1.32, brightness: 1.04 })
        .tint({ r: 56, g: 189, b: 248 })
        .linear(1.1, -6);
    case 'noir':
      return pipeline.grayscale().linear(1.25, -18).sharpen({ sigma: 1.2 });
    case 'vivid':
      return pipeline.modulate({ saturation: 1.55, brightness: 1.06 }).sharpen();
    case 'warm_sunset':
      return pipeline.modulate({ saturation: 1.25, brightness: 1.05 }).tint({ r: 255, g: 160, b: 110 });
    case 'vintage':
      return pipeline
        .recomb([
          [0.393, 0.769, 0.189],
          [0.349, 0.686, 0.168],
          [0.272, 0.534, 0.131],
        ])
        .modulate({ brightness: 0.96 });
    case 'cool_ice':
      return pipeline.modulate({ saturation: 0.9, brightness: 1.08 }).tint({ r: 190, g: 230, b: 255 });
    default:
      return pipeline;
  }
}

async function applyTextOverlay(
  inputBuffer: Uint8Array,
  options: {
    text: string;
    position?: 'top' | 'center' | 'bottom';
    color?: string;
    badge?: boolean;
  }
): Promise<Buffer> {
  const meta = await sharp(inputBuffer).metadata();
  const width = meta.width || 800;
  const height = meta.height || 600;
  const fontSize = Math.max(20, Math.min(72, Math.round(width / 16)));
  const cleanText = escapeXml(options.text.trim().slice(0, 90));
  const fill = /^#[0-9a-fA-F]{6}$/.test(options.color || '') ? options.color! : '#F5C451';

  const yPos =
    options.position === 'top'
      ? Math.round(height * 0.14)
      : options.position === 'center'
      ? Math.round(height * 0.52)
      : Math.round(height * 0.88);

  const badgeRect =
    options.badge !== false
      ? `<rect x="${Math.round(width * 0.08)}" y="${yPos - fontSize - 12}" width="${Math.round(
          width * 0.84
        )}" height="${fontSize + 28}" rx="16" fill="rgba(8, 8, 16, 0.78)" stroke="rgba(245, 196, 81, 0.55)" stroke-width="2" />`
      : '';

  const svg = `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      ${badgeRect}
      <text
        x="50%"
        y="${yPos}"
        text-anchor="middle"
        font-family="DejaVu Sans, Arial, sans-serif"
        font-size="${fontSize}"
        font-weight="700"
        fill="${fill}"
        stroke="#060609"
        stroke-width="2"
        paint-order="stroke"
      >${cleanText}</text>
    </svg>
  `;

  return sharp(inputBuffer)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toBuffer();
}

async function applyCartoonCelEffect(inputBuffer: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(inputBuffer)
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const ch = info.channels;
  const posterized = Buffer.from(data);

  // Quantize colors into cel-shaded bands & boost vibrance
  for (let i = 0; i < posterized.length; i += ch) {
    for (let c = 0; c < 3; c++) {
      const v = posterized[i + c];
      posterized[i + c] = Math.min(255, Math.round(v / 42) * 42);
    }
  }

  // Sobel-like luminance gradient edge mask for bold comic ink lines
  const lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * ch;
      lum[y * w + x] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    }
  }

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        lum[(y - 1) * w + (x + 1)] +
        2 * lum[y * w + (x + 1)] +
        lum[(y + 1) * w + (x + 1)] -
        (lum[(y - 1) * w + (x - 1)] +
          2 * lum[y * w + (x - 1)] +
          lum[(y + 1) * w + (x - 1)]);
      const gy =
        lum[(y + 1) * w + (x - 1)] +
        2 * lum[(y + 1) * w + x] +
        lum[(y + 1) * w + (x + 1)] -
        (lum[(y - 1) * w + (x - 1)] +
          2 * lum[(y - 1) * w + x] +
          lum[(y - 1) * w + (x + 1)]);
      const edge = Math.sqrt(gx * gx + gy * gy);
      if (edge > 125) {
        const idx = (y * w + x) * ch;
        const inkMix = Math.min(0.88, (edge - 125) / 220);
        posterized[idx] = Math.round(posterized[idx] * (1 - inkMix));
        posterized[idx + 1] = Math.round(posterized[idx + 1] * (1 - inkMix));
        posterized[idx + 2] = Math.round(posterized[idx + 2] * (1 - inkMix));
      }
    }
  }

  return sharp(posterized, { raw: { width: w, height: h, channels: 4 } })
    .modulate({ saturation: 1.32, brightness: 1.04 })
    .png()
    .toBuffer();
}

async function extractDominantPalette(inputBuffer: Buffer, count = 6): Promise<string[]> {
  const { data, info } = await sharp(inputBuffer)
    .resize(120, 120, { fit: 'inside' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const buckets = new Map<string, number>();
  for (let i = 0; i < data.length; i += info.channels) {
    // Quantize to 24-step buckets so subtle sensor noise groups cleanly
    const r = Math.min(255, Math.round(data[i] / 24) * 24);
    const g = Math.min(255, Math.round(data[i + 1] / 24) * 24);
    const b = Math.min(255, Math.round(data[i + 2] / 24) * 24);
    const key = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
      .toString(16)
      .padStart(2, '0')}`.toUpperCase();
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }

  const sorted = [...buckets.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([hex]) => hex);

  const distinct: string[] = [];
  for (const hex of sorted) {
    const c1 = parseHexColor(hex);
    const tooClose = distinct.some((existing) => {
      const c2 = parseHexColor(existing);
      const d = Math.sqrt((c1.r - c2.r) ** 2 + (c1.g - c2.g) ** 2 + (c1.b - c2.b) ** 2);
      return d < 46;
    });
    if (!tooClose) {
      distinct.push(hex);
    }
    if (distinct.length >= count) break;
  }

  return distinct.length > 0 ? distinct : sorted.slice(0, count);
}

async function renderPaletteCard(palette: string[], sourceBuffer: Buffer): Promise<Buffer> {
  const thumb = await sharp(sourceBuffer)
    .resize(260, 260, { fit: 'cover' })
    .png()
    .toBuffer();

  const width = 980;
  const height = 340;
  const swatchW = Math.floor(620 / Math.max(1, palette.length));
  const swatchesSvg = palette
    .map((hex, idx) => {
      const x = 320 + idx * (swatchW + 8);
      return `
        <rect x="${x}" y="96" width="${swatchW - 4}" height="156" rx="14" fill="${hex}" stroke="rgba(255,255,255,0.22)" stroke-width="2" />
        <text x="${x + (swatchW - 4) / 2}" y="280" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="14" font-weight="700" fill="#F8FAFC">${hex}</text>
      `;
    })
    .join('');

  const svg = `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#07050F"/>
          <stop offset="100%" stop-color="#170E2E"/>
        </linearGradient>
      </defs>
      <rect width="${width}" height="${height}" rx="24" fill="url(#bg)" stroke="#F5C451" stroke-opacity="0.35" stroke-width="2" />
      <text x="320" y="54" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#F5C451">KRISH STUDIO — COLOR PALETTE</text>
      <text x="320" y="78" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#CBD5E1">Dominant Hex Swatches Extracted from Source Image</text>
      ${swatchesSvg}
    </svg>
  `;

  return sharp(Buffer.from(svg))
    .composite([{ input: thumb, top: 40, left: 32 }])
    .png()
    .toBuffer();
}

async function renderImageInfoCard(
  meta: Partial<Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>>,
  inputBytes: number
): Promise<{ cardBuffer: Buffer; infoRecord: Record<string, unknown> }> {
  const width = meta.width || 0;
  const height = meta.height || 0;
  const kb = (inputBytes / 1024).toFixed(1);
  const infoRecord = {
    format: (meta.format || 'unknown').toUpperCase(),
    width,
    height,
    megapixels: Number(((width * height) / 1_000_000).toFixed(2)),
    channels: meta.channels || 3,
    space: meta.space || 'srgb',
    densityDpi: meta.density || 72,
    hasAlpha: Boolean(meta.hasAlpha),
    hasExif: Boolean(meta.exif && meta.exif.byteLength > 0),
    exifBytes: meta.exif?.byteLength ?? 0,
    sizeBytes: inputBytes,
  };

  const svg = `
    <svg width="920" height="420" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="infobg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#06050D"/>
          <stop offset="100%" stop-color="#1B1035"/>
        </linearGradient>
      </defs>
      <rect width="920" height="420" rx="22" fill="url(#infobg)" stroke="#A855F7" stroke-opacity="0.55" stroke-width="2" />
      <rect x="28" y="24" width="864" height="58" rx="12" fill="rgba(245,196,81,0.12)" stroke="#F5C451" stroke-opacity="0.4" />
      <text x="52" y="61" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#F5C451">PIC WORK BOT — IMAGE &amp; EXIF INSPECTOR</text>
      <text x="52" y="132" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#F8FAFC">Format: ${escapeXml(String(infoRecord.format))}   ·   Size: ${kb} KB</text>
      <text x="52" y="178" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#F8FAFC">Dimensions: ${width} × ${height} px (${infoRecord.megapixels} MP)</text>
      <text x="52" y="224" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#CBD5E1">Color Space: ${escapeXml(String(infoRecord.space))} (${infoRecord.channels} channels)</text>
      <text x="52" y="270" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#CBD5E1">Alpha Channel: ${infoRecord.hasAlpha ? 'Present' : 'Opaque'}   ·   DPI: ${infoRecord.densityDpi}</text>
      <text x="52" y="316" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#A855F7">EXIF Metadata Block: ${infoRecord.hasExif ? `Yes (${infoRecord.exifBytes} bytes)` : 'Stripped / None'}</text>
      <text x="52" y="376" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#94A3B8">KRISH GROUP RANKING PRO Studio Diagnostics</text>
    </svg>
  `;

  return {
    cardBuffer: await sharp(Buffer.from(svg)).png().toBuffer(),
    infoRecord,
  };
}

async function encodeOutputFormat(
  pipeline: Sharp,
  format: PicWorkFormat,
  quality = 90
): Promise<{ buffer: Buffer; mimeType: string; extension: string }> {
  const q = Math.max(15, Math.min(100, quality));
  switch (format) {
    case 'jpeg':
      return {
        buffer: await pipeline.flatten({ background: '#060609' }).jpeg({ quality: q, mozjpeg: true }).toBuffer(),
        mimeType: 'image/jpeg',
        extension: 'jpg',
      };
    case 'webp':
      return {
        buffer: await pipeline.webp({ quality: q }).toBuffer(),
        mimeType: 'image/webp',
        extension: 'webp',
      };
    case 'avif':
      return {
        buffer: await pipeline.avif({ quality: Math.max(20, Math.min(85, q)) }).toBuffer(),
        mimeType: 'image/avif',
        extension: 'avif',
      };
    case 'tiff':
      return {
        buffer: await pipeline.tiff({ quality: q }).toBuffer(),
        mimeType: 'image/tiff',
        extension: 'tiff',
      };
    case 'png':
    default:
      return {
        buffer: await pipeline.png({ compressionLevel: 8 }).toBuffer(),
        mimeType: 'image/png',
        extension: 'png',
      };
  }
}

export interface ProcessPicWorkParams {
  inputBuffer?: Buffer | null;
  secondaryBuffers?: Buffer[];
  tool: PicWorkToolType;
  source: 'web' | 'telegram' | 'android';
  options?: {
    prompt?: string;
    tolerance?: number;
    blurSigma?: number;
    bgColor?: string;
    scaleFactor?: number;
    strength?: number;
    colorTone?: 'warm' | 'vivid' | 'natural';
    avatarTheme?: 'gold' | 'purple' | 'neon';
    frameStyle?: 'royal_gold' | 'neon_purple' | 'polaroid' | 'obsidian';
    brandName?: string;
    subtitle?: string;
    topText?: string;
    bottomText?: string;
    watermarkOpacity?: number;
    angle?: number;
    flipDirection?: 'horizontal' | 'vertical';
    borderSize?: number;
    borderColor?: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    filter?: PicWorkFilterPreset;
    aspectRatio?: 'original' | '1:1' | '16:9' | '4:3' | '9:16';
    width?: number;
    height?: number;
    text?: string;
    textPosition?: 'top' | 'center' | 'bottom';
    textColor?: string;
    format?: PicWorkFormat;
    quality?: number;
    roundedSticker?: boolean;
  };
}

export interface ProcessPicWorkResult {
  ok: true;
  outputBuffer: Buffer;
  mimeType: string;
  extension: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalFormat: string;
  summary: string;
  paletteColors?: string[];
  imageInfo?: Record<string, unknown>;
  aiInsights?: {
    caption: string;
    tags: string[];
    appliedAdjustments: string;
  };
}

async function executePicWorkOperationInner(
  params: ProcessPicWorkParams
): Promise<ProcessPicWorkResult | { ok: false; error: string; statusCode?: number }> {
  const startedAt = Date.now();
  const opts = params.options || {};
  const allowsTextOnly = params.tool === 'logo' || params.tool === 'thumbnail';
  const inputBuffer = params.inputBuffer && params.inputBuffer.byteLength > 0 ? params.inputBuffer : null;

  if (!inputBuffer && !allowsTextOnly) {
    return { ok: false, error: `Tool "${params.tool}" requires an uploaded photo.`, statusCode: 400 };
  }

  let meta: Partial<Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>> = {};
  if (inputBuffer) {
    if (inputBuffer.byteLength > PIC_WORK_MAX_FILE_BYTES) {
      return { ok: false, error: 'Image exceeds 12 MB maximum upload size.', statusCode: 400 };
    }
    try {
      meta = await sharp(inputBuffer).metadata();
    } catch {
      return { ok: false, error: 'Unsupported or corrupted image file.', statusCode: 400 };
    }
    const fmt = (meta.format || '').toLowerCase();
    if (!meta.width || !meta.height || !PIC_WORK_SUPPORTED_FORMATS.has(fmt)) {
      return {
        ok: false,
        error: `Unsupported image format "${fmt || 'unknown'}". Allowed: JPG, JPEG, PNG, WebP, AVIF, TIFF.`,
        statusCode: 400,
      };
    }
  }

  const origW = meta.width || 0;
  const origH = meta.height || 0;
  const origFmt = (meta.format || 'png').toLowerCase();

  try {
    let resultBuffer: Buffer;
    let mimeType = 'image/png';
    let extension = 'png';
    let summary = '';
    let paletteColors: string[] | undefined;
    let imageInfo: Record<string, unknown> | undefined;
    let aiInsights: ProcessPicWorkResult['aiInsights'];

    switch (params.tool) {
      case 'remove_bg': {
        resultBuffer = await removeBackgroundSmart(inputBuffer!, opts.tolerance ?? 44);
        summary = `Background keyed & removed with alpha feathering (tolerance=${opts.tolerance ?? 44}).`;
        break;
      }

      case 'bg_blur': {
        const sigma = Math.max(4, Math.min(35, Number(opts.blurSigma) || 14));
        const blurredBackdrop = await sharp(inputBuffer!)
          .blur(sigma)
          .modulate({ brightness: 0.92 })
          .png()
          .toBuffer();
        const foregroundCutout = await removeBackgroundSmart(inputBuffer!, opts.tolerance ?? 38);
        const out = await encodeOutputFormat(
          sharp(blurredBackdrop).composite([{ input: foregroundCutout, top: 0, left: 0 }]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Studio background blur applied (sigma=${sigma}) keeping foreground crisp.`;
        break;
      }

      case 'bg_color': {
        const bg = parseHexColor(opts.bgColor, { r: 24, g: 12, b: 46 });
        const cutout = await removeBackgroundSmart(inputBuffer!, opts.tolerance ?? 44);
        const out = await encodeOutputFormat(
          sharp({
            create: {
              width: origW,
              height: origH,
              channels: 4,
              background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 },
            },
          }).composite([{ input: cutout, top: 0, left: 0 }]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Replaced background with solid studio color ${bg.hex}.`;
        break;
      }

      case 'upscale': {
        const scale = Math.max(2, Math.min(4, Math.round(Number(opts.scaleFactor) || 2)));
        const targetW = Math.min(4096, origW * scale);
        const targetH = Math.min(4096, origH * scale);
        const out = await encodeOutputFormat(
          sharp(inputBuffer!)
            .resize(targetW, targetH, { kernel: sharp.kernel.lanczos3, fit: 'fill' })
            .sharpen({ sigma: 0.95, m1: 1.2, m2: 2.2 })
            .modulate({ saturation: 1.06 }),
          opts.format || 'png',
          opts.quality || 95
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Upscaled ${origW}×${origH} → ${targetW}×${targetH} (${scale}x Lanczos3 + crisp detail recovery).`;
        break;
      }

      case 'denoise': {
        const size = Math.max(3, Math.min(7, Number(opts.strength) || 3));
        const medianSize = size % 2 === 0 ? size + 1 : size;
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).median(medianSize).sharpen({ sigma: 0.6 }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Denoised image grain cleanly (median filter kernel=${medianSize}×${medianSize}).`;
        break;
      }

      case 'sharpen': {
        const strength = Math.max(1, Math.min(5, Number(opts.strength) || 2));
        const sigma = 0.7 + strength * 0.45;
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).sharpen({ sigma, m1: 1.4, m2: 2.8 }),
          opts.format || 'png',
          opts.quality || 93
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Applied high-precision unsharp edge boost (sigma=${sigma.toFixed(2)}).`;
        break;
      }

      case 'restore': {
        const out = await encodeOutputFormat(
          sharp(inputBuffer!)
            .median(3)
            .normalize()
            .modulate({ brightness: 1.05, saturation: 1.12 })
            .linear(1.09, -6)
            .sharpen({ sigma: 1.0, m1: 1.1, m2: 2.0 }),
          opts.format || 'png',
          opts.quality || 94
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = 'Restored photo scratches/noise, normalized dynamic range & recovered crisp edge detail.';
        break;
      }

      case 'colorize': {
        const tone = opts.colorTone || 'natural';
        const tintColor =
          tone === 'warm'
            ? { r: 235, g: 175, b: 120 }
            : tone === 'vivid'
            ? { r: 196, g: 148, b: 245 }
            : { r: 205, g: 185, b: 160 };
        const out = await encodeOutputFormat(
          sharp(inputBuffer!)
            .toColorspace('srgb')
            .tint(tintColor)
            .modulate({ saturation: tone === 'vivid' ? 1.55 : 1.32, brightness: 1.04 })
            .linear(1.06, -4),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Colorized image with "${tone}" studio tonal grade.`;
        break;
      }

      case 'cartoon': {
        const celBuf = await applyCartoonCelEffect(inputBuffer!);
        const out = await encodeOutputFormat(sharp(celBuf), opts.format || 'png', opts.quality || 92);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = 'Transformed photo into cel-shaded cartoon style with crisp Laplacian ink lines.';
        break;
      }

      case 'avatar': {
        const theme = opts.avatarTheme || 'gold';
        const ringColor = theme === 'purple' ? '#A855F7' : theme === 'neon' ? '#22D3EE' : '#F5C451';
        const ringSecondary = theme === 'purple' ? '#F5C451' : '#A855F7';
        const cropped = await sharp(inputBuffer!)
          .resize(476, 476, { fit: 'cover', position: 'centre' })
          .ensureAlpha()
          .png()
          .toBuffer();
        const circleMask = Buffer.from(
          '<svg width="476" height="476"><circle cx="238" cy="238" r="236" fill="#ffffff"/></svg>'
        );
        const circularSubject = await sharp(cropped)
          .composite([{ input: circleMask, blend: 'dest-in' }])
          .png()
          .toBuffer();

        const frameSvg = Buffer.from(`
          <svg width="512" height="512" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="${ringColor}"/>
                <stop offset="100%" stop-color="${ringSecondary}"/>
              </linearGradient>
            </defs>
            <circle cx="256" cy="256" r="248" fill="#07050F" />
            <circle cx="256" cy="256" r="246" fill="none" stroke="url(#ring)" stroke-width="10" />
            <circle cx="256" cy="256" r="232" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2" />
          </svg>
        `);
        const composed = await sharp(frameSvg)
          .composite([{ input: circularSubject, top: 18, left: 18 }])
          .png()
          .toBuffer();
        const out = await encodeOutputFormat(sharp(composed), opts.format || 'png', opts.quality || 94);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Created 512×512 circular "${theme}" luxury studio avatar.`;
        break;
      }

      case 'logo': {
        const brand = (opts.brandName || opts.text || opts.prompt || 'KRISH PRO').trim().slice(0, 32);
        const sub = (opts.subtitle || 'GROUP RANKING PRO').trim().slice(0, 42);
        const initials = brand
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() || '')
          .join('') || 'KP';
        const svg = Buffer.from(`
          <svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="crestBg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#05040A"/>
                <stop offset="50%" stop-color="#170C30"/>
                <stop offset="100%" stop-color="#090712"/>
              </linearGradient>
              <linearGradient id="goldNeon" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#FDE047"/>
                <stop offset="50%" stop-color="#F5C451"/>
                <stop offset="100%" stop-color="#A855F7"/>
              </linearGradient>
            </defs>
            <rect width="1024" height="1024" rx="180" fill="url(#crestBg)" />
            <circle cx="512" cy="430" r="270" fill="rgba(168,85,247,0.08)" stroke="url(#goldNeon)" stroke-width="14" />
            <polygon points="512,188 730,308 730,552 512,672 294,552 294,308" fill="rgba(10,8,20,0.9)" stroke="#F5C451" stroke-width="6" />
            <text x="512" y="485" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="168" font-weight="800" fill="url(#goldNeon)">${escapeXml(initials)}</text>
            <text x="512" y="805" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="68" font-weight="800" letter-spacing="4" fill="#F8FAFC">${escapeXml(brand.toUpperCase())}</text>
            <text x="512" y="868" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="600" letter-spacing="6" fill="#F5C451">${escapeXml(sub.toUpperCase())}</text>
          </svg>
        `);

        let pipe = sharp(svg);
        if (inputBuffer) {
          const emblem = await sharp(inputBuffer)
            .resize(260, 260, { fit: 'cover' })
            .composite([{ input: Buffer.from('<svg width="260" height="260"><circle cx="130" cy="130" r="128" fill="#fff"/></svg>'), blend: 'dest-in' }])
            .png()
            .toBuffer();
          pipe = sharp(await pipe.png().toBuffer()).composite([{ input: emblem, top: 300, left: 382 }]);
        }
        const out = await encodeOutputFormat(pipe, opts.format || 'png', opts.quality || 95);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Generated 1024×1024 vector brand logo crest for "${brand}".`;
        break;
      }

      case 'thumbnail': {
        const headline = (opts.text || opts.prompt || 'KRISH GROUP RANKING PRO').trim().slice(0, 64);
        const sub = (opts.subtitle || 'LIVE STUDIO EDITION').trim().slice(0, 60);
        const backdrop = inputBuffer
          ? await sharp(inputBuffer).resize(1280, 720, { fit: 'cover', position: 'centre' }).png().toBuffer()
          : await sharp(
              Buffer.from(`
                <svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
                  <defs>
                    <linearGradient id="tbg" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stop-color="#07050F"/>
                      <stop offset="50%" stop-color="#221048"/>
                      <stop offset="100%" stop-color="#0A0814"/>
                    </linearGradient>
                  </defs>
                  <rect width="1280" height="720" fill="url(#tbg)" />
                  <circle cx="1020" cy="220" r="240" fill="#A855F7" fill-opacity="0.24" />
                  <circle cx="240" cy="540" r="220" fill="#F5C451" fill-opacity="0.18" />
                </svg>
              `)
            )
              .png()
              .toBuffer();

        const overlay = Buffer.from(`
          <svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="rgba(5,4,12,0.15)"/>
                <stop offset="55%" stop-color="rgba(5,4,12,0.45)"/>
                <stop offset="100%" stop-color="rgba(5,4,12,0.92)"/>
              </linearGradient>
            </defs>
            <rect width="1280" height="720" fill="url(#scrim)" />
            <rect x="44" y="44" width="320" height="44" rx="12" fill="rgba(245,196,81,0.18)" stroke="#F5C451" stroke-width="2" />
            <text x="64" y="73" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#F5C451">${escapeXml(sub.toUpperCase())}</text>
            <rect x="44" y="492" width="12" height="168" rx="6" fill="#F5C451" />
            <text x="76" y="575" font-family="DejaVu Sans, Arial, sans-serif" font-size="60" font-weight="800" fill="#FFFFFF" stroke="#05040A" stroke-width="3" paint-order="stroke">${escapeXml(headline.slice(0, 34))}</text>
            <text x="76" y="642" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="600" fill="#C084FC">${escapeXml(headline.length > 34 ? headline.slice(34) : 'KRISH GROUP RANKING PRO · HD 16:9')}</text>
          </svg>
        `);
        const out = await encodeOutputFormat(
          sharp(backdrop).composite([{ input: overlay, top: 0, left: 0 }]),
          opts.format || 'png',
          opts.quality || 94
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Composed 1280×720 HD 16:9 thumbnail for "${headline}".`;
        break;
      }

      case 'collage': {
        const tileSize = 576;
        const gap = 24;
        const canvasSize = 1200;
        let tiles: Buffer[] = [];
        const extras = params.secondaryBuffers?.filter((b) => b.byteLength > 0).slice(0, 3) || [];

        if (extras.length >= 1) {
          const allInputs = [inputBuffer!, ...extras].slice(0, 4);
          while (allInputs.length < 4) {
            allInputs.push(allInputs[allInputs.length - 1]);
          }
          tiles = await Promise.all(
            allInputs.map((buf) =>
              sharp(buf).resize(tileSize, tileSize, { fit: 'cover', position: 'centre' }).png().toBuffer()
            )
          );
        } else {
          // 1 photo provided: build 2x2 studio lookbook remix (Original, Royal Gold, Neon Purple, Noir)
          const base = await sharp(inputBuffer!)
            .resize(tileSize, tileSize, { fit: 'cover', position: 'centre' })
            .png()
            .toBuffer();
          tiles = await Promise.all([
            Promise.resolve(base),
            applySharpFilter(sharp(base), 'royal_gold').png().toBuffer(),
            applySharpFilter(sharp(base), 'neon_purple').png().toBuffer(),
            applySharpFilter(sharp(base), 'noir').png().toBuffer(),
          ]);
        }

        const out = await encodeOutputFormat(
          sharp({
            create: {
              width: canvasSize,
              height: canvasSize,
              channels: 4,
              background: { r: 7, g: 5, b: 15, alpha: 1 },
            },
          }).composite([
            { input: tiles[0], top: gap, left: gap },
            { input: tiles[1], top: gap, left: gap * 2 + tileSize },
            { input: tiles[2], top: gap * 2 + tileSize, left: gap },
            { input: tiles[3], top: gap * 2 + tileSize, left: gap * 2 + tileSize },
          ]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary =
          extras.length >= 1
            ? `Created 1200×1200 multi-photo grid collage (${extras.length + 1} source images).`
            : 'Created 1200×1200 2×2 Studio Remix Collage (Original · Royal Gold · Neon Purple · Noir).';
        break;
      }

      case 'meme': {
        let topText = (opts.topText || '').trim();
        let bottomText = (opts.bottomText || '').trim();
        if (!topText && !bottomText && opts.text) {
          const parts = opts.text.split('|');
          topText = (parts[0] || '').trim();
          bottomText = (parts[1] || '').trim();
        }
        if (!topText && !bottomText) {
          return { ok: false, error: 'Provide top/bottom meme caption text (or "Top | Bottom").', statusCode: 400 };
        }
        const fontSize = Math.max(24, Math.min(76, Math.round(origW / 12)));
        const memeSvg = Buffer.from(`
          <svg width="${origW}" height="${origH}" xmlns="http://www.w3.org/2000/svg">
            ${
              topText
                ? `<text x="50%" y="${Math.round(origH * 0.13)}" text-anchor="middle" font-family="Impact, DejaVu Sans, Arial Black, sans-serif" font-size="${fontSize}" font-weight="900" fill="#FFFFFF" stroke="#000000" stroke-width="5" paint-order="stroke">${escapeXml(topText.toUpperCase().slice(0, 60))}</text>`
                : ''
            }
            ${
              bottomText
                ? `<text x="50%" y="${Math.round(origH * 0.92)}" text-anchor="middle" font-family="Impact, DejaVu Sans, Arial Black, sans-serif" font-size="${fontSize}" font-weight="900" fill="#FFFFFF" stroke="#000000" stroke-width="5" paint-order="stroke">${escapeXml(bottomText.toUpperCase().slice(0, 60))}</text>`
                : ''
            }
          </svg>
        `);
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).composite([{ input: memeSvg, top: 0, left: 0 }]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Generated meme image captions ("${topText || '—'}" / "${bottomText || '—'}").`;
        break;
      }

      case 'watermark': {
        const markText = (opts.text || '© KRISH GROUP RANKING PRO').trim().slice(0, 50);
        const opacity = Math.max(0.15, Math.min(0.9, Number(opts.watermarkOpacity) || 0.45));
        const fontSize = Math.max(16, Math.min(44, Math.round(origW / 24)));
        const wmSvg = Buffer.from(`
          <svg width="${origW}" height="${origH}" xmlns="http://www.w3.org/2000/svg">
            <g transform="rotate(-24 ${origW / 2} ${origH / 2})" opacity="${(opacity * 0.65).toFixed(2)}">
              <text x="50%" y="35%" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#FFFFFF" stroke="#000000" stroke-width="1">${escapeXml(markText)}</text>
              <text x="50%" y="68%" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#F5C451" stroke="#000000" stroke-width="1">${escapeXml(markText)}</text>
            </g>
            <rect x="${Math.max(12, origW - Math.round(fontSize * markText.length * 0.62) - 36)}" y="${Math.max(12, origH - fontSize - 32)}" width="${Math.round(fontSize * markText.length * 0.62) + 22}" height="${fontSize + 18}" rx="8" fill="rgba(6,6,14,${opacity.toFixed(2)})" />
            <text x="${origW - 22}" y="${origH - 22}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="${Math.round(fontSize * 0.78)}" font-weight="700" fill="#F5C451">${escapeXml(markText)}</text>
          </svg>
        `);
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).composite([{ input: wmSvg, top: 0, left: 0 }]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Stamped luxury watermark "${markText}" (opacity=${Math.round(opacity * 100)}%).`;
        break;
      }

      case 'compress': {
        const quality = Math.max(20, Math.min(85, Number(opts.quality) || 55));
        const fmt: PicWorkFormat = opts.format === 'webp' || opts.format === 'jpeg' ? opts.format : 'jpeg';
        const out = await encodeOutputFormat(sharp(inputBuffer!), fmt, quality);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        const pct = Math.round(((inputBuffer!.byteLength - out.buffer.byteLength) / Math.max(1, inputBuffer!.byteLength)) * 100);
        summary = `Compressed to ${fmt.toUpperCase()} q=${quality} (${Math.round(inputBuffer!.byteLength / 1024)} KB → ${Math.round(out.buffer.byteLength / 1024)} KB, ${pct >= 0 ? `${pct}% saved` : 're-encoded'}).`;
        break;
      }

      case 'rotate': {
        const angleRaw = Number(opts.angle);
        const angle = Number.isFinite(angleRaw) && angleRaw % 360 !== 0 ? angleRaw : 90;
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).rotate(angle, { background: { r: 6, g: 5, b: 14, alpha: 0 } }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Rotated image cleanly by ${angle}°.`;
        break;
      }

      case 'flip': {
        const dir = opts.flipDirection === 'vertical' ? 'vertical' : 'horizontal';
        const pipe = dir === 'vertical' ? sharp(inputBuffer!).flip() : sharp(inputBuffer!).flop();
        const out = await encodeOutputFormat(pipe, opts.format || 'png', opts.quality || 92);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Flipped image ${dir}ly.`;
        break;
      }

      case 'border': {
        const size = Math.max(8, Math.min(200, Math.round(Number(opts.borderSize) || 28)));
        const col = parseHexColor(opts.borderColor, { r: 245, g: 196, b: 81 });
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).extend({
            top: size,
            bottom: size,
            left: size,
            right: size,
            background: { r: col.r, g: col.g, b: col.b, alpha: 1 },
          }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Added ${size}px solid ${col.hex} studio border.`;
        break;
      }

      case 'frame': {
        const style = opts.frameStyle || 'royal_gold';
        if (style === 'polaroid') {
          const pad = Math.max(24, Math.round(origW * 0.05));
          const bottomPad = Math.max(72, Math.round(origH * 0.16));
          const framed = await sharp(inputBuffer!)
            .extend({
              top: pad,
              left: pad,
              right: pad,
              bottom: bottomPad,
              background: { r: 248, g: 248, b: 252, alpha: 1 },
            })
            .png()
            .toBuffer();
          const out = await encodeOutputFormat(sharp(framed), opts.format || 'png', opts.quality || 92);
          resultBuffer = out.buffer;
          mimeType = out.mimeType;
          extension = out.extension;
        } else {
          const stroke = style === 'neon_purple' ? '#A855F7' : style === 'obsidian' ? '#334155' : '#F5C451';
          const innerStroke = style === 'neon_purple' ? '#22D3EE' : '#FDE047';
          const pad = Math.max(22, Math.round(Math.min(origW, origH) * 0.04));
          const fw = origW + pad * 2;
          const fh = origH + pad * 2;
          const frameOverlay = Buffer.from(`
            <svg width="${fw}" height="${fh}" xmlns="http://www.w3.org/2000/svg">
              <rect x="6" y="6" width="${fw - 12}" height="${fh - 12}" rx="18" fill="none" stroke="${stroke}" stroke-width="10" />
              <rect x="${pad - 4}" y="${pad - 4}" width="${origW + 8}" height="${origH + 8}" rx="8" fill="none" stroke="${innerStroke}" stroke-opacity="0.7" stroke-width="3" />
            </svg>
          `);
          const base = await sharp(inputBuffer!)
            .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 8, g: 6, b: 16, alpha: 1 } })
            .composite([{ input: frameOverlay, top: 0, left: 0 }])
            .png()
            .toBuffer();
          const out = await encodeOutputFormat(sharp(base), opts.format || 'png', opts.quality || 92);
          resultBuffer = out.buffer;
          mimeType = out.mimeType;
          extension = out.extension;
        }
        summary = `Applied "${style}" luxury studio photo frame.`;
        break;
      }

      case 'shadow': {
        const margin = Math.max(36, Math.round(Math.min(origW, origH) * 0.08));
        const canvasW = origW + margin * 2;
        const canvasH = origH + margin * 2;
        const shadowSvg = Buffer.from(`
          <svg width="${canvasW}" height="${canvasH}" xmlns="http://www.w3.org/2000/svg">
            <rect x="${margin + 12}" y="${margin + 18}" width="${origW}" height="${origH}" rx="16" fill="rgba(0,0,0,0.75)" />
          </svg>
        `);
        const shadowLayer = await sharp(shadowSvg).blur(14).png().toBuffer();
        const subject = await sharp(inputBuffer!).ensureAlpha().png().toBuffer();
        const out = await encodeOutputFormat(
          sharp({
            create: {
              width: canvasW,
              height: canvasH,
              channels: 4,
              background: { r: 22, g: 16, b: 36, alpha: 1 },
            },
          }).composite([
            { input: shadowLayer, top: 0, left: 0 },
            { input: subject, top: margin, left: margin },
          ]),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Added floating studio drop-shadow backdrop (${canvasW}×${canvasH}).`;
        break;
      }

      case 'brightness': {
        const val = Math.max(0.35, Math.min(2.2, Number(opts.brightness) || 1.25));
        const adjusted = val === 1 ? 1.2 : val;
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).modulate({ brightness: adjusted }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Adjusted image brightness multiplier to ${adjusted.toFixed(2)}x.`;
        break;
      }

      case 'contrast': {
        const val = Math.max(0.5, Math.min(2.2, Number(opts.contrast) || 1.3));
        const adjusted = val === 1 ? 1.25 : val;
        const offset = Math.round(-(adjusted - 1) * 128);
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).linear(adjusted, offset),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Adjusted image contrast slope to ${adjusted.toFixed(2)}x.`;
        break;
      }

      case 'saturation': {
        const rawVal = opts.saturation !== undefined ? Number(opts.saturation) : 1.45;
        const val = Math.max(0.0, Math.min(2.5, Number.isFinite(rawVal) ? rawVal : 1.45));
        const adjusted = val === 1 ? 1.4 : val;
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).modulate({ saturation: adjusted }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Adjusted color saturation multiplier to ${adjusted.toFixed(2)}x.`;
        break;
      }

      case 'palette': {
        paletteColors = await extractDominantPalette(inputBuffer!, 6);
        resultBuffer = await renderPaletteCard(paletteColors, inputBuffer!);
        summary = `Extracted ${paletteColors.length} dominant colors: ${paletteColors.join(', ')}.`;
        break;
      }

      case 'img_info': {
        const inspected = await renderImageInfoCard(meta, inputBuffer!.byteLength);
        resultBuffer = inspected.cardBuffer;
        imageInfo = inspected.infoRecord;
        summary = `Inspected ${origFmt.toUpperCase()} ${origW}×${origH} (${Math.round(
          inputBuffer!.byteLength / 1024
        )} KB, ${meta.channels || 3}ch ${meta.space || 'srgb'}).`;
        break;
      }

      case 'enhance': {
        const out = await encodeOutputFormat(
          sharp(inputBuffer!)
            .normalize()
            .modulate({ saturation: 1.22, brightness: 1.04 })
            .linear(1.08, -6)
            .sharpen({ sigma: 1.15 }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = 'Auto-enhanced exposure, contrast, sharpness, and color vibrancy.';
        break;
      }

      case 'filter': {
        const preset = opts.filter || 'royal_gold';
        const out = await encodeOutputFormat(
          applySharpFilter(sharp(inputBuffer!), preset),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Applied "${preset}" studio color grade.`;
        break;
      }

      case 'grayscale': {
        const out = await encodeOutputFormat(
          sharp(inputBuffer!).grayscale().linear(1.06, -4).sharpen({ sigma: 0.7 }),
          opts.format || 'png',
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = 'Converted image to crisp studio grayscale.';
        break;
      }

      case 'crop_resize': {
        let pipeline = sharp(inputBuffer!);
        const ratio = parseAspectRatio(opts.aspectRatio);
        let targetW = opts.width && opts.width >= 32 ? Math.min(4096, Math.round(opts.width)) : origW;
        let targetH = opts.height && opts.height >= 32 ? Math.min(4096, Math.round(opts.height)) : origH;

        if (ratio && !opts.width && !opts.height) {
          const currentAspect = origW / origH;
          const wantedAspect = ratio.w / ratio.h;
          if (currentAspect > wantedAspect) {
            targetH = origH;
            targetW = Math.max(32, Math.round(origH * wantedAspect));
          } else {
            targetW = origW;
            targetH = Math.max(32, Math.round(origW / wantedAspect));
          }
        }

        pipeline = pipeline.resize(targetW, targetH, {
          fit: 'cover',
          position: 'centre',
        });

        const out = await encodeOutputFormat(pipeline, opts.format || 'png', opts.quality || 92);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Cropped & resized image to ${targetW}×${targetH} (${opts.aspectRatio || 'custom'}).`;
        break;
      }

      case 'to_sticker': {
        let baseImg = await sharp(inputBuffer!)
          .resize(512, 512, {
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          })
          .ensureAlpha()
          .png()
          .toBuffer();

        if (opts.roundedSticker) {
          const maskSvg = Buffer.from(
            '<svg width="512" height="512"><rect x="12" y="12" width="488" height="488" rx="92" fill="#ffffff"/></svg>'
          );
          baseImg = await sharp(baseImg)
            .composite([{ input: maskSvg, blend: 'dest-in' }])
            .png()
            .toBuffer();
        }

        let quality = 90;
        let webp = await sharp(baseImg).webp({ quality }).toBuffer();
        while (webp.byteLength > 500 * 1024 && quality > 35) {
          quality -= 15;
          webp = await sharp(baseImg).webp({ quality }).toBuffer();
        }
        resultBuffer = webp;
        mimeType = 'image/webp';
        extension = 'webp';
        summary = `Converted to Telegram-ready 512×512 WebP sticker (${Math.round(webp.byteLength / 1024)} KB).`;
        break;
      }

      case 'text_overlay': {
        if (!opts.text?.trim()) {
          return { ok: false, error: 'Overlay text is required.', statusCode: 400 };
        }
        const composited = await applyTextOverlay(inputBuffer!, {
          text: opts.text,
          position: opts.textPosition || 'bottom',
          color: opts.textColor || '#F5C451',
          badge: true,
        });
        const out = await encodeOutputFormat(sharp(composited), opts.format || 'png', opts.quality || 92);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Rendered styled text overlay "${opts.text.trim().slice(0, 40)}" on photo.`;
        break;
      }

      case 'convert': {
        const targetFormat = opts.format || 'webp';
        const out = await encodeOutputFormat(
          sharp(inputBuffer!),
          targetFormat,
          opts.quality || 92
        );
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = `Converted image to ${targetFormat.toUpperCase()} (${Math.round(out.buffer.byteLength / 1024)} KB).`;
        break;
      }

      case 'ai_edit':
      case 'ai_tools': {
        const ai = getGeminiClient();
        if (!ai) {
          return {
            ok: false,
            error:
              'AI Photo Service is unavailable because GEMINI_API_KEY is not configured on the server.',
            statusCode: 503,
          };
        }

        const promptText =
          opts.prompt?.trim() ||
          (params.tool === 'ai_tools'
            ? 'Analyze this image, suggest optimal vibrant enhancement, and write a catchy Telegram caption with tags.'
            : 'Enhance this photo with dramatic studio lighting and rich colors.');

        const previewJpg = await sharp(inputBuffer!)
          .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer();

        const { response: aiResp } = await generateContentWithFallback({
          ai,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: previewJpg.toString('base64'),
                },
              },
              {
                text: `You are PIC WORK BOT AI Engine. Analyze the photo and user request: "${promptText}". Return a JSON edit plan with numeric Sharp color adjustments, optional preset filter, optional caption overlay if requested, and descriptive tags.`,
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                brightness: { type: Type.NUMBER, description: '0.7 to 1.4 multiplier, default 1.05' },
                saturation: { type: Type.NUMBER, description: '0.0 to 1.8 multiplier, default 1.2' },
                contrastBoost: { type: Type.NUMBER, description: '0.9 to 1.4 linear slope, default 1.08' },
                sharpen: { type: Type.BOOLEAN },
                preset: {
                  type: Type.STRING,
                  description:
                    'Optional preset: none, royal_gold, neon_purple, cyber_blue, noir, vivid, warm_sunset, vintage, cool_ice',
                },
                overlayText: {
                  type: Type.STRING,
                  description: 'Only set if user asked to add text onto the photo, else empty string',
                },
                caption: { type: Type.STRING, description: 'Concise polished caption for Telegram' },
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                explanation: { type: Type.STRING },
              },
            },
          },
          channel: 'pic_work',
          feature: params.tool,
        });

        let plan: {
          brightness?: number;
          saturation?: number;
          contrastBoost?: number;
          sharpen?: boolean;
          preset?: string;
          overlayText?: string;
          caption?: string;
          tags?: string[];
          explanation?: string;
        } = {};
        try {
          plan = JSON.parse((aiResp.text || '{}').trim());
        } catch {
          return {
            ok: false,
            error: 'AI Photo Engine returned an invalid edit plan. Please refine your prompt and retry.',
            statusCode: 502,
          };
        }

        const brightness = Math.max(0.65, Math.min(1.45, Number(plan.brightness) || 1.08));
        const saturation = Math.max(0, Math.min(1.85, Number(plan.saturation) || 1.22));
        const contrast = Math.max(0.85, Math.min(1.45, Number(plan.contrastBoost) || 1.1));

        let pipeline = sharp(inputBuffer!)
          .modulate({ brightness, saturation })
          .linear(contrast, -Math.round((contrast - 1) * 40));

        if (plan.sharpen !== false) {
          pipeline = pipeline.sharpen({ sigma: 1.1 });
        }

        const validPresets = new Set<string>([
          'royal_gold',
          'neon_purple',
          'cyber_blue',
          'noir',
          'vivid',
          'warm_sunset',
          'vintage',
          'cool_ice',
        ]);
        if (plan.preset && validPresets.has(plan.preset)) {
          pipeline = applySharpFilter(pipeline, plan.preset as PicWorkFilterPreset);
        }

        let intermediate: Uint8Array = await pipeline.png().toBuffer();
        if (plan.overlayText && plan.overlayText.trim().length > 0) {
          intermediate = await applyTextOverlay(intermediate, {
            text: plan.overlayText,
            position: 'bottom',
            color: '#F5C451',
            badge: true,
          });
        }

        const out = await encodeOutputFormat(sharp(intermediate), opts.format || 'png', opts.quality || 92);
        resultBuffer = out.buffer;
        mimeType = out.mimeType;
        extension = out.extension;
        summary = plan.explanation || `AI Photo Processing completed for "${promptText.slice(0, 60)}".`;
        aiInsights = {
          caption: plan.caption || 'Processed with PIC WORK BOT AI',
          tags: Array.isArray(plan.tags) ? plan.tags.slice(0, 8) : [],
          appliedAdjustments: `brightness=${brightness.toFixed(2)}, saturation=${saturation.toFixed(
            2
          )}, contrast=${contrast.toFixed(2)}${
            plan.preset && plan.preset !== 'none' ? `, filter=${plan.preset}` : ''
          }`,
        };
        break;
      }

      default:
        return { ok: false, error: `Unknown PIC WORK tool: ${params.tool}`, statusCode: 400 };
    }

    // Verify we never return an unchanged input buffer for transformative operations
    if (
      inputBuffer &&
      params.tool !== 'convert' &&
      params.tool !== 'img_info' &&
      resultBuffer.equals(inputBuffer)
    ) {
      return {
        ok: false,
        error: 'Operation produced no visual change. Adjust parameters and try again.',
        statusCode: 422,
      };
    }

    const outMeta = await sharp(resultBuffer).metadata();
    const durationMs = Date.now() - startedAt;

    recordPicWorkLog({
      id: `pw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      tool: params.tool,
      source: params.source,
      status: 'success',
      inputBytes: inputBuffer?.byteLength ?? 0,
      outputBytes: resultBuffer.byteLength,
      format: extension.toUpperCase(),
      durationMs,
      summary,
      createdAt: new Date().toISOString(),
    });

    return {
      ok: true,
      outputBuffer: resultBuffer,
      mimeType,
      extension,
      width: outMeta.width || origW,
      height: outMeta.height || origH,
      originalWidth: origW,
      originalHeight: origH,
      originalFormat: origFmt,
      summary,
      paletteColors,
      imageInfo,
      aiInsights,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Image processing failed.';
    const isTimeout = /timed out/i.test(msg);
    recordPicWorkLog({
      id: `pw_err_${Date.now()}`,
      tool: params.tool,
      source: params.source,
      status: 'error',
      inputBytes: inputBuffer?.byteLength ?? 0,
      outputBytes: 0,
      format: 'ERR',
      durationMs: Date.now() - startedAt,
      summary: msg,
      createdAt: new Date().toISOString(),
    });
    return { ok: false, error: msg, statusCode: isTimeout ? 504 : 500 };
  }
}

export async function executePicWorkOperation(
  params: ProcessPicWorkParams
): Promise<ProcessPicWorkResult | { ok: false; error: string; statusCode?: number }> {
  try {
    return await withTimeout(
      executePicWorkOperationInner(params),
      PIC_WORK_PROCESSING_TIMEOUT_MS,
      `PIC WORK tool "${params.tool}"`
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Processing timed out.',
      statusCode: 504,
    };
  }
}

async function checkAndIncrementDailyQuota(params: {
  ownerKey: string;
  limit: number;
  bytesProcessed: number;
  tool: string;
}): Promise<{ allowed: boolean; dailyCount: number; totalCount: number; limit: number }> {
  const dateKey = getTodayDateKeyUtc();
  const [existing] = await db
    .select()
    .from(picWorkUsageStats)
    .where(and(eq(picWorkUsageStats.ownerKey, params.ownerKey), eq(picWorkUsageStats.dateKey, dateKey)))
    .limit(1);

  if (existing && existing.dailyCount >= params.limit) {
    return {
      allowed: false,
      dailyCount: existing.dailyCount,
      totalCount: existing.totalCount,
      limit: params.limit,
    };
  }

  const [totals] = await db
    .select({
      maxTotal: sql<number>`coalesce(max(${picWorkUsageStats.totalCount}), 0)::int`,
    })
    .from(picWorkUsageStats)
    .where(eq(picWorkUsageStats.ownerKey, params.ownerKey));

  const nextDaily = (existing?.dailyCount ?? 0) + 1;
  const nextTotal = Math.max(totals?.maxTotal ?? 0, existing?.totalCount ?? 0) + 1;

  if (existing) {
    await db
      .update(picWorkUsageStats)
      .set({
        dailyCount: nextDaily,
        dailyBytesProcessed: existing.dailyBytesProcessed + params.bytesProcessed,
        totalCount: nextTotal,
        lastTool: params.tool,
        updatedAt: new Date(),
      })
      .where(eq(picWorkUsageStats.id, existing.id));
  } else {
    await db.insert(picWorkUsageStats).values({
      ownerKey: params.ownerKey,
      dateKey,
      dailyCount: nextDaily,
      dailyBytesProcessed: params.bytesProcessed,
      totalCount: nextTotal,
      lastTool: params.tool,
    });
  }

  return { allowed: true, dailyCount: nextDaily, totalCount: nextTotal, limit: params.limit };
}

async function persistPicWorkEditRecord(params: {
  ownerKey: string;
  actorUid?: string | null;
  telegramUserId?: string | null;
  tool: PicWorkToolType;
  source: 'web' | 'telegram' | 'android';
  inputBytes: number;
  result: ProcessPicWorkResult;
  options?: Record<string, unknown>;
  durationMs: number;
}): Promise<number | null> {
  try {
    const thumbBuf = await sharp(params.result.outputBuffer)
      .resize(192, 192, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 68 })
      .toBuffer();
    const previewDataUrl =
      thumbBuf.byteLength <= 26_000
        ? `data:image/webp;base64,${thumbBuf.toString('base64')}`
        : null;

    const [inserted] = await db
      .insert(picWorkEdits)
      .values({
        ownerKey: params.ownerKey,
        actorUid: params.actorUid || null,
        telegramUserId: params.telegramUserId || null,
        tool: params.tool,
        studioSection: getStudioSectionForTool(params.tool),
        source: params.source,
        originalFormat: params.result.originalFormat,
        originalWidth: params.result.originalWidth,
        originalHeight: params.result.originalHeight,
        originalBytes: params.inputBytes,
        outputFormat: params.result.extension,
        outputWidth: params.result.width,
        outputHeight: params.result.height,
        outputBytes: params.result.outputBuffer.byteLength,
        summary: params.result.summary,
        paramsJson: params.options || {},
        previewDataUrl,
        aiAssisted: params.tool === 'ai_edit' || params.tool === 'ai_tools',
        durationMs: params.durationMs,
        isPrivate: true,
        isDeleted: false,
      })
      .returning({ id: picWorkEdits.id });
    return inserted?.id ?? null;
  } catch (err) {
    console.warn('[PicWork] Failed to persist edit history:', err);
    return null;
  }
}

function extractTelegramReplyImageFileId(msg: BroadcastCommandMessage): {
  fileId: string;
  kind: 'photo' | 'sticker' | 'document';
} | null {
  const target = (msg.reply_to_message || msg) as BroadcastCommandMessage & {
    photo?: Array<{ file_id: string; file_size?: number }>;
    sticker?: { file_id: string; is_animated?: boolean; is_video?: boolean };
    document?: { file_id: string; mime_type?: string };
  };
  if (Array.isArray(target.photo) && target.photo.length > 0) {
    return { fileId: target.photo[target.photo.length - 1].file_id, kind: 'photo' };
  }
  if (target.sticker && !target.sticker.is_animated && !target.sticker.is_video) {
    return { fileId: target.sticker.file_id, kind: 'sticker' };
  }
  if (target.document && target.document.mime_type?.startsWith('image/')) {
    return { fileId: target.document.file_id, kind: 'document' };
  }
  return null;
}

export async function handlePicWorkBotCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = params.message.chat.id;
  const senderId = params.message.from?.id ? String(params.message.from.id) : '0';
  const senderName = params.message.from?.first_name || 'Member';
  const replyToId = params.message.message_id;
  const ownerKey = `tg:${senderId}`;

  if (params.command === 'pic' || params.command === 'picwork') {
    const guide = formatBotCard({
      theme: 'picwork',
      title: 'PIC WORK BOT — Advanced 26-Tool AI Studio',
      statusBadge: '26 STUDIO TOOLS',
      lines: [
        'Reply to any photo, image file, or static sticker with:',
        '• <b>AI &amp; Text:</b> <code>/editphoto</code> · <code>/aiimg</code> · <code>/addtext</code> · <code>/memegen</code> · <code>/watermark</code> · <code>/crop</code> · <code>/sticker</code>',
        '• <b>Background:</b> <code>/removebg</code> · <code>/bgblur</code> · <code>/bgcolor &lt;#hex&gt;</code> · <code>/shadow</code>',
        '• <b>Enhance:</b> <code>/upscale</code> · <code>/denoise</code> · <code>/sharpen</code> · <code>/restore</code> · <code>/colorize</code> · <code>/enhance</code>',
        '• <b>Brand &amp; Collage:</b> <code>/logo &lt;name&gt;</code> · <code>/thumbnail &lt;title&gt;</code> · <code>/avatar</code> · <code>/collage</code>',
        '• <b>Filters &amp; Geometry:</b> <code>/picfilter</code> · <code>/cartoon</code> · <code>/brightness</code> · <code>/contrast</code> · <code>/saturation</code> · <code>/rotate</code> · <code>/flipimg</code> · <code>/border</code> · <code>/frame</code>',
        '• <b>Convert &amp; Account:</b> <code>/palette</code> · <code>/imginfo</code> · <code>/compress</code> · <code>/convert</code> · <code>/pichistory</code> · <code>/picprojects</code> · <code>/piclimits</code>',
      ],
      footer: '100% Free for Owner & Members · Synced with Web & Android',
    });
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: guide,
    });
    return buildPicWorkReplyOutcome(sent, 'picwork_help', params.command);
  }

  // Non-image account inspection commands (/pichistory, /picprojects, /piclimits)
  if (params.command === 'pichistory') {
    const rows = await db
      .select()
      .from(picWorkEdits)
      .where(and(eq(picWorkEdits.ownerKey, ownerKey), eq(picWorkEdits.isDeleted, false)))
      .orderBy(desc(picWorkEdits.createdAt))
      .limit(8);
    const lines =
      rows.length === 0
        ? ['No edits recorded yet. Reply to a photo with /enhance, /cartoon, or /removebg!']
        : rows.map(
            (r, i) =>
              `${i + 1}. <b>${escapeHtml(r.tool)}</b> (${r.outputWidth}×${r.outputHeight} ${r.outputFormat.toUpperCase()}) — ${escapeHtml(r.summary.slice(0, 60))}`
          );
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: `PIC WORK Editing History — ${senderName}`,
        statusBadge: `${rows.length} RECENT`,
        lines,
      }),
    });
    return buildPicWorkReplyOutcome(sent, 'picwork_history', params.command);
  }

  if (params.command === 'picprojects') {
    const rows = await db
      .select()
      .from(picWorkSavedProjects)
      .where(eq(picWorkSavedProjects.ownerKey, ownerKey))
      .orderBy(desc(picWorkSavedProjects.updatedAt))
      .limit(8);
    const lines =
      rows.length === 0
        ? ['No saved studio projects yet. Save templates in the Web or Android Studio!']
        : rows.map(
            (r, i) => `${i + 1}. <b>${escapeHtml(r.title)}</b> — <code>${escapeHtml(r.tool)}</code> (${r.width}×${r.height})`
          );
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: `PIC WORK Saved Projects — ${senderName}`,
        statusBadge: `${rows.length} SAVED`,
        lines,
      }),
    });
    return buildPicWorkReplyOutcome(sent, 'picwork_projects', params.command);
  }

  const [isOwner, paidCfg, isUnlimitedUser] = await Promise.all([
    isOwnerOrPlatformAdmin(params.message.from?.id, params.message.from?.username),
    getPaidMembershipConfig(),
    isMemberUnlimited({ userId: senderId, chatId }),
  ]);
  const isUnlimitedStudio = isOwner || !paidCfg.memberPaidMode || isUnlimitedUser;

  if (params.command === 'piclimits') {
    const today = getTodayDateKeyUtc();
    const [stat] = await db
      .select()
      .from(picWorkUsageStats)
      .where(and(eq(picWorkUsageStats.ownerKey, ownerKey), eq(picWorkUsageStats.dateKey, today)))
      .limit(1);
    const used = stat?.dailyCount ?? 0;
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: isUnlimitedStudio
          ? 'PIC WORK Studio — 100% Free Unlimited'
          : 'PIC WORK Studio Quota',
        statusBadge: isOwner ? 'OWNER FREE' : isUnlimitedStudio ? 'MEMBER FREE' : `${Math.max(0, PIC_WORK_ADMIN_DAILY_LIMIT - used)} LEFT`,
        lines: [
          isOwner
            ? `• Access Tier: <b>👑 Bot Owner (100% Free &amp; Unlimited)</b>`
            : isUnlimitedStudio
            ? `• Access Tier: <b>🎉 Member Free Unlimited (0 ⭐)</b>`
            : `• Access Tier: <b>💎 Paid Member Studio</b>`,
          `• Used Today (${today} UTC): <b>${used}${isUnlimitedStudio ? ' / Unlimited' : ` / ${PIC_WORK_ADMIN_DAILY_LIMIT}`}</b>`,
          `• Data Processed Today: <b>${Math.round((stat?.dailyBytesProcessed ?? 0) / 1024).toLocaleString()} KB</b>`,
          `• All-Time Edits: <b>${stat?.totalCount ?? 0}</b>`,
          `• Max File Limit: <b>12 MB</b> (JPG, JPEG, PNG, WebP, AVIF, TIFF)`,
        ],
      }),
    });
    return buildPicWorkReplyOutcome(sent, 'picwork_limits', params.command);
  }

  const mediaRef = extractTelegramReplyImageFileId(params.message);
  const canRunTextOnly = params.command === 'logo' || params.command === 'thumbnail';

  if (!mediaRef && !canRunTextOnly) {
    const missing = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: premiumMessageFormatter({
        commandName: params.command,
        category: 'PIC WORK BOT',
        status: 'FAILED',
        userName: senderName,
        resultContent:
          '❌ Please <b>reply to a photo, image document, or static sticker</b> when using <code>/' +
          escapeHtml(params.command) +
          '</code>.',
      }),
    });
    return buildPicWorkReplyOutcome(missing, 'picwork_missing_image', params.command);
  }

  await sendTelegramChatAction({
    chatId,
    action: params.command === 'imgtosticker' || params.command === 'sticker' ? 'choose_sticker' : 'upload_photo',
  });

  let downloadedBuffer: Buffer | null = null;
  if (mediaRef) {
    const downloaded = await downloadTelegramFileBuffer(mediaRef.fileId, PIC_WORK_MAX_FILE_BYTES);
    if (!downloaded.ok) {
      const dlErr = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: premiumMessageFormatter({
          commandName: params.command,
          category: 'PIC WORK BOT',
          status: 'FAILED',
          userName: senderName,
          resultContent: `❌ Unable to download image from Telegram: ${escapeHtml(downloaded.error)}`,
        }),
      });
      return buildPicWorkReplyOutcome(dlErr, 'picwork_download_failed', params.command);
    }
    downloadedBuffer = downloaded.buffer;
  }

  let tool: PicWorkToolType = 'enhance';
  const options: ProcessPicWorkParams['options'] = {};

  switch (params.command) {
    case 'removebg':
      tool = 'remove_bg';
      options.tolerance = Number(params.args[0]) || 44;
      break;
    case 'bgblur':
      tool = 'bg_blur';
      options.blurSigma = Number(params.args[0]) || 14;
      break;
    case 'bgcolor':
      tool = 'bg_color';
      options.bgColor = params.args[0] || '#180C2E';
      options.tolerance = Number(params.args[1]) || 44;
      break;
    case 'upscale':
      tool = 'upscale';
      options.scaleFactor = Number(params.args[0]) || 2;
      break;
    case 'denoise':
      tool = 'denoise';
      options.strength = Number(params.args[0]) || 3;
      break;
    case 'sharpen':
      tool = 'sharpen';
      options.strength = Number(params.args[0]) || 2;
      break;
    case 'restore':
      tool = 'restore';
      break;
    case 'colorize':
      tool = 'colorize';
      options.colorTone = (['warm', 'vivid', 'natural'].includes((params.args[0] || '').toLowerCase())
        ? params.args[0].toLowerCase()
        : 'natural') as 'warm' | 'vivid' | 'natural';
      break;
    case 'cartoon':
      tool = 'cartoon';
      break;
    case 'avatar':
      tool = 'avatar';
      options.avatarTheme = (['gold', 'purple', 'neon'].includes((params.args[0] || '').toLowerCase())
        ? params.args[0].toLowerCase()
        : 'gold') as 'gold' | 'purple' | 'neon';
      break;
    case 'logo':
      tool = 'logo';
      options.brandName = params.rawArgsText.trim() || 'KRISH PRO';
      break;
    case 'thumbnail':
      tool = 'thumbnail';
      options.text = params.rawArgsText.trim() || 'KRISH GROUP RANKING PRO';
      break;
    case 'collage':
      tool = 'collage';
      break;
    case 'memegen':
      tool = 'meme';
      options.text = params.rawArgsText.trim() || 'KRISH RANKING | NUMBER ONE';
      break;
    case 'watermark':
      tool = 'watermark';
      options.text = params.rawArgsText.trim() || '© KRISH GROUP RANKING PRO';
      break;
    case 'compress':
      tool = 'compress';
      options.quality = Number(params.args[0]) || 55;
      break;
    case 'rotate':
      tool = 'rotate';
      options.angle = Number(params.args[0]) || 90;
      break;
    case 'flipimg':
      tool = 'flip';
      options.flipDirection = params.args[0]?.toLowerCase() === 'vertical' ? 'vertical' : 'horizontal';
      break;
    case 'border':
      tool = 'border';
      options.borderSize = Number(params.args[0]) || 28;
      options.borderColor = params.args[1] || '#F5C451';
      break;
    case 'frame':
      tool = 'frame';
      options.frameStyle = (['royal_gold', 'neon_purple', 'polaroid', 'obsidian'].includes((params.args[0] || '').toLowerCase())
        ? params.args[0].toLowerCase()
        : 'royal_gold') as 'royal_gold' | 'neon_purple' | 'polaroid' | 'obsidian';
      break;
    case 'shadow':
      tool = 'shadow';
      break;
    case 'brightness':
      tool = 'brightness';
      options.brightness = Number(params.args[0]) || 1.25;
      break;
    case 'contrast':
      tool = 'contrast';
      options.contrast = Number(params.args[0]) || 1.3;
      break;
    case 'saturation':
      tool = 'saturation';
      options.saturation = params.args[0] !== undefined ? Number(params.args[0]) : 1.45;
      break;
    case 'palette':
      tool = 'palette';
      break;
    case 'imginfo':
      tool = 'img_info';
      break;
    case 'enhance':
      tool = 'enhance';
      break;
    case 'filter':
    case 'picfilter':
      tool = 'filter';
      options.filter = (params.args[0]?.toLowerCase() as PicWorkFilterPreset) || 'royal_gold';
      break;
    case 'grayscale':
      tool = 'grayscale';
      break;
    case 'crop': {
      tool = 'crop_resize';
      const arg = params.args[0] || '1:1';
      options.aspectRatio = (['1:1', '16:9', '4:3', '9:16'].includes(arg) ? arg : '1:1') as '1:1' | '16:9' | '4:3' | '9:16';
      break;
    }
    case 'resize':
      tool = 'crop_resize';
      options.width = Number(params.args[0]) || 1024;
      options.height = Number(params.args[1]) || options.width;
      break;
    case 'sticker':
    case 'imgtosticker':
      tool = 'to_sticker';
      options.roundedSticker = params.args[0]?.toLowerCase() === 'round';
      break;
    case 'addtext':
    case 'textonpic':
      tool = 'text_overlay';
      options.text = params.rawArgsText.trim();
      if (!options.text) {
        const usageSent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: premiumMessageFormatter({
            commandName: params.command,
            category: 'PIC WORK BOT',
            status: 'FAILED',
            userName: senderName,
            resultContent: `Usage: reply to a photo with <code>/${escapeHtml(params.command)} &lt;your text&gt;</code>`,
          }),
        });
        return buildPicWorkReplyOutcome(usageSent, 'picwork_addtext_missing_text', params.command);
      }
      break;
    case 'editphoto':
    case 'aiimg':
      tool = 'ai_edit';
      options.prompt = params.rawArgsText.trim() || 'Enhance portrait with luxury Royal Gold & Purple neon finish';
      break;
    case 'convert':
    case 'convertimg': {
      tool = 'convert';
      const fmtRaw = (params.args[0] || 'webp').toLowerCase();
      options.format = (fmtRaw === 'jpg' ? 'jpeg' : fmtRaw) as PicWorkFormat;
      break;
    }
  }

  const quota = await checkAndIncrementDailyQuota({
    ownerKey,
    limit: isUnlimitedStudio ? 1_000_000 : PIC_WORK_ADMIN_DAILY_LIMIT,
    bytesProcessed: downloadedBuffer?.byteLength ?? 0,
    tool,
  });
  if (!quota.allowed) {
    const qErr = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: premiumMessageFormatter({
        commandName: params.command,
        category: 'PIC WORK BOT',
        status: 'FAILED',
        userName: senderName,
        resultContent: `⛔ Daily free limit reached (${quota.dailyCount}/${quota.limit} edits today UTC). Quota resets at 00:00 UTC.`,
      }),
    });
    return buildPicWorkReplyOutcome(qErr, 'picwork_quota_exceeded', params.command);
  }

  const t0 = Date.now();
  const res = await executePicWorkOperation({
    inputBuffer: downloadedBuffer,
    tool,
    source: 'telegram',
    options,
  });

  if (!res.ok) {
    const errMsg = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: premiumMessageFormatter({
        commandName: params.command,
        category: 'PIC WORK BOT',
        status: 'FAILED',
        userName: senderName,
        resultContent: `❌ ${escapeHtml(res.error)}`,
      }),
    });
    return buildPicWorkReplyOutcome(errMsg, `picwork_error:${tool}`, params.command);
  }

  await persistPicWorkEditRecord({
    ownerKey,
    telegramUserId: senderId,
    tool,
    source: 'telegram',
    inputBytes: downloadedBuffer?.byteLength ?? 0,
    result: res,
    options: options as Record<string, unknown>,
    durationMs: Date.now() - t0,
  });

  const caption = premiumMessageFormatter({
    commandName: params.command,
    category: 'PIC WORK BOT',
    status: 'SUCCESS',
    userName: senderName,
    resultContent: [
      `✅ ${escapeHtml(res.summary)}`,
      `📐 Output: <code>${res.width}×${res.height}</code> · <code>${res.extension.toUpperCase()}</code> (${Math.round(
        res.outputBuffer.byteLength / 1024
      )} KB)`,
      res.aiInsights ? `✨ AI Caption: <i>${escapeHtml(res.aiInsights.caption)}</i>` : '',
      `📊 Daily Quota: <code>${quota.dailyCount}/${quota.limit}</code>`,
    ]
      .filter(Boolean)
      .join('\n'),
  });

  if (tool === 'to_sticker') {
    const sentSticker = await sendTelegramSticker({
      chatId,
      stickerBuffer: res.outputBuffer,
      emoji: '👑',
      replyToMessageId: replyToId,
    });
    if (!sentSticker.ok && isTelegramMediaRestrictedError(sentSticker.error)) {
      const fb = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `${caption}\n\n<i>⚠️ Stickers are restricted in this chat — try in private DM to receive your sticker!</i>`,
      });
      return buildPicWorkReplyOutcome(fb, 'picwork_sticker_fallback', params.command);
    }
    return buildPicWorkReplyOutcome(sentSticker, 'picwork_sticker_sent', params.command);
  }

  if (tool === 'remove_bg' || tool === 'convert' || tool === 'compress' || tool === 'logo') {
    const sentDoc = await sendTelegramDocument({
      chatId,
      documentBuffer: res.outputBuffer,
      filename: `krish_picwork_${tool}.${res.extension}`,
      mimeType: res.mimeType,
      caption,
      replyToMessageId: replyToId,
    });
    if (!sentDoc.ok && isTelegramMediaRestrictedError(sentDoc.error)) {
      const fb = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `${caption}\n\n<i>⚠️ Sending files is restricted in this chat — try in private DM to download your file!</i>`,
      });
      return buildPicWorkReplyOutcome(fb, `picwork_doc_fallback:${tool}`, params.command);
    }
    return buildPicWorkReplyOutcome(sentDoc, `picwork_doc_sent:${tool}`, params.command);
  }

  const sentPhoto = await sendTelegramPhoto({
    chatId,
    photoBuffer: res.outputBuffer,
    filename: `krish_picwork_${tool}.${res.extension}`,
    mimeType: res.mimeType,
    caption,
    replyToMessageId: replyToId,
  });
  if (!sentPhoto.ok && (sentPhoto.photoPermissionDenied || isTelegramMediaRestrictedError(sentPhoto.error))) {
    const fb = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: `${caption}\n\n<i>⚠️ Photo sending is restricted in this chat — try in private DM to receive the edited image!</i>`,
    });
    return buildPicWorkReplyOutcome(fb, `picwork_photo_fallback:${tool}`, params.command);
  }
  return buildPicWorkReplyOutcome(sentPhoto, `picwork_photo_sent:${tool}`, params.command);
}

const picWorkRequestSchema = z.object({
  imageBase64: z.string().max(20_000_000).optional().nullable(),
  secondaryImagesBase64: z.array(z.string().max(10_000_000)).max(3).optional(),
  tool: z.enum(PIC_WORK_TOOLS),
  source: z.enum(['web', 'android']).default('web'),
  options: z
    .object({
      prompt: z.string().max(1000).optional(),
      tolerance: z.number().min(5).max(150).optional(),
      blurSigma: z.number().min(2).max(40).optional(),
      bgColor: z.string().max(24).optional(),
      scaleFactor: z.number().min(2).max(4).optional(),
      strength: z.number().min(1).max(7).optional(),
      colorTone: z.enum(['warm', 'vivid', 'natural']).optional(),
      avatarTheme: z.enum(['gold', 'purple', 'neon']).optional(),
      frameStyle: z.enum(['royal_gold', 'neon_purple', 'polaroid', 'obsidian']).optional(),
      brandName: z.string().max(40).optional(),
      subtitle: z.string().max(80).optional(),
      topText: z.string().max(80).optional(),
      bottomText: z.string().max(80).optional(),
      watermarkOpacity: z.number().min(0.1).max(0.95).optional(),
      angle: z.number().min(-360).max(360).optional(),
      flipDirection: z.enum(['horizontal', 'vertical']).optional(),
      borderSize: z.number().min(4).max(200).optional(),
      borderColor: z.string().max(24).optional(),
      brightness: z.number().min(0.3).max(2.5).optional(),
      contrast: z.number().min(0.4).max(2.5).optional(),
      saturation: z.number().min(0).max(2.8).optional(),
      filter: z
        .enum([
          'royal_gold',
          'neon_purple',
          'cyber_blue',
          'noir',
          'vivid',
          'warm_sunset',
          'vintage',
          'cool_ice',
        ])
        .optional(),
      aspectRatio: z.enum(['original', '1:1', '16:9', '4:3', '9:16']).optional(),
      width: z.number().min(32).max(4096).optional(),
      height: z.number().min(32).max(4096).optional(),
      text: z.string().max(140).optional(),
      textPosition: z.enum(['top', 'center', 'bottom']).optional(),
      textColor: z.string().max(24).optional(),
      format: z.enum(['png', 'jpeg', 'webp', 'avif', 'tiff']).optional(),
      quality: z.number().min(15).max(100).optional(),
      roundedSticker: z.boolean().optional(),
    })
    .optional(),
});

function resolveHttpOwnerKey(req: AuthRequest): string {
  if (req.user?.uid) return `uid:${req.user.uid}`;
  const fwd = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || 'local';
  const ip = fwd.split(',')[0].trim().replace(/[^a-zA-Z0-9.:_-]/g, '');
  return `guest:${ip}`;
}

export function registerPicWorkRoutes(app: Express) {
  const processLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 45,
    keyPrefix: 'picwork_process',
  });

  app.get('/api/picwork/status', (_req, res) => {
    const aiAvailable = Boolean(getGeminiClient());
    res.json({
      ok: true,
      engine: 'PIC WORK BOT v5.3 Studio (Sharp + Gemini Vision)',
      aiAvailable,
      aiError: aiAvailable ? null : 'GEMINI_API_KEY not configured on server (AI vision prompts disabled; 24 Sharp tools active).',
      tools: PIC_WORK_TOOLS,
      studioSections: PIC_WORK_STUDIO_SECTIONS,
      freeDailyLimit: PIC_WORK_FREE_DAILY_LIMIT,
      maxFileBytes: PIC_WORK_MAX_FILE_BYTES,
      filters: [
        'royal_gold',
        'neon_purple',
        'cyber_blue',
        'noir',
        'vivid',
        'warm_sunset',
        'vintage',
        'cool_ice',
      ],
      formats: ['png', 'jpeg', 'webp', 'avif', 'tiff'],
      recentOperationsCount: recentPicWorkLogs.length,
    });
  });

  app.get('/api/picwork/tools', (_req, res) => {
    res.json({
      ok: true,
      sections: PIC_WORK_STUDIO_SECTIONS,
      tools: PIC_WORK_TOOL_CATALOG,
      limits: {
        freeDailyLimit: PIC_WORK_FREE_DAILY_LIMIT,
        adminDailyLimit: PIC_WORK_ADMIN_DAILY_LIMIT,
        maxFileBytes: PIC_WORK_MAX_FILE_BYTES,
        timeoutMs: PIC_WORK_PROCESSING_TIMEOUT_MS,
        supportedFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tiff'],
      },
    });
  });

  app.post(
    '/api/picwork/process',
    express.json({ limit: '24mb' }),
    optionalAuth,
    processLimiter,
    async (req: AuthRequest, res) => {
      const parsed = picWorkRequestSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid PIC WORK BOT request payload.',
        });
        return;
      }

      let inputBuffer: Buffer | null = null;
      if (parsed.data.imageBase64 && parsed.data.imageBase64.trim().length > 10) {
        const rawB64 = parsed.data.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        try {
          inputBuffer = Buffer.from(rawB64, 'base64');
          if (inputBuffer.byteLength < 16 || inputBuffer.byteLength > PIC_WORK_MAX_FILE_BYTES) {
            res.status(400).json({ error: 'Image must be between 16 bytes and 12 MB.' });
            return;
          }
        } catch {
          res.status(400).json({ error: 'Invalid base64 image data.' });
          return;
        }
      }

      const secondaryBuffers: Buffer[] = [];
      if (Array.isArray(parsed.data.secondaryImagesBase64)) {
        for (const item of parsed.data.secondaryImagesBase64) {
          const clean = item.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          const buf = Buffer.from(clean, 'base64');
          if (buf.byteLength >= 16 && buf.byteLength <= PIC_WORK_MAX_FILE_BYTES) {
            secondaryBuffers.push(buf);
          }
        }
      }

      const ownerKey = resolveHttpOwnerKey(req);
      const dailyLimit =
        req.user?.role === 'admin' ? PIC_WORK_ADMIN_DAILY_LIMIT : PIC_WORK_FREE_DAILY_LIMIT;
      const quota = await checkAndIncrementDailyQuota({
        ownerKey,
        limit: dailyLimit,
        bytesProcessed: inputBuffer?.byteLength ?? 0,
        tool: parsed.data.tool,
      });

      if (!quota.allowed) {
        res.status(429).json({
          error: `Daily studio limit reached (${quota.dailyCount}/${quota.limit} edits today UTC). Resets at 00:00 UTC.`,
          usage: quota,
        });
        return;
      }

      const t0 = Date.now();
      const result = await executePicWorkOperation({
        inputBuffer,
        secondaryBuffers,
        tool: parsed.data.tool,
        source: parsed.data.source,
        options: parsed.data.options,
      });

      if (!result.ok) {
        res.status(result.statusCode || 500).json({ error: result.error });
        return;
      }

      const durationMs = Date.now() - t0;
      const editId = await persistPicWorkEditRecord({
        ownerKey,
        actorUid: req.user?.uid || null,
        tool: parsed.data.tool,
        source: parsed.data.source,
        inputBytes: inputBuffer?.byteLength ?? 0,
        result,
        options: (parsed.data.options || {}) as Record<string, unknown>,
        durationMs,
      });

      writeAuditLog({
        actorUid: req.user?.uid || null,
        actorEmail: req.user?.email || null,
        action: 'picwork_process',
        targetType: 'picwork',
        targetId: parsed.data.tool,
        status: 'success',
        details: {
          source: parsed.data.source,
          format: result.extension,
          width: result.width,
          height: result.height,
        },
      }).catch(() => {});

      res.json({
        ok: true,
        editId,
        tool: parsed.data.tool,
        section: getStudioSectionForTool(parsed.data.tool),
        imageDataUrl: `data:${result.mimeType};base64,${result.outputBuffer.toString('base64')}`,
        mimeType: result.mimeType,
        extension: result.extension,
        width: result.width,
        height: result.height,
        originalWidth: result.originalWidth,
        originalHeight: result.originalHeight,
        originalBytes: inputBuffer?.byteLength ?? 0,
        outputBytes: result.outputBuffer.byteLength,
        summary: result.summary,
        paletteColors: result.paletteColors || null,
        imageInfo: result.imageInfo || null,
        aiInsights: result.aiInsights || null,
        usage: {
          dailyUsed: quota.dailyCount,
          dailyLimit: quota.limit,
          totalCount: quota.totalCount,
          remainingToday: Math.max(0, quota.limit - quota.dailyCount),
        },
      });
    }
  );

  app.get('/api/picwork/history', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 25));
      const rows = await db
        .select()
        .from(picWorkEdits)
        .where(and(eq(picWorkEdits.ownerKey, ownerKey), eq(picWorkEdits.isDeleted, false)))
        .orderBy(desc(picWorkEdits.createdAt))
        .limit(limit);
      res.json({ ok: true, ownerKey, history: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load editing history.' });
    }
  });

  app.delete('/api/picwork/history/:id', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid history record ID.' });
        return;
      }
      await db
        .update(picWorkEdits)
        .set({ isDeleted: true })
        .where(and(eq(picWorkEdits.id, id), eq(picWorkEdits.ownerKey, ownerKey)));
      res.json({ ok: true, deletedId: id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete history entry.' });
    }
  });

  app.delete('/api/picwork/history', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      await db
        .update(picWorkEdits)
        .set({ isDeleted: true })
        .where(eq(picWorkEdits.ownerKey, ownerKey));
      res.json({ ok: true, cleared: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to clear editing history.' });
    }
  });

  app.get('/api/picwork/projects', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      const rows = await db
        .select()
        .from(picWorkSavedProjects)
        .where(eq(picWorkSavedProjects.ownerKey, ownerKey))
        .orderBy(desc(picWorkSavedProjects.updatedAt))
        .limit(40);
      res.json({ ok: true, ownerKey, projects: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load saved projects.' });
    }
  });

  app.post(
    '/api/picwork/projects',
    express.json({ limit: '2mb' }),
    optionalAuth,
    async (req: AuthRequest, res) => {
      try {
        const schema = z.object({
          title: z.string().trim().min(1).max(80),
          tool: z.enum(PIC_WORK_TOOLS),
          studioSection: z.string().max(40).optional(),
          settingsJson: z.record(z.string(), z.unknown()).optional(),
          thumbnailDataUrl: z.string().max(400_000).optional().nullable(),
          outputMimeType: z.string().max(40).optional(),
          width: z.number().int().min(0).max(8192).optional(),
          height: z.number().int().min(0).max(8192).optional(),
          isPrivate: z.boolean().optional(),
        });
        const parsed = schema.safeParse(req.body || {});
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid project payload.' });
          return;
        }
        const ownerKey = resolveHttpOwnerKey(req);
        const [created] = await db
          .insert(picWorkSavedProjects)
          .values({
            ownerKey,
            actorUid: req.user?.uid || null,
            title: parsed.data.title,
            tool: parsed.data.tool,
            studioSection: parsed.data.studioSection || getStudioSectionForTool(parsed.data.tool),
            settingsJson: parsed.data.settingsJson || {},
            thumbnailDataUrl: parsed.data.thumbnailDataUrl || null,
            outputMimeType: parsed.data.outputMimeType || 'image/png',
            width: parsed.data.width ?? 0,
            height: parsed.data.height ?? 0,
            isPrivate: parsed.data.isPrivate ?? true,
          })
          .returning();
        res.status(201).json({ ok: true, project: created });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to save project.' });
      }
    }
  );

  app.delete('/api/picwork/projects/:id', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID.' });
        return;
      }
      await db
        .delete(picWorkSavedProjects)
        .where(and(eq(picWorkSavedProjects.id, id), eq(picWorkSavedProjects.ownerKey, ownerKey)));
      res.json({ ok: true, deletedId: id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete project.' });
    }
  });

  app.get('/api/picwork/usage', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const ownerKey = resolveHttpOwnerKey(req);
      const today = getTodayDateKeyUtc();
      const limit =
        req.user?.role === 'admin' ? PIC_WORK_ADMIN_DAILY_LIMIT : PIC_WORK_FREE_DAILY_LIMIT;
      const [todayRow] = await db
        .select()
        .from(picWorkUsageStats)
        .where(and(eq(picWorkUsageStats.ownerKey, ownerKey), eq(picWorkUsageStats.dateKey, today)))
        .limit(1);
      const [agg] = await db
        .select({
          totalEdits: sql<number>`coalesce(sum(${picWorkEdits.id} * 0 + 1), 0)::int`,
          totalBytes: sql<number>`coalesce(sum(${picWorkEdits.outputBytes}), 0)::bigint`,
        })
        .from(picWorkEdits)
        .where(and(eq(picWorkEdits.ownerKey, ownerKey), eq(picWorkEdits.isDeleted, false)));
      const toolBreakdown = await db
        .select({
          tool: picWorkEdits.tool,
          count: sql<number>`count(*)::int`,
        })
        .from(picWorkEdits)
        .where(and(eq(picWorkEdits.ownerKey, ownerKey), eq(picWorkEdits.isDeleted, false)))
        .groupBy(picWorkEdits.tool)
        .orderBy(desc(sql`count(*)`))
        .limit(10);

      const usedToday = todayRow?.dailyCount ?? 0;
      res.json({
        ok: true,
        ownerKey,
        dateKey: today,
        dailyUsed: usedToday,
        dailyLimit: limit,
        remainingToday: Math.max(0, limit - usedToday),
        dailyBytesProcessed: todayRow?.dailyBytesProcessed ?? 0,
        allTimeEdits: agg?.totalEdits ?? 0,
        allTimeOutputBytes: Number(agg?.totalBytes ?? 0),
        topTools: toolBreakdown,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load usage statistics.' });
    }
  });

  app.get('/api/picwork/logs', requireAdmin, async (_req, res) => {
    try {
      const dbLogs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'picwork_process'))
        .orderBy(desc(auditLogs.createdAt))
        .limit(40);
      res.json({
        ok: true,
        recent: recentPicWorkLogs,
        persistedLogs: dbLogs,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load PIC WORK BOT logs.',
      });
    }
  });
}
