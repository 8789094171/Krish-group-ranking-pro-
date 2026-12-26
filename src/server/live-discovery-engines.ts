/**
 * KRISH GROUP RANKING PRO — Live Discovery Engines
 *
 * 1. /manga <title>      — Real SFW Manga search via AniList GraphQL API (poster + chapters + score + links)
 * 2. /character <name>   — Real Anime/Manga Character bio & favorites via AniList GraphQL API
 * 3. /github <repo|term> — Real-Time GitHub Repository lookup (stars, forks, issues, language, license, links)
 *
 * Zero API keys required, zero fake/demo data.
 */

import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { sendTelegramMediaMessage, sendTelegramMessage } from './telegram.ts';

export const LIVE_DISCOVERY_COMMANDS = new Set<string>(['manga', 'character', 'github']);

function cleanSummary(raw: string | null | undefined, maxLen = 230): string {
  const plain = String(raw || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/~!([\s\S]*?)!~/g, '[spoiler]')
    .replace(/<[^>]+>/g, '')
    .replace(/\[[^\]]+\]\([^)]+\)/g, '')
    .replace(/\(Source:\s*[^)]+\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 'No description available.';
  return plain.length > maxLen ? `${plain.slice(0, maxLen - 3).trim()}...` : plain;
}

// ============================================================
// 1. LIVE MANGA SEARCH (/manga <title>) — AniList SFW
// ============================================================

async function fetchMangaFromAniList(query: string) {
  const gql = `
    query ($search: String) {
      Media(search: $search, type: MANGA, isAdult: false, sort: SEARCH_MATCH) {
        id
        siteUrl
        title { english romaji native }
        format
        chapters
        volumes
        status
        averageScore
        startDate { year }
        genres
        description(asHtml: false)
        coverImage { extraLarge large }
      }
    }
  `;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'KrishGroupRankingPro/1.0',
      },
      body: JSON.stringify({ query: gql, variables: { search: query } }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        Media?: {
          siteUrl?: string;
          title?: { english?: string | null; romaji?: string | null; native?: string | null };
          format?: string | null;
          chapters?: number | null;
          volumes?: number | null;
          status?: string | null;
          averageScore?: number | null;
          startDate?: { year?: number | null } | null;
          genres?: string[];
          description?: string | null;
          coverImage?: { extraLarge?: string | null; large?: string | null };
        } | null;
      };
    };
    return json.data?.Media || null;
  } catch {
    return null;
  }
}

async function handleMangaLookup(params: {
  chatId: string;
  replyToId?: number;
  query: string;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const q = params.query.trim();
  if (!q) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'MANGA SEARCH',
        statusBadge: 'USAGE',
        lines: ['Usage: <code>/manga &lt;title&gt;</code>', 'Example: <code>/manga Berserk</code>'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'manga_usage',
      command: 'manga',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const m = await fetchMangaFromAniList(q);
  if (!m) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'MANGA NOT FOUND',
        statusBadge: 'SEARCH',
        lines: [`No SFW manga match found for <b>${escapeHtml(q)}</b>.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'manga_not_found',
      command: 'manga',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const title = m.title?.english || m.title?.romaji || 'Unknown Manga';
  const score = typeof m.averageScore === 'number' ? `${(m.averageScore / 10).toFixed(1)} / 10` : 'N/A';
  const ch = m.chapters ? String(m.chapters) : 'Ongoing';
  const vol = m.volumes ? String(m.volumes) : 'N/A';
  const genres = Array.isArray(m.genres) && m.genres.length > 0 ? m.genres.slice(0, 4).join(', ') : 'N/A';
  const status = (m.status || 'Unknown').replace(/_/g, ' ');
  const year = m.startDate?.year ? String(m.startDate.year) : 'N/A';

  const makeCaption = (synLen: number) =>
    formatKawaiiCard({
      theme: 'utility',
      title: escapeHtml(title),
      statusBadge: m.format || 'MANGA',
      lines: [
        m.title?.native ? `Native: <b>${escapeHtml(m.title.native)}</b>` : null,
        `Score: <b>⭐ ${escapeHtml(score)}</b> · Year: <b>${escapeHtml(year)}</b>`,
        `Chapters: <b>${escapeHtml(ch)}</b> · Volumes: <b>${escapeHtml(vol)}</b>`,
        `Status: <b>${escapeHtml(status)}</b>`,
        `Genres: <b>${escapeHtml(genres)}</b>`,
        escapeHtml(cleanSummary(m.description, synLen)),
      ],
      footer: 'Source: AniList (SFW)',
    });

  let caption = makeCaption(220);
  if (caption.length > 980) caption = makeCaption(110);

  const replyMarkup =
    m.siteUrl && /^https:\/\//i.test(m.siteUrl)
      ? { inline_keyboard: [[{ text: '📖 Open on AniList', url: m.siteUrl }]] }
      : undefined;
  const poster = m.coverImage?.extraLarge || m.coverImage?.large || null;

  if (poster && /^https:\/\//i.test(poster) && caption.length <= 1020) {
    const pRes = await sendTelegramMediaMessage({
      chatId: params.chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: poster,
      caption,
      parseMode: 'HTML',
      replyToMessageId: params.replyToId,
      replyMarkup,
    }).catch(() => null);
    if (pRes && pRes.ok) {
      return {
        handled: true,
        failed: false,
        reason: 'manga_photo_ok',
        command: 'manga',
        replyMessageId: pRes.messageId,
      };
    }
  }

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    replyToMessageId: params.replyToId,
    parseMode: 'HTML',
    text: caption,
    replyMarkup,
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'manga_text_ok',
    command: 'manga',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// 2. LIVE ANIME CHARACTER SEARCH (/character <name>)
// ============================================================

async function queryAniListCharactersOnce(searchTerm: string) {
  const gql = `
    query ($search: String) {
      Page(perPage: 5) {
        characters(search: $search, sort: SEARCH_MATCH) {
          id
          siteUrl
          name { full native alternative }
          favourites
          description(asHtml: false)
          image { large medium }
          media(perPage: 3, sort: POPULARITY_DESC) {
            nodes {
              title { english romaji }
              isAdult
            }
          }
        }
      }
    }
  `;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'KrishGroupRankingPro/1.0',
      },
      body: JSON.stringify({ query: gql, variables: { search: searchTerm } }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        Page?: {
          characters?: Array<{
            siteUrl?: string;
            name?: { full?: string; native?: string | null; alternative?: string[] };
            favourites?: number | null;
            description?: string | null;
            image?: { large?: string | null; medium?: string | null };
            media?: {
              nodes?: Array<{
                title?: { english?: string | null; romaji?: string | null };
                isAdult?: boolean;
              }>;
            };
          }>;
        };
      };
    };
    const list = json.data?.Page?.characters || [];
    for (const c of list) {
      const nodes = c.media?.nodes || [];
      const hasOnlyAdult = nodes.length > 0 && nodes.every((n) => n.isAdult === true);
      if (!hasOnlyAdult) return c;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchCharacterFromAniList(query: string) {
  const exact = await queryAniListCharactersOnce(query);
  if (exact) return exact;
  const firstToken = query.trim().split(/\s+/)[0] || '';
  if (firstToken.length >= 3 && firstToken.toLowerCase() !== query.trim().toLowerCase()) {
    return await queryAniListCharactersOnce(firstToken);
  }
  return null;
}

async function handleCharacterLookup(params: {
  chatId: string;
  replyToId?: number;
  query: string;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const q = params.query.trim();
  if (!q) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'CHARACTER SEARCH',
        statusBadge: 'USAGE',
        lines: ['Usage: <code>/character &lt;name&gt;</code>', 'Example: <code>/character Levi Ackerman</code>'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'character_usage',
      command: 'character',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const c = await fetchCharacterFromAniList(q);
  if (!c) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'CHARACTER NOT FOUND',
        statusBadge: 'SEARCH',
        lines: [`No SFW character match found for <b>${escapeHtml(q)}</b>.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'character_not_found',
      command: 'character',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const fullName = c.name?.full || 'Unknown Character';
  const shows = (c.media?.nodes || [])
    .filter((n) => !n.isAdult)
    .map((n) => n.title?.english || n.title?.romaji || '')
    .filter(Boolean)
    .slice(0, 3)
    .join(', ');

  const makeCaption = (bioLen: number) =>
    formatKawaiiCard({
      theme: 'utility',
      title: escapeHtml(fullName),
      statusBadge: 'CHARACTER',
      lines: [
        c.name?.native ? `Native Name: <b>${escapeHtml(c.name.native)}</b>` : null,
        `Favorites: <b>❤️ ${(c.favourites || 0).toLocaleString()}</b>`,
        shows ? `Appears In: <b>${escapeHtml(shows)}</b>` : null,
        escapeHtml(cleanSummary(c.description, bioLen)),
      ],
      footer: 'Source: AniList (SFW)',
    });

  let caption = makeCaption(240);
  if (caption.length > 980) caption = makeCaption(120);

  const replyMarkup =
    c.siteUrl && /^https:\/\//i.test(c.siteUrl)
      ? { inline_keyboard: [[{ text: '✨ Character Profile', url: c.siteUrl }]] }
      : undefined;
  const img = c.image?.large || c.image?.medium || null;

  if (img && /^https:\/\//i.test(img) && caption.length <= 1020) {
    const pRes = await sendTelegramMediaMessage({
      chatId: params.chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: img,
      caption,
      parseMode: 'HTML',
      replyToMessageId: params.replyToId,
      replyMarkup,
    }).catch(() => null);
    if (pRes && pRes.ok) {
      return {
        handled: true,
        failed: false,
        reason: 'character_photo_ok',
        command: 'character',
        replyMessageId: pRes.messageId,
      };
    }
  }

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    replyToMessageId: params.replyToId,
    parseMode: 'HTML',
    text: caption,
    replyMarkup,
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'character_text_ok',
    command: 'character',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// 3. LIVE GITHUB REPOSITORY LOOKUP (/github <owner/repo or query>)
// ============================================================

interface GitHubRepoData {
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string | null;
  license?: { spdx_id?: string | null; name?: string | null } | null;
  topics?: string[];
  updated_at?: string;
}

async function fetchGitHubRepo(query: string): Promise<GitHubRepoData | null> {
  const clean = query.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'KrishGroupRankingPro/1.0',
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) {
      const resp = await fetch(`https://api.github.com/repos/${clean}`, {
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        return (await resp.json()) as GitHubRepoData;
      }
    }
    const controller2 = new AbortController();
    const timer2 = setTimeout(() => controller2.abort(), 5000);
    const searchResp = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(clean)}&sort=stars&per_page=1`,
      { headers, signal: controller2.signal }
    );
    clearTimeout(timer2);
    if (!searchResp.ok) return null;
    const json = (await searchResp.json()) as { items?: GitHubRepoData[] };
    return Array.isArray(json.items) && json.items.length > 0 ? json.items[0] : null;
  } catch {
    return null;
  }
}

async function handleGitHubLookup(params: {
  chatId: string;
  replyToId?: number;
  query: string;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const q = params.query.trim();
  if (!q) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'GITHUB REPO SEARCH',
        statusBadge: 'USAGE',
        lines: [
          'Usage: <code>/github &lt;owner/repo or keyword&gt;</code>',
          'Examples: <code>/github telegramdesktop/tdesktop</code> or <code>/github grammyjs</code>',
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'github_usage',
      command: 'github',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const repo = await fetchGitHubRepo(q);
  if (!repo) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'REPOSITORY NOT FOUND',
        statusBadge: 'GITHUB',
        lines: [`No public GitHub repository matched <b>${escapeHtml(q)}</b>.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'github_not_found',
      command: 'github',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const desc = (repo.description || 'No description provided.').trim().slice(0, 220);
  const lang = repo.language || 'Unknown';
  const lic = repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION'
    ? repo.license.spdx_id
    : repo.license?.name || 'None';
  const topics = Array.isArray(repo.topics) && repo.topics.length > 0
    ? repo.topics.slice(0, 5).map((t) => `#${t}`).join(' ')
    : null;
  const updated = repo.updated_at ? repo.updated_at.slice(0, 10) : 'recent';

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    replyToMessageId: params.replyToId,
    parseMode: 'HTML',
    text: formatKawaiiCard({
      theme: 'utility',
      title: escapeHtml(repo.full_name),
      statusBadge: 'GITHUB',
      lines: [
        `⭐ Stars: <b>${repo.stargazers_count.toLocaleString()}</b> · 🍴 Forks: <b>${repo.forks_count.toLocaleString()}</b>`,
        `💻 Language: <b>${escapeHtml(lang)}</b> · 🐛 Issues: <b>${repo.open_issues_count.toLocaleString()}</b>`,
        `📜 License: <b>${escapeHtml(lic)}</b> · Updated: <code>${updated}</code>`,
        escapeHtml(desc),
        topics ? `Topics: <code>${escapeHtml(topics)}</code>` : null,
      ],
      footer: 'Live GitHub REST API',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🐙 Open Repo', url: repo.html_url },
          { text: '📦 Releases', url: `${repo.html_url}/releases` },
        ],
      ],
    },
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'github_ok',
    command: 'github',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleLiveDiscoveryCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const replyToId = params.message.message_id;
  const query = (params.rawArgsText || params.args.join(' ')).trim();

  if (params.command === 'manga') {
    return await handleMangaLookup({ chatId, replyToId, query });
  }
  if (params.command === 'character') {
    return await handleCharacterLookup({ chatId, replyToId, query });
  }
  return await handleGitHubLookup({ chatId, replyToId, query });
}
