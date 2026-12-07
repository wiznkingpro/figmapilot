import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../bridge/tools.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Figma plugin manifest is valid and permits only the local bridge', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin', 'manifest.json'), 'utf8'));
  assert.equal(manifest.name, 'FigmaPilot');
  assert.equal(manifest.main, 'code.js');
  assert.equal(manifest.ui, 'ui.html');
  assert.deepEqual(manifest.editorType, ['figma']);
  assert.equal(manifest.documentAccess, 'dynamic-page');
  assert.deepEqual(manifest.networkAccess.allowedDomains, ['http://localhost:3847']);
  assert.deepEqual(manifest.networkAccess.devAllowedDomains, ['http://localhost:3847']);
  assert.ok(manifest.networkAccess.reasoning.length > 20);
  assert.ok(fs.existsSync(path.join(ROOT, 'plugin', 'code.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'plugin', 'ui.html')));
});

test('plugin main and UI parse as JavaScript', () => {
  const main = fs.readFileSync(path.join(ROOT, 'plugin', 'code.js'), 'utf8');
  assert.doesNotThrow(() => new Function(main));

  const ui = fs.readFileSync(path.join(ROOT, 'plugin', 'ui.html'), 'utf8');
  const match = ui.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'UI must contain an inline script');
  assert.doesNotThrow(() => new Function(match[1]));
  assert.match(ui, /FigmaPilot/);
  assert.match(ui, /localhost:3847/);
});

test('tool names and schemas are coherent', () => {
  assert.equal(TOOLS.length, 13);
  const names = new Set();
  for (const tool of TOOLS) {
    assert.match(tool.name, /^figma_/);
    assert.ok(!names.has(tool.name), `duplicate tool: ${tool.name}`);
    names.add(tool.name);
    assert.ok(tool.description.length > 40);
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.timeoutMs >= 10_000);
  }
  const apply = TOOLS.find((tool) => tool.name === 'figma_apply');
  assert.ok(apply.inputSchema.properties.ops);
  assert.ok(apply.inputSchema.properties.dryRun);
});

test('DSH bundle is complete and points at this checkout', () => {
  const bundle = path.join(ROOT, 'dsh-bundle');
  const pkg = JSON.parse(fs.readFileSync(path.join(bundle, 'package.json'), 'utf8'));
  assert.ok(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(pkg.exports['./locale/*.json']);
  assert.ok(pkg.exports['./icon']);
  const patchPath = fs.existsSync(path.join(bundle, 'cordis.patch.yml'))
    ? path.join(bundle, 'cordis.patch.yml')
    : path.join(bundle, 'cordis.patch.example.yml');
  assert.ok(fs.existsSync(patchPath));
  assert.ok(fs.existsSync(path.join(bundle, 'cordis.patch.example.yml')));
  assert.ok(fs.existsSync(path.join(bundle, 'locale', 'en.json')));
  assert.ok(fs.existsSync(path.join(bundle, 'locale', 'ru.json')));
  assert.ok(fs.existsSync(path.join(bundle, 'docs', 'DETAIL.md')));
  assert.ok(fs.existsSync(path.join(bundle, 'docs', 'preview.svg')));
  assert.ok(fs.existsSync(path.join(bundle, 'icon.svg')));

  const patch = fs.readFileSync(patchPath, 'utf8');
  assert.match(patch, /serverName: figmapilot/);
  assert.match(patch, /transport: stdio/);
  assert.ok(patch.includes('bridge/mcp-server.js'));

  const en = JSON.parse(fs.readFileSync(path.join(bundle, 'locale', 'en.json'), 'utf8'));
  const ru = JSON.parse(fs.readFileSync(path.join(bundle, 'locale', 'ru.json'), 'utf8'));
  assert.match(en.meta.title, /FigmaPilot/);
  assert.match(ru.meta.title, /FigmaPilot/);
  assert.equal(en.meta.detail, 'docs/DETAIL.md');
});
