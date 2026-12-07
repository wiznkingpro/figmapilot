import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authHeaders,
  freePort,
  health,
  makeHome,
  pair,
  sleep,
  startBridge,
  startMockPlugin,
  stopBridge,
  waitFor,
} from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('bridge pairs, queues commands, and returns plugin results', async (t) => {
  const port = await freePort();
  const home = makeHome();
  const baseUrl = `http://127.0.0.1:${port}`;
  const bridge = startBridge({ home, port, cwd: ROOT });
  let plugin;
  t.after(async () => {
    if (plugin) await plugin.stop();
    await stopBridge(bridge, baseUrl);
  });

  const ready = await waitFor(() => health(baseUrl));
  assert.equal(ready.name, 'figmapilot-bridge');
  assert.equal(ready.pluginConnected, false);
  assert.equal(ready.paired, false);

  const denied = await fetch(`${baseUrl}/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'figma_status', args: {} }),
  });
  assert.equal(denied.status, 401);

  const first = await pair(baseUrl, '');
  assert.equal(first.status, 200);
  assert.match(first.data.token, /^fp_/);
  const token = first.data.token;

  const offline = await fetch(`${baseUrl}/command`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ tool: 'figma_status', args: {} }),
  });
  assert.equal(offline.status, 409);
  assert.equal((await offline.json()).error.code, 'plugin_offline');

  const second = await pair(baseUrl, '');
  assert.equal(second.status, 401);
  assert.equal(second.data.error.code, 'pair_code_required');

  const rotated = await fetch(`${baseUrl}/pair/rotate`, {
    method: 'POST',
    headers: authHeaders(token),
    body: '{}',
  }).then((response) => response.json());
  assert.equal(rotated.ok, true);
  assert.match(String(rotated.code), /^\d{6}$/);

  const again = await pair(baseUrl, rotated.formatted);
  assert.equal(again.status, 200);
  assert.equal(again.data.token, token);

  const hello = await fetch(`${baseUrl}/hello`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ fileName: 'Test.fig', pageName: 'Page 1', editorType: 'figma' }),
  });
  assert.equal(hello.status, 200);

  plugin = await startMockPlugin({
    baseUrl,
    token,
    onCommand: async (command) => ({ echo: command.tool, args: command.args }),
  });

  await waitFor(async () => (await health(baseUrl)).pluginConnected);

  const commandResponse = await fetch(`${baseUrl}/command`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      tool: 'figma_scan',
      args: { depth: 2 },
      timeoutMs: 5000,
    }),
  });
  assert.equal(commandResponse.status, 200);
  const commandData = await commandResponse.json();
  assert.equal(commandData.ok, true);
  assert.deepEqual(commandData.result, { echo: 'figma_scan', args: { depth: 2 } });

  const statusResponse = await fetch(`${baseUrl}/status`, { headers: authHeaders(token) });
  const status = await statusResponse.json();
  assert.equal(status.ok, true);
  assert.equal(status.plugin.fileName, 'Test.fig');
  assert.ok(status.commands >= 1);
  assert.ok(status.results >= 1);

  const preflight = await fetch(`${baseUrl}/command`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'null',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
});

test('bridge rejects bad tokens and reports unknown endpoints', async (t) => {
  const port = await freePort();
  const home = makeHome();
  const baseUrl = `http://127.0.0.1:${port}`;
  const bridge = startBridge({ home, port, cwd: ROOT });
  t.after(() => stopBridge(bridge, baseUrl));
  await waitFor(() => health(baseUrl));

  const response = await fetch(`${baseUrl}/status`, {
    headers: { Authorization: 'Bearer not-the-token' },
  });
  assert.equal(response.status, 401);

  const missing = await fetch(`${baseUrl}/nope`);
  assert.equal(missing.status, 404);

  const { data } = await pair(baseUrl, '');
  const badCode = await pair(baseUrl, '999999');
  assert.equal(badCode.status, 401);
  assert.equal(badCode.data.error.code, 'pair_code_invalid');

  // Give the rate limiter a clean slate for this test only.
  await sleep(20);
  assert.ok(data.token);
});
