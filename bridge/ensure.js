import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BASE_URL, HOME, LOG_FILE, ensureHome, readToken } from './config.js';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.js');

async function health(timeoutMs = 1200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${BASE_URL}/health`, { signal: controller.signal });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.name === 'figmapilot-bridge' ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function ensureBridge({ timeoutMs = 10_000, quiet = false } = {}) {
  ensureHome();
  const existing = await health();
  if (existing) {
    if (!readToken()) throw new Error(`FigmaPilot bridge is running but ${path.join(HOME, 'bridge-token')} is missing.`);
    return { started: false, health: existing };
  }

  if (!quiet) {
    process.stderr.write(`FigmaPilot: starting local bridge on ${BASE_URL}\n`);
  }

  const log = fs.openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, [SERVER_PATH], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: process.env,
    cwd: path.dirname(path.dirname(SERVER_PATH)),
  });
  child.unref();
  fs.closeSync(log);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(250);
    const ready = await health();
    if (ready) {
      if (!readToken()) throw new Error('FigmaPilot bridge started but did not create a token.');
      return { started: true, health: ready };
    }
  }

  throw new Error(
    `Could not start the FigmaPilot bridge on ${BASE_URL}. Check ${LOG_FILE} or start it manually with "npm start".`,
  );
}

export { health };
