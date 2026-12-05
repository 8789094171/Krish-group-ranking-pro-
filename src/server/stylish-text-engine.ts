/**
 * KRISH GROUP RANKING PRO — Global Premium Stylish Text & Typography Engine
 * Provides mathematical bold, sans-serif bold, italic, and royal Unicode decorations (♛ ✦ ✧ ❖ ◆ ◈ 👑 💎)
 * across all Telegram bot responses.
 */

export function toMathematicalBold(input: string): string {
  return String(input)
    .split('')
    .map((char) => {
      const code = char.charCodeAt(0);
      // A-Z
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d400 + (code - 65));
      // a-z
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d41a + (code - 97));
      // 0-9
      if (code >= 48 && code <= 57) return String.fromCodePoint(0x1d7ce + (code - 48));
      return char;
    })
    .join('');
}

export function toMathematicalItalic(input: string): string {
  return String(input)
    .split('')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d434 + (code - 65));
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d44e + (code - 97));
      return char;
    })
    .join('');
}

export function toSansSerifBold(input: string): string {
  return String(input)
    .split('')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d5d8 + (code - 65));
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d5f2 + (code - 97));
      if (code >= 48 && code <= 57) return String.fromCodePoint(0x1d7ec + (code - 48));
      return char;
    })
    .join('');
}

export function styleHeading(text: string): string {
  return `👑 <b>${toMathematicalBold(text)}</b> 💎`;
}

export function styleSubheading(text: string): string {
  return `✦ <i>${toMathematicalItalic(text)}</i> ✦`;
}

export function styleLabel(label: string, value: string): string {
  return `❖ <b>${toSansSerifBold(label)}:</b> <code>${value}</code>`;
}

export function styleCardFrame(title: string, content: string, status = 'SUCCESS'): string {
  const separator = '━━━━━━━━━━━━━━━━━━━━';
  return [
    '<blockquote>',
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `♛ <b>KRISH GROUP RANKING PRO</b> ✿`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    styleHeading(title),
    `<code>${separator}</code>`,
    content,
    `<code>${separator}</code>`,
    `◈ STATUS: <b>${status}</b> ◈`,
    '👑 <b>ROYAL GOLD &amp; NEON PURPLE ENGINE</b> 💎',
    '</blockquote>',
  ].join('\n');
}
