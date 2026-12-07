import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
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

function createHarness(input, output) {
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  output.on('data', (chunk) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(item.timer);
        item.resolve(message);
      }
    }
  });

  return {
    rpc(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP timeout for ${method}`));
        }, 15_000);
        pending.set(id, { resolve, reject, timer });
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
  };
}

test('MCP core exposes FigmaPilot tools, resources, and image results', async (t) => {
  const port = await freePort();
  const home = makeHome();
  const baseUrl = `http://127.0.0.1:${port}`;
  const bridge = startBridge({ home, port, cwd: ROOT, pluginTtlMs: 900 });
  let plugin;
  let server;
  t.after(async () => {
    if (server) await server.close();
    if (plugin) await plugin.stop();
    await stopBridge(bridge, baseUrl);
  });

  await waitFor(() => health(baseUrl));
  const pairing = await pair(baseUrl, '');
  const token = pairing.data.token;

  let sawStatus = false;
  let sawCapture = false;
  plugin = await startMockPlugin({
    baseUrl,
    token,
    onCommand: async (command) => {
      if (command.tool === 'figma_status') {
        sawStatus = true;
        return {
          fileName: 'MCP Test.fig',
          pageName: 'Canvas',
          editorType: 'figma',
          selection: [{ id: '1:2', name: 'Card', type: 'FRAME' }],
          pages: 1,
        };
      }
      if (command.tool === 'figma_capture') {
        sawCapture = true;
        return {
          format: 'PNG',
          targetCount: 1,
          images: [
            {
              nodeId: '1:2',
              name: 'Card',
              format: 'PNG',
              mimeType: 'image/png',
              width: 10,
              height: 10,
              base64: 'aGVsbG8=',
            },
          ],
        };
      }
      return { ok: true, tool: command.tool };
    },
  });
  await waitFor(async () => (await health(baseUrl)).pluginConnected);

  // Config is read at module load, so point it at the test bridge before importing.
  process.env.FIGMAPILOT_HOME = home;
  process.env.FIGMAPILOT_PORT = String(port);
  process.env.FIGMAPILOT_URL = baseUrl;
  const { createMcpServer } = await import(`../bridge/mcp-core.js?test=${Date.now()}`);
  const input = new PassThrough();
  const output = new PassThrough();
  server = createMcpServer({ input, output, autoStartBridge: true });
  const rpc = createHarness(input, output).rpc;

  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0.0' },
  });
  assert.equal(init.result.serverInfo.name, 'figmapilot');
  assert.match(init.result.instructions, /FigmaPilot operating protocol/);

  const list = await rpc('tools/list', {});
  const names = list.result.tools.map((tool) => tool.name);
  assert.ok(names.includes('figma_status'));
  assert.ok(names.includes('figma_apply'));
  assert.ok(names.includes('figma_capture'));
  assert.equal(names.length, 13);

  const status = await rpc('tools/call', {
    name: 'figma_status',
    arguments: {},
  });
  assert.equal(status.result.isError, undefined);
  assert.match(status.result.content[0].text, /MCP Test\.fig/);
  assert.ok(sawStatus);

  const capture = await rpc('tools/call', {
    name: 'figma_capture',
    arguments: { scope: 'selection' },
  });
  const image = capture.result.content.find((item) => item.type === 'image');
  assert.ok(image);
  assert.equal(image.data, 'aGVsbG8=');
  assert.equal(image.mimeType, 'image/png');
  assert.ok(sawCapture);

  const playbook = await rpc('resources/read', { uri: 'figma://playbook' });
  assert.match(playbook.result.contents[0].text, /Orient/);

  const prompt = await rpc('prompts/get', {
    name: 'design_in_figma',
    arguments: { brief: 'Make the card easier to scan' },
  });
  assert.match(prompt.result.messages[0].content.text, /easier to scan/);

  await plugin.stop();
  plugin = null;
  await sleep(1200);

  const offline = await rpc('tools/call', {
    name: 'figma_status',
    arguments: {},
  });
  assert.equal(offline.result.isError, true);
  assert.match(offline.result.content[0].text, /plugin_offline/);
  assert.match(offline.result.content[0].text, /Plugins/);
});
