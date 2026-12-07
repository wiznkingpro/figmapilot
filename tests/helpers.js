import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

export function makeHome(prefix = 'figmapilot-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

export async function waitFor(check, { timeout = 8000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw lastError || new Error('Timed out waiting for condition');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function startBridge({ home, port, cwd, pluginTtlMs }) {
  const logPath = path.join(home, 'test-bridge.log');
  const outputFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, [path.join(cwd, 'bridge', 'server.js')], {
    cwd,
    env: {
      ...process.env,
      FIGMAPILOT_HOME: home,
      FIGMAPILOT_PORT: String(port),
      FIGMAPILOT_URL: `http://127.0.0.1:${port}`,
      ...(pluginTtlMs ? { FIGMAPILOT_PLUGIN_TTL_MS: String(pluginTtlMs) } : {}),
    },
    stdio: ['ignore', outputFd, outputFd],
  });
  fs.closeSync(outputFd);
  child.getOutput = () => {
    try {
      return fs.readFileSync(logPath, 'utf8');
    } catch {
      return '';
    }
  };
  return child;
}

export async function stopBridge(child, baseUrl, token) {
  if (!child || child.exitCode !== null) return;
  try {
    if (token) {
      await fetch(`${baseUrl}/shutdown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  } catch {
    // Fall through to kill.
  }
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(1500),
  ]);
  if (child.exitCode === null) child.kill();
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(1000),
  ]);
}

export async function health(baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/health`);
    return response.ok ? response.json() : null;
  } catch {
    return null;
  }
}

export async function pair(baseUrl, code = '') {
  const response = await fetch(`${baseUrl}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return { status: response.status, data: await response.json() };
}

export function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

export async function startMockPlugin({ baseUrl, token, onCommand }) {
  const stop = { value: false };
  const done = (async () => {
    while (!stop.value) {
      let response;
      try {
        response = await fetch(`${baseUrl}/poll?wait=800`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        await sleep(50);
        continue;
      }
      if (response.status === 401) throw new Error('Mock plugin unauthorized');
      if (!response.ok) {
        await sleep(100);
        continue;
      }
      let data;
      try {
        data = await response.json();
      } catch {
        continue;
      }
      for (const command of data.commands || []) {
        const result = await onCommand(command);
        await fetch(`${baseUrl}/result`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ id: command.id, ok: true, result }),
        });
      }
      await sleep(30);
    }
  })();
  done.catch(() => {});
  return {
    stop: async () => {
      stop.value = true;
      await Promise.race([done, sleep(1200)]);
    },
  };
}
