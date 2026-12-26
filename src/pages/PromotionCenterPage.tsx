import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BellOff,
  CheckCircle2,
  Clock,
  Eye,
  History,
  Megaphone,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface RealBroadcastJob {
  id: number;
  title: string;
  targetType: string;
  status: string;
  textContent?: string | null;
  messageText?: string | null;
  scheduledFor?: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount?: number;
  createdAt: string;
}

interface RealPlatformMetrics {
  kpis: {
    totalMembers: number;
    trackedGroupMembers: number;
    totalTelegramUsers: number;
    dmEligibleUsers: number;
    totalGroups: number;
    activeGroups: number;
    totalChannels: number;
    activeChannels: number;
    totalChannelSubscribers: number;
  };
  onlineStatus: {
    mainBotOnline: boolean;
    mainBotUsername: string | null;
    databaseHealthy: boolean;
  };
  broadcastStats: {
    totalJobs: number;
    runningJobs: number;
    completedJobs: number;
    totalSent: number;
    totalFailed: number;
    recentJobs: RealBroadcastJob[];
  };
}

interface AutoPromoButton {
  text: string;
  url: string;
}

interface AutoPromoValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checkedAt: string;
}

interface ExecutedCampaignStat {
  campaignId: string;
  title: string;
  sent: number;
  failed: number;
  skipped: number;
  pending: number;
}

type AutoPromoHaltCode =
  | 'none'
  | 'no_campaigns'
  | 'pending_approval'
  | 'all_paused'
  | 'all_rejected'
  | 'future_scheduled'
  | 'all_expired'
  | 'campaign_not_found'
  | 'emergency_stop'
  | 'scheduler_disabled'
  | 'bot_offline'
  | 'cycle_in_flight'
  | 'lock_busy'
  | 'no_eligible_groups';

interface AutoPromoCampaign {
  id: string;
  title: string;
  text: string;
  imageUrl: string | null;
  buttons: AutoPromoButton[];
  categoryFilter: string;
  targetGroupIds: number[];
  status: 'draft' | 'pending_approval' | 'active' | 'paused' | 'rejected' | 'expired';
  approvedByOwner: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt?: string | null;
  rejectedBy?: string | null;
  rejectionReason?: string | null;
  startAt: string | null;
  expiresAt: string | null;
  source: 'manual' | 'ai_draft' | 'telegram' | 'legacy_setpromo';
  legacySourceHash?: string | null;
  validation?: AutoPromoValidationResult;
  createdBy: string;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  pendingCount: number;
  lastSentAt: string | null;
  createdAt: string;
}

interface AutoPromoConfig {
  enabled: boolean;
  emergencyStop: boolean;
  intervalMinutes: number;
  timezone: string;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  minMinutesBetweenSameGroup: number;
  maxPromosPerGroupPerDay: number;
  welcomePromoEnabled: boolean;
  welcomeCampaignId: string | null;
  allowAdminsManageCampaigns: boolean;
  lastRunAt: string | null;
  lastRunSummary: {
    triggeredBy: string;
    sent: number;
    failed: number;
    skipped: number;
    pending: number;
    campaignIds?: string[];
    executedCampaigns?: ExecutedCampaignStat[];
    haltCode?: AutoPromoHaltCode;
    finishedAt: string;
    note?: string;
  } | null;
  nextRunAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

interface EligibleGroupReport {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  category: string;
  memberCount: number;
  botStatus: string;
  promoOptOut: boolean;
  permissionOk: boolean | null;
  permissionNote: string | null;
  lastDeliveredAt: string | null;
  todayPromoCount: number;
  eligibleNow: boolean;
  eligibilityReason: string;
}

interface AutoPromoDeliveryRecord {
  id: string;
  campaignId: string;
  campaignTitle: string;
  groupId: number;
  telegramChatId: string;
  groupTitle: string;
  triggerType: 'scheduled' | 'manual' | 'welcome' | 'retry';
  status: 'sent' | 'failed' | 'skipped' | 'pending';
  telegramMessageId: number | null;
  errorCode: number | null;
  errorMessage: string | null;
  retryAfterAt: string | null;
  attempt: number;
  createdAt: string;
}

interface AuditLogEntry {
  id: number;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  status: string;
  createdAt: string;
}

interface AutoPromoDiagnostics {
  eligibleCount: number;
  totalCampaigns: number;
  pendingApprovalCount: number;
  pendingApprovalIds?: string[];
  futureScheduledCount: number;
  pausedCount: number;
  pausedIds?: string[];
  rejectedCount?: number;
  expiredCount: number;
  earliestFutureStartAt: string | null;
  hasLegacyPromoTemplate: boolean;
  legacyPromoPreview: string | null;
  legacyMigratedCampaignId?: string | null;
  haltCode?: AutoPromoHaltCode;
  haltReason: string | null;
  actionableHint?: string | null;
}

interface AutoPromoStateResponse {
  ok: boolean;
  permissions: {
    isOwner: boolean;
    canManageCampaigns: boolean;
    ownerEmailHint: string;
  };
  config: AutoPromoConfig;
  diagnostics?: AutoPromoDiagnostics;
  analytics: {
    totalCampaigns: number;
    activeCampaigns: number;
    eligibleRightNowCampaigns?: number;
    futureScheduledCampaigns?: number;
    pendingApprovalCampaigns: number;
    rejectedCampaigns?: number;
    totalConnectedGroups: number;
    eligibleGroups: number;
    optedOutGroups: number;
    permissionBlockedGroups: number;
    sentDeliveries: number;
    failedDeliveries: number;
    skippedDeliveries: number;
    pendingRetries: number;
    cycleInFlight: boolean;
    inQuietHours: boolean;
  };
  campaigns: AutoPromoCampaign[];
  groups: EligibleGroupReport[];
  categories: string[];
  history: AutoPromoDeliveryRecord[];
  auditLogs: AuditLogEntry[];
}

type CenterTab = 'campaigns' | 'groups' | 'schedule' | 'history' | 'broadcasts';

const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'Europe/London',
  'Asia/Dubai',
  'Asia/Singapore',
];

function getTzParts(date: Date, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    const hr = get('hour');
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: hr === '24' ? '00' : hr,
      minute: get('minute'),
      second: get('second'),
    };
  } catch {
    const iso = date.toISOString();
    return {
      year: iso.slice(0, 4),
      month: iso.slice(5, 7),
      day: iso.slice(8, 10),
      hour: iso.slice(11, 13),
      minute: iso.slice(14, 16),
      second: iso.slice(17, 19),
    };
  }
}

function isoToZonedDateTimeInput(isoStr: string | null | undefined, timeZone: string): string {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  const p = getTzParts(d, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function zonedDateTimeInputToIso(inputStr: string, timeZone: string): string | null {
  const trimmed = inputStr.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) {
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || '0');
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  try {
    const p1 = getTzParts(new Date(utcGuess), timeZone);
    const tzWall1 = Date.UTC(
      Number(p1.year),
      Number(p1.month) - 1,
      Number(p1.day),
      Number(p1.hour),
      Number(p1.minute),
      Number(p1.second)
    );
    let ts = utcGuess - (tzWall1 - utcGuess);
    const p2 = getTzParts(new Date(ts), timeZone);
    const tzWall2 = Date.UTC(
      Number(p2.year),
      Number(p2.month) - 1,
      Number(p2.day),
      Number(p2.hour),
      Number(p2.minute),
      Number(p2.second)
    );
    ts = utcGuess - (tzWall2 - ts);
    return new Date(ts).toISOString();
  } catch {
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
}

function formatInTz(isoStr: string | null | undefined, timeZone: string): string {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export const PromotionCenterPage: React.FC = () => {
  const { user, profile, getIdToken } = useAuth();
  const [tab, setTab] = useState<CenterTab>('campaigns');

  const [metrics, setMetrics] = useState<RealPlatformMetrics | null>(null);
  const [jobs, setJobs] = useState<RealBroadcastJob[]>([]);
  const [autoState, setAutoState] = useState<AutoPromoStateResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Campaign Editor Modal State
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);
  const [cTitle, setCTitle] = useState('');
  const [cText, setCText] = useState('');
  const [cImageUrl, setCImageUrl] = useState('');
  const [cButtons, setCButtons] = useState<AutoPromoButton[]>([{ text: '', url: '' }]);
  const [cCategoryFilter, setCCategoryFilter] = useState('all');
  const [cTargetGroupIds, setCTargetGroupIds] = useState<number[]>([]);
  const [cStartAt, setCStartAt] = useState('');
  const [cExpiresAt, setCExpiresAt] = useState('');
  const [cSource, setCSource] = useState<'manual' | 'ai_draft'>('manual');
  const [cApproveAndActivate, setCApproveAndActivate] = useState(false);

  // Preview & Approval/Rejection Modal
  const [previewCampaign, setPreviewCampaign] = useState<AutoPromoCampaign | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // AI Draft Generator State
  const [aiTopic, setAiTopic] = useState('');
  const [aiTone, setAiTone] = useState('Professional & High-Converting');
  const [aiAudience, setAiAudience] = useState('Telegram Group Members & Admins');
  const [aiCtaLabel, setAiCtaLabel] = useState('Join Now');
  const [aiGenerating, setAiGenerating] = useState(false);

  // Schedule & Safety Form State
  const [sInterval, setSInterval] = useState(180);
  const [sTimezone, setSTimezone] = useState('Asia/Kolkata');
  const [sQuietEnabled, setSQuietEnabled] = useState(false);
  const [sQuietStart, setSQuietStart] = useState(23);
  const [sQuietEnd, setSQuietEnd] = useState(7);
  const [sCooldownMin, setSCooldownMin] = useState(120);
  const [sDailyCap, setSDailyCap] = useState(3);
  const [sWelcomeEnabled, setSWelcomeEnabled] = useState(false);
  const [sWelcomeCampId, setSWelcomeCampId] = useState<string>('');
  const [sAllowAdmins, setSAllowAdmins] = useState(false);

  // Manual Broadcast Modal (preserved)
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [bTitle, setBTitle] = useState('');
  const [bText, setBText] = useState('');
  const [bTargetType, setBTargetType] = useState<'group' | 'channel'>('group');
  const [bDryRun, setBDryRun] = useState(false);
  const [bScheduledFor, setBScheduledFor] = useState('');

  const syncSettingsForm = useCallback((cfg: AutoPromoConfig) => {
    setSInterval(cfg.intervalMinutes);
    setSTimezone(cfg.timezone);
    setSQuietEnabled(cfg.quietHoursEnabled);
    setSQuietStart(cfg.quietStartHour);
    setSQuietEnd(cfg.quietEndHour);
    setSCooldownMin(cfg.minMinutesBetweenSameGroup);
    setSDailyCap(cfg.maxPromosPerGroupPerDay);
    setSWelcomeEnabled(cfg.welcomePromoEnabled);
    setSWelcomeCampId(cfg.welcomeCampaignId || '');
    setSAllowAdmins(cfg.allowAdminsManageCampaigns);
  }, []);

  const loadAll = useCallback(
    async (verifyLivePermissions = false) => {
      setLoading(true);
      setError(null);
      try {
        const token = user ? await getIdToken() : null;
        const ultra = await apiRequest<RealPlatformMetrics>('/api/dashboard/ultra-metrics', {
          token,
        });
        setMetrics(ultra);

        if (user && token) {
          const jobsPromise = apiRequest<{ jobs?: RealBroadcastJob[] }>('/api/broadcast/jobs', {
            token,
          }).catch(() => ({ jobs: ultra.broadcastStats?.recentJobs ?? [] }));

          const autoPromise =
            profile?.role === 'admin'
              ? apiRequest<AutoPromoStateResponse>(
                  `/api/auto-promo/state${verifyLivePermissions ? '?verify=true' : ''}`,
                  { token }
                ).catch((err) => {
                  console.warn('AutoPromoPro state error:', err);
                  return null;
                })
              : Promise.resolve(null);

          const [jobsRes, autoRes] = await Promise.all([jobsPromise, autoPromise]);
          setJobs(jobsRes.jobs ?? ultra.broadcastStats?.recentJobs ?? []);
          if (autoRes) {
            setAutoState(autoRes);
            syncSettingsForm(autoRes.config);
          }
        } else {
          setJobs(ultra.broadcastStats?.recentJobs ?? []);
          setAutoState(null);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load promotion center metrics from PostgreSQL.'
        );
      } finally {
        setLoading(false);
      }
    },
    [user, profile?.role, getIdToken, syncSettingsForm]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const isOwner = Boolean(autoState?.permissions.isOwner);
  const canManageCampaigns = Boolean(autoState?.permissions.canManageCampaigns);
  const cfg = autoState?.config;
  const analytics = autoState?.analytics;

  const handleToggleGlobal = async () => {
    if (!user || !cfg || !isOwner) return;
    setBusyAction('toggle');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/auto-promo/toggle', {
        method: 'POST',
        token,
        body: { enabled: !cfg.enabled },
      });
      setNotice(!cfg.enabled ? 'Auto Promotion Pro is now ENABLED.' : 'Auto Promotion Pro has been DISABLED immediately.');
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle Auto Promotion.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleEmergencyStop = async () => {
    if (!user || !cfg || !isOwner) return;
    setBusyAction('estop');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const nextStop = !cfg.emergencyStop;
      await apiRequest('/api/auto-promo/emergency-stop', {
        method: 'POST',
        token,
        body: { active: nextStop },
      });
      setNotice(
        nextStop
          ? 'EMERGENCY STOP activated: all automated and queued deliveries halted.'
          : 'Emergency Stop cleared. Scheduler remains paused until you enable it.'
      );
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Emergency stop request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunNow = async (campaignId?: string) => {
    if (!user || !isOwner) return;
    setBusyAction(campaignId ? `runnow:${campaignId}` : 'runnow');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        sent: number;
        failed: number;
        skipped: number;
        pending: number;
        campaignIds?: string[];
        note: string;
        actionableHint?: string;
      }>('/api/auto-promo/run-now', {
        method: 'POST',
        token,
        body: campaignId ? { campaignId } : {},
      });
      const idText =
        res.campaignIds && res.campaignIds.length > 0
          ? `Campaign ID(s): ${res.campaignIds.join(', ')} · `
          : '';
      setNotice(
        `${idText}Sent: ${res.sent}, Failed: ${res.failed}, Skipped: ${res.skipped}, Pending: ${res.pending}. ${res.note}`
      );
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual cycle failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleProcessRetries = async () => {
    if (!user || !isOwner) return;
    setBusyAction('retries');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        processed: number;
        sent: number;
        failed: number;
        rescheduled: number;
        skipped: number;
      }>('/api/auto-promo/retries/process', { method: 'POST', token });
      setNotice(
        `Flood Retry Queue processed (${res.processed}) — Sent: ${res.sent}, Failed: ${res.failed}, Rescheduled: ${res.rescheduled}, Skipped: ${res.skipped}.`
      );
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process pending retries.');
    } finally {
      setBusyAction(null);
    }
  };

  const openCreateCampaign = () => {
    setEditingCampaignId(null);
    setCTitle('');
    setCText('');
    setCImageUrl('');
    setCButtons([{ text: '', url: '' }]);
    setCCategoryFilter('all');
    setCTargetGroupIds([]);
    setCStartAt('');
    setCExpiresAt('');
    setCSource('manual');
    setCApproveAndActivate(false);
    setShowCampaignModal(true);
  };

  const activeTz = cfg?.timezone || sTimezone || 'Asia/Kolkata';

  const openEditCampaign = (c: AutoPromoCampaign) => {
    setEditingCampaignId(c.id);
    setCTitle(c.title);
    setCText(c.text);
    setCImageUrl(c.imageUrl || '');
    setCButtons(c.buttons.length > 0 ? c.buttons : [{ text: '', url: '' }]);
    setCCategoryFilter(c.categoryFilter || 'all');
    setCTargetGroupIds(c.targetGroupIds || []);
    setCStartAt(isoToZonedDateTimeInput(c.startAt, activeTz));
    setCExpiresAt(isoToZonedDateTimeInput(c.expiresAt, activeTz));
    setCSource('manual');
    setCApproveAndActivate(false);
    setShowCampaignModal(true);
  };

  const handleSaveCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusyAction('save_campaign');
    setError(null);
    setNotice(null);
    try {
      const startIso = zonedDateTimeInputToIso(cStartAt, activeTz);
      const expiresIso = zonedDateTimeInputToIso(cExpiresAt, activeTz);
      if (startIso && expiresIso && Date.parse(expiresIso) <= Date.parse(startIso)) {
        setError('Expiry time must be after start time.');
        setBusyAction(null);
        return;
      }

      const token = await getIdToken();
      const cleanButtons = cButtons.filter((b) => b.text.trim() && b.url.trim());
      const payload = {
        title: cTitle.trim(),
        text: cText.trim(),
        imageUrl: cImageUrl.trim() || null,
        buttons: cleanButtons,
        categoryFilter: cCategoryFilter,
        targetGroupIds: cTargetGroupIds,
        startAt: startIso,
        expiresAt: expiresIso,
        source: cSource,
        approveAndActivate: isOwner && cApproveAndActivate,
      };

      if (editingCampaignId) {
        await apiRequest(`/api/auto-promo/campaigns/${editingCampaignId}`, {
          method: 'PATCH',
          token,
          body: payload,
        });
        setNotice(
          isOwner && cApproveAndActivate
            ? 'Campaign updated, approved, and activated.'
            : 'Campaign updated.'
        );
      } else {
        await apiRequest('/api/auto-promo/campaigns', {
          method: 'POST',
          token,
          body: payload,
        });
        setNotice(
          isOwner && cApproveAndActivate
            ? 'Campaign created, approved, and activated.'
            : 'Campaign draft saved (awaiting Owner preview & approval).'
        );
      }
      setShowCampaignModal(false);
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save campaign.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportLegacyPromo = async () => {
    if (!user || !canManageCampaigns) return;
    setBusyAction('import_legacy');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; campaign: AutoPromoCampaign; message?: string }>(
        '/api/auto-promo/import-legacy',
        { method: 'POST', token }
      );
      setNotice(
        res.message ||
          'Legacy /setpromo template imported as a pending draft. Preview and approve it before sending.'
      );
      setPreviewCampaign(res.campaign);
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to import legacy promotion template.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCampaignAction = async (
    id: string,
    action: 'approve' | 'approve_paused' | 'pause' | 'resume' | 'delete'
  ) => {
    if (!user) return;
    setBusyAction(`${action}:${id}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const endpoint =
        action === 'approve' || action === 'approve_paused'
          ? `/api/auto-promo/campaigns/${id}/approve`
          : `/api/auto-promo/campaigns/${id}/${action}`;
      await apiRequest(endpoint, {
        method: 'POST',
        token,
        body: { activate: action !== 'approve_paused' },
      });
      setNotice(
        action === 'approve'
          ? `Campaign ${id} validated, approved & activated. Ready for /promonow or scheduled delivery.`
          : action === 'approve_paused'
            ? `Campaign ${id} validated & approved (kept paused until resumed).`
            : `Campaign ${id} ${action} action completed.`
      );
      setPreviewCampaign(null);
      setRejectReason('');
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} campaign.`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectCampaign = async (id: string, reason: string) => {
    if (!user || !isOwner) return;
    setBusyAction(`reject:${id}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/auto-promo/campaigns/${id}/reject`, {
        method: 'POST',
        token,
        body: { reason: reason.trim() },
      });
      setNotice(`Campaign ${id} rejected${reason.trim() ? `: ${reason.trim()}` : '.'}`);
      setPreviewCampaign(null);
      setRejectReason('');
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject campaign.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateAiDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !aiTopic.trim()) return;
    setAiGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        draft: { title: string; text: string; buttonText: string };
      }>('/api/auto-promo/ai-draft', {
        method: 'POST',
        token,
        body: {
          topic: aiTopic.trim(),
          tone: aiTone,
          audience: aiAudience,
          ctaLabel: aiCtaLabel,
        },
      });
      setEditingCampaignId(null);
      setCTitle(res.draft.title);
      setCText(res.draft.text);
      setCImageUrl('');
      setCButtons([{ text: res.draft.buttonText, url: 'https://t.me/cchatfightbot' }]);
      setCCategoryFilter('all');
      setCTargetGroupIds([]);
      setCStartAt('');
      setCExpiresAt('');
      setCSource('ai_draft');
      setCApproveAndActivate(false);
      setShowCampaignModal(true);
      setNotice('AI draft generated cleanly. Review and save — Owner approval is required before activation.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI draft generation failed.');
    } finally {
      setAiGenerating(false);
    }
  };

  const handleToggleOptOut = async (groupId: number, currentOptOut: boolean) => {
    if (!user) return;
    setBusyAction(`optout:${groupId}`);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/auto-promo/groups/${groupId}/opt-out`, {
        method: 'POST',
        token,
        body: { optOut: !currentOptOut },
      });
      setNotice(!currentOptOut ? 'Group opted out from Auto Promotion.' : 'Group opted back into Auto Promotion.');
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update group opt-out status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isOwner) return;
    setBusyAction('save_settings');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/auto-promo/settings', {
        method: 'PUT',
        token,
        body: {
          intervalMinutes: Number(sInterval),
          timezone: sTimezone.trim(),
          quietHoursEnabled: sQuietEnabled,
          quietStartHour: Number(sQuietStart),
          quietEndHour: Number(sQuietEnd),
          minMinutesBetweenSameGroup: Number(sCooldownMin),
          maxPromosPerGroupPerDay: Number(sDailyCap),
          welcomePromoEnabled: sWelcomeEnabled,
          welcomeCampaignId: sWelcomeCampId || null,
          allowAdminsManageCampaigns: sAllowAdmins,
        },
      });
      setNotice('Schedule, quiet hours, frequency caps, and permissions saved to Cloud SQL.');
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save schedule settings.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunchCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !bTitle.trim() || !bText.trim()) return;
    setBusyAction('broadcast_launch');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const scheduledIso = bScheduledFor ? zonedDateTimeInputToIso(bScheduledFor, activeTz) : null;

      const created = await apiRequest<{ job?: RealBroadcastJob; error?: string }>(
        '/api/broadcast/jobs',
        {
          method: 'POST',
          token,
          body: {
            title: bTitle.trim(),
            targetType: bTargetType,
            selectionMode: 'all',
            messageType: 'text',
            textContent: bText.trim(),
            pinMessage: false,
            dryRun: bDryRun,
            scheduledFor: scheduledIso,
          },
        }
      );

      if (!created.job?.id) {
        throw new Error(created.error || 'Broadcast job was created without a valid job ID.');
      }

      const confirmed = await apiRequest<{ ok: boolean; job?: RealBroadcastJob; error?: string }>(
        `/api/broadcast/jobs/${created.job.id}/confirm`,
        {
          method: 'POST',
          token,
          body: { dryRun: bDryRun },
        }
      );

      const finalJob = confirmed.job || created.job;
      setBTitle('');
      setBText('');
      setBScheduledFor('');
      setShowBroadcastModal(false);
      setNotice(
        finalJob.status === 'scheduled' && finalJob.scheduledFor
          ? `Broadcast #${finalJob.id} confirmed and scheduled for ${formatInTz(finalJob.scheduledFor, activeTz)}.`
          : bDryRun
            ? `Broadcast #${finalJob.id} confirmed for Dry-Run validation.`
            : `Broadcast #${finalJob.id} confirmed and delivery started.`
      );
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch broadcast campaign.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleJobAction = async (
    jobId: number,
    action: 'confirm' | 'pause' | 'resume' | 'stop' | 'cancel'
  ) => {
    if (!user) return;
    setBusyAction(`job:${jobId}:${action}`);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/broadcast/jobs/${jobId}/${action}`, { method: 'POST', token });
      setNotice(`Broadcast #${jobId} updated (${action}).`);
      await loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} broadcast #${jobId}.`);
    } finally {
      setBusyAction(null);
    }
  };

  const botHandle = metrics?.onlineStatus?.mainBotUsername
    ? `@${metrics.onlineStatus.mainBotUsername}`
    : 'Bot Not Connected';

  return (
    <div className="space-y-6 pb-14">
      {/* Top 3D Glass Hero Command Center */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6 sm:p-8">
        <div className="relative flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
          <div className="min-w-0">
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · {botHandle} · AUTO PROMOTION PRO
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Auto Promotion Pro &amp; Broadcast Console
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Smart rotation scheduler, live Telegram group permission checks, flood retry safety, and Owner approval controls backed by Cloud SQL.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isOwner && cfg && (
              <>
                <button
                  type="button"
                  disabled={busyAction === 'toggle' || cfg.emergencyStop}
                  onClick={handleToggleGlobal}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap transition disabled:opacity-50 ${
                    cfg.enabled
                      ? 'border border-emerald-400/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                      : 'glass-btn-secondary'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {cfg.enabled ? 'Auto Promo: ON' : 'Auto Promo: OFF'}
                </button>

                <button
                  type="button"
                  disabled={busyAction === 'estop'}
                  onClick={handleEmergencyStop}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold whitespace-nowrap transition disabled:opacity-50 ${
                    cfg.emergencyStop
                      ? 'border-rose-400 bg-rose-500/30 text-white'
                      : 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                  }`}
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {cfg.emergencyStop ? 'Clear Emergency Stop' : 'Emergency Stop'}
                </button>

                <button
                  type="button"
                  disabled={busyAction === 'runnow' || cfg.emergencyStop}
                  onClick={() => void handleRunNow()}
                  className="glass-btn-neon-blue inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {busyAction === 'runnow' ? 'Running...' : 'Run Now'}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void loadAll(false)}
              disabled={loading}
              className="glass-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {canManageCampaigns && (
              <button
                type="button"
                onClick={openCreateCampaign}
                className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                New Promo Campaign
              </button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 font-bold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Owner/Admin Notice when viewing as non-admin */}
      {!autoState && !loading && (
        <div className="glass-card-3d rounded-2xl p-5 text-xs text-zinc-300">
          <p className="font-semibold text-white">Owner &amp; Authorized Admin Console</p>
          <p className="mt-1 text-zinc-400">
            {user
              ? 'Your account does not hold Admin/Owner permissions for Auto Promotion controls. Public verified broadcast totals remain visible below.'
              : 'Sign in with the Owner or an Authorized Admin account to control Auto Promotion schedules, campaigns, and delivery logs.'}
          </p>
        </div>
      )}

      {/* 3D Glassmorphism Real KPI Strip */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="glass-card-3d neon-card-gold rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-300">
            <span>Active Campaigns</span>
            <Megaphone className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(analytics?.activeCampaigns ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(analytics?.totalCampaigns ?? 0).toLocaleString()} total · {(analytics?.pendingApprovalCampaigns ?? 0).toLocaleString()} pending approval
          </p>
        </div>

        <div className="glass-card-3d neon-card-purple rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-300">
            <span>Eligible Groups</span>
            <Users className="h-4 w-4 text-purple-300" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(analytics?.eligibleGroups ?? metrics?.kpis.activeGroups ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(analytics?.optedOutGroups ?? 0).toLocaleString()} opted-out · {(analytics?.permissionBlockedGroups ?? 0).toLocaleString()} blocked
          </p>
        </div>

        <div className="glass-card-3d neon-card-blue rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-300">
            <span>Successful Deliveries</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-emerald-400 tabular-nums sm:text-3xl">
            {(analytics?.sentDeliveries ?? metrics?.broadcastStats.totalSent ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(analytics?.failedDeliveries ?? 0).toLocaleString()} failed · {(analytics?.skippedDeliveries ?? 0).toLocaleString()} skipped · {(analytics?.pendingRetries ?? 0).toLocaleString()} pending
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-300">
            <span>Next Scheduled Run</span>
            <Clock className="h-4 w-4 text-sky-400" />
          </div>
          <p className="mt-2 font-display text-lg font-bold text-white tabular-nums sm:text-xl">
            {cfg?.emergencyStop
              ? 'EMERGENCY STOP'
              : !cfg?.enabled
                ? 'PAUSED'
                : cfg.nextRunAt
                  ? formatInTz(cfg.nextRunAt, activeTz)
                  : 'Scheduled'}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {cfg ? `Every ${cfg.intervalMinutes}m · ${cfg.timezone}` : 'PostgreSQL Synced'}
          </p>
        </div>
      </section>

      {/* Navigation Tabs */}
      <nav className="flex flex-wrap gap-2">
        {(
          [
            { id: 'campaigns', label: 'Campaigns & AI Drafts', icon: Sparkles },
            { id: 'groups', label: 'Eligible Groups', icon: Users },
            { id: 'schedule', label: 'Schedule & Safety', icon: Settings2 },
            { id: 'history', label: 'Delivery History & Audit', icon: History },
            { id: 'broadcasts', label: 'Manual Broadcasts', icon: Activity },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap transition ${
                active ? 'glass-btn-primary font-bold' : 'glass-btn-secondary'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* TAB 1: CAMPAIGNS & AI GENERATOR */}
      {tab === 'campaigns' && autoState && (
        <div className="space-y-6">
          {(autoState.diagnostics?.haltReason ||
            cfg?.lastRunSummary) && (
            <div className="space-y-3 rounded-2xl border border-amber-400/35 bg-amber-500/10 px-5 py-4 text-xs text-amber-100">
              {autoState.diagnostics?.haltReason && (
                <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                  <div className="space-y-1">
                    <p className="font-bold text-amber-300 uppercase">
                      {autoState.diagnostics.haltCode === 'no_campaigns'
                        ? 'No Promotion Campaign Configured'
                        : autoState.diagnostics.haltCode === 'pending_approval'
                          ? 'Campaign Awaiting Admin Approval'
                          : autoState.diagnostics.haltCode === 'all_paused'
                            ? 'Approved Campaign Is Paused'
                            : autoState.diagnostics.haltCode === 'all_rejected'
                              ? 'Campaign Needs Revision After Rejection'
                              : autoState.diagnostics.haltCode === 'future_scheduled'
                                ? 'Campaign Scheduled for Future Window'
                                : autoState.diagnostics.haltCode === 'all_expired'
                                  ? 'All Campaigns Expired'
                                  : 'Campaign Readiness Status'}
                    </p>
                    <p className="text-zinc-200">{autoState.diagnostics.haltReason}</p>
                    {autoState.diagnostics.actionableHint && (
                      <p className="text-amber-200">{autoState.diagnostics.actionableHint}</p>
                    )}
                    <p className="font-mono text-[11px] text-zinc-400">
                      Ready now: {autoState.diagnostics.eligibleCount} · Pending Approval:{' '}
                      {autoState.diagnostics.pendingApprovalCount} · Paused:{' '}
                      {autoState.diagnostics.pausedCount} · Rejected:{' '}
                      {autoState.diagnostics.rejectedCount ?? 0} · Scheduled:{' '}
                      {autoState.diagnostics.futureScheduledCount} · Expired:{' '}
                      {autoState.diagnostics.expiredCount}
                    </p>
                  </div>
                  {autoState.diagnostics.hasLegacyPromoTemplate &&
                    !autoState.diagnostics.legacyMigratedCampaignId &&
                    canManageCampaigns && (
                      <button
                        type="button"
                        disabled={busyAction === 'import_legacy'}
                        onClick={() => void handleImportLegacyPromo()}
                        className="glass-btn-primary shrink-0 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-50"
                      >
                        {busyAction === 'import_legacy'
                          ? 'Importing...'
                          : 'Import /setpromo Template'}
                      </button>
                    )}
                </div>
              )}

              {cfg?.lastRunSummary && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-400/20 pt-2.5 font-mono text-[11px] text-zinc-300">
                  <span>
                    Last Run ({formatInTz(cfg.lastRunSummary.finishedAt, activeTz)}):{' '}
                    {cfg.lastRunSummary.campaignIds && cfg.lastRunSummary.campaignIds.length > 0
                      ? `IDs [${cfg.lastRunSummary.campaignIds.join(', ')}] · `
                      : ''}
                    Sent <strong className="text-emerald-400">{cfg.lastRunSummary.sent}</strong> · Failed{' '}
                    <strong className="text-rose-400">{cfg.lastRunSummary.failed}</strong> · Skipped{' '}
                    <strong className="text-amber-300">{cfg.lastRunSummary.skipped}</strong> · Pending{' '}
                    <strong className="text-sky-300">{cfg.lastRunSummary.pending}</strong>
                  </span>
                  {cfg.lastRunSummary.note && (
                    <span className="text-zinc-400">{cfg.lastRunSummary.note}</span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-3">
          {/* Campaign List (2 cols) */}
          <section className="glass-panel rounded-3xl p-6 lg:col-span-2">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Auto Promotion Campaigns &amp; Approval Queue
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Saved /setpromo templates auto-migrate for review. Only validated, Owner-approved active campaigns deliver via /promonow or scheduler.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {autoState.diagnostics?.hasLegacyPromoTemplate && canManageCampaigns && (
                  <button
                    type="button"
                    disabled={busyAction === 'import_legacy'}
                    onClick={() => void handleImportLegacyPromo()}
                    className="glass-btn-secondary rounded-xl px-3 py-1.5 text-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    {busyAction === 'import_legacy' ? 'Importing...' : 'Sync /setpromo'}
                  </button>
                )}
                {!isOwner && (
                  <span className="font-mono text-[11px] text-amber-300 uppercase">
                    {canManageCampaigns ? 'Admin Editor Enabled' : 'Read Only'}
                  </span>
                )}
              </div>
            </div>

            {autoState.campaigns.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-amber-400/25 p-8 text-center">
                <p className="text-sm font-semibold text-white">No Auto Promotion campaigns yet</p>
                <p className="mt-1 text-xs text-zinc-400">
                  Create a template manually, sync your saved /setpromo template, or generate a draft with AI on the right, then preview and approve it.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-amber-400/12">
                {autoState.campaigns.map((camp) => {
                  const isFutureStart = Boolean(
                    camp.status === 'active' &&
                      camp.approvedByOwner &&
                      camp.startAt &&
                      Date.parse(camp.startAt) > Date.now()
                  );
                  const isEligibleToRun =
                    camp.status === 'active' && camp.approvedByOwner && !isFutureStart;
                  const validationOk = camp.validation ? camp.validation.valid : true;
                  return (
                  <div key={camp.id} className="space-y-3 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-sm font-bold text-white">{camp.title}</h3>
                          <span className="rounded bg-black/50 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                            {camp.id}
                          </span>
                          <span
                            className={`font-mono text-[11px] font-bold uppercase ${
                              isFutureStart
                                ? 'text-sky-300'
                                : camp.status === 'active'
                                  ? 'text-emerald-400'
                                  : camp.status === 'pending_approval'
                                    ? 'text-amber-300'
                                    : camp.status === 'rejected'
                                      ? 'text-rose-400'
                                      : camp.status === 'expired'
                                        ? 'text-zinc-500'
                                        : 'text-purple-300'
                            }`}
                          >
                            {isFutureStart ? 'scheduled' : camp.status.replace('_', ' ')}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-400 uppercase">
                            {camp.source === 'legacy_setpromo'
                              ? 'Legacy /setpromo'
                              : camp.source === 'ai_draft'
                                ? 'AI Draft'
                                : camp.source}
                          </span>
                          <span
                            className={`font-mono text-[10px] font-semibold uppercase ${
                              validationOk ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {validationOk ? 'Valid' : 'Validation Failed'}
                          </span>
                        </div>
                        <p className="line-clamp-2 font-mono text-xs text-zinc-300">{camp.text}</p>
                        {camp.validation && !camp.validation.valid && (
                          <p className="text-[11px] text-rose-300">
                            Validation issue: {camp.validation.errors.join(' · ')}
                          </p>
                        )}
                        {camp.status === 'rejected' && camp.rejectionReason && (
                          <p className="text-[11px] text-rose-300">
                            Rejected{camp.rejectedBy ? ` by ${camp.rejectedBy}` : ''}: {camp.rejectionReason}
                          </p>
                        )}
                        <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                          Sent: <strong className="text-emerald-400">{camp.sentCount}</strong> · Failed:{' '}
                          <strong className="text-rose-400">{camp.failedCount}</strong> · Skipped:{' '}
                          <strong className="text-amber-300">{camp.skippedCount}</strong> · Pending:{' '}
                          <strong className="text-sky-300">{camp.pendingCount}</strong> · Cat: {camp.categoryFilter}
                          {camp.buttons.length > 0 ? ` · Buttons: ${camp.buttons.length}` : ''}
                          {camp.startAt ? ` · Starts ${formatInTz(camp.startAt, activeTz)}` : ''}
                          {camp.expiresAt ? ` · Expires ${formatInTz(camp.expiresAt, activeTz)}` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setRejectReason('');
                            setPreviewCampaign(camp);
                          }}
                          className="glass-btn-secondary inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                        >
                          <Eye className="h-3.5 w-3.5 text-sky-300" />
                          Review
                        </button>

                        {isOwner && isEligibleToRun && !cfg?.emergencyStop && (
                          <button
                            type="button"
                            disabled={busyAction === `runnow:${camp.id}`}
                            onClick={() => void handleRunNow(camp.id)}
                            className="glass-btn-neon-blue inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {busyAction === `runnow:${camp.id}` ? 'Sending...' : 'Run Now'}
                          </button>
                        )}

                        {isOwner && !camp.approvedByOwner && camp.status !== 'expired' && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction === `approve:${camp.id}` || !validationOk}
                              onClick={() => void handleCampaignAction(camp.id, 'approve')}
                              className="glass-btn-primary inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap disabled:opacity-50"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              Approve &amp; Activate
                            </button>
                            {camp.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectReason('');
                                  setPreviewCampaign(camp);
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </button>
                            )}
                          </>
                        )}

                        {canManageCampaigns && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditCampaign(camp)}
                              className="glass-btn-secondary rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                            >
                              Edit
                            </button>
                            {camp.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => void handleCampaignAction(camp.id, 'pause')}
                                className="glass-btn-secondary rounded-lg p-1.5 text-amber-300"
                                title="Pause"
                              >
                                <Pause className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              camp.status === 'paused' &&
                              camp.approvedByOwner && (
                                <button
                                  type="button"
                                  onClick={() => void handleCampaignAction(camp.id, 'resume')}
                                  className="glass-btn-secondary rounded-lg p-1.5 text-emerald-300"
                                  title="Resume"
                                >
                                  <Play className="h-3.5 w-3.5" />
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              onClick={() => void handleCampaignAction(camp.id, 'delete')}
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                              title="Delete"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* AI Promotion Message Draft Generator */}
          <section className="glass-panel neon-card-purple rounded-3xl p-6">
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Sparkles className="h-4.5 w-4.5 text-purple-300" />
              AI Draft Generator
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Generate clean Telegram HTML promo copy via Gemini. Every AI draft requires Owner preview &amp; approval before sending.
            </p>
            <form onSubmit={handleGenerateAiDraft} className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-zinc-300 uppercase">
                  Campaign Topic / Offer
                </label>
                <textarea
                  rows={3}
                  value={aiTopic}
                  onChange={(e) => setAiTopic(e.target.value)}
                  placeholder="Weekly active group tournament + VIP community perks..."
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-zinc-300 uppercase">
                  Tone
                </label>
                <select
                  value={aiTone}
                  onChange={(e) => setAiTone(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                >
                  <option value="Professional & High-Converting">Professional &amp; High-Converting</option>
                  <option value="Energetic Community Event">Energetic Community Event</option>
                  <option value="Friendly & Helpful">Friendly &amp; Helpful</option>
                  <option value="Concise Executive Brief">Concise Executive Brief</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-zinc-300 uppercase">
                  Target Audience
                </label>
                <input
                  type="text"
                  value={aiAudience}
                  onChange={(e) => setAiAudience(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-zinc-300 uppercase">
                  Button CTA Goal
                </label>
                <input
                  type="text"
                  value={aiCtaLabel}
                  onChange={(e) => setAiCtaLabel(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={aiGenerating || !canManageCampaigns}
                className="glass-btn-neon-purple w-full rounded-xl py-2.5 text-xs font-bold disabled:opacity-50"
              >
                {aiGenerating ? 'Generating Draft...' : 'Generate Draft for Review'}
              </button>
            </form>
          </section>
          </div>
        </div>
      )}

      {/* TAB 2: ELIGIBLE CONNECTED GROUPS */}
      {tab === 'groups' && autoState && (
        <section className="glass-panel rounded-3xl p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Connected Groups &amp; Live Eligibility ({autoState.groups.length})
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Real connected groups from Cloud SQL. Opted-out groups and chats where bot lacks send permission are strictly skipped.
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll(true)}
              className="glass-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-sky-300" />
              Verify Live Telegram Permissions
            </button>
          </div>

          {autoState.groups.length === 0 ? (
            <p className="py-8 text-center text-xs text-zinc-400">
              No active verified Telegram groups registered yet.
            </p>
          ) : (
            <div className="divide-y divide-amber-400/12">
              {autoState.groups.map((grp) => (
                <div
                  key={grp.id}
                  className="flex flex-col justify-between gap-3 py-3.5 md:flex-row md:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="truncate text-sm font-bold text-white">{grp.title}</span>
                      <span
                        className={`font-mono text-[11px] font-bold uppercase ${
                          grp.eligibleNow
                            ? 'text-emerald-400'
                            : grp.promoOptOut
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }`}
                      >
                        {grp.eligibleNow ? 'Eligible' : grp.eligibilityReason}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      ID {grp.telegramChatId} · Category: {grp.category} · {grp.memberCount.toLocaleString()} members · Bot: {grp.botStatus} · Today: {grp.todayPromoCount}/{cfg?.maxPromosPerGroupPerDay ?? 3}
                    </p>
                  </div>

                  {canManageCampaigns && (
                    <button
                      type="button"
                      disabled={busyAction === `optout:${grp.id}`}
                      onClick={() => void handleToggleOptOut(grp.id, grp.promoOptOut)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        grp.promoOptOut
                          ? 'glass-btn-secondary text-emerald-300'
                          : 'border border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                      }`}
                    >
                      <BellOff className="h-3.5 w-3.5" />
                      {grp.promoOptOut ? 'Re-Enable Group' : 'Opt Out Group'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: SCHEDULE & SAFETY SETTINGS (OWNER ONLY SAVE) */}
      {tab === 'schedule' && autoState && (
        <section className="glass-panel rounded-3xl p-6">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Smart Schedule, Quiet Hours, Frequency Limits &amp; RBAC
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Only the Platform Owner ({autoState.permissions.ownerEmailHint}) may update global scheduler, safety caps, or admin permissions.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveSettings} className="grid gap-5 md:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                Delivery Interval (Minutes, min 15m)
              </label>
              <input
                type="number"
                min={15}
                max={10080}
                value={sInterval}
                onChange={(e) => setSInterval(Number(e.target.value))}
                disabled={!isOwner}
                className="glass-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                IANA Timezone
              </label>
              <select
                value={COMMON_TIMEZONES.includes(sTimezone) ? sTimezone : 'custom'}
                onChange={(e) => {
                  if (e.target.value !== 'custom') setSTimezone(e.target.value);
                }}
                disabled={!isOwner}
                className="glass-input mb-2 w-full rounded-xl px-3.5 py-2 text-sm disabled:opacity-60"
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
                <option value="custom">Custom ({sTimezone})</option>
              </select>
              <input
                type="text"
                value={sTimezone}
                onChange={(e) => setSTimezone(e.target.value)}
                disabled={!isOwner}
                placeholder="Asia/Kolkata"
                className="glass-input w-full rounded-xl px-3.5 py-2 font-mono text-xs disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                Min Cooldown Between Promos per Group (Minutes)
              </label>
              <input
                type="number"
                min={15}
                max={10080}
                value={sCooldownMin}
                onChange={(e) => setSCooldownMin(Number(e.target.value))}
                disabled={!isOwner}
                className="glass-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                Max Promotions per Group / Day (Anti-Spam Cap)
              </label>
              <input
                type="number"
                min={1}
                max={24}
                value={sDailyCap}
                onChange={(e) => setSDailyCap(Number(e.target.value))}
                disabled={!isOwner}
                className="glass-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums disabled:opacity-60"
              />
            </div>

            <div className="glass-card-3d space-y-3 rounded-2xl p-4">
              <label className="flex items-center gap-2 text-xs font-semibold text-white">
                <input
                  type="checkbox"
                  checked={sQuietEnabled}
                  onChange={(e) => setSQuietEnabled(e.target.checked)}
                  disabled={!isOwner}
                  className="h-4 w-4 accent-amber-400"
                />
                Enable Quiet Hours (skip scheduled promotions in window)
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Start Hour (0-23)</label>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={sQuietStart}
                    onChange={(e) => setSQuietStart(Number(e.target.value))}
                    disabled={!isOwner || !sQuietEnabled}
                    className="glass-input w-full rounded-lg px-3 py-1.5 text-xs tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">End Hour (0-23)</label>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={sQuietEnd}
                    onChange={(e) => setSQuietEnd(Number(e.target.value))}
                    disabled={!isOwner || !sQuietEnabled}
                    className="glass-input w-full rounded-lg px-3 py-1.5 text-xs tabular-nums disabled:opacity-50"
                  />
                </div>
              </div>
            </div>

            <div className="glass-card-3d space-y-3 rounded-2xl p-4">
              <label className="flex items-center gap-2 text-xs font-semibold text-white">
                <input
                  type="checkbox"
                  checked={sWelcomeEnabled}
                  onChange={(e) => setSWelcomeEnabled(e.target.checked)}
                  disabled={!isOwner}
                  className="h-4 w-4 accent-amber-400"
                />
                Welcome Promotion for Newly Connected Groups
              </label>
              <select
                value={sWelcomeCampId}
                onChange={(e) => setSWelcomeCampId(e.target.value)}
                disabled={!isOwner || !sWelcomeEnabled}
                className="glass-input w-full rounded-lg px-3 py-1.5 text-xs disabled:opacity-50"
              >
                <option value="">First Active Approved Campaign</option>
                {autoState.campaigns
                  .filter((c) => c.approvedByOwner)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>

              <label className="flex items-center gap-2 pt-1 text-xs font-semibold text-amber-200">
                <input
                  type="checkbox"
                  checked={sAllowAdmins}
                  onChange={(e) => setSAllowAdmins(e.target.checked)}
                  disabled={!isOwner}
                  className="h-4 w-4 accent-amber-400"
                />
                Allow Authorized Admins to draft &amp; manage campaigns (Owner approval still required)
              </label>
            </div>

            {isOwner && (
              <div className="flex justify-end md:col-span-2">
                <button
                  type="submit"
                  disabled={busyAction === 'save_settings'}
                  className="glass-btn-primary rounded-xl px-6 py-2.5 text-xs font-bold disabled:opacity-50"
                >
                  {busyAction === 'save_settings' ? 'Saving...' : 'Save Schedule & Safety Rules'}
                </button>
              </div>
            )}
          </form>
        </section>
      )}

      {/* TAB 4: REAL DELIVERY HISTORY & AUDIT LOGS */}
      {tab === 'history' && autoState && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="glass-panel rounded-3xl p-6">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="mb-1 font-display text-base font-bold text-white">
                  Delivery History ({autoState.history.length})
                </h2>
                <p className="text-xs text-zinc-400">
                  Verified per-group delivery ledger: sent, failed, skipped, Campaign ID, and Telegram 429 flood retry queue.
                </p>
              </div>
              {isOwner && (analytics?.pendingRetries ?? 0) > 0 && (
                <button
                  type="button"
                  disabled={busyAction === 'retries'}
                  onClick={() => void handleProcessRetries()}
                  className="glass-btn-secondary shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold text-sky-200 disabled:opacity-50"
                >
                  {busyAction === 'retries'
                    ? 'Processing...'
                    : `Process Due Retries (${analytics?.pendingRetries ?? 0})`}
                </button>
              )}
            </div>
            {autoState.history.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-400">
                No Auto Promotion deliveries logged yet.
              </p>
            ) : (
              <div className="max-h-[480px] divide-y divide-amber-400/12 overflow-y-auto pr-1">
                {autoState.history.map((h) => (
                  <div key={h.id} className="space-y-1 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-bold text-white">
                        {h.groupTitle} · {h.campaignTitle}
                      </span>
                      <span
                        className={`shrink-0 font-mono text-[11px] font-bold uppercase ${
                          h.status === 'sent'
                            ? 'text-emerald-400'
                            : h.status === 'pending'
                              ? 'text-sky-300'
                              : h.status === 'skipped'
                                ? 'text-amber-300'
                                : 'text-rose-400'
                        }`}
                      >
                        {h.status}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      ID: {h.campaignId} · {new Date(h.createdAt).toLocaleString()} · {h.triggerType} · Attempt #{h.attempt}
                      {h.telegramMessageId ? ` · Msg #${h.telegramMessageId}` : ''}
                      {h.status === 'pending' && h.retryAfterAt
                        ? ` · Retry after ${formatInTz(h.retryAfterAt, activeTz)}`
                        : ''}
                    </p>
                    {h.errorMessage && (
                      <p className="text-[11px] text-zinc-300">{h.errorMessage}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="glass-panel rounded-3xl p-6">
            <h2 className="mb-1 font-display text-base font-bold text-white">
              Security &amp; Campaign Audit Logs ({autoState.auditLogs.length})
            </h2>
            <p className="mb-4 text-xs text-zinc-400">
              Immutable PostgreSQL audit records for ON/OFF changes, approvals, opt-outs, and runs.
            </p>
            {autoState.auditLogs.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-400">No audit entries yet.</p>
            ) : (
              <div className="max-h-[480px] divide-y divide-amber-400/12 overflow-y-auto pr-1">
                {autoState.auditLogs.map((log) => (
                  <div key={log.id} className="space-y-1 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-amber-300">
                        {log.action}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        {new Date(log.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-zinc-400">
                      Actor: {log.actorEmail || 'system'} · Target: {log.targetId || 'global'} · {log.status}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 5: PRESERVED MANUAL BROADCASTS */}
      {tab === 'broadcasts' && (
        <section className="glass-panel rounded-3xl p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Manual Broadcast Campaigns
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Existing one-off group &amp; channel broadcast jobs synced to PostgreSQL.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBroadcastModal(true)}
              disabled={!user}
              className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              New Broadcast
            </button>
          </div>

          {jobs.length === 0 ? (
            <p className="py-8 text-center text-xs text-zinc-400">
              No manual broadcast jobs recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-amber-400/12">
              {jobs.map((job) => (
                <div
                  key={job.id}
                  className="flex flex-col justify-between gap-4 py-4 md:flex-row md:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <h3 className="truncate text-sm font-bold text-white">
                        #{job.id} · {job.title}
                      </h3>
                      <span className="font-mono text-[11px] font-bold text-amber-300 uppercase">
                        {job.status} · {job.targetType}
                      </span>
                    </div>
                    {(job.textContent || job.messageText) && (
                      <p className="line-clamp-2 font-mono text-xs text-zinc-300">
                        {job.textContent || job.messageText}
                      </p>
                    )}
                    <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      Delivered: <strong className="text-emerald-400">{job.sentCount}</strong> /{' '}
                      {job.totalRecipients} · Failed:{' '}
                      <strong className="text-rose-400">{job.failedCount}</strong>
                      {job.scheduledFor
                        ? ` · Scheduled: ${formatInTz(job.scheduledFor, activeTz)}`
                        : ''}{' '}
                      · {new Date(job.createdAt).toLocaleString()}
                    </p>
                  </div>

                  {user &&
                    ['awaiting_confirmation', 'draft', 'scheduled', 'running', 'paused'].includes(
                      job.status
                    ) && (
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {(job.status === 'awaiting_confirmation' || job.status === 'draft') && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:confirm`}
                              onClick={() => void handleJobAction(job.id, 'confirm')}
                              className="glass-btn-primary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold disabled:opacity-50"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              {job.scheduledFor ? 'Confirm Schedule' : 'Confirm & Send'}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:cancel`}
                              onClick={() => void handleJobAction(job.id, 'cancel')}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 disabled:opacity-50"
                            >
                              <Square className="h-3.5 w-3.5" />
                              Cancel
                            </button>
                          </>
                        )}
                        {job.status === 'scheduled' && (
                          <button
                            type="button"
                            disabled={busyAction === `job:${job.id}:cancel`}
                            onClick={() => void handleJobAction(job.id, 'cancel')}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 disabled:opacity-50"
                          >
                            <Square className="h-3.5 w-3.5" />
                            Cancel Schedule
                          </button>
                        )}
                        {job.status === 'running' && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:pause`}
                              onClick={() => void handleJobAction(job.id, 'pause')}
                              className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                            >
                              <Pause className="h-3.5 w-3.5 text-amber-400" />
                              Pause
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:stop`}
                              onClick={() => void handleJobAction(job.id, 'stop')}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 disabled:opacity-50"
                            >
                              <Square className="h-3.5 w-3.5" />
                              Stop
                            </button>
                          </>
                        )}
                        {job.status === 'paused' && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:resume`}
                              onClick={() => void handleJobAction(job.id, 'resume')}
                              className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                            >
                              <Play className="h-3.5 w-3.5 text-emerald-400" />
                              Resume
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === `job:${job.id}:stop`}
                              onClick={() => void handleJobAction(job.id, 'stop')}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 disabled:opacity-50"
                            >
                              <Square className="h-3.5 w-3.5" />
                              Stop
                            </button>
                          </>
                        )}
                      </div>
                    )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* PREVIEW, VALIDATION & OWNER APPROVAL / REJECTION MODAL */}
      {previewCampaign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="glass-panel max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h3 className="font-display text-lg font-bold text-white">
                  Campaign Review — {previewCampaign.title}
                </h3>
                <p className="font-mono text-[11px] text-sky-300">
                  ID: {previewCampaign.id} · Status: {previewCampaign.status.replace('_', ' ').toUpperCase()} · Source: {previewCampaign.source}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPreviewCampaign(null);
                  setRejectReason('');
                }}
                className="text-sm font-bold text-zinc-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            {previewCampaign.validation && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  previewCampaign.validation.valid
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                <p className="font-bold">
                  {previewCampaign.validation.valid
                    ? 'Validation Passed — Safe for Telegram Delivery'
                    : 'Validation Failed — Fix Before Approving'}
                </p>
                {previewCampaign.validation.errors.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px]">
                    {previewCampaign.validation.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}
                {previewCampaign.validation.warnings.length > 0 && (
                  <p className="mt-1 text-[11px] text-amber-200">
                    Notes: {previewCampaign.validation.warnings.join(' · ')}
                  </p>
                )}
              </div>
            )}

            {previewCampaign.imageUrl && (
              <div className="overflow-hidden rounded-xl border border-amber-400/25 bg-black/40">
                <img
                  src={previewCampaign.imageUrl}
                  alt={previewCampaign.title}
                  className="max-h-56 w-full object-cover"
                />
              </div>
            )}
            <div className="rounded-xl border border-amber-400/20 bg-black/50 p-4 font-mono text-xs whitespace-pre-wrap text-zinc-200">
              {previewCampaign.text}
            </div>
            {previewCampaign.buttons.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {previewCampaign.buttons.map((b, i) => (
                  <span
                    key={i}
                    className="rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200"
                  >
                    {b.text} ↗
                  </span>
                ))}
              </div>
            )}
            <p className="font-mono text-[11px] text-zinc-400">
              Category: {previewCampaign.categoryFilter} · Targets:{' '}
              {previewCampaign.targetGroupIds.length === 0
                ? 'All Eligible Matching Groups'
                : `${previewCampaign.targetGroupIds.length} selected groups`}{' '}
              · Sent: {previewCampaign.sentCount} · Failed: {previewCampaign.failedCount} · Skipped: {previewCampaign.skippedCount} · Pending: {previewCampaign.pendingCount}
            </p>

            {isOwner && !previewCampaign.approvedByOwner && previewCampaign.status !== 'expired' && (
              <div className="space-y-2 rounded-xl border border-amber-400/20 bg-black/30 p-3">
                <label className="block text-[11px] font-semibold text-zinc-300 uppercase">
                  Rejection Reason (Optional — required only if rejecting)
                </label>
                <input
                  type="text"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="e.g. Update CTA link or shorten promo copy"
                  className="glass-input w-full rounded-lg px-3 py-1.5 text-xs"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setPreviewCampaign(null);
                  setRejectReason('');
                }}
                className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
              >
                Close
              </button>
              {isOwner && previewCampaign.approvedByOwner && previewCampaign.status === 'active' && !cfg?.emergencyStop && (
                <button
                  type="button"
                  disabled={busyAction === `runnow:${previewCampaign.id}`}
                  onClick={() => {
                    const id = previewCampaign.id;
                    setPreviewCampaign(null);
                    void handleRunNow(id);
                  }}
                  className="glass-btn-neon-blue rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
                >
                  Run /promonow Now
                </button>
              )}
              {isOwner && !previewCampaign.approvedByOwner && previewCampaign.status !== 'expired' && (
                <>
                  <button
                    type="button"
                    disabled={busyAction === `reject:${previewCampaign.id}`}
                    onClick={() => void handleRejectCampaign(previewCampaign.id, rejectReason)}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={
                      busyAction === `approve_paused:${previewCampaign.id}` ||
                      previewCampaign.validation?.valid === false
                    }
                    onClick={() => void handleCampaignAction(previewCampaign.id, 'approve_paused')}
                    className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    Approve (Paused)
                  </button>
                  <button
                    type="button"
                    disabled={
                      busyAction === `approve:${previewCampaign.id}` ||
                      previewCampaign.validation?.valid === false
                    }
                    onClick={() => void handleCampaignAction(previewCampaign.id, 'approve')}
                    className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    Approve &amp; Activate
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CREATE / EDIT AUTO PROMOTION CAMPAIGN MODAL */}
      {showCampaignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="glass-panel max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-white">
                {editingCampaignId ? 'Edit Auto Promotion Campaign' : 'Create Auto Promotion Campaign'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCampaignModal(false)}
                className="text-sm font-bold text-zinc-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleSaveCampaign} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                    Campaign Title
                  </label>
                  <input
                    type="text"
                    value={cTitle}
                    onChange={(e) => setCTitle(e.target.value)}
                    placeholder="Weekend Community Showcase"
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                    Group Category Filter
                  </label>
                  <select
                    value={cCategoryFilter}
                    onChange={(e) => setCCategoryFilter(e.target.value)}
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                  >
                    <option value="all">All Categories</option>
                    {(autoState?.categories ?? []).map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                  Message Content (Telegram HTML)
                </label>
                <textarea
                  rows={5}
                  value={cText}
                  onChange={(e) => setCText(e.target.value)}
                  placeholder="<b>Headline</b>&#10;&#10;Your verified promotional message..."
                  className="glass-input w-full rounded-xl px-3.5 py-2 font-mono text-xs"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                  Optional Image URL (Public HTTPS)
                </label>
                <input
                  type="url"
                  value={cImageUrl}
                  onChange={(e) => setCImageUrl(e.target.value)}
                  placeholder="https://example.com/banner.jpg"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-zinc-300 uppercase">
                    Inline Buttons (Optional)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setCButtons((prev) =>
                        prev.length < 6 ? [...prev, { text: '', url: '' }] : prev
                      )
                    }
                    className="text-xs font-semibold text-amber-300 hover:underline"
                  >
                    + Add Button
                  </button>
                </div>
                {cButtons.map((btn, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      placeholder="Button Text"
                      value={btn.text}
                      onChange={(e) =>
                        setCButtons((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, text: e.target.value } : p))
                        )
                      }
                      className="glass-input rounded-xl px-3 py-2 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="https://t.me/..."
                      value={btn.url}
                      onChange={(e) =>
                        setCButtons((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, url: e.target.value } : p))
                        )
                      }
                      className="glass-input rounded-xl px-3 py-2 text-xs"
                    />
                  </div>
                ))}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                    Start Time ({activeTz})
                  </label>
                  <input
                    type="datetime-local"
                    value={cStartAt}
                    onChange={(e) => setCStartAt(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300 uppercase">
                    Expiry Time ({activeTz})
                  </label>
                  <input
                    type="datetime-local"
                    value={cExpiresAt}
                    onChange={(e) => setCExpiresAt(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                </div>
              </div>

              {autoState && autoState.groups.length > 0 && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                    Target Specific Groups (Leave empty for all eligible groups)
                  </label>
                  <div className="max-h-32 space-y-1.5 overflow-y-auto rounded-xl border border-amber-400/20 bg-black/40 p-3">
                    {autoState.groups.map((g) => (
                      <label key={g.id} className="flex items-center gap-2 text-xs text-zinc-300">
                        <input
                          type="checkbox"
                          checked={cTargetGroupIds.includes(g.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setCTargetGroupIds((prev) => [...prev, g.id]);
                            } else {
                              setCTargetGroupIds((prev) => prev.filter((x) => x !== g.id));
                            }
                          }}
                          className="accent-amber-400"
                        />
                        <span className="truncate">{g.title}</span>
                        <span className="ml-auto font-mono text-[10px] text-zinc-500">
                          {g.category}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {isOwner && (
                <label className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <input
                    type="checkbox"
                    checked={cApproveAndActivate}
                    onChange={(e) => setCApproveAndActivate(e.target.checked)}
                    className="h-4 w-4 accent-emerald-400"
                  />
                  {editingCampaignId
                    ? 'Approve & Activate campaign upon saving'
                    : 'Approve & Activate immediately after previewing above'}
                </label>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCampaignModal(false)}
                  className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'save_campaign'}
                  className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                >
                  {busyAction === 'save_campaign' ? 'Saving...' : 'Save Campaign'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MANUAL BROADCAST MODAL (PRESERVED) */}
      {showBroadcastModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="glass-panel w-full max-w-lg space-y-5 rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-white">
                Launch Manual Broadcast
              </h3>
              <button
                type="button"
                onClick={() => setShowBroadcastModal(false)}
                className="text-sm font-bold text-zinc-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleLaunchCampaign} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                  Broadcast Title
                </label>
                <input
                  type="text"
                  value={bTitle}
                  onChange={(e) => setBTitle(e.target.value)}
                  className="glass-input w-full rounded-xl px-4 py-2.5 text-sm"
                  required
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                  Destination Type
                </label>
                <select
                  value={bTargetType}
                  onChange={(e) => setBTargetType(e.target.value as 'group' | 'channel')}
                  className="glass-input w-full rounded-xl px-4 py-2.5 text-sm"
                >
                  <option value="group">Authorized Telegram Groups</option>
                  <option value="channel">Authorized Telegram Channels</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                  Message Content (HTML)
                </label>
                <textarea
                  rows={4}
                  value={bText}
                  onChange={(e) => setBText(e.target.value)}
                  className="glass-input w-full rounded-xl px-4 py-2.5 font-mono text-xs"
                  required
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-300 uppercase">
                  Schedule For (Optional, {activeTz})
                </label>
                <input
                  type="datetime-local"
                  value={bScheduledFor}
                  onChange={(e) => setBScheduledFor(e.target.value)}
                  className="glass-input w-full rounded-xl px-4 py-2 text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={bDryRun}
                  onChange={(e) => setBDryRun(e.target.checked)}
                  className="h-4 w-4 accent-amber-400"
                />
                Dry-run validation only
              </label>
              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowBroadcastModal(false)}
                  className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'broadcast_launch'}
                  className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                >
                  {busyAction === 'broadcast_launch'
                    ? 'Confirming...'
                    : bDryRun
                      ? 'Confirm & Validate'
                      : bScheduledFor
                        ? 'Confirm & Schedule'
                        : 'Confirm & Start'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
