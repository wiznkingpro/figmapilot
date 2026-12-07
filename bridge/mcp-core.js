import readline from 'node:readline';
import { BASE_URL, VERSION, readToken } from './config.js';
import { ensureBridge } from './ensure.js';
import { PLAYBOOK, TOOL_BY_NAME, TOOL_REFERENCE, TOOLS } from './tools.js';

const PROTOCOL_VERSION = '2024-11-05';

function asText(value) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

export function createMcpServer({
  input = process.stdin,
  output = process.stdout,
  log = process.stderr,
  autoStartBridge = true,
} = {}) {
  let bridgePromise = null;
  let bridgeError = null;

  function ensureOnce() {
    if (!bridgePromise) {
      bridgePromise = ensureBridge({ quiet: true })
        .then((result) => {
          bridgeError = null;
          return result;
        })
        .catch((error) => {
          bridgeError = error;
          bridgePromise = null;
          throw error;
        });
    }
    return bridgePromise;
  }

  if (autoStartBridge) ensureOnce().catch(() => {});

  async function bridge(pathname, { method = 'POST', body, timeoutMs = 60_000 } = {}) {
    await ensureOnce();
    const token = readToken();
    if (!token) throw new Error('FigmaPilot bridge token is missing. Run "npm start" in the FigmaPilot folder.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${BASE_URL}${pathname}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || data.ok === false) {
        const info = data?.error || {};
        const error = new Error(info.message || `FigmaPilot bridge returned HTTP ${response.status}.`);
        error.code = info.code || `http_${response.status}`;
        error.details = info.details;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError') {
        const timeout = new Error('The FigmaPilot bridge did not respond in time.');
        timeout.code = 'bridge_timeout';
        throw timeout;
      }
      if (error instanceof TypeError && /fetch failed/i.test(error.message || '')) {
        const offline = new Error('The local FigmaPilot bridge is not reachable. Start it with "npm start".');
        offline.code = 'bridge_offline';
        throw offline;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function errorResult(error) {
    const code = error.code || 'tool_error';
    const message = error.message || String(error);
    return {
      content: [
        {
          type: 'text',
          text: `FigmaPilot error (${code}): ${message}${
            code === 'plugin_offline'
              ? '\n\nOpen Figma Desktop → Plugins → Development → FigmaPilot, then press "Подключить". Do not retry until the plugin shows "Подключено".'
              : ''
          }`,
        },
      ],
      isError: true,
    };
  }

  async function callTool(name, args) {
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Unknown FigmaPilot tool: ${name}` }],
        isError: true,
      };
    }
    try {
      const response = await bridge('/command', {
        body: {
          tool: name,
          args: args && typeof args === 'object' ? args : {},
          timeoutMs: tool.timeoutMs,
          wait: true,
        },
        timeoutMs: tool.timeoutMs + 20_000,
      });
      const result = response.result;

      if (name === 'figma_capture' && result && typeof result === 'object') {
        const content = [];
        const images = Array.isArray(result.images) ? result.images : [];
        for (const image of images.slice(0, 4)) {
          if (image.base64 && image.mimeType) {
            content.push({ type: 'image', data: image.base64, mimeType: image.mimeType });
          }
        }
        if (result.svg) content.push({ type: 'text', text: String(result.svg).slice(0, 200_000) });
        const meta = {
          ...result,
          images: images.map(({ base64, svg, ...rest }) => rest),
          svg: result.svg ? `[${String(result.svg).length} chars included below]` : undefined,
        };
        content.push({ type: 'text', text: asText(meta) });
        return { content };
      }

      return { content: [{ type: 'text', text: asText(result) }] };
    } catch (error) {
      return errorResult(error);
    }
  }

  function toolList() {
    return TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  }

  const RESOURCES = [
    {
      uri: 'figma://playbook',
      name: 'FigmaPilot operating protocol',
      title: 'FigmaPilot operating protocol',
      description: 'How to inspect, edit, verify, and stay safe inside a real Figma file.',
      mimeType: 'text/markdown',
    },
    {
      uri: 'figma://tool-reference',
      name: 'FigmaPilot tool and apply-op reference',
      title: 'FigmaPilot tool reference',
      description: 'All tools, apply op names, and id-chaining examples.',
      mimeType: 'text/markdown',
    },
  ];

  function resourceRead(uri) {
    if (uri === 'figma://playbook') return PLAYBOOK;
    if (uri === 'figma://tool-reference') return TOOL_REFERENCE;
    return null;
  }

  function makePrompt(name, args) {
    if (name !== 'design_in_figma') return null;
    const brief = String(args?.brief || '').trim() || 'Improve the selected design.';
    return {
      description: 'Run an inspect → plan → act → verify design task in Figma.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Work inside the open Figma file as a senior product designer.\n\nBrief:\n${brief}\n\nStart with figma_status and figma_scan. Check the existing design system before creating anything. Make a checkpoint before destructive work. Verify the result with figma_capture. Do not ask unnecessary questions; make a defensible design decision and mention it.`,
          },
        },
      ],
    };
  }

  function send(message) {
    output.write(`${JSON.stringify(message)}\n`);
  }

  function sendResult(id, result) {
    send({ jsonrpc: '2.0', id, result });
  }

  function sendError(id, code, message, data) {
    send({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  }

  async function handleMessage(message) {
    if (!message || message.jsonrpc !== '2.0') {
      sendError(null, -32600, 'Invalid JSON-RPC message.');
      return;
    }
    const { id, method, params } = message;
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');

    if (!method) {
      if (hasId) sendError(id, -32600, 'Missing method.');
      return;
    }

    if (method === 'initialize') {
      sendResult(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'figmapilot',
          title: 'FigmaPilot',
          version: VERSION,
        },
        instructions: PLAYBOOK,
      });
      return;
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;

    if (method === 'ping') {
      if (hasId) sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: toolList() });
      return;
    }

    if (method === 'tools/call') {
      const name = params?.name;
      if (!name) {
        sendError(id, -32602, 'tools/call requires a name.');
        return;
      }
      const result = await callTool(name, params?.arguments);
      sendResult(id, result);
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, { resources: RESOURCES });
      return;
    }

    if (method === 'resources/read') {
      const text = resourceRead(params?.uri);
      if (text === null) {
        sendError(id, -32602, `Unknown resource: ${params?.uri}`);
        return;
      }
      sendResult(id, {
        contents: [
          {
            uri: params.uri,
            mimeType: 'text/markdown',
            text,
          },
        ],
      });
      return;
    }

    if (method === 'prompts/list') {
      sendResult(id, {
        prompts: [
          {
            name: 'design_in_figma',
            title: 'Design in Figma',
            description: 'Inspect, plan, edit, and visually verify a design task.',
            arguments: [
              { name: 'brief', description: 'What the user wants in Figma.', required: true },
            ],
          },
        ],
      });
      return;
    }

    if (method === 'prompts/get') {
      const prompt = makePrompt(params?.name, params?.arguments);
      if (!prompt) {
        sendError(id, -32602, `Unknown prompt: ${params?.name}`);
        return;
      }
      sendResult(id, prompt);
      return;
    }

    if (method === 'logging/setLevel') {
      if (hasId) sendResult(id, {});
      return;
    }

    if (hasId) sendError(id, -32601, `Method not found: ${method}`);
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    if (!line.trim()) return;
    chain = chain
      .then(async () => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          sendError(null, -32700, 'Parse error.');
          return;
        }
        await handleMessage(message);
      })
      .catch((error) => {
        log.write(`FigmaPilot MCP error: ${error?.stack || error}\n`);
      });
  });

  return {
    readline: rl,
    bridgeError: () => bridgeError,
    async close() {
      rl.close();
      await chain.catch(() => {});
    },
  };
}
