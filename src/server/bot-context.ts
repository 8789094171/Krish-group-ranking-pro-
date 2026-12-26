import { AsyncLocalStorage } from 'async_hooks';

export interface CloneEnabledModules {
  ranking: boolean;
  groupManagement: boolean;
  broadcast: boolean;
  music: boolean;
  rewards: boolean;
  analytics: boolean;
}

export const DEFAULT_CLONE_MODULES: CloneEnabledModules = {
  ranking: true,
  groupManagement: true,
  broadcast: true,
  music: true,
  rewards: true,
  analytics: true,
};

export interface BotExecutionContext {
  isClone: boolean;
  botId: number | null;
  telegramBotId: string | null;
  username: string | null;
  firstName: string | null;
  displayName: string | null;
  /** Strictly in-memory during execution; NEVER log or serialize! */
  rawToken: string;
  ownerUid: string | null;
  ownerTelegramId: string | null;
  cloneAdminTelegramIds: string[];
  welcomeMessage: string;
  broadcastFooter: string;
  allowGroupBroadcast: boolean;
  allowChannelBroadcast: boolean;
  maintenanceEnabled: boolean;
  maintenanceMessage: string;
  enabledModules: CloneEnabledModules;
  /** Optional synthetic interceptor used ONLY by internal diagnostics tests (never sends fake Telegram success). */
  dryRunCapture?: {
    messages: Array<{ chatId: number | string; text: string; replyMarkup?: Record<string, unknown> }>;
    simulatedMemberStatus?: 'creator' | 'administrator' | 'member';
  };
}

const botContextStorage = new AsyncLocalStorage<BotExecutionContext>();

export function runWithBotContext<T>(ctx: BotExecutionContext, fn: () => Promise<T>): Promise<T> {
  return botContextStorage.run(ctx, fn);
}

export function getActiveBotContext(): BotExecutionContext | null {
  return botContextStorage.getStore() ?? null;
}

export function normalizeCloneModules(
  input?: Partial<CloneEnabledModules> | null
): CloneEnabledModules {
  return {
    ranking: input?.ranking ?? true,
    groupManagement: input?.groupManagement ?? true,
    broadcast: input?.broadcast ?? true,
    music: input?.music ?? true,
    rewards: input?.rewards ?? true,
    analytics: input?.analytics ?? true,
  };
}

export function isCloneOwnerOrCloneAdmin(params: {
  ctx: BotExecutionContext;
  telegramUserId?: number | string | null;
  profileUid?: string | null;
  isPlatformAdmin?: boolean;
}): boolean {
  if (params.isPlatformAdmin) return true;
  const tgId = params.telegramUserId !== undefined && params.telegramUserId !== null
    ? String(params.telegramUserId).trim()
    : '';
  if (tgId && params.ctx.ownerTelegramId && params.ctx.ownerTelegramId.trim() === tgId) {
    return true;
  }
  if (tgId && params.ctx.cloneAdminTelegramIds.includes(tgId)) {
    return true;
  }
  if (params.profileUid && params.ctx.ownerUid && params.ctx.ownerUid === params.profileUid) {
    return true;
  }
  return false;
}
