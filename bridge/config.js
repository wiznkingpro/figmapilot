import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.0.0';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOST = process.env.FIGMAPILOT_HOST || '127.0.0.1';
export const PORT = Number(process.env.FIGMAPILOT_PORT || 3847);
export const BASE_URL = process.env.FIGMAPILOT_URL || `http://${HOST}:${PORT}`;
export const PLUGIN_TTL_MS = Math.max(500, Number(process.env.FIGMAPILOT_PLUGIN_TTL_MS || 30_000));

function defaultHome() {
  if (process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'FigmaPilot');
  return path.join(os.homedir(), '.figmapilot');
}

export const HOME = path.resolve(process.env.FIGMAPILOT_HOME || defaultHome());
export const TOKEN_FILE = path.join(HOME, 'bridge-token');
export const PAIR_FILE = path.join(HOME, 'pair-code.json');
export const PAIRED_FILE = path.join(HOME, 'paired');
export const PID_FILE = path.join(HOME, 'bridge.pid');
export const LOG_FILE = path.join(HOME, 'bridge.log');

export function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true });
}

export function readToken() {
  try {
    const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    return token || null;
  } catch {
    return null;
  }
}

export function writeToken(token) {
  ensureHome();
  fs.writeFileSync(TOKEN_FILE, token, { encoding: 'utf8', mode: 0o600 });
}

export function createToken() {
  const token = `fp_${crypto.randomBytes(24).toString('hex')}`;
  writeToken(token);
  return token;
}

export function readOrCreateToken() {
  return readToken() || createToken();
}

export function readPairCode() {
  try {
    return JSON.parse(fs.readFileSync(PAIR_FILE, 'utf8'));
  } catch {
    return null;
  }
}

export function writePairCode(code, ttlMs = 30 * 60 * 1000) {
  ensureHome();
  const data = { code, createdAt: Date.now(), expiresAt: Date.now() + ttlMs };
  fs.writeFileSync(PAIR_FILE, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  return data;
}

export function normalizePairCode(value) {
  return String(value || '').replace(/[^0-9]/g, '');
}

export function formatPairCode(code) {
  const digits = normalizePairCode(code);
  return digits.length === 6 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
}

export function isPaired() {
  return fs.existsSync(PAIRED_FILE);
}

export function markPaired() {
  ensureHome();
  fs.writeFileSync(PAIRED_FILE, new Date().toISOString(), 'utf8');
}
