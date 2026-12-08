const LINK_DETECTION_REGEX =
  /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/|telegram\.dog\/|(?:^|\s)[a-z0-9-]+\.(?:com|net|org|io|co|in|me|gg|xyz|app|dev|tv|info|biz)(?:\/|\b))/i;

export function containsBlockedLink(text: string): boolean {
  if (!text) return false;
  return LINK_DETECTION_REGEX.test(text);
}

export function normalizeSafeKeyword(raw: string): string {
  return raw.trim().toLowerCase().replace(/^["']|["']$/g, '').slice(0, 80);
}

export function matchesSafeKeyword(messageText: string, keyword: string): boolean {
  const normText = messageText.trim().toLowerCase();
  const normKey = normalizeSafeKeyword(keyword);
  if (!normText || !normKey) return false;
  if (normText === normKey) return true;
  const escaped = normKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|\\s|[^\\p{L}\\p{N}_])${escaped}($|\\s|[^\\p{L}\\p{N}_])`, 'iu');
  return pattern.test(normText);
}

export function escapeHtmlSafe(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
