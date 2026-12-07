import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  BASE_URL,
  HOST,
  LOG_FILE,
  PAIR_FILE,
  PID_FILE,
  PLUGIN_TTL_MS,
  PORT,
  VERSION,
  ensureHome,
  formatPairCode,
  isPaired,
  markPaired,
  normalizePairCode,
  readOrCreateToken,
  readPairCode,
  writePairCode,
} from './config.js';

ensureHome();
const token = readOrCreateToken();

function freshPairCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

let pair = readPairCode();
if (!pair || pair.expiresAt < Date.now()) {
  pair = writePairCode(freshPairCode());
}

const state = {
  startedAt: Date.now(),
  lastSeen: 0,
  plugin: null,
  commands: 0,
  results: 0,
  errors: 0,
  recent: [],
  logs: [],
};

const queue = [];
const pending = new Map();
const pollWaiters = new Set();
const pairAttempts = new Map();

function log(level, message, meta = undefined) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    message,
    ...(meta === undefined ? {} : { meta }),
  };
  state.logs.push(entry);
  if (state.logs.length > 200) state.logs.shift();
  const line = `${entry.ts} ${level.toUpperCase()} ${message}${meta === undefined ? '' : ` ${JSON.stringify(meta)}`}\n`;
  try {
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // Logging must never take the bridge down.
  }
  if (level === 'error') process.stderr.write(line);
}

function pluginConnected() {
  return Date.now() - state.lastSeen < PLUGIN_TTL_MS;
}

function touchPlugin() {
  state.lastSeen = Date.now();
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    ...extraHeaders,
  });
  res.end(body);
}

function sendEmpty(res, statusCode = 204) {
  if (res.writableEnded) return;
  res.writeHead(statusCode, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end();
}

function readBody(req, limitBytes = 48 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        const err = new Error('Request body is too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function authorized(req) {
  const header = String(req.headers.authorization || '');
  const value = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!value) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireAuth(req, res) {
  if (authorized(req)) return true;
  sendJson(res, 401, {
    ok: false,
    error: {
      code: 'unauthorized',
      message: 'Pair the Figma plugin first. Run `npm run pair` to get a fresh pairing code.',
    },
  });
  return false;
}

function pairAllowedFrom(ip) {
  const now = Date.now();
  const record = pairAttempts.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > record.resetAt) {
    record.count = 0;
    record.resetAt = now + 60_000;
  }
  record.count += 1;
  pairAttempts.set(ip, record);
  return record.count <= 12;
}

function takeCommands(max = 4) {
  return queue.splice(0, Math.max(1, max));
}

function flushPollWaiters() {
  if (!queue.length) return;
  for (const waiter of [...pollWaiters]) {
    pollWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    const commands = takeCommands(4);
    sendJson(waiter.res, 200, { ok: true, commands });
    if (!queue.length) break;
  }
}

function enqueueCommand(tool, args, timeoutMs) {
  const id = `cmd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const command = {
    id,
    tool,
    args: args && typeof args === 'object' ? args : {},
    createdAt: Date.now(),
  };
  state.commands += 1;
  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      const index = queue.findIndex((item) => item.id === id);
      if (index >= 0) queue.splice(index, 1);
      state.errors += 1;
      resolve({
        ok: false,
        error: {
          code: 'timeout',
          message: `Figma did not answer "${tool}" within ${Math.round(timeoutMs / 1000)}s. Keep the FigmaPilot plugin window open and try again.`,
        },
      });
    }, timeoutMs);
    pending.set(id, { resolve, timer, command });
  });
  queue.push(command);
  flushPollWaiters();
  return { id, promise };
}

function settleCommand(body) {
  const item = pending.get(body.id);
  if (!item) return false;
  pending.delete(body.id);
  clearTimeout(item.timer);
  const index = queue.findIndex((c) => c.id === body.id);
  if (index >= 0) queue.splice(index, 1);
  const durationMs = Date.now() - item.command.createdAt;
  if (body.ok) state.results += 1;
  else state.errors += 1;
  state.recent.push({
    id: body.id,
    tool: item.command.tool,
    ok: Boolean(body.ok),
    durationMs,
    at: new Date().toISOString(),
    error: body.ok ? undefined : body.error?.message || String(body.error || 'unknown'),
  });
  if (state.recent.length > 30) state.recent.shift();
  item.resolve({
    ok: Boolean(body.ok),
    result: body.result,
    error: body.ok ? undefined : normalizeError(body.error),
    meta: body.meta,
  });
  return true;
}

function normalizeError(error) {
  if (!error) return { code: 'plugin_error', message: 'The Figma plugin returned an unknown error.' };
  if (typeof error === 'string') return { code: 'plugin_error', message: error };
  return {
    code: error.code || 'plugin_error',
    message: error.message || String(error),
    ...(error.details === undefined ? {} : { details: error.details }),
  };
}

function offlineResponse(res, tool) {
  sendJson(res, 409, {
    ok: false,
    error: {
      code: 'plugin_offline',
      message:
        'The FigmaPilot plugin is not connected. Open Figma Desktop, run Plugins → Development → FigmaPilot, and press "Подключить". Keep the plugin window open while the agent works.',
      tool,
    },
  });
}

const STATUS_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FigmaPilot bridge</title>
<style>
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0e14;color:#eef2ff;font:15px/1.5 ui-sans-serif,system-ui,sans-serif}
.card{width:min(560px,90vw);padding:32px;border:1px solid #262d3d;border-radius:20px;background:linear-gradient(145deg,#121725,#0d111b);box-shadow:0 20px 80px #0008}
.logo{display:flex;align-items:center;gap:12px;font-weight:700;font-size:20px}.dot{width:9px;height:9px;border-radius:50%;background:#b6f36a;box-shadow:0 0 14px #b6f36a}
h1{font-size:28px;margin:22px 0 6px}p{color:#9aa7bd;margin:6px 0}code{background:#1a2130;padding:2px 6px;border-radius:6px;color:#dbe5ff}
.row{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid #202738}.muted{color:#7e8ba2}.ok{color:#b6f36a}
</style></head><body><main class="card">
<div class="logo"><span class="dot"></span> FigmaPilot <span class="muted" style="font-weight:400;font-size:13px">bridge ${VERSION}</span></div>
<h1>Локальный мост работает</h1>
<p>Откройте Figma Desktop → <b>Plugins → Development → FigmaPilot</b> и нажмите «Подключить».</p>
<div class="row"><span>Плагин</span><b id="plugin" class="muted">проверяю…</b></div>
<div class="row"><span>Порт</span><code>${PORT}</code></div>
<div class="row"><span>Пейринг</span><b>${isPaired() ? 'настроен' : 'первый запуск — код не нужен'}</b></div>
<p class="muted" style="margin-top:18px">Это окно можно закрыть. Не закрывайте окно плагина в Figma, пока работает агент.</p>
</main><script>
fetch('/health').then(r=>r.json()).then(h=>{const el=document.getElementById('plugin');el.textContent=h.pluginConnected?'подключён':'ждёт подключения';el.className=h.pluginConnected?'ok':'muted'}).catch(()=>{});
</script></body></html>`;

async function handle(req, res) {
  const url = new URL(req.url || '/', BASE_URL);
  const ip = req.socket.remoteAddress || 'local';

  if (req.method === 'OPTIONS') return sendEmpty(res);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    return res.end(STATUS_HTML);
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      name: 'figmapilot-bridge',
      version: VERSION,
      uptimeMs: Date.now() - state.startedAt,
      pluginConnected: pluginConnected(),
      paired: isPaired(),
      pairRequired: isPaired(),
      queued: queue.length,
      pending: pending.size,
      commands: state.commands,
      results: state.results,
    });
  }

  if (req.method === 'POST' && url.pathname === '/pair') {
    if (!pairAllowedFrom(ip)) {
      return sendJson(res, 429, {
        ok: false,
        error: { code: 'too_many_attempts', message: 'Too many pairing attempts. Wait a minute and try again.' },
      });
    }
    const body = await readBody(req, 64 * 1024);
    const code = normalizePairCode(body.code);
    const current = readPairCode();
    const codeValid = Boolean(current && current.expiresAt > Date.now() && code && current.code === code);
    const firstRun = !isPaired();

    if (!firstRun && !codeValid) {
      return sendJson(res, 401, {
        ok: false,
        error: {
          code: code ? 'pair_code_invalid' : 'pair_code_required',
          message: code
            ? 'The pairing code is invalid or expired. Run `npm run pair` in the FigmaPilot folder to get a new one.'
            : 'This bridge has already been paired. Enter the pairing code from `npm run pair`.',
        },
      });
    }

    if (!firstRun || codeValid) {
      pair = writePairCode(freshPairCode());
      log('info', 'A Figma client paired with the bridge');
    }
    markPaired();
    return sendJson(res, 200, { ok: true, token, paired: true, version: VERSION });
  }

  if (req.method === 'POST' && url.pathname === '/pair/rotate') {
    if (!requireAuth(req, res)) return;
    pair = writePairCode(freshPairCode());
    log('info', 'Pairing code rotated');
    return sendJson(res, 200, {
      ok: true,
      code: pair.code,
      formatted: formatPairCode(pair.code),
      expiresAt: pair.expiresAt,
    });
  }

  if (req.method === 'POST' && url.pathname === '/hello') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req, 256 * 1024);
    touchPlugin();
    state.plugin = {
      fileName: cleanText(body.fileName, 160),
      fileKey: cleanText(body.fileKey, 120),
      editorType: cleanText(body.editorType, 40),
      pageName: cleanText(body.pageName, 160),
      pageId: cleanText(body.pageId, 40),
      pluginVersion: cleanText(body.pluginVersion, 40),
      userName: cleanText(body.userName, 120),
      connectedAt: state.plugin?.connectedAt || new Date().toISOString(),
      lastHelloAt: new Date().toISOString(),
    };
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/poll') {
    if (!requireAuth(req, res)) return;
    touchPlugin();
    const waitMs = Math.min(25_000, Math.max(0, Number(url.searchParams.get('wait') || 20_000)));
    if (queue.length) {
      return sendJson(res, 200, { ok: true, commands: takeCommands(4) });
    }
    if (waitMs === 0) return sendJson(res, 200, { ok: true, commands: [] });
    const waiter = { res, timer: null };
    waiter.timer = setTimeout(() => {
      pollWaiters.delete(waiter);
      touchPlugin();
      sendJson(res, 200, { ok: true, commands: [] });
    }, waitMs);
    pollWaiters.add(waiter);
    res.on('close', () => {
      if (res.writableEnded) return;
      pollWaiters.delete(waiter);
      clearTimeout(waiter.timer);
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/result') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req, 48 * 1024 * 1024);
    touchPlugin();
    const known = settleCommand(body);
    return sendJson(res, 200, { ok: true, accepted: known });
  }

  if (req.method === 'POST' && url.pathname === '/command') {
    if (!requireAuth(req, res)) return;
    const body = await readBody(req, 8 * 1024 * 1024);
    const tool = cleanText(body.tool, 80);
    if (!tool) {
      return sendJson(res, 400, {
        ok: false,
        error: { code: 'bad_request', message: '`tool` is required.' },
      });
    }
    if (!pluginConnected() && !body.queueIfOffline) return offlineResponse(res, tool);
    const timeoutMs = Math.min(180_000, Math.max(1_000, Number(body.timeoutMs || 45_000)));
    const { id, promise } = enqueueCommand(tool, body.args, timeoutMs);
    log('info', `Queued ${tool}`, { id, timeoutMs });
    if (body.wait === false) return sendJson(res, 202, { ok: true, id, queued: true });

    const settled = await promise;
    if (!settled.ok) {
      return sendJson(res, settled.error?.code === 'timeout' ? 504 : 502, {
        ok: false,
        id,
        error: settled.error,
      });
    }
    return sendJson(res, 200, { ok: true, id, result: settled.result, meta: settled.meta });
  }

  if (req.method === 'GET' && url.pathname === '/status') {
    if (!requireAuth(req, res)) return;
    return sendJson(res, 200, {
      ok: true,
      version: VERSION,
      uptimeMs: Date.now() - state.startedAt,
      pluginConnected: pluginConnected(),
      plugin: state.plugin,
      paired: isPaired(),
      queued: queue.length,
      pending: pending.size,
      commands: state.commands,
      results: state.results,
      errors: state.errors,
      recent: state.recent.slice(-10),
      logs: state.logs.slice(-15),
    });
  }

  if (req.method === 'POST' && url.pathname === '/shutdown') {
    if (!requireAuth(req, res)) return;
    sendJson(res, 200, { ok: true, stopping: true });
    setTimeout(() => shutdown('shutdown request'), 50);
    return;
  }

  sendJson(res, 404, {
    ok: false,
    error: { code: 'not_found', message: `Unknown endpoint: ${req.method} ${url.pathname}` },
  });
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    state.errors += 1;
    log('error', `Request failed: ${error.message}`);
    sendJson(res, error.statusCode || 500, {
      ok: false,
      error: { code: 'bridge_error', message: error.message },
    });
  });
});

server.on('error', async (error) => {
  if (error.code === 'EADDRINUSE') {
    try {
      const response = await fetch(`${BASE_URL}/health`);
      const health = await response.json();
      if (health.name === 'figmapilot-bridge') {
        log('info', 'Bridge is already running; this process will exit.');
        process.exit(0);
      }
    } catch {
      // Fall through to the clear error below.
    }
    log('error', `Port ${PORT} is busy with another application.`);
    process.exit(1);
    return;
  }
  log('error', `Server error: ${error.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  ensureHome();
  fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
  log('info', `Bridge listening on ${BASE_URL}`);
  process.stdout.write(
    [
      '',
      '  FigmaPilot bridge',
      `  Bridge:    ${BASE_URL}`,
      `  Pair code: ${formatPairCode(pair.code)}  (${isPaired() ? 'needed only for a new client' : 'first run: not required'})`,
      `  Data:      ${path.dirname(LOG_FILE)}`,
      '',
      '  Next: Figma Desktop → Plugins → Development → FigmaPilot → Подключить',
      '',
    ].join('\n'),
  );
});

let shuttingDown = false;
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', `Bridge stopping (${reason})`);
  for (const waiter of pollWaiters) clearTimeout(waiter.timer);
  pollWaiters.clear();
  for (const [, item] of pending) {
    clearTimeout(item.timer);
    item.resolve({
      ok: false,
      error: { code: 'bridge_stopped', message: 'The FigmaPilot bridge stopped before Figma replied.' },
    });
  }
  pending.clear();
  server.close(() => {
    try {
      if (fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(PID_FILE);
    } catch {
      // Ignore stale pid cleanup.
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
