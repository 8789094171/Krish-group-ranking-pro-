/**
 * KRISH GROUP RANKING PRO — Safe Utility & Scientific Calculator Engine
 * Implements /calc, /scientific, and /alive with a zero-eval recursive-descent math parser.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { BOT_COMMAND_REGISTRY, PLATFORM_VERSION } from './bot-registry.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { getIntegrationStatus } from './telegram.ts';

export const UTILITY_CALC_COMMAND_NAMES = new Set<string>([
  'calc',
  'scientific',
  'alive',
]);

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' };

function tokenizeMath(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/π/gi, 'pi');

  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < s.length && /[0-9.]/.test(s[i])) {
        if (s[i] === '.') {
          dotCount++;
          if (dotCount > 1) throw new Error('Invalid decimal number syntax.');
        }
        numStr += s[i];
        i++;
      }
      if (numStr === '.') throw new Error('Invalid standalone decimal point.');
      const parsed = Number(numStr);
      if (!Number.isFinite(parsed)) throw new Error('Numeric literal overflow.');
      tokens.push({ type: 'number', value: parsed });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i])) {
        ident += s[i].toLowerCase();
        i++;
      }
      tokens.push({ type: 'ident', value: ident });
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if ('+-*/^%'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression.`);
  }
  return tokens;
}

const MATH_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const MATH_FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  log: Math.log10,
  log10: Math.log10,
  ln: Math.log,
  exp: Math.exp,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
};

export function evaluateSafeMathExpression(rawExpression: string): number {
  const cleaned = rawExpression.trim();
  if (!cleaned) {
    throw new Error('Provide a mathematical expression, e.g. /calc (25 * 4) + sqrt(144)');
  }
  if (cleaned.length > 200) {
    throw new Error('Expression exceeds 200 characters.');
  }

  const tokens = tokenizeMath(cleaned);
  if (tokens.length === 0) {
    throw new Error('Empty mathematical expression.');
  }

  let cursor = 0;
  let depth = 0;

  const peek = () => tokens[cursor];
  const consume = () => tokens[cursor++];

  function parseExpression(): number {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm();
        left = tok.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '*' || tok.value === '/' || tok.value === '%')) {
        consume();
        const right = parsePower();
        if (tok.value === '*') left *= right;
        else if (tok.value === '/') {
          if (right === 0) throw new Error('Division by zero.');
          left /= right;
        } else {
          if (right === 0) throw new Error('Modulo by zero.');
          left %= right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    const tok = peek();
    if (tok && tok.type === 'op' && tok.value === '^') {
      consume();
      const exponent = parsePower();
      return Math.pow(base, exponent);
    }
    return base;
  }

  function parseUnary(): number {
    const tok = peek();
    if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const val = parseUnary();
      return tok.value === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = consume();
    if (!tok) throw new Error('Unexpected end of expression.');

    if (tok.type === 'number') {
      return tok.value;
    }

    if (tok.type === 'paren' && tok.value === '(') {
      depth++;
      if (depth > 24) throw new Error('Maximum parenthesis nesting depth exceeded.');
      const val = parseExpression();
      const closeTok = consume();
      if (!closeTok || closeTok.type !== 'paren' || closeTok.value !== ')') {
        throw new Error('Missing closing parenthesis ")".');
      }
      depth--;
      return val;
    }

    if (tok.type === 'ident') {
      if (tok.value in MATH_CONSTANTS) {
        return MATH_CONSTANTS[tok.value];
      }
      const fn = MATH_FUNCTIONS[tok.value];
      if (!fn) {
        throw new Error(`Unknown function or constant "${tok.value}".`);
      }
      const openTok = consume();
      if (!openTok || openTok.type !== 'paren' || openTok.value !== '(') {
        throw new Error(`Function "${tok.value}" requires parentheses, e.g. ${tok.value}(16).`);
      }
      depth++;
      if (depth > 24) throw new Error('Maximum parenthesis nesting depth exceeded.');
      const argVal = parseExpression();
      const closeTok = consume();
      if (!closeTok || closeTok.type !== 'paren' || closeTok.value !== ')') {
        throw new Error(`Missing closing ")" after ${tok.value}(...).`);
      }
      depth--;
      const computed = fn(argVal);
      if (!Number.isFinite(computed)) {
        throw new Error(`Math domain error in ${tok.value}(${argVal}).`);
      }
      return computed;
    }

    throw new Error('Unexpected token in expression.');
  }

  const result = parseExpression();
  if (cursor < tokens.length) {
    throw new Error('Unexpected trailing tokens in expression.');
  }
  if (!Number.isFinite(result)) {
    throw new Error('Result is not a finite number.');
  }
  return result;
}

function formatCalcResult(val: number): string {
  if (Number.isInteger(val)) return val.toLocaleString('en-US');
  return Number(val.toPrecision(12)).toString();
}

export async function handleUtilityCalcCommand(params: {
  command: string;
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ replyText: string }> {
  if (params.command === 'alive') {
    const dbStart = Date.now();
    let dbPingMs = 0;
    let dbOk = true;
    try {
      await db.execute(sql`SELECT 1`);
      dbPingMs = Date.now() - dbStart;
    } catch {
      dbOk = false;
    }
    const integration = await getIntegrationStatus(false).catch(() => null);
    const uptimeSec = Math.floor(process.uptime());
    const hrs = Math.floor(uptimeSec / 3600);
    const mins = Math.floor((uptimeSec % 3600) / 60);
    const secs = uptimeSec % 60;
    const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    return {
      replyText: formatBotCard({
        theme: 'utility',
        title: 'System Pulse & Runtime Health',
        statusBadge: dbOk ? 'ONLINE' : 'DEGRADED',
        lines: [
          `• Platform: <b>KRISH GROUP RANKING PRO</b> (<code>v${PLATFORM_VERSION}</code>)`,
          `• Bot Account: <b>${integration?.bot?.username ? `@${escapeHtml(integration.bot.username)}` : 'Verified Bot'}</b>`,
          `• PostgreSQL Latency: <b>${dbOk ? `${dbPingMs} ms` : 'Unavailable'}</b>`,
          `• Process Uptime: <b>${hrs}h ${mins}m ${secs}s</b> · RSS Memory: <b>${memMb} MB</b>`,
          `• Active Commands Registered: <b>${BOT_COMMAND_REGISTRY.length}</b>`,
        ],
        footer: `Runtime Node ${process.version}`,
      }),
    };
  }

  const expr = params.rawArgsText.trim();
  if (!expr) {
    return {
      replyText: formatBotCard({
        theme: 'utility',
        title:
          params.command === 'scientific'
            ? 'Scientific Calculator Usage'
            : 'Calculator Usage',
        statusBadge: 'HELP',
        lines: [
          `<b>Usage:</b> <code>/${params.command} &lt;expression&gt;</code>`,
          '<b>Supported Operators:</b> <code>+ - * / ^ % ( )</code>',
          '<b>Functions:</b> <code>sin cos tan asin acos atan sqrt cbrt log ln exp abs floor ceil round</code>',
          '<b>Constants:</b> <code>pi e tau</code>',
          '',
          '<b>Examples:</b>',
          '• <code>/calc (125 * 8) / 4 + 15^2</code>',
          '• <code>/scientific sqrt(144) + sin(pi / 2) * 10</code>',
        ],
      }),
    };
  }

  try {
    const val = evaluateSafeMathExpression(expr);
    return {
      replyText: formatBotCard({
        theme: 'utility',
        title:
          params.command === 'scientific' ? 'Scientific Calculation' : 'Calculator Result',
        statusBadge: 'VERIFIED',
        lines: [
          `• Expression: <code>${escapeHtml(expr)}</code>`,
          `• Result: <b><code>${escapeHtml(formatCalcResult(val))}</code></b>`,
          params.command === 'scientific'
            ? `• Precision Float: <code>${val}</code>`
            : '',
        ],
        footer: 'Safe zero-eval recursive math engine',
      }),
    };
  } catch (err) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Calculation Error',
        statusBadge: 'SYNTAX',
        lines: [
          `• Input: <code>${escapeHtml(expr)}</code>`,
          `• Reason: ${escapeHtml(err instanceof Error ? err.message : 'Invalid expression.')}`,
        ],
      }),
    };
  }
}

export const safeEvaluateMath = evaluateSafeMathExpression;

