import { auth } from './firebase';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    requireAuth?: boolean;
    token?: string | null;
    cache?: RequestCache;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  } else if (auth.currentUser) {
    const token = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  } else if (options.requireAuth) {
    throw new ApiError('Please sign in to perform this action.', 401);
  }

  const response = await fetch(path, {
    method: options.method || 'GET',
    headers,
    cache: options.cache,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const responseText = await response.text();
  let data: any = {};
  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch {
    data = { error: responseText || `Request failed with status ${response.status}` };
  }

  if (!response.ok) {
    throw new ApiError(
      typeof data.error === 'string'
        ? data.error
        : typeof data.message === 'string'
        ? data.message
        : `Request failed with status ${response.status}`,
      response.status
    );
  }

  return data as T;
}

export async function downloadAuthenticatedCsv(path: string, filename: string) {
  if (!auth.currentUser) {
    throw new ApiError('Please sign in to export verified CSV reports.', 401);
  }
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const errorText = await response.text();
    let errMsg = 'Unable to export CSV report.';
    try {
      const parsed = JSON.parse(errorText);
      errMsg = parsed.error || parsed.message || errMsg;
    } catch {
      errMsg = errorText || errMsg;
    }
    throw new ApiError(errMsg, response.status);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function getSafeTelegramUrl(username: string | null | undefined): string | null {
  if (!username) return null;
  const cleaned = username.replace(/^@/, '').trim();
  if (!/^[a-zA-Z0-9_]{3,64}$/.test(cleaned)) {
    return null;
  }
  return `https://t.me/${cleaned}`;
}
