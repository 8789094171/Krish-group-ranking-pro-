import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  LogIn,
  MessageSquare,
  Plus,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface AiChatPageProps {
  onNavigateAuth: () => void;
}

interface AiChatSession {
  id: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

interface AiChatMessage {
  id: number;
  sessionId: number;
  role: 'user' | 'model';
  content: string;
  model: string;
  createdAt: string;
}

interface AiChatbotConfig {
  enabled: boolean;
  replyInPrivate: boolean;
  replyInGroupsOnMentionOrReply: boolean;
  botPersonaName: string;
  systemPrompt: string;
}

interface AiStatusPayload {
  ok: boolean;
  configured: boolean;
  model: string;
  isAdmin: boolean;
  personaName: string;
  telegramSync: {
    enabled: boolean;
    replyInPrivate: boolean;
    replyInGroupsOnMentionOrReply: boolean;
  };
  config?: AiChatbotConfig;
}

const STARTER_PROMPTS = [
  'Draft a warm Telegram welcome announcement for new group members joining our community.',
  'Write 6 clear, fair anti-spam rules for an active Telegram ranking group.',
  'Suggest a fun 7-day community activity challenge to boost genuine group engagement.',
  'Write a concise channel broadcast announcing this week’s top ranked groups.',
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatDateShort(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export const AiChatPage: React.FC<AiChatPageProps> = ({ onNavigateAuth }) => {
  const { user, profile, loading: authLoading, getIdToken } = useAuth();

  const [status, setStatus] = useState<AiStatusPayload | null>(null);
  const [sessions, setSessions] = useState<AiChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [loadingInit, setLoadingInit] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [showMobileHistory, setShowMobileHistory] = useState(false);

  // Admin Persona Settings state
  const [showPersonaPanel, setShowPersonaPanel] = useState(false);
  const [personaForm, setPersonaForm] = useState<AiChatbotConfig>({
    enabled: true,
    replyInPrivate: true,
    replyInGroupsOnMentionOrReply: true,
    botPersonaName: 'KRISH AI Assistant',
    systemPrompt: '',
  });
  const [savingPersona, setSavingPersona] = useState(false);
  const [personaNotice, setPersonaNotice] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const loadSessionMessages = useCallback(
    async (sessionId: number) => {
      if (!user) return;
      setLoadingMessages(true);
      setErrorMsg(null);
      try {
        const token = await getIdToken();
        const data = await apiRequest<{ ok: boolean; messages: AiChatMessage[] }>(
          `/api/ai-chat/sessions/${sessionId}/messages`,
          { token }
        );
        setMessages(data.messages || []);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load conversation messages.');
      } finally {
        setLoadingMessages(false);
      }
    },
    [user, getIdToken]
  );

  const initializeWorkspace = useCallback(async () => {
    if (!user) return;
    setLoadingInit(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const [statusData, sessionsData] = await Promise.all([
        apiRequest<AiStatusPayload>('/api/ai-chat/status', { token }),
        apiRequest<{ ok: boolean; sessions: AiChatSession[] }>('/api/ai-chat/sessions', { token }),
      ]);

      setStatus(statusData);
      if (statusData.config) {
        setPersonaForm(statusData.config);
      }

      const list = sessionsData.sessions || [];
      setSessions(list);
      if (list.length > 0) {
        setActiveSessionId(list[0].id);
        await loadSessionMessages(list[0].id);
      } else {
        setActiveSessionId(null);
        setMessages([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize KRISH AI Chat.');
    } finally {
      setLoadingInit(false);
    }
  }, [user, getIdToken, loadSessionMessages]);

  useEffect(() => {
    if (user) {
      void initializeWorkspace();
    } else {
      setStatus(null);
      setSessions([]);
      setActiveSessionId(null);
      setMessages([]);
    }
  }, [user, initializeWorkspace]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, sending, scrollToBottom]);

  const handleSelectSession = async (sessionId: number) => {
    setActiveSessionId(sessionId);
    setShowMobileHistory(false);
    await loadSessionMessages(sessionId);
  };

  const handleCreateSession = async (): Promise<number | null> => {
    if (!user) return null;
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; session: AiChatSession }>('/api/ai-chat/sessions', {
        method: 'POST',
        token,
        body: { title: 'New Conversation' },
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveSessionId(res.session.id);
      setMessages([]);
      setShowMobileHistory(false);
      return res.session.id;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create a new conversation.');
      return null;
    }
  };

  const handleDeleteSession = async (sessionId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!user) return;
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/ai-chat/sessions/${sessionId}`, {
        method: 'DELETE',
        token,
      });
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        if (remaining.length > 0) {
          setActiveSessionId(remaining[0].id);
          await loadSessionMessages(remaining[0].id);
        } else {
          setActiveSessionId(null);
          setMessages([]);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete conversation.');
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? composerText).trim();
    if (!text || sending || !user) return;

    setErrorMsg(null);
    setSending(true);

    try {
      let targetSessionId = activeSessionId;
      if (!targetSessionId) {
        targetSessionId = await handleCreateSession();
        if (!targetSessionId) {
          setSending(false);
          return;
        }
      }

      if (!overrideText) {
        setComposerText('');
      }

      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        session: AiChatSession;
        userMessage: AiChatMessage;
        assistantMessage: AiChatMessage;
      }>(`/api/ai-chat/sessions/${targetSessionId}/messages`, {
        method: 'POST',
        token,
        body: { content: text },
      });

      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setSessions((prev) => {
        const nextCount =
          (prev.find((s) => s.id === targetSessionId)?.messageCount ?? 0) + 2;
        const updatedItem: AiChatSession = {
          id: res.session.id,
          title: res.session.title,
          createdAt: res.session.createdAt,
          updatedAt: res.session.updatedAt,
          messageCount: nextCount,
        };
        return [updatedItem, ...prev.filter((s) => s.id !== targetSessionId)];
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send message right now.');
      if (!overrideText) {
        setComposerText(text);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async (msg: AiChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId((curr) => (curr === msg.id ? null : curr)), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSavePersona = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || profile?.role !== 'admin') return;
    setSavingPersona(true);
    setPersonaNotice(null);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; config: AiChatbotConfig }>('/api/ai-chat/config', {
        method: 'PATCH',
        token,
        body: personaForm,
      });
      setPersonaForm(res.config);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              personaName: res.config.botPersonaName,
              telegramSync: {
                enabled: res.config.enabled,
                replyInPrivate: res.config.replyInPrivate,
                replyInGroupsOnMentionOrReply: res.config.replyInGroupsOnMentionOrReply,
              },
              config: res.config,
            }
          : prev
      );
      setPersonaNotice('Persona & Telegram AI sync settings saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save persona settings.');
    } finally {
      setSavingPersona(false);
    }
  };

  if (authLoading) {
    return (
      <div className="flex min-h-[360px] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-red-600" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-red-600 text-white">
          <MessageSquare className="h-6 w-6" />
        </div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Sign in to KRISH AI Chat</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Use your existing KRISH GROUP RANKING PRO account to chat with the AI assistant, save
          conversation history, and draft content for your Telegram groups and channels.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700"
        >
          <LogIn className="h-4 w-4" />
          Sign In to Continue
        </button>
      </div>
    );
  }

  const isAdmin = profile?.role === 'admin' || status?.isAdmin;
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  return (
    <div className="space-y-6">
      {/* Header Banner — Black + Dark Red accent matching KRISH GROUP RANKING PRO theme */}
      <section className="rounded-2xl bg-gradient-to-r from-[#0B0D12] via-[#17090C] to-[#26090F] px-6 py-5 text-white shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">KRISH AI Chat</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-300">
              <span>{status?.personaName || 'KRISH AI Assistant'}</span>
              <span aria-hidden="true">·</span>
              <span>
                {status === null
                  ? 'Checking connection'
                  : status.configured
                    ? 'Server AI Connected'
                    : 'Awaiting GEMINI_API_KEY in Settings > Secrets'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Telegram Bot Sync:{' '}
                {status?.telegramSync.enabled ? 'Active (/ai, DM & @mentions)' : 'Paused'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowMobileHistory((v) => !v)}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/10 lg:hidden"
            >
              <MessageSquare className="h-4 w-4" />
              History ({sessions.length})
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setPersonaNotice(null);
                  setShowPersonaPanel((v) => !v);
                }}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                  showPersonaPanel
                    ? 'bg-white text-slate-900'
                    : 'border border-white/15 bg-white/10 text-white hover:bg-white/15'
                }`}
              >
                <SlidersHorizontal className="h-4 w-4" />
                {showPersonaPanel ? 'Close Persona Settings' : 'Persona & Bot Settings'}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCreateSession()}
              className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700"
            >
              <Plus className="h-4 w-4" />
              New Chat
            </button>
          </div>
        </div>
      </section>

      {/* Wanna Talk to Me — Live Telegram @cchatfightbot Quick Launch Card */}
      <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3.5">
            <div className="rounded-xl bg-[#0B0D12] px-3.5 py-2 font-mono text-xs leading-snug text-white">
              <div className="text-red-400">💬 Wanna Talk to Me?</div>
              <div className="mt-0.5 text-slate-200">
                ✨ Just Type: <span className="font-bold text-white">『 Krish 』</span>
              </div>
            </div>
            <div className="text-xs leading-relaxed text-slate-600">
              <p className="font-semibold text-slate-900">
                Live on Telegram (@cchatfightbot) — Hindi &amp; English AI Chat
              </p>
              <p className="mt-0.5">
                Type <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">Krish</code> to start chat mode,{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">/reset</code> to clear history,{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">/stop</code> to exit, or{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">/help</code> for commands.
              </p>
            </div>
          </div>
          <a
            href="https://t.me/cchatfightbot"
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0B0D12] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-red-600"
          >
            Open @cchatfightbot
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </section>

      {/* Admin-only Persona & Telegram Sync Panel */}
      {isAdmin && showPersonaPanel && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Shared AI Persona & Telegram Bot Configuration
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Changes apply immediately to KRISH AI Chat on this website as well as your Main
                Telegram Bot and Clone Bots.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPersonaPanel(false)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close persona settings"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSavePersona} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Assistant Persona Name
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={personaForm.botPersonaName}
                  onChange={(e) =>
                    setPersonaForm((prev) => ({ ...prev, botPersonaName: e.target.value }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-red-500 focus:bg-white"
                  placeholder="KRISH AI Assistant"
                />
              </div>

              <div className="flex flex-col justify-center gap-2.5 pt-1">
                <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={personaForm.enabled}
                    onChange={(e) =>
                      setPersonaForm((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-red-600"
                  />
                  <span>Enable Telegram AI auto-replies</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={personaForm.replyInPrivate}
                    onChange={(e) =>
                      setPersonaForm((prev) => ({ ...prev, replyInPrivate: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-red-600"
                  />
                  <span>Reply to direct private messages (DM)</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={personaForm.replyInGroupsOnMentionOrReply}
                    onChange={(e) =>
                      setPersonaForm((prev) => ({
                        ...prev,
                        replyInGroupsOnMentionOrReply: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-red-600"
                  />
                  <span>Reply in groups only on @mention or direct reply</span>
                </label>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                System Prompt (Personality Instructions)
              </label>
              <textarea
                rows={4}
                maxLength={2000}
                value={personaForm.systemPrompt}
                onChange={(e) =>
                  setPersonaForm((prev) => ({ ...prev, systemPrompt: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-red-500 focus:bg-white"
                placeholder="Describe how KRISH AI should speak and behave..."
              />
              <div className="mt-1 flex items-center justify-between text-xs text-slate-400">
                <span>Also editable from Telegram using /setpersona</span>
                <span className="tabular-nums">{personaForm.systemPrompt.length}/2000</span>
              </div>
            </div>

            {personaNotice && (
              <p className="text-sm font-medium text-emerald-700">{personaNotice}</p>
            )}

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowPersonaPanel(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPersona}
                className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
              >
                {savingPersona && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Persona
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Honest Server Configuration Notice when GEMINI_API_KEY is missing */}
      {status && !status.configured && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p>
            Server AI credentials are not attached yet. Add <code className="font-mono">GEMINI_API_KEY</code>{' '}
            in the platform <strong>Settings &gt; Secrets</strong> panel to enable live AI replies
            on both the website and Telegram bot.
          </p>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-red-500 hover:text-red-700"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Two-Column Chat Workspace */}
      <div className="grid min-h-[580px] gap-5 lg:grid-cols-[280px_1fr]">
        {/* Left Conversation Sidebar */}
        <aside
          className={`${
            showMobileHistory ? 'flex' : 'hidden'
          } flex-col rounded-2xl border border-slate-200 bg-white shadow-sm lg:flex`}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5">
            <h2 className="text-sm font-bold text-slate-900">Conversations</h2>
            <span className="text-xs font-medium tabular-nums text-slate-500">
              {sessions.length} saved
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5">
            {loadingInit ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-5 w-5 animate-spin text-red-600" />
              </div>
            ) : sessions.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500">
                No conversations yet. Send a message or click <strong>New Chat</strong> to begin.
              </div>
            ) : (
              <ul className="space-y-1">
                {sessions.map((session) => {
                  const active = session.id === activeSessionId;
                  return (
                    <li key={session.id}>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => void handleSelectSession(session.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            void handleSelectSession(session.id);
                          }
                        }}
                        className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2.5 transition ${
                          active
                            ? 'bg-red-50 text-red-700'
                            : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{session.title}</p>
                          <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">
                            {session.messageCount} msgs · {formatDateShort(session.updatedAt)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteSession(session.id, e)}
                          className="rounded-lg p-1.5 text-slate-400 opacity-0 transition hover:bg-red-100 hover:text-red-600 group-hover:opacity-100 focus:opacity-100"
                          aria-label={`Delete ${session.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* Right Chat Stream + Composer */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {/* Active Thread Header */}
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-slate-900">
                {activeSession ? activeSession.title : 'Start a New Conversation'}
              </h2>
              <p className="text-xs text-slate-500">
                Powered by {status?.personaName || 'KRISH AI Assistant'} · Saved to your account
              </p>
            </div>
            {activeSession && (
              <span className="shrink-0 text-xs tabular-nums text-slate-400">
                {messages.length} messages
              </span>
            )}
          </div>

          {/* Messages Viewport */}
          <div className="flex-1 overflow-y-auto px-5 py-5">
            {loadingMessages ? (
              <div className="flex h-full min-h-[300px] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-red-600" />
              </div>
            ) : messages.length === 0 ? (
              <div className="mx-auto flex max-w-xl flex-col items-center justify-center py-8 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[#0B0D12] text-white">
                  <MessageSquare className="h-5 w-5 text-red-500" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">
                  How can {status?.personaName || 'KRISH AI'} help today?
                </h3>
                <p className="mt-1.5 text-sm text-slate-600">
                  Ask anything, draft Telegram broadcasts or group rules, plan community events, or
                  brainstorm growth strategies for your ranked groups.
                </p>

                <div className="mt-6 grid w-full gap-2.5 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSend(prompt)}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-left text-xs leading-relaxed text-slate-700 transition hover:border-red-300 hover:bg-red-50/40 hover:text-slate-900 disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                          isUser
                            ? 'bg-red-600 text-white'
                            : 'border border-slate-200 bg-slate-50 text-slate-900'
                        }`}
                      >
                        <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                      </div>
                      <div className="mt-1 flex items-center gap-2.5 px-1 text-[11px] text-slate-400">
                        <span>{isUser ? 'You' : status?.personaName || 'KRISH AI'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatTime(msg.createdAt)}</span>
                        {!isUser && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(msg)}
                            className="inline-flex items-center gap-1 text-slate-500 transition hover:text-slate-800"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" />
                                <span className="text-emerald-700">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {sending && (
                  <div className="flex items-start">
                    <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-medium text-slate-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-red-600" />
                      <span>Thinking...</span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {/* Message Composer */}
          <div className="border-t border-slate-100 bg-slate-50/60 p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-end gap-2.5"
            >
              <textarea
                rows={2}
                maxLength={4000}
                value={composerText}
                disabled={sending}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Ask KRISH AI anything... (Press Enter to send, Shift+Enter for new line)"
                className="min-h-[48px] max-h-36 flex-1 resize-none rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-red-500 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={sending || !composerText.trim()}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-red-600 px-5 text-sm font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span>Send</span>
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
};
