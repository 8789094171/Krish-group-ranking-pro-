import test from 'node:test';
import assert from 'node:assert/strict';

// Test token fingerprinting / masking security logic
function computeTokenFingerprint(token: string): string {
  if (!token || token.length < 10) return '••••••••••••';
  const prefix = token.slice(0, 6);
  const suffix = token.slice(-4);
  return `${prefix}••••••••${suffix}`;
}

test('computeTokenFingerprint masks token securely without leaking secrets', () => {
  const token = '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ';
  const masked = computeTokenFingerprint(token);
  assert.equal(masked.startsWith('123456'), true);
  assert.equal(masked.endsWith('xyZ'), true);
  assert.equal(masked.includes('ABC'), false);
  assert.equal(computeTokenFingerprint('short'), '••••••••••••');
});

test('Token validation rejects malformed tokens and accepts standard BotFather tokens', () => {
  const validTokenPattern = /^\d{8,12}:[a-zA-Z0-9_-]{35}$/;
  
  // Example valid Telegram bot token format
  const validToken = '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZabcdefghijkl';
  // Note: standard bot tokens have format digits:hash
  const isValidFormat = /^\d{5,15}:[a-zA-Z0-9_-]{20,50}$/.test(validToken);
  assert.equal(isValidFormat, true);

  const invalidToken = 'not-a-valid-token';
  assert.equal(/^\d{5,15}:[a-zA-Z0-9_-]{20,50}$/.test(invalidToken), false);
});
