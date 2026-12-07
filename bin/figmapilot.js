#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BASE_URL,
  HOME,
  LOG_FILE,
  VERSION,
  formatPairCode,
  isPaired,
  readToken,
} from '../bridge/config.js';
import { ensureBridge, health } from '../bridge/ensure.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const command = args[0] || 'help';

function printHelp() {
  process.stdout.write(
    `FigmaPilot ${VERSION} — AI navigator for Figma Desktop

Usage:
  figmapilot start            Start the local bridge in this terminal
  figmapilot status           Show bridge, plugin, and pairing state
  figmapilot pair             Create a fresh pairing code
  figmapilot stop             Stop the local bridge
  figmapilot doctor           Check Node, Figma, bridge, and plugin files
  figmapilot mcp              Run the stdio MCP server (used by AI clients)
  figmapilot help             This help

Data folder: ${HOME}
Log file:    ${LOG_FILE}
`,
  );
}

async function request(pathname, { method = 'POST', body } = {}) {
  await ensureBridge();
  const token = readToken();
  const response = await fetch(`${BASE_URL}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error?.message || `Bridge returned HTTP ${response.status}`);
  }
  return data;
}

async function start() {
  const running = await health();
  if (running) {
    process.stdout.write(`FigmaPilot bridge is already running at ${BASE_URL}\n`);
    return;
  }
  const child = spawn(process.execPath, [path.join(ROOT, 'bridge', 'server.js')], {
    stdio: 'inherit',
    env: process.env,
    cwd: ROOT,
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

async function status() {
  await ensureBridge();
  const healthData = await health();
  const detail = await request('/status', { method: 'GET' }).catch((error) => ({ error }));
  if (detail.error) {
    process.stdout.write(`Bridge: ${healthData ? 'online' : 'offline'}\n`);
    process.stdout.write(`Status error: ${detail.error.message}\n`);
    return;
  }
  const plugin = detail.plugin || {};
  process.stdout.write(
    [
      `FigmaPilot ${detail.version}`,
      `Bridge:  ${BASE_URL} (${healthData ? 'online' : 'offline'})`,
      `Plugin:  ${detail.pluginConnected ? 'connected' : 'not connected'}`,
      plugin.fileName ? `File:    ${plugin.fileName}` : null,
      plugin.pageName ? `Page:    ${plugin.pageName}` : null,
      `Paired:  ${detail.paired ? 'yes' : 'no'}`,
      `Queue:   ${detail.queued} queued / ${detail.pending} pending`,
      `Stats:   ${detail.commands} commands, ${detail.errors} errors`,
      detail.recent?.length ? `Last:    ${detail.recent.at(-1).tool} (${detail.recent.at(-1).ok ? 'ok' : 'error'})` : null,
      '',
    ]
      .filter(Boolean)
      .join('\n') + '\n',
  );
}

async function pair() {
  const data = await request('/pair/rotate');
  process.stdout.write(
    [
      '',
      `Pair code: ${formatPairCode(data.code)}`,
      `Expires:   ${new Date(data.expiresAt).toLocaleString()}`,
      '',
      'Open FigmaPilot in Figma and enter this code on the connection screen.',
      '',
    ].join('\n'),
  );
}

async function stop() {
  await request('/shutdown');
  process.stdout.write('FigmaPilot bridge stopped.\n');
}

async function doctor() {
  const checks = [];
  checks.push(['Node.js', process.version, true]);
  checks.push(['Project', ROOT, fs.existsSync(path.join(ROOT, 'plugin', 'manifest.json'))]);
  checks.push(['Data folder', HOME, fs.existsSync(HOME)]);
  checks.push(['Token', path.join(HOME, 'bridge-token'), Boolean(readToken())]);
  checks.push(['Paired', HOME, isPaired()]);

  const figmaCandidates = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Figma', 'Figma.exe') : null,
    'C:\\Program Files\\Figma\\Figma.exe',
  ].filter(Boolean);
  const figma = figmaCandidates.find((file) => fs.existsSync(file));
  checks.push(['Figma Desktop', figma || 'not found in the default locations', Boolean(figma)]);

  const bridge = await health().catch(() => null);
  checks.push(['Bridge', bridge ? BASE_URL : 'offline (will start on demand)', Boolean(bridge)]);
  checks.push(['Plugin connected', bridge?.pluginConnected ? 'yes' : 'no', Boolean(bridge?.pluginConnected)]);

  process.stdout.write(`\nFigmaPilot doctor ${VERSION}\n\n`);
  for (const [name, value, ok] of checks) {
    process.stdout.write(`${ok ? '✓' : '·'} ${name.padEnd(18)} ${value}\n`);
  }
  process.stdout.write(
    '\nIf the plugin is not connected: open Figma → Plugins → Development → FigmaPilot → Подключить.\n',
  );
}

async function main() {
  if (command === 'start') return start();
  if (command === 'status') return status();
  if (command === 'pair') return pair();
  if (command === 'stop') return stop();
  if (command === 'doctor') return doctor();
  if (command === 'mcp') {
    await import('../bridge/mcp-server.js');
    return;
  }
  if (command === 'help' || command === '--help' || command === '-h') return printHelp();
  process.stderr.write(`Unknown command: ${command}\n\n`);
  printHelp();
  process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`FigmaPilot: ${error.message}\n`);
  process.exitCode = 1;
});
