import crypto from 'crypto';
import { EventEmitter } from 'events';
import { BOT_TOKEN } from './config.js';

// Global notification bus used to decouple trading/scanner logic from the
// Telegram layer (avoids circular imports). telegram.js subscribes to this
// to push messages to users/admin.
export const notifyBus = new EventEmitter();
notifyBus.setMaxListeners(50);

export function notify(chatId, text, extra) {
  notifyBus.emit('notify', { chatId: String(chatId), text, extra: extra || null });
}

const ENC_KEY = crypto.scryptSync(BOT_TOKEN, 'binance-ai-bot-static-salt', 32);
const ALGO = 'aes-256-gcm';

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decrypt(payload) {
  const buf = Buffer.from(payload, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const decipher = crypto.createDecipheriv(ALGO, ENC_KEY, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retry(fn, { attempts = 3, delayMs = 800, onError } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (onError) onError(err, i + 1);
      if (i < attempts - 1) await sleep(delayMs * (i + 1));
    }
  }
  throw lastErr;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function fmtNum(n, decimals = 2) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
  return Number(n).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function fmtPrice(n) {
  const num = Number(n);
  if (Number.isNaN(num)) return '-';
  if (num >= 100) return fmtNum(num, 2);
  if (num >= 1) return fmtNum(num, 4);
  return fmtNum(num, 6);
}

export function fmtPct(n, decimals = 2) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
  const sign = n > 0 ? '+' : '';
  return `${sign}${Number(n).toFixed(decimals)}%`;
}

export function fmtUsd(n) {
  const num = Number(n) || 0;
  const sign = num > 0 ? '+' : '';
  return `${sign}$${fmtNum(num, 2)}`;
}

export function maskKey(key) {
  if (!key || key.length < 8) return '****';
  return `${key.slice(0, 4)}${'*'.repeat(Math.max(4, key.length - 8))}${key.slice(-4)}`;
}

export function isValidBinanceKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9]{20,90}$/.test(key.trim());
}

export function roundStep(value, step) {
  if (!step || step <= 0) return value;
  const precision = Math.max(0, Math.round(-Math.log10(step)));
  const rounded = Math.floor(value / step) * step;
  return Number(rounded.toFixed(precision));
}

export function nowIso() {
  return new Date().toISOString();
}

export function bytesToMb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}
