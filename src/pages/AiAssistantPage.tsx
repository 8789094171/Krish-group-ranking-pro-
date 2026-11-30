import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  MessageSquare,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface ChatSession {
  id: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
}

interface ChatMessage {
  id: number;
  role: 'user' | 'model';
  content: string;
  createdAt: string;
}

export const AiAssistantPage: React.FC = () => {
  const { user } = useAuth();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);

  const loadSessions = useCallback(async () => {
    if (!user) {
      setLoadingSessions(false);
      return;
    }
    setLoadingSessions(true);
    try {
      const res = await apiRequest<{ ok: boolean; sessions: ChatSession[] }>('/api/ai-chat/sessions');
      const list = res.sessions || [];
      setSessions(list);
      if (list.length > 0 && !activeSessionId) {
        setActiveSessionId(list[0].id);
      } else if (list.length === 0) {
        // Automatically create initial session if none exist
        const createRes = await apiRequest<{ ok: boolean; session: ChatSession }>('/api/ai-chat/sessions', {
          method: 'POST',
          body: { title: 'New Conversation' },
        });
        setSessions([createRes.session]);
        setActiveSessionId(createRes.session.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load chat sessions.');
    } finally {
      setLoadingSessions(false);
    }
  }, [user, activeSessionId]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const loadMessages = useCallback(async (sessionId: number) => {
    setLoadingMessages(true);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; messages: ChatMessage[] }>(
        `/api/ai-chat/sessions/${sessionId}/messages`
      );
      setMessages(res.messages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load messages.');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (activeSessionId) {
      loadMessages(activeSessionId);
    } else {
      setMessages([]);
    }
  }, [activeSessionId, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleCreateNewSession = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; session: ChatSession }>('/api/ai-chat/sessions', {
        method: 'POST',
        body: { title: 'New Conversation' },
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveSessionId(res.session.id);
      setMessages([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create session.');
    }
  };

  const handleDeleteSession = async (sessionId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await apiRequest(`/api/ai-chat/sessions/${sessionId}`, { method: 'DELETE' });
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        setActiveSessionId(remaining[0]?.id || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete session.');
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !activeSessionId || sending) return;

    const textToSend = input.trim();
    setInput('');
    setSending(true);
    setError(null);

    const tempUserMsg: ChatMessage = {
      id: Date.now(),
      role: 'user',
      content: textToSend,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    try {
      const res = await apiRequest<{
        ok: boolean;
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
        session: ChatSession;
      }>(`/api/ai-chat/sessions/${activeSessionId}/messages`, {
        method: 'POST',
        body: { content: textToSend },
      });

      setMessages((prev) => [...prev.filter((m) => m.id !== tempUserMsg.id), res.userMessage, res.assistantMessage]);
      setSessions((prev) =>
        prev.map((s) => (s.id === activeSessionId ? { ...s, title: res.session.title, updatedAt: res.session.updatedAt } : s))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
      setMessages((prev) => prev.filter((m) => m.id !== tempUserMsg.id));
      setInput(textToSend);
    } finally {
      setSending(false);
    }
  };

  if (!user) {
    return (
      <div className="mx-auto max-w-md rounded-3xl border border-amber-400/25 bg-[#08090D] p-8 text-center text-white">
        <Bot className="mx-auto h-12 w-12 text-amber-400" />
        <h1 className="mt-4 font-display text-xl font-bold">Sign In Required for AI Assistant</h1>
        <p className="mt-2 text-xs text-slate-300">
          Please sign in to access your secure, private multi-user AI conversation threads powered by Gemini.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · GLOBAL AI ASSISTANT
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Multi-User Gemini AI Assistant
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Private, secure, and independent conversation threads for every authenticated user. Ask questions about platform commands, group rankings, or general knowledge in Hindi, English, or Hinglish.
        </p>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-500/35 bg-[#080912] p-4 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Chat Layout: Sidebar + Conversation Box */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Sessions Sidebar (4 cols) */}
        <div className="rounded-3xl border border-white/10 bg-[#08090D] p-5 lg:col-span-4 flex flex-col h-[600px]">
          <div className="flex items-center justify-between mb-4 pb-3 border-b border-white/10">
            <h2 className="font-display text-sm font-bold text-white uppercase tracking-wide">
              Conversations ({sessions.length})
            </h2>
            <button
              type="button"
              onClick={handleCreateNewSession}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-amber-400 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              New Chat
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1">
            {loadingSessions ? (
              <p className="text-xs text-slate-400 p-2">Loading sessions...</p>
            ) : sessions.length === 0 ? (
              <p className="text-xs text-slate-400 p-2">No active conversations yet.</p>
            ) : (
              sessions.map((s) => {
                const isActive = s.id === activeSessionId;
                return (
                  <div
                    key={s.id}
                    onClick={() => setActiveSessionId(s.id)}
                    className={`group flex items-center justify-between rounded-2xl p-3 text-xs cursor-pointer transition ${
                      isActive
                        ? 'border border-amber-400/40 bg-amber-500/10 text-white font-semibold'
                        : 'border border-white/5 bg-[#111525] text-slate-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <MessageSquare className={`h-4 w-4 shrink-0 ${isActive ? 'text-amber-400' : 'text-slate-400'}`} />
                      <span className="truncate">{s.title}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteSession(s.id, e)}
                      title="Delete chat"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-white/10 transition"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Active Conversation Main Panel (8 cols) */}
        <div className="rounded-3xl border border-white/10 bg-[#08090D] p-6 lg:col-span-8 flex flex-col h-[600px]">
          <div className="flex items-center justify-between pb-4 border-b border-white/10 mb-4">
            <div className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-amber-400" />
              <h2 className="font-display text-base font-bold text-white">
                {sessions.find((s) => s.id === activeSessionId)?.title || 'Krish AI Assistant'}
              </h2>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              Gemini 4 Hydrogen · Private &amp; Secure
            </span>
          </div>

          <div className="flex-1 overflow-y-auto space-y-4 pr-2 mb-4">
            {loadingMessages ? (
              <div className="flex items-center justify-center h-full text-xs text-slate-400 animate-pulse">
                Loading message history...
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center p-6 text-slate-400">
                <Sparkles className="h-8 w-8 text-amber-400 mb-2 opacity-80" />
                <p className="text-sm font-semibold text-white">Start a conversation with Krish AI</p>
                <p className="mt-1 text-xs max-w-md">
                  Ask questions in Hindi, Hinglish, or English. Your chat history is saved securely and privately.
                </p>
              </div>
            ) : (
              messages.map((m) => {
                const isUser = m.role === 'user';
                return (
                  <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-xl rounded-2xl p-4 text-xs leading-relaxed ${
                        isUser
                          ? 'bg-amber-500 text-[#08090D] font-semibold'
                          : 'border border-white/10 bg-[#111525] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 opacity-75 font-mono text-[10px]">
                        {isUser ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3 text-amber-400" />}
                        <span>{isUser ? 'You' : 'Krish AI'}</span>
                      </div>
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                  </div>
                );
              })
            )}

            {sending && (
              <div className="flex justify-start">
                <div className="rounded-2xl border border-white/10 bg-[#111525] p-4 text-xs text-slate-400 animate-pulse flex items-center gap-2">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  Krish AI is generating a response...
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          <form onSubmit={handleSendMessage} className="flex items-center gap-2 pt-3 border-t border-white/10">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask anything or type a message..."
              disabled={!activeSessionId || sending}
              className="flex-1 rounded-xl border border-white/15 bg-[#111525] px-4 py-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!activeSessionId || sending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-5 py-3 text-xs font-bold text-[#08090D] hover:bg-amber-400 disabled:opacity-50 transition"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
