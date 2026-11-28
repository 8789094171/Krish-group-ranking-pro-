import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { isPublicHttpsUrl } from './telegram.ts';

const execFileAsync = promisify(execFile);

const MUSIC_ROOT_DIR = path.resolve(process.cwd(), 'uploads', 'music');
export const MUSIC_AUDIO_DIR = path.join(MUSIC_ROOT_DIR, 'audio');
export const MUSIC_COVERS_DIR = path.join(MUSIC_ROOT_DIR, 'covers');

export const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_AUDIO_MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.ogg',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/webm': '.webm',
};

const ALLOWED_COVER_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const EPHEMERAL_STREAM_SIGNING_KEY = crypto.randomBytes(32);

function getStreamSigningSecret(): Buffer {
  const configured =
    process.env.MUSIC_WORKER_SECRET?.trim() ||
    process.env.BOT_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return EPHEMERAL_STREAM_SIGNING_KEY;
}

export function isValidSafeStorageKey(key: string): boolean {
  return /^[a-zA-Z0-9._-]{8,120}$/.test(key) && !key.includes('..');
}

export function resolveSafeMusicAudioPath(storageKey: string): string | null {
  if (!isValidSafeStorageKey(storageKey)) return null;
  const safeBase = path.basename(storageKey);
  const resolved = path.resolve(MUSIC_AUDIO_DIR, safeBase);
  if (!resolved.startsWith(MUSIC_AUDIO_DIR + path.sep)) return null;
  return resolved;
}

export function resolveSafeMusicCoverPath(storageKey: string): string | null {
  if (!isValidSafeStorageKey(storageKey)) return null;
  const safeBase = path.basename(storageKey);
  const resolved = path.resolve(MUSIC_COVERS_DIR, safeBase);
  if (!resolved.startsWith(MUSIC_COVERS_DIR + path.sep)) return null;
  return resolved;
}

export function validateAudioMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  const hex4 = buffer.subarray(0, 4).toString('hex');
  const ascii4 = buffer.subarray(0, 4).toString('ascii');
  const ascii4At8 = buffer.subarray(8, 12).toString('ascii');
  const normMime = mimeType.toLowerCase();

  // MP3: ID3 tag or MPEG frame sync (0xFF 0xFB / 0xF3 / 0xF2 / 0xE3)
  if (normMime === 'audio/mpeg' || normMime === 'audio/mp3') {
    if (ascii4.startsWith('ID3')) return true;
    if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return true;
    return false;
  }
  // WAV: RIFF....WAVE
  if (normMime.includes('wav')) {
    return ascii4 === 'RIFF' && ascii4At8 === 'WAVE';
  }
  // OGG/Opus: OggS
  if (normMime === 'audio/ogg' || normMime === 'audio/opus') {
    return ascii4 === 'OggS';
  }
  // FLAC: fLaC
  if (normMime.includes('flac')) {
    return ascii4 === 'fLaC';
  }
  // M4A / MP4: ftyp at offset 4
  if (normMime === 'audio/mp4' || normMime === 'audio/x-m4a') {
    return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  // AAC ADTS: 0xFF 0xF1 or 0xFF 0xF9 or ftyp container
  if (normMime === 'audio/aac') {
    if (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) return true;
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return true;
    return false;
  }
  // WebM: EBML header 0x1A45DFA3
  if (normMime === 'audio/webm') {
    return hex4 === '1a45dfa3';
  }
  return false;
}

export function validateImageMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  const normMime = mimeType.toLowerCase();
  if (normMime === 'image/jpeg' || normMime === 'image/jpg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (normMime === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (normMime === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function validateAuthorizedAudioUrl(url: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Audio URL must be between 1 and 2048 characters.' };
  }
  if (!isPublicHttpsUrl(trimmed)) {
    return {
      ok: false,
      error: 'Only public HTTPS audio URLs are permitted (local/private network addresses are blocked).',
    };
  }
  return { ok: true, url: trimmed };
}

export async function probeAudioDurationSeconds(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 8000 }
    );
    const parsed = parseFloat(stdout.trim());
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 86400) {
      return Math.round(parsed);
    }
  } catch {
    // Fallback to 0 if ffprobe cannot inspect container metadata
  }
  return 0;
}

export async function saveUploadedAudioFile(params: {
  mimeType: string;
  base64Data: string;
  declaredDurationSeconds?: number;
}): Promise<
  | {
      ok: true;
      storageKey: string;
      mimeType: string;
      fileSizeBytes: number;
      durationSeconds: number;
      storageBackend: 'local_disk';
    }
  | { ok: false; error: string }
> {
  const normalizedMime = params.mimeType.trim().toLowerCase().split(';')[0];
  const ext = ALLOWED_AUDIO_MIME_TO_EXT[normalizedMime];
  if (!ext) {
    return {
      ok: false,
      error: `Unsupported audio format "${normalizedMime}". Allowed: MP3, WAV, OGG/Opus, M4A, AAC, FLAC, WebM.`,
    };
  }

  const cleaned = params.base64Data.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length < 12) {
    return { ok: false, error: 'Uploaded audio file is empty or corrupted.' };
  }
  if (buffer.length > MAX_AUDIO_UPLOAD_BYTES) {
    return { ok: false, error: 'Audio file exceeds the 25 MB maximum upload size.' };
  }
  if (!validateAudioMagicBytes(buffer, normalizedMime)) {
    return {
      ok: false,
      error: `Audio file signature does not match declared type (${normalizedMime}). Upload a valid audio file.`,
    };
  }

  await fs.promises.mkdir(MUSIC_AUDIO_DIR, { recursive: true });
  const storageKey = `${crypto.randomUUID()}${ext}`;
  const targetPath = resolveSafeMusicAudioPath(storageKey);
  if (!targetPath) {
    return { ok: false, error: 'Unable to allocate safe storage key.' };
  }

  await fs.promises.writeFile(targetPath, buffer);
  const probedDuration = await probeAudioDurationSeconds(targetPath);
  const declared =
    typeof params.declaredDurationSeconds === 'number' &&
    Number.isFinite(params.declaredDurationSeconds) &&
    params.declaredDurationSeconds > 0
      ? Math.round(params.declaredDurationSeconds)
      : 0;

  return {
    ok: true,
    storageKey,
    mimeType: normalizedMime,
    fileSizeBytes: buffer.length,
    durationSeconds: probedDuration || declared,
    storageBackend: 'local_disk',
  };
}

export async function saveUploadedCoverImage(params: {
  mimeType: string;
  base64Data: string;
}): Promise<
  | { ok: true; coverStorageKey: string; mimeType: string; fileSizeBytes: number }
  | { ok: false; error: string }
> {
  const normalizedMime = params.mimeType.trim().toLowerCase().split(';')[0];
  const ext = ALLOWED_COVER_MIME_TO_EXT[normalizedMime];
  if (!ext) {
    return {
      ok: false,
      error: `Unsupported cover art format "${normalizedMime}". Allowed: JPEG, PNG, WebP.`,
    };
  }

  const cleaned = params.base64Data.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length < 12) {
    return { ok: false, error: 'Uploaded cover image is empty.' };
  }
  if (buffer.length > MAX_COVER_UPLOAD_BYTES) {
    return { ok: false, error: 'Cover image exceeds the 5 MB maximum upload size.' };
  }
  if (!validateImageMagicBytes(buffer, normalizedMime)) {
    return { ok: false, error: 'Cover image binary signature does not match declared image type.' };
  }

  await fs.promises.mkdir(MUSIC_COVERS_DIR, { recursive: true });
  const coverStorageKey = `${crypto.randomUUID()}${ext}`;
  const targetPath = resolveSafeMusicCoverPath(coverStorageKey);
  if (!targetPath) {
    return { ok: false, error: 'Unable to allocate safe cover storage key.' };
  }

  await fs.promises.writeFile(targetPath, buffer);
  return {
    ok: true,
    coverStorageKey,
    mimeType: normalizedMime,
    fileSizeBytes: buffer.length,
  };
}

export async function deleteStoredMusicFiles(params: {
  storageKey?: string | null;
  coverStorageKey?: string | null;
}): Promise<void> {
  if (params.storageKey) {
    const audioPath = resolveSafeMusicAudioPath(params.storageKey);
    if (audioPath) {
      await fs.promises.unlink(audioPath).catch(() => {});
    }
  }
  if (params.coverStorageKey) {
    const coverPath = resolveSafeMusicCoverPath(params.coverStorageKey);
    if (coverPath) {
      await fs.promises.unlink(coverPath).catch(() => {});
    }
  }
}

export function createSignedStreamToken(trackId: number, ttlSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(ttlSeconds, 86400));
  const payload = `${trackId}.${exp}`;
  const sig = crypto
    .createHmac('sha256', getStreamSigningSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySignedStreamToken(token: string | undefined, expectedTrackId: number): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [idStr, expStr, sig] = parts;
  if (Number(idStr) !== expectedTrackId) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const expectedSig = crypto
    .createHmac('sha256', getStreamSigningSecret())
    .update(`${idStr}.${expStr}`)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number(bytes || 0));
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
