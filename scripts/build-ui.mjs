import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = path.join(root, 'plugin', 'ui.source.html');
const targetPath = path.join(root, 'plugin', 'ui.html');
const source = fs.readFileSync(sourcePath, 'utf8');

const style = source.match(/<style>([\s\S]*?)<\/style>/)?.[1];
const script = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const body = source.match(/<body>([\s\S]*?)<\/body>/)?.[1];
if (!style || !script || !body) throw new Error('ui.source.html is missing its style, script, or body block.');

const minStyle = style
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .replace(/\s*([{}:;,])\s*/g, '$1')
  .trim();

// Figma's plugin iframe rejects the full readable UI at ~32 KB. Keep the
// shipped HTML comfortably below that limit while preserving the source file.
const cleanBody = body.replace(/<script>[\s\S]*?<\/script>/, '').trim();
const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>FigmaPilot</title><style>${minStyle}</style></head><body>${cleanBody}<script>${script}</script></body></html>`;

const bytes = Buffer.byteLength(html);
if (bytes > 31_900) {
  throw new Error(`plugin/ui.html is ${bytes} bytes; Figma's inline UI limit is about 32 KB. Shrink ui.source.html.`);
}

fs.writeFileSync(targetPath, html);
console.log(`Built plugin/ui.html (${bytes} bytes) from ui.source.html`);
