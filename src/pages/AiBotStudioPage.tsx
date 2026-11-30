import React, { useState, useRef, useEffect } from 'react';
import { apiRequest } from '../lib/api';

type BotMode = 'assistant' | 'coder' | 'moderator' | 'ranking';

interface Message {
  id: string;
  role: 'user' | 'bot' | 'system';
  text: string;
  time: string;
}

interface RankMember {
  id: string;
  name: string;
  username: string;
  xp: number;
  messages: number;
}

const INITIAL_RANKINGS: RankMember[] = [
  { id: 'u1', name: 'Satyam Kumar', username: '@satyam_krish', xp: 460, messages: 46 },
  { id: 'u2', name: 'Aarav Sharma', username: '@aarav_dev', xp: 310, messages: 31 },
  { id: 'u3', name: 'Riya Verma', username: '@riya_mod', xp: 190, messages: 19 },
  { id: 'u4', name: 'Vikram Patel', username: '@vikram_tg', xp: 90, messages: 9 },
];

function getLevel(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 25)) + 1;
}

function getRankTitle(level: number): string {
  if (level >= 6) return '👑 Krish Pro Legend';
  if (level >= 4) return '🥇 Group Pro';
  if (level >= 3) return '🥈 Active Regular';
  if (level >= 2) return '🥉 Rising Member';
  return '🌱 Rookie';
}

const MODES: Record<BotMode, { name: string; badge: string; placeholder: string }> = {
  assistant: {
    name: 'AI Assistant',
    badge: 'General',
    placeholder: 'Ask anything or type / for commands...',
  },
  coder: {
    name: 'Pyrogram & Termux Dev',
    badge: 'Python / Bot',
    placeholder: 'Ask for Pyrogram, Telethon, or Termux scripts...',
  },
  moderator: {
    name: 'Group Guard Bot',
    badge: 'Mod Simulator',
    placeholder: 'Test links, /warn @user, /rules, or /tagall...',
  },
  ranking: {
    name: 'Krish Ranking Pro',
    badge: 'XP & Leaderboard',
    placeholder: 'Send messages for +10 XP or type /top, /rank...',
  },
};

const SLASH_COMMANDS: Record<BotMode, { cmd: string; desc: string }[]> = {
  assistant: [
    { cmd: '/start', desc: 'Initialize bot session' },
    { cmd: '/help', desc: 'Show available commands' },
    { cmd: '/clear', desc: 'Clear current chat history' },
  ],
  coder: [
    { cmd: '/start', desc: 'Start Python Bot Helper' },
    { cmd: '/pyrogram', desc: 'Generate basic Pyrogram bot template' },
    { cmd: '/termux', desc: 'Show Termux setup packages' },
    { cmd: '/clear', desc: 'Clear current chat history' },
  ],
  moderator: [
    { cmd: '/rules', desc: 'Display group rules' },
    { cmd: '/warn', desc: 'Issue a warning to a user' },
    { cmd: '/ban', desc: 'Ban a user from the group' },
    { cmd: '/tagall', desc: 'Mention all active members' },
    { cmd: '/clear', desc: 'Clear current chat history' },
  ],
  ranking: [
    { cmd: '/top', desc: 'Show Krish Group Ranking Pro leaderboard' },
    { cmd: '/rank', desc: 'Check your current XP, level, and rank' },
    { cmd: '/resetxp', desc: 'Reset leaderboard to default scores' },
    { cmd: '/clear', desc: 'Clear current chat history' },
  ],
};

function getTime() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const AiBotStudioPage: React.FC = () => {
  const [mode, setMode] = useState<BotMode>('ranking');
  const [darkMode, setDarkMode] = useState(true);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [rankings, setRankings] = useState<RankMember[]>(INITIAL_RANKINGS);
  const [histories, setHistories] = useState<Record<BotMode, Message[]>>({
    assistant: [
      {
        id: '1',
        role: 'bot',
        text: '👋 **NexusBot** online! Type a message or `/` to see commands.',
        time: getTime(),
      },
    ],
    coder: [
      {
        id: '1',
        role: 'bot',
        text: '🐍 **Pyrogram & Termux Dev Bot** ready. Ask for single-file Telegram bot scripts or type `/pyrogram`.',
        time: getTime(),
      },
    ],
    moderator: [
      {
        id: '1',
        role: 'bot',
        text: '🛡️ **Group Guard Simulator** active. Anti-link protection is ON. Try sending a URL or `/rules`.',
        time: getTime(),
      },
    ],
    ranking: [
      {
        id: '1',
        role: 'bot',
        text: '🏆 **Krish Group Ranking Pro** is live! Every message earns **+10 XP**. Try `/top`, `/rank`, or send a message to level up.',
        time: getTime(),
      },
    ],
  });

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [histories, mode, loading]);

  const sortedRankings = [...rankings].sort((a, b) => b.xp - a.xp);
  const currentUser = sortedRankings.find((m) => m.id === 'u1') || sortedRankings[0];

  const formatLeaderboard = (list: RankMember[]) => {
    const medals = ['🥇', '🥈', '🥉'];
    const lines = list.map((m, idx) => {
      const lvl = getLevel(m.xp);
      const badge = medals[idx] || `#${idx + 1}`;
      return `${badge} **${m.name}** (${m.username}) — **${m.xp} XP** | Lv.${lvl} • ${getRankTitle(lvl)}`;
    });
    return `🏆 **Krish Group Ranking Pro — Top Members**\n\n${lines.join('\n')}`;
  };

  const appendMessage = (targetMode: BotMode, msg: Omit<Message, 'id' | 'time'>) => {
    setHistories((prev) => ({
      ...prev,
      [targetMode]: [
        ...prev[targetMode],
        { ...msg, id: Date.now().toString() + Math.random(), time: getTime() },
      ],
    }));
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || loading) return;
    setInput('');

    if (text === '/clear') {
      setHistories((prev) => ({
        ...prev,
        [mode]: [
          {
            id: Date.now().toString(),
            role: 'system',
            text: 'Chat history cleared.',
            time: getTime(),
          },
        ],
      }));
      return;
    }

    appendMessage(mode, { role: 'user', text });

    // Krish Group Ranking Pro Commands & XP Logic
    if (mode === 'ranking') {
      if (text === '/resetxp') {
        setRankings(INITIAL_RANKINGS);
        appendMessage('ranking', {
          role: 'bot',
          text: `🔄 **Leaderboard Reset!**\n\n${formatLeaderboard([...INITIAL_RANKINGS].sort((a, b) => b.xp - a.xp))}`,
        });
        return;
      }

      if (text === '/top') {
        appendMessage('ranking', {
          role: 'bot',
          text: formatLeaderboard(sortedRankings),
        });
        return;
      }

      if (text === '/rank') {
        const position = sortedRankings.findIndex((m) => m.id === currentUser.id) + 1;
        const lvl = getLevel(currentUser.xp);
        const nextLevelXp = Math.pow(lvl, 2) * 25;
        appendMessage('ranking', {
          role: 'bot',
          text:
            `📊 **Rank Card — ${currentUser.name}** (${currentUser.username})\n` +
            `• **Group Position:** #${position} of ${sortedRankings.length}\n` +
            `• **Total XP:** ${currentUser.xp} XP (Next Lv.${lvl + 1} at ${nextLevelXp} XP)\n` +
            `• **Level & Tier:** Lv.${lvl} — ${getRankTitle(lvl)}\n` +
            `• **Messages Tracked:** ${currentUser.messages}`,
        });
        return;
      }

      if (!text.startsWith('/')) {
        const oldLvl = getLevel(currentUser.xp);
        const newXp = currentUser.xp + 10;
        const newLvl = getLevel(newXp);
        const updated = rankings.map((m) =>
          m.id === currentUser.id ? { ...m, xp: newXp, messages: m.messages + 1 } : m
        );
        setRankings(updated);

        const levelUpNote =
          newLvl > oldLvl
            ? `\n🎉 **LEVEL UP!** You reached **Level ${newLvl}** (${getRankTitle(newLvl)})!`
            : '';

        appendMessage('ranking', {
          role: 'bot',
          text: `✨ **+10 XP** awarded to **${currentUser.name}**! Total: **${newXp} XP** (Lv.${newLvl})${levelUpNote}`,
        });
      }
    }

    // Local Moderator Rule Simulation
    if (mode === 'moderator') {
      const urlRegex = /(https?:\/\/[^\s]+|t\.me\/[^\s]+|www\.[^\s]+)/i;
      if (urlRegex.test(text) && !text.startsWith('/')) {
        appendMessage(mode, {
          role: 'bot',
          text: '⚠️ **Auto-Mod Action:** Unauthorized link detected and removed.\nReason: External links are blocked in this group (Warning 1/3).',
        });
        return;
      }
      if (text === '/rules') {
        appendMessage(mode, {
          role: 'bot',
          text: '📜 **Group Rules:**\n1. No promotional links or forwarded channel spam.\n2. Respect all members.\n3. Keep discussions on-topic.',
        });
        return;
      }
      if (text === '/tagall') {
        appendMessage(mode, {
          role: 'bot',
          text: '📢 **Attention Everyone!**\n@admin @satyam_krish @mod_team @member1 @member2',
        });
        return;
      }
    }

    setLoading(true);
    try {
      const recentContext = histories[mode]
        .filter((m) => m.role !== 'system')
        .slice(-8)
        .map((m) => `${m.role === 'user' ? 'User' : 'Bot'}: ${m.text}`)
        .join('\n');

      const rankContext =
        mode === 'ranking'
          ? `\nCurrent User Rank Context: ${currentUser.name} has ${currentUser.xp + (text.startsWith('/') ? 0 : 10)} XP, Level ${getLevel(currentUser.xp + (text.startsWith('/') ? 0 : 10))}.`
          : '';

      const prompt = `${recentContext}${rankContext}\nUser: ${text}`;

      const response = await apiRequest<{ ok: boolean; text: string }>('/api/ai-studio/chat', {
        method: 'POST',
        body: { mode, prompt },
      });

      appendMessage(mode, {
        role: 'bot',
        text: response.text || 'No response generated.',
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to reach AI chat service.';
      appendMessage(mode, {
        role: 'system',
        text: `❌ API Error: ${message}`,
      });
    } finally {
      setLoading(false);
    }
  };

  const filteredCommands = input.startsWith('/')
    ? SLASH_COMMANDS[mode].filter((c) => c.cmd.startsWith(input.toLowerCase()))
    : [];

  return (
    <div className="flex flex-col items-center justify-center">
      <div
        className={`w-full max-w-4xl h-[calc(100vh-9.5rem)] min-h-[540px] flex flex-col rounded-2xl shadow-2xl overflow-hidden border transition-colors ${
          darkMode
            ? 'bg-slate-900 border-slate-800 text-slate-100'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        {/* Top Bar */}
        <div
          className={`px-4 py-3 flex items-center justify-between border-b ${
            darkMode ? 'bg-slate-900/90 border-slate-800' : 'bg-slate-50 border-slate-200'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-sky-500 flex items-center justify-center font-bold text-white text-lg">
              KR
            </div>
            <div>
              <h1 className="font-semibold text-base leading-tight">Krish Bot Studio</h1>
              <span className="text-xs text-emerald-400">
                ● Active • {currentUser.name} ({currentUser.xp} XP • Lv.{getLevel(currentUser.xp)})
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDarkMode(!darkMode)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
              darkMode
                ? 'bg-slate-800 border-slate-700 hover:bg-slate-700 text-slate-100'
                : 'bg-white border-slate-300 hover:bg-slate-100 text-slate-800'
            }`}
          >
            {darkMode ? '☀️ Light' : '🌙 Dark'}
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div
          className={`flex gap-1 p-2 border-b overflow-x-auto ${
            darkMode ? 'bg-slate-950/60 border-slate-800' : 'bg-slate-100 border-slate-200'
          }`}
        >
          {(Object.keys(MODES) as BotMode[]).map((key) => {
            const active = mode === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setMode(key)}
                className={`flex-1 py-2 px-3 rounded-xl text-xs font-medium transition whitespace-nowrap ${
                  active
                    ? 'bg-sky-600 text-white shadow'
                    : darkMode
                      ? 'text-slate-400 hover:bg-slate-800'
                      : 'text-slate-600 hover:bg-white'
                }`}
              >
                {MODES[key].name}{' '}
                <span className="opacity-75 text-[10px] ml-1">({MODES[key].badge})</span>
              </button>
            );
          })}
        </div>

        {/* Live Leaderboard Strip in Ranking Mode */}
        {mode === 'ranking' && (
          <div
            className={`px-4 py-2 border-b flex items-center justify-between gap-2 overflow-x-auto text-xs ${
              darkMode ? 'bg-slate-900/70 border-slate-800' : 'bg-sky-50/70 border-slate-200'
            }`}
          >
            <div className="flex items-center gap-2 whitespace-nowrap">
              <span className="font-semibold text-amber-400">🏆 Top 3:</span>
              {sortedRankings.slice(0, 3).map((m, i) => (
                <span
                  key={m.id}
                  className={`px-2 py-0.5 rounded-full ${
                    darkMode
                      ? 'bg-slate-800 text-slate-200'
                      : 'bg-white text-slate-800 border border-slate-200'
                  }`}
                >
                  {['🥇', '🥈', '🥉'][i]} {m.name.split(' ')[0]} ({m.xp} XP)
                </span>
              ))}
            </div>
            <button
              type="button"
              onClick={() => handleSend('/top')}
              className="text-sky-400 hover:underline font-medium whitespace-nowrap"
            >
              Full /top
            </button>
          </div>
        )}

        {/* Messages Area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {histories[mode].map((msg) => {
            if (msg.role === 'system') {
              return (
                <div key={msg.id} className="text-center">
                  <span className="text-xs px-3 py-1 rounded-full bg-slate-800/70 text-slate-400">
                    {msg.text}
                  </span>
                </div>
              );
            }
            const isUser = msg.role === 'user';
            return (
              <div key={msg.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words shadow-sm ${
                    isUser
                      ? 'bg-sky-600 text-white rounded-br-sm'
                      : darkMode
                        ? 'bg-slate-800 text-slate-100 rounded-bl-sm'
                        : 'bg-slate-100 text-slate-900 rounded-bl-sm'
                  }`}
                >
                  <div>{msg.text}</div>
                  <div
                    className={`text-[10px] mt-1 text-right ${
                      isUser ? 'text-sky-200' : 'text-slate-400'
                    }`}
                  >
                    {msg.time}
                  </div>
                </div>
              </div>
            );
          })}

          {loading && (
            <div className="flex justify-start">
              <div
                className={`rounded-2xl px-4 py-2.5 text-xs ${
                  darkMode ? 'bg-slate-800 text-slate-400' : 'bg-slate-100 text-slate-500'
                }`}
              >
                Bot is typing...
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Slash Command Autocomplete Popup */}
        {filteredCommands.length > 0 && (
          <div
            className={`mx-4 mb-1 rounded-xl border p-1.5 shadow-lg ${
              darkMode ? 'bg-slate-800 border-slate-700' : 'bg-white border-slate-200'
            }`}
          >
            {filteredCommands.map((item) => (
              <button
                key={item.cmd}
                type="button"
                onClick={() => handleSend(item.cmd)}
                className={`w-full text-left px-3 py-1.5 rounded-lg text-xs flex justify-between items-center ${
                  darkMode ? 'hover:bg-slate-700' : 'hover:bg-slate-100'
                }`}
              >
                <span className="font-mono font-semibold text-sky-400">{item.cmd}</span>
                <span className="text-slate-400">{item.desc}</span>
              </button>
            ))}
          </div>
        )}

        {/* Input Box */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className={`p-3 border-t flex gap-2 ${
            darkMode ? 'bg-slate-900 border-slate-800' : 'bg-slate-50 border-slate-200'
          }`}
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={MODES[mode].placeholder}
            className={`flex-1 px-4 py-2.5 rounded-xl text-sm outline-none border ${
              darkMode
                ? 'bg-slate-800 border-slate-700 text-white placeholder-slate-400 focus:border-sky-500'
                : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400 focus:border-sky-500'
            }`}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-sm font-medium transition"
          >
            Send
          </button>
        </form>
      </div>
    </div>
  );
};
