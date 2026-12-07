import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createMockFigma } from './mock-figma.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('plugin main works against a mock Figma document', async (t) => {
  const mock = createMockFigma();
  const { figma } = mock;
  figma.root.name = 'Mock file';
  figma.createFrame().name = 'Existing frame';

  const pending = new Map();
  let sequence = 0;
  figma.ui.postMessage = (message) => {
    if (message && message.id && pending.has(message.id)) {
      const { resolve, timer } = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(timer);
      resolve(message);
    }
  };

  const code = fs.readFileSync(path.join(ROOT, 'plugin', 'code.js'), 'utf8');
  const context = {
    figma,
    __html__: '<html></html>',
    console,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    Symbol,
  };
  vm.runInNewContext(code, context, { filename: 'code.js' });
  assert.equal(typeof figma.ui.onmessage, 'function');

  function call(tool, args = {}) {
    const id = `test_${++sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Plugin did not answer ${tool}`));
      }, 5000);
      pending.set(id, { resolve, timer });
      figma.ui.onmessage({ type: 'exec', id, tool, args });
    });
  }

  const status = await call('status');
  assert.equal(status.ok, true, JSON.stringify(status.error));
  assert.equal(status.result.fileName, 'Mock file');
  assert.equal(status.result.pageName, 'Page 1');
  assert.equal(status.result.editorType, 'figma');

  const scan = await call('scan', { depth: 3, maxNodes: 100 });
  assert.equal(scan.ok, true);
  assert.equal(scan.result.tree.length, 1);
  assert.equal(scan.result.scope, 'page');
  assert.ok(scan.result.hints.length > 0);

  const before = figma.currentPage.children.length;
  const applied = await call('apply', {
    ops: [
      {
        type: 'create_frame',
        name: 'Card',
        x: 10,
        y: 20,
        width: 320,
        height: 180,
        fill: '#FFFFFF',
        layout: { mode: 'VERTICAL', gap: 12, padding: 20 },
      },
      {
        type: 'create_text',
        parentId: '$0',
        name: 'Title',
        text: 'Card title',
        fontSize: 20,
        color: '#111111',
      },
      { type: 'set_fill', id: '$0', color: '#F8FAFC' },
    ],
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.result.failed, 0);
  assert.equal(applied.result.results.length, 3);
  assert.equal(applied.result.results[0].type, 'create_frame');
  assert.equal(applied.result.results[1].type, 'create_text');

  const card = mock.findNode(applied.result.results[0].nodeId);
  assert.ok(card);
  assert.equal(card.name, 'Card');
  assert.equal(card.layoutMode, 'VERTICAL');
  assert.equal(card.itemSpacing, 12);
  assert.equal(card.paddingTop, 20);
  assert.equal(card.children.length, 1);
  assert.equal(card.children[0].name, 'Title');
  assert.equal(card.children[0].characters, 'Card title');
  assert.equal(figma.currentPage.children.length, before + 1);

  const beforeDry = figma.currentPage.children.length;
  const dry = await call('apply', {
    dryRun: true,
    ops: [
      { type: 'create_frame', name: 'Dry frame', width: 100, height: 100 },
      { type: 'set_fill', id: '$0', color: '#000000' },
    ],
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.result.dryRun, true);
  assert.equal(figma.currentPage.children.length, beforeDry);
  assert.equal(dry.result.results[0].nodeId, 'planned:0');

  const capture = await call('capture', { nodeIds: [card.id], format: 'PNG' });
  assert.equal(capture.ok, true);
  assert.equal(capture.result.images.length, 1);
  assert.equal(capture.result.images[0].base64, 'UE5HAQID');

  const checkpoint = await call('checkpoint', {
    nodeIds: [card.id],
    label: 'Before test edit',
  });
  assert.equal(checkpoint.ok, true);
  assert.match(checkpoint.result.checkpointId, /^cp_/);
  const backupPage = figma.root.children.find((node) => node.name === 'FigmaPilot · Backups');
  assert.ok(backupPage);
  assert.equal(backupPage.children.length, 1);

  const renamed = await call('apply', {
    ops: [{ type: 'rename', id: card.id, name: 'Card renamed' }],
  });
  assert.equal(renamed.ok, true);

  const restored = await call('restore', { checkpointId: checkpoint.result.checkpointId });
  assert.equal(restored.ok, true);
  assert.equal(restored.result.restored, 1);
  assert.equal(restored.result.errors.length, 0);
  const restoredNode = mock.findNode(restored.result.nodes[0].newId);
  assert.ok(restoredNode);
  assert.equal(restoredNode.name, 'Card');
  assert.equal(restoredNode.children.length, 1);

  const listed = await call('list_checkpoints');
  assert.equal(listed.result.checkpoints.length, 1);
  assert.equal(listed.result.checkpoints[0].id, checkpoint.result.checkpointId);
});
