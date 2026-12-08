import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Edit3,
  FileSearch,
  History,
  KeyRound,
  Link2Off,
  Lock,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

type ControlPanelTab =
  | 'editor'
  | 'delete'
  | 'autodelete'
  | 'search'
  | 'keywords'
  | 'autoreply'
  | 'analytics'
  | 'history'
  | 'links'
  | 'spam'
  | 'logs';

interface PolicyState {
  cleanService: boolean;
  cleanEdited: boolean;
  cleanLinks: boolean;
  cleanBio: boolean;
  protectAdmins: boolean;
  antiSpamEnabled: boolean;
  antiLinkEnabled: boolean;
  antiFloodEnabled: boolean;
  badwordAction: 'delete' | 'warn' | 'mute';
  messagesLocked: boolean;
  slowModeSeconds: number;
  autoCleanEnabled: boolean;
}

interface AutoDeleteState {
  enabled: boolean;
  delaySeconds: number;
  deleteCommands: boolean;
  deleteBotReplies: boolean;
  deleteMedia: boolean;
}

interface ManagedGroupItem {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  memberCount: number;
  botStatus: string;
  canDeleteMessages: boolean;
  canRestrictMembers: boolean;
  canPinMessages: boolean;
  policy: PolicyState;
  autoDelete: AutoDeleteState;
  stats: {
    retainedMessages: number;
    activeRetainedMessages: number;
    keywordRules: number;
    moderationLogs: number;
  };
}

interface RetainedMessageRow {
  id: number;
  groupId: number | null;
  telegramChatId: string;
  telegramMessageId: number;
  senderTelegramId: string | null;
  senderUsername: string | null;
  senderName: string;
  senderIsAdmin: boolean;
  sentByBot: boolean;
  messageType: string;
  textContent: string;
  hasLink: boolean;
  isEdited: boolean;
  editCount: number;
  isService: boolean;
  isDeleted: boolean;
  createdAt: string;
}

interface KeywordRuleRow {
  id: number;
  groupId: number;
  kind: 'keyword' | 'autoresp' | 'badword';
  triggerText: string;
  responseText: string;
  action: 'reply' | 'delete' | 'warn' | 'mute';
  matchCount: number;
  updatedAt: string;
}

interface ModerationLogRow {
  id: number;
  action: string;
  targetName: string;
  actorName: string;
  reason: string;
  telegramMessageId: number | null;
  createdAt: string;
}

interface AnalyticsPayload {
  summary: {
    totalRetained: number;
    activeMessages: number;
    deletedMessages: number;
    editedMessages: number;
    linksDetected: number;
    serviceMessages: number;
    botMessages: number;
    uniqueSenders: number;
    totalModActions: number;
    modActions24h: number;
    pendingAutoDelete: number;
    totalKeywords: number;
    totalAutoReplies: number;
    totalBadwords: number;
    totalMatches: number;
  };
  topSenders: Array<{
    senderTelegramId: string | null;
    senderName: string | null;
    messageCount: number;
    linkCount: number;
  }>;
}

const CONTROL_PANELS: Array<{
  id: ControlPanelTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'editor', label: 'Message Editor', icon: Edit3 },
  { id: 'delete', label: 'Delete Manager', icon: Trash2 },
  { id: 'autodelete', label: 'Auto Delete Manager', icon: Clock },
  { id: 'search', label: 'Message Search', icon: FileSearch },
  { id: 'keywords', label: 'Keyword Manager', icon: KeyRound },
  { id: 'autoreply', label: 'Auto Reply Manager', icon: Sparkles },
  { id: 'analytics', label: 'Message Analytics', icon: BarChart3 },
  { id: 'history', label: 'Message History', icon: History },
  { id: 'links', label: 'Link Protection', icon: Link2Off },
  { id: 'spam', label: 'Spam Protection', icon: ShieldAlert },
  { id: 'logs', label: 'Moderation Logs', icon: Activity },
];

interface MessageControlCenterPageProps {
  onNavigateAuth: () => void;
  onOpenConnect: () => void;
}

export const MessageControlCenterPage: React.FC<MessageControlCenterPageProps> = ({
  onNavigateAuth,
  onOpenConnect,
}) => {
  const { user, getIdToken } = useAuth();
  const [activeTab, setActiveTab] = useState<ControlPanelTab>('editor');
  const [groupsList, setGroupsList] = useState<ManagedGroupItem[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [retentionNotice, setRetentionNotice] = useState<string>('');
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  // Per-tab real data states
  const [historyMessages, setHistoryMessages] = useState<RetainedMessageRow[]>([]);
  const [totalRetained, setTotalRetained] = useState(0);
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<RetainedMessageRow[]>([]);
  const [searching, setSearching] = useState(false);

  const [keywordsList, setKeywordsList] = useState<KeywordRuleRow[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [modLogs, setModLogs] = useState<ModerationLogRow[]>([]);
  const [tabLoading, setTabLoading] = useState(false);

  // Editor & Delete Manager forms
  const [composeText, setComposeText] = useState('');
  const [composeDisablePreview, setComposeDisablePreview] = useState(false);
  const [editTargetMsgId, setEditTargetMsgId] = useState<string>('');
  const [editNewText, setEditNewText] = useState('');
  const [deleteTargetMsgId, setDeleteTargetMsgId] = useState<string>('');
  const [deleteReason, setDeleteReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Policy draft state
  const [policyDraft, setPolicyDraft] = useState<PolicyState | null>(null);
  const [autoDeleteDraft, setAutoDeleteDraft] = useState<AutoDeleteState | null>(null);

  // Keyword / Auto-Reply / Badword forms
  const [newRuleKind, setNewRuleKind] = useState<'keyword' | 'autoresp' | 'badword'>('keyword');
  const [newTrigger, setNewTrigger] = useState('');
  const [newResponse, setNewResponse] = useState('');
  const [newBadwordAction, setNewBadwordAction] = useState<'delete' | 'warn' | 'mute'>('delete');

  const selectedGroup = useMemo(
    () => groupsList.find((g) => g.id === selectedGroupId) || null,
    [groupsList, selectedGroupId]
  );

  const loadGroups = useCallback(async () => {
    if (!user) return;
    setLoadingGroups(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ groups: ManagedGroupItem[]; retentionNotice: string }>(
        '/api/messages/groups',
        { token }
      );
      setGroupsList(res.groups || []);
      setRetentionNotice(res.retentionNotice || '');
      if ((res.groups || []).length > 0) {
        setSelectedGroupId((prev) =>
          prev && res.groups.some((g) => g.id === prev) ? prev : res.groups[0].id
        );
      } else {
        setSelectedGroupId(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load connected groups.');
    } finally {
      setLoadingGroups(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    if (selectedGroup) {
      setPolicyDraft({ ...selectedGroup.policy });
      setAutoDeleteDraft({ ...selectedGroup.autoDelete });
    } else {
      setPolicyDraft(null);
      setAutoDeleteDraft(null);
    }
  }, [selectedGroup]);

  const loadActiveTabData = useCallback(async () => {
    if (!user || !selectedGroupId) return;
    setTabLoading(true);
    try {
      const token = await getIdToken();
      if (activeTab === 'editor' || activeTab === 'delete' || activeTab === 'history') {
        const res = await apiRequest<{
          messages: RetainedMessageRow[];
          totalRetained: number;
          retentionNotice: string;
        }>(
          `/api/messages/history?groupId=${selectedGroupId}&limit=50&includeDeleted=${
            activeTab === 'history' && includeDeleted ? 'true' : 'false'
          }`,
          { token }
        );
        setHistoryMessages(res.messages || []);
        setTotalRetained(res.totalRetained || 0);
        if (res.retentionNotice) setRetentionNotice(res.retentionNotice);
      } else if (activeTab === 'keywords' || activeTab === 'autoreply') {
        const res = await apiRequest<{ rules: KeywordRuleRow[] }>(
          `/api/messages/keywords?groupId=${selectedGroupId}`,
          { token }
        );
        setKeywordsList(res.rules || []);
      } else if (activeTab === 'analytics') {
        const res = await apiRequest<AnalyticsPayload>(
          `/api/messages/analytics?groupId=${selectedGroupId}`,
          { token }
        );
        setAnalytics(res);
      } else if (activeTab === 'logs') {
        const res = await apiRequest<{ logs: ModerationLogRow[] }>(
          `/api/messages/mod-logs?groupId=${selectedGroupId}&limit=80`,
          { token }
        );
        setModLogs(res.logs || []);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load tab data.');
    } finally {
      setTabLoading(false);
    }
  }, [user, getIdToken, selectedGroupId, activeTab, includeDeleted]);

  useEffect(() => {
    loadActiveTabData();
  }, [loadActiveTabData]);

  useEffect(() => {
    if (activeTab === 'keywords') setNewRuleKind('keyword');
    if (activeTab === 'autoreply') setNewRuleKind('autoresp');
  }, [activeTab]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroupId || !composeText.trim()) return;
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; telegramMessageId: number }>('/api/messages/send', {
        method: 'POST',
        token,
        body: {
          groupId: selectedGroupId,
          text: composeText.trim(),
          disableWebPagePreview: composeDisablePreview,
        },
      });
      setBannerMsg(`Sent message #${res.telegramMessageId} and retained it for live editing.`);
      setComposeText('');
      await loadActiveTabData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleEditBotMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const msgId = Number(editTargetMsgId);
    if (!selectedGroupId || !Number.isInteger(msgId) || msgId <= 0 || !editNewText.trim()) {
      setErrorMsg('Select a bot-sent message ID and enter replacement text.');
      return;
    }
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/messages/edit', {
        method: 'POST',
        token,
        body: {
          groupId: selectedGroupId,
          telegramMessageId: msgId,
          newText: editNewText.trim(),
        },
      });
      setBannerMsg(`Edited bot message #${msgId} on Telegram.`);
      setEditNewText('');
      await loadActiveTabData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to edit bot message.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteMessage = async (msgIdInput?: number) => {
    const msgId = msgIdInput ?? Number(deleteTargetMsgId);
    if (!selectedGroupId || !Number.isInteger(msgId) || msgId <= 0) {
      setErrorMsg('Enter a valid Telegram message ID to delete.');
      return;
    }
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/messages/delete', {
        method: 'POST',
        token,
        body: {
          groupId: selectedGroupId,
          telegramMessageId: msgId,
          reason: deleteReason.trim() || undefined,
        },
      });
      setBannerMsg(`Deleted Telegram message #${msgId} and recorded moderation audit log.`);
      setDeleteTargetMsgId('');
      setDeleteReason('');
      await loadActiveTabData();
      await loadGroups();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete message.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroupId || searchQuery.trim().length < 2) {
      setErrorMsg('Enter at least 2 characters to search retained messages.');
      return;
    }
    setSearching(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ messages: RetainedMessageRow[]; retentionNotice: string }>(
        `/api/messages/search?groupId=${selectedGroupId}&q=${encodeURIComponent(searchQuery.trim())}`,
        { token }
      );
      setSearchResults(res.messages || []);
      if (res.retentionNotice) setRetentionNotice(res.retentionNotice);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSavePolicies = async () => {
    if (!selectedGroupId || !policyDraft || !autoDeleteDraft) return;
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; warnings?: string[] }>(
        `/api/messages/policy/${selectedGroupId}`,
        {
          method: 'PUT',
          token,
          body: {
            ...policyDraft,
            autoDeleteEnabled: autoDeleteDraft.enabled,
            autoDeleteDelaySeconds: autoDeleteDraft.delaySeconds,
            deleteCommands: autoDeleteDraft.deleteCommands,
            deleteBotReplies: autoDeleteDraft.deleteBotReplies,
            deleteMedia: autoDeleteDraft.deleteMedia,
          },
        }
      );
      const warnText =
        res.warnings && res.warnings.length > 0 ? ` Note: ${res.warnings.join(' ')}` : '';
      setBannerMsg(`Saved group message & moderation policies.${warnText}`);
      await loadGroups();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save policies.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroupId || !newTrigger.trim()) return;
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/messages/keywords', {
        method: 'POST',
        token,
        body: {
          groupId: selectedGroupId,
          kind: newRuleKind,
          triggerText: newTrigger.trim(),
          responseText: newResponse.trim(),
          action: newRuleKind === 'badword' ? newBadwordAction : 'reply',
        },
      });
      setBannerMsg(`Saved ${newRuleKind} rule "${newTrigger.trim()}".`);
      setNewTrigger('');
      setNewResponse('');
      await loadActiveTabData();
      await loadGroups();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save keyword rule.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteRule = async (ruleId: number) => {
    setActionBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/messages/keywords/${ruleId}`, {
        method: 'DELETE',
        token,
      });
      setBannerMsg('Removed rule from PostgreSQL and invalidated active keyword cache.');
      await loadActiveTabData();
      await loadGroups();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete rule.');
    } finally {
      setActionBusy(false);
    }
  };

  if (!user) {
    return (
      <div className="glass-panel rounded-2xl p-8 text-center">
        <h1 className="font-display text-2xl font-bold text-white">Message Control Center</h1>
        <p className="mx-auto mt-2 max-w-lg text-sm text-zinc-400">
          Sign in to edit bot-sent announcements, manage auto-delete policies, configure keyword auto-replies, and inspect live moderation audit logs across your groups.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="glass-btn-primary mt-5 min-h-[44px] rounded-xl px-6 py-2.5 text-xs font-bold whitespace-nowrap"
        >
          Sign In to Open Control Center
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header + Group Selector */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-white">
              Message Control Center
            </h1>
            <p className="text-xs text-zinc-400">
              11 live control modules · Telegram Bot API permission compliance · Admin exemptions preserved
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <select
              value={selectedGroupId ?? ''}
              onChange={(e) => setSelectedGroupId(Number(e.target.value) || null)}
              disabled={loadingGroups || groupsList.length === 0}
              className="glass-input min-h-[42px] min-w-[230px] rounded-xl px-3.5 py-2 text-xs font-medium"
            >
              {groupsList.length === 0 ? (
                <option value="">No connected groups found</option>
              ) : (
                groupsList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title} ({g.memberCount.toLocaleString()} members)
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={() => {
                loadGroups();
                loadActiveTabData();
              }}
              className="glass-btn-secondary inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingGroups || tabLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {selectedGroup && (
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 pt-4 text-xs text-zinc-400 tabular-nums">
            <span>Chat ID: {selectedGroup.telegramChatId}</span>
            <span aria-hidden="true">·</span>
            <span>
              Delete permission:{' '}
              <strong className={selectedGroup.canDeleteMessages ? 'text-emerald-400' : 'text-amber-300'}>
                {selectedGroup.canDeleteMessages ? 'Granted' : 'Missing'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Restrict permission:{' '}
              <strong className={selectedGroup.canRestrictMembers ? 'text-emerald-400' : 'text-amber-300'}>
                {selectedGroup.canRestrictMembers ? 'Granted' : 'Missing'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>{selectedGroup.stats.activeRetainedMessages.toLocaleString()} active retained messages</span>
            <span aria-hidden="true">·</span>
            <span>{selectedGroup.stats.keywordRules.toLocaleString()} keyword rules</span>
          </div>
        )}
      </section>

      {groupsList.length === 0 && !loadingGroups && (
        <div className="glass-panel rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-white">No connected active groups yet</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-zinc-400">
            Connect your Telegram group so KRISH GROUP RANKING PRO can enforce auto-moderation, track retained messages, and manage keywords.
          </p>
          <button
            type="button"
            onClick={onOpenConnect}
            className="glass-btn-primary mt-4 min-h-[44px] rounded-xl px-5 py-2 text-xs font-bold whitespace-nowrap"
          >
            Connect Telegram Group
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {bannerMsg && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-4 py-3 text-xs text-emerald-200">
          {bannerMsg}
        </div>
      )}

      {selectedGroup && policyDraft && autoDeleteDraft && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 11-Module Control Navigation */}
          <aside className="lg:col-span-3">
            <div className="glass-panel rounded-2xl p-2 space-y-1">
              {CONTROL_PANELS.map((panel, index) => {
                const Icon = panel.icon;
                const active = activeTab === panel.id;
                return (
                  <button
                    key={panel.id}
                    type="button"
                    onClick={() => setActiveTab(panel.id)}
                    className={`flex w-full min-h-[42px] items-center gap-2.5 rounded-xl px-3.5 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-gradient-to-r from-amber-500/20 via-purple-500/15 to-transparent text-amber-200 border border-amber-400/40'
                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100 border border-transparent'
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-amber-300' : 'text-zinc-500'}`} />
                    <span className="truncate">
                      {String(index + 1).padStart(2, '0')}. {panel.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Active Control Panel */}
          <section className="lg:col-span-9 space-y-6">
            {/* 1. MESSAGE EDITOR */}
            {activeTab === 'editor' && (
              <div className="glass-panel rounded-2xl p-6 space-y-6">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">01. Message Editor</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Send bot announcements to {selectedGroup.title} or edit previously retained messages sent by this bot. Telegram Bot API prohibits editing messages sent by other users.
                  </p>
                </div>

                <form onSubmit={handleSendMessage} className="space-y-3 border-b border-white/10 pb-6">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                    <MessageSquarePlus className="h-4 w-4" />
                    <span>Compose &amp; Send New Bot Message</span>
                  </div>
                  <textarea
                    value={composeText}
                    onChange={(e) => setComposeText(e.target.value)}
                    rows={3}
                    placeholder="Write an announcement or update to post in the group..."
                    className="glass-input w-full rounded-xl p-3 text-sm"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                      <input
                        type="checkbox"
                        checked={composeDisablePreview}
                        onChange={(e) => setComposeDisablePreview(e.target.checked)}
                        className="rounded border-purple-500/40"
                      />
                      Disable link preview
                    </label>
                    <button
                      type="submit"
                      disabled={actionBusy || !composeText.trim()}
                      className="glass-btn-primary inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send Message
                    </button>
                  </div>
                </form>

                <form onSubmit={handleEditBotMessage} className="space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-purple-300">
                    <Edit3 className="h-4 w-4" />
                    <span>Edit Bot-Sent Retained Message</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <select
                      value={editTargetMsgId}
                      onChange={(e) => {
                        setEditTargetMsgId(e.target.value);
                        const match = historyMessages.find(
                          (m) => String(m.telegramMessageId) === e.target.value
                        );
                        if (match) setEditNewText(match.textContent);
                      }}
                      className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs"
                    >
                      <option value="">Select bot message…</option>
                      {historyMessages
                        .filter((m) => m.sentByBot && !m.isDeleted)
                        .map((m) => (
                          <option key={m.id} value={m.telegramMessageId}>
                            #{m.telegramMessageId} · {m.textContent.slice(0, 40) || '[Media]'}
                          </option>
                        ))}
                    </select>
                    <input
                      type="number"
                      value={editTargetMsgId}
                      onChange={(e) => setEditTargetMsgId(e.target.value)}
                      placeholder="Or enter Bot Message ID"
                      className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs tabular-nums sm:col-span-2"
                    />
                  </div>
                  <textarea
                    value={editNewText}
                    onChange={(e) => setEditNewText(e.target.value)}
                    rows={3}
                    placeholder="Enter updated message text…"
                    className="glass-input w-full rounded-xl p-3 text-sm"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={actionBusy || !editTargetMsgId || !editNewText.trim()}
                      className="glass-btn-neon-purple inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Update Bot Message
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* 2. DELETE MANAGER */}
            {activeTab === 'delete' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">02. Delete Manager</h2>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Remove specific retained messages from Telegram using real Telegram message IDs. Requires Delete Messages admin rights.
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      selectedGroup.canDeleteMessages ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {selectedGroup.canDeleteMessages
                      ? 'Bot Permission Verified'
                      : 'Bot Missing Delete Rights'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 border-b border-white/10 pb-5 sm:grid-cols-3">
                  <input
                    type="number"
                    value={deleteTargetMsgId}
                    onChange={(e) => setDeleteTargetMsgId(e.target.value)}
                    placeholder="Telegram Message ID"
                    className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs tabular-nums"
                  />
                  <input
                    type="text"
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                    placeholder="Audit reason (optional)"
                    className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs"
                  />
                  <button
                    type="button"
                    disabled={actionBusy || !selectedGroup.canDeleteMessages}
                    onClick={() => handleDeleteMessage()}
                    className="glass-btn-primary inline-flex min-h-[42px] items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Message
                  </button>
                </div>

                <div className="divide-y divide-white/10">
                  {historyMessages.slice(0, 20).map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs text-zinc-400 tabular-nums">
                          #{m.telegramMessageId} · {m.senderName} ·{' '}
                          {new Date(m.createdAt).toLocaleString()}
                          {m.sentByBot ? ' · Bot Message' : ''}
                        </p>
                        <p className="truncate text-sm text-white">
                          {m.textContent || `[${m.messageType}]`}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={actionBusy || !selectedGroup.canDeleteMessages || m.isDeleted}
                        onClick={() => handleDeleteMessage(m.telegramMessageId)}
                        className="glass-btn-secondary min-h-[38px] shrink-0 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-semibold text-rose-300 disabled:opacity-40"
                      >
                        {m.isDeleted ? 'Deleted' : 'Delete'}
                      </button>
                    </div>
                  ))}
                  {historyMessages.length === 0 && (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      No active retained messages recorded yet for this group.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* 3. AUTO DELETE MANAGER */}
            {activeTab === 'autodelete' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">03. Auto Delete Manager</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Configure scheduled cleanup of bot replies, command triggers, service messages, edited messages, and bio-link spam.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {[
                    {
                      key: 'enabled' as const,
                      title: 'Timed Auto-Delete Queue',
                      desc: 'Schedule eligible messages for automatic deletion after the delay expires.',
                      checked: autoDeleteDraft.enabled,
                      onChange: (v: boolean) => setAutoDeleteDraft({ ...autoDeleteDraft, enabled: v }),
                    },
                    {
                      key: 'deleteCommands' as const,
                      title: 'Delete Slash Commands',
                      desc: 'Remove /commands after the configured delay window.',
                      checked: autoDeleteDraft.deleteCommands,
                      onChange: (v: boolean) =>
                        setAutoDeleteDraft({ ...autoDeleteDraft, deleteCommands: v }),
                    },
                    {
                      key: 'deleteBotReplies' as const,
                      title: 'Delete Bot Replies',
                      desc: 'Keep chat tidy by clearing bot response messages.',
                      checked: autoDeleteDraft.deleteBotReplies,
                      onChange: (v: boolean) =>
                        setAutoDeleteDraft({ ...autoDeleteDraft, deleteBotReplies: v }),
                    },
                    {
                      key: 'deleteMedia' as const,
                      title: 'Delete Media Uploads',
                      desc: 'Include queued media messages in timed auto-delete.',
                      checked: autoDeleteDraft.deleteMedia,
                      onChange: (v: boolean) =>
                        setAutoDeleteDraft({ ...autoDeleteDraft, deleteMedia: v }),
                    },
                    {
                      key: 'cleanService' as const,
                      title: 'Clean Join/Leave/Pin Service Notices',
                      desc: 'Automatically remove Telegram system service messages.',
                      checked: policyDraft.cleanService,
                      onChange: (v: boolean) => setPolicyDraft({ ...policyDraft, cleanService: v }),
                    },
                    {
                      key: 'cleanEdited' as const,
                      title: 'Clean Edited Messages With Links',
                      desc: 'Inspect Telegram edited_message updates and strip policy violations.',
                      checked: policyDraft.cleanEdited,
                      onChange: (v: boolean) => setPolicyDraft({ ...policyDraft, cleanEdited: v }),
                    },
                    {
                      key: 'autoCleanEnabled' as const,
                      title: 'Auto-Clean Policy Enforcement',
                      desc: 'Master toggle for real-time automatic message cleanup.',
                      checked: policyDraft.autoCleanEnabled,
                      onChange: (v: boolean) =>
                        setPolicyDraft({ ...policyDraft, autoCleanEnabled: v }),
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer"
                    >
                      <div className="space-y-0.5">
                        <p className="text-sm font-semibold text-white">{item.title}</p>
                        <p className="text-xs text-zinc-400">{item.desc}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => item.onChange(e.target.checked)}
                        className="mt-1 h-4 w-4 accent-amber-400"
                      />
                    </label>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-4">
                  <div className="flex items-center gap-3">
                    <label className="text-xs font-semibold text-zinc-300">
                      Auto-Delete Delay (seconds):
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={86400}
                      value={autoDeleteDraft.delaySeconds}
                      onChange={(e) =>
                        setAutoDeleteDraft({
                          ...autoDeleteDraft,
                          delaySeconds: Math.max(10, Number(e.target.value) || 300),
                        })
                      }
                      className="glass-input w-28 min-h-[40px] rounded-xl px-3 py-1.5 text-xs tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={handleSavePolicies}
                    className="glass-btn-primary min-h-[42px] whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    Save Auto-Delete Settings
                  </button>
                </div>
              </div>
            )}

            {/* 4. MESSAGE SEARCH */}
            {activeTab === 'search' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">04. Message Search</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">{retentionNotice}</p>
                </div>

                <form onSubmit={handleSearch} className="flex flex-col gap-3 sm:flex-row">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search retained messages by phrase, link, or command…"
                    className="glass-input flex-1 min-h-[42px] rounded-xl px-4 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={searching || searchQuery.trim().length < 2}
                    className="glass-btn-primary inline-flex min-h-[42px] items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    <FileSearch className="h-3.5 w-3.5" />
                    {searching ? 'Searching…' : 'Search Retained'}
                  </button>
                </form>

                <div className="divide-y divide-white/10">
                  {searchResults.map((m) => (
                    <div key={m.id} className="py-3 space-y-1">
                      <p className="text-xs text-zinc-400 tabular-nums">
                        #{m.telegramMessageId} · {m.senderName} ·{' '}
                        {new Date(m.createdAt).toLocaleString()}
                        {m.isDeleted ? ' · Deleted' : ''}
                      </p>
                      <p className="text-sm text-white">{m.textContent}</p>
                    </div>
                  ))}
                  {searchResults.length === 0 && !searching && (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      Run a search query above to match retained messages in {selectedGroup.title}.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* 5 & 6. KEYWORD MANAGER & AUTO REPLY MANAGER */}
            {(activeTab === 'keywords' || activeTab === 'autoreply') && (
              <div className="glass-panel rounded-2xl p-6 space-y-6">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">
                    {activeTab === 'keywords'
                      ? '05. Keyword Manager & Word Filters'
                      : '06. Auto Reply Manager'}
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Configure real-time PostgreSQL keyword responders, automatic replies, and badword moderation rules with 8-second spam cooldown protection.
                  </p>
                </div>

                <form onSubmit={handleCreateRule} className="space-y-3 border-b border-white/10 pb-6">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <select
                      value={newRuleKind}
                      onChange={(e) =>
                        setNewRuleKind(e.target.value as 'keyword' | 'autoresp' | 'badword')
                      }
                      className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs"
                    >
                      <option value="keyword">Keyword Trigger</option>
                      <option value="autoresp">Auto-Reply Trigger</option>
                      <option value="badword">Badword Filter</option>
                    </select>
                    <input
                      type="text"
                      value={newTrigger}
                      onChange={(e) => setNewTrigger(e.target.value)}
                      placeholder="Trigger phrase (e.g. rules, support, scamlink)"
                      className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs sm:col-span-2"
                    />
                  </div>

                  {newRuleKind === 'badword' ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <select
                        value={newBadwordAction}
                        onChange={(e) =>
                          setNewBadwordAction(e.target.value as 'delete' | 'warn' | 'mute')
                        }
                        className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs"
                      >
                        <option value="delete">Action: Delete Message</option>
                        <option value="warn">Action: Delete + Issue Warning</option>
                        <option value="mute">Action: Delete + Mute 1 Hour</option>
                      </select>
                      <button
                        type="submit"
                        disabled={actionBusy || !newTrigger.trim()}
                        className="glass-btn-primary min-h-[42px] whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        Add Blocked Word
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <textarea
                        value={newResponse}
                        onChange={(e) => setNewResponse(e.target.value)}
                        rows={2}
                        placeholder="Automatic reply message sent when a member triggers this keyword…"
                        className="glass-input w-full rounded-xl p-3 text-xs"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={actionBusy || !newTrigger.trim() || !newResponse.trim()}
                          className="glass-btn-primary min-h-[42px] whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                        >
                          Save Keyword Rule
                        </button>
                      </div>
                    </div>
                  )}
                </form>

                <div className="divide-y divide-white/10">
                  {keywordsList
                    .filter((r) =>
                      activeTab === 'autoreply' ? r.kind === 'autoresp' || r.kind === 'keyword' : true
                    )
                    .map((r) => (
                      <div
                        key={r.id}
                        className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-xs text-zinc-400 tabular-nums">
                            {r.kind.toUpperCase()} · Action: {r.action.toUpperCase()} ·{' '}
                            {r.matchCount.toLocaleString()} matches
                          </p>
                          <p className="text-sm font-semibold text-white">
                            Trigger: <span className="font-mono text-amber-300">{r.triggerText}</span>
                          </p>
                          {r.responseText && (
                            <p className="truncate text-xs text-zinc-300">{r.responseText}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleDeleteRule(r.id)}
                          className="glass-btn-secondary min-h-[38px] shrink-0 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-semibold text-rose-300"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  {keywordsList.length === 0 && (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      No keyword, auto-reply, or badword rules configured in this group yet.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* 7. MESSAGE ANALYTICS */}
            {activeTab === 'analytics' && (
              <div className="glass-panel rounded-2xl p-6 space-y-6">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">07. Message Analytics</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Real-time PostgreSQL aggregates computed directly from retained messages, keyword hits, and moderation audit events.
                  </p>
                </div>

                {analytics ? (
                  <>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                      {[
                        { label: 'Total Retained', val: analytics.summary.totalRetained },
                        { label: 'Active Retained', val: analytics.summary.activeMessages },
                        { label: 'Deleted Messages', val: analytics.summary.deletedMessages },
                        { label: 'Edited Messages', val: analytics.summary.editedMessages },
                        { label: 'Links Detected', val: analytics.summary.linksDetected },
                        { label: 'Mod Actions (24h)', val: analytics.summary.modActions24h },
                        { label: 'Keyword Hits', val: analytics.summary.totalMatches },
                        { label: 'Unique Senders', val: analytics.summary.uniqueSenders },
                      ].map((metric) => (
                        <div
                          key={metric.label}
                          className="rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4"
                        >
                          <p className="text-xs text-zinc-400">{metric.label}</p>
                          <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                            {metric.val.toLocaleString()}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div>
                      <h3 className="mb-3 text-sm font-semibold text-white">
                        Most Active Observed Senders
                      </h3>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-white/10 text-zinc-400">
                            <tr>
                              <th className="py-2 pr-4 font-medium">Member</th>
                              <th className="py-2 px-4 text-right font-medium">Retained Msgs</th>
                              <th className="py-2 pl-4 text-right font-medium">Links Shared</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/8 text-zinc-200 tabular-nums">
                            {analytics.topSenders.map((s, idx) => (
                              <tr key={`${s.senderTelegramId || idx}`}>
                                <td className="py-2.5 pr-4 font-medium text-white">
                                  {s.senderName || s.senderTelegramId || 'Member'}
                                </td>
                                <td className="py-2.5 px-4 text-right">
                                  {s.messageCount.toLocaleString()}
                                </td>
                                <td className="py-2.5 pl-4 text-right">
                                  {s.linkCount.toLocaleString()}
                                </td>
                              </tr>
                            ))}
                            {analytics.topSenders.length === 0 && (
                              <tr>
                                <td colSpan={3} className="py-4 text-center text-zinc-400">
                                  No member messages retained yet.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-zinc-400">Loading analytics…</p>
                )}
              </div>
            )}

            {/* 8. MESSAGE HISTORY */}
            {activeTab === 'history' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">08. Message History</h2>
                    <p className="mt-0.5 text-xs text-zinc-400">{retentionNotice}</p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={includeDeleted}
                      onChange={(e) => setIncludeDeleted(e.target.checked)}
                      className="accent-amber-400"
                    />
                    Include deleted ({totalRetained.toLocaleString()} total)
                  </label>
                </div>

                <div className="divide-y divide-white/10">
                  {historyMessages.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs text-zinc-400 tabular-nums">
                          #{m.telegramMessageId} · {m.senderName} ·{' '}
                          {new Date(m.createdAt).toLocaleString()}
                          {m.isEdited ? ` · Edited (${m.editCount}x)` : ''}
                          {m.hasLink ? ' · Link' : ''}
                          {m.isDeleted ? ' · Deleted' : ''}
                        </p>
                        <p className="text-sm text-white break-words">
                          {m.textContent || `[${m.messageType}]`}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {m.sentByBot && !m.isDeleted && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditTargetMsgId(String(m.telegramMessageId));
                              setEditNewText(m.textContent);
                              setActiveTab('editor');
                            }}
                            className="glass-btn-secondary min-h-[36px] whitespace-nowrap rounded-lg px-3 py-1 text-xs font-semibold"
                          >
                            Edit
                          </button>
                        )}
                        {!m.isDeleted && selectedGroup.canDeleteMessages && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleDeleteMessage(m.telegramMessageId)}
                            className="glass-btn-secondary min-h-[36px] whitespace-nowrap rounded-lg px-3 py-1 text-xs font-semibold text-rose-300"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {historyMessages.length === 0 && (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      No retained messages stored yet for this group.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* 9. LINK PROTECTION */}
            {activeTab === 'links' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">09. Link Protection</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Block unauthorized URLs, Telegram invite links, and profile/bio spam links while keeping verified group admins exempt.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Anti-Link Shield</p>
                      <p className="text-xs text-zinc-400">
                        Block messages containing URLs or t.me invites from non-admin members.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.antiLinkEnabled}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          antiLinkEnabled: e.target.checked,
                          cleanLinks: e.target.checked,
                        })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Clean Links on Edit</p>
                      <p className="text-xs text-zinc-400">
                        Automatically remove links injected via edited_message updates.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.cleanLinks}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, cleanLinks: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Bio / Profile Link Detection</p>
                      <p className="text-xs text-zinc-400">
                        Check accessible Telegram sender bios for promotional links when members post.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.cleanBio}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, cleanBio: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Protect Admins &amp; Owner</p>
                      <p className="text-xs text-zinc-400">
                        Exempt group administrators and All-Free members from automatic link removal.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.protectAdmins}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, protectAdmins: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>
                </div>

                <div className="flex justify-end border-t border-white/10 pt-4">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={handleSavePolicies}
                    className="glass-btn-primary min-h-[42px] whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    Save Link Protection
                  </button>
                </div>
              </div>
            )}

            {/* 10. SPAM PROTECTION */}
            {activeTab === 'spam' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">10. Spam Protection</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Manage anti-spam, anti-flood, group chat lock, slow mode, and automated badword sanctions.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Anti-Spam Engine</p>
                      <p className="text-xs text-zinc-400">Filter duplicate bursts &amp; suspicious activity from ranking.</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.antiSpamEnabled}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, antiSpamEnabled: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-semibold text-white">Anti-Flood Protection</p>
                      <p className="text-xs text-zinc-400">Automatically throttle rapid consecutive messages.</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.antiFloodEnabled}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, antiFloodEnabled: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div className="flex items-start gap-2">
                      <Lock className="mt-0.5 h-4 w-4 text-amber-300 shrink-0" />
                      <div>
                        <p className="text-sm font-semibold text-white">Lock Group Messages</p>
                        <p className="text-xs text-zinc-400">
                          Restrict non-admins from posting messages via Telegram setChatPermissions.
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.messagesLocked}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, messagesLocked: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b13]/80 p-4 cursor-pointer">
                    <div className="flex items-start gap-2">
                      <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-400 shrink-0" />
                      <div>
                        <p className="text-sm font-semibold text-white">Exempt Group Admins</p>
                        <p className="text-xs text-zinc-400">Never auto-clean messages from verified group admins.</p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={policyDraft.protectAdmins}
                      onChange={(e) =>
                        setPolicyDraft({ ...policyDraft, protectAdmins: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 accent-amber-400"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-4 border-t border-white/10 pt-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                      Slow Mode Interval
                    </label>
                    <select
                      value={policyDraft.slowModeSeconds}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          slowModeSeconds: Number(e.target.value),
                        })
                      }
                      className="glass-input w-full min-h-[42px] rounded-xl px-3 py-2 text-xs"
                    >
                      <option value={0}>Off (0 seconds)</option>
                      <option value={10}>10 seconds</option>
                      <option value={30}>30 seconds</option>
                      <option value={60}>1 minute (60s)</option>
                      <option value={300}>5 minutes (300s)</option>
                      <option value={900}>15 minutes (900s)</option>
                      <option value={3600}>1 hour (3600s)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                      Default Word Filter Action
                    </label>
                    <select
                      value={policyDraft.badwordAction}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          badwordAction: e.target.value as 'delete' | 'warn' | 'mute',
                        })
                      }
                      className="glass-input w-full min-h-[42px] rounded-xl px-3 py-2 text-xs"
                    >
                      <option value="delete">Delete message only</option>
                      <option value="warn">Delete message + Warn user</option>
                      <option value="mute">Delete message + Mute 1 hour</option>
                    </select>
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={handleSavePolicies}
                    className="glass-btn-primary min-h-[42px] whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    Apply Spam Protection
                  </button>
                </div>
              </div>
            )}

            {/* 11. MODERATION LOGS */}
            {activeTab === 'logs' && (
              <div className="glass-panel rounded-2xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">11. Moderation Logs</h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Immutable PostgreSQL moderation audit trail for auto-clean removals, lock toggles, slowmode changes, and manual dashboard actions.
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/10 text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Timestamp</th>
                        <th className="py-2 px-4 font-medium">Action</th>
                        <th className="py-2 px-4 font-medium">Actor</th>
                        <th className="py-2 pl-4 font-medium">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8 text-zinc-200 tabular-nums">
                      {modLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 pr-4 whitespace-nowrap text-zinc-400">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-amber-300">{log.action}</td>
                          <td className="py-2.5 px-4">{log.actorName || 'System'}</td>
                          <td className="py-2.5 pl-4 text-zinc-300">
                            {log.reason || (log.targetName ? `Target: ${log.targetName}` : '—')}
                            {log.telegramMessageId ? ` (#${log.telegramMessageId})` : ''}
                          </td>
                        </tr>
                      ))}
                      {modLogs.length === 0 && (
                        <tr>
                          <td colSpan={4} className="py-6 text-center text-zinc-400">
                            No moderation events recorded for {selectedGroup.title} yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
