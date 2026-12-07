// FigmaPilot — plugin main thread.
// The UI owns the network connection to the local bridge; this thread owns the Figma document.

const PLUGIN_VERSION = '1.0.0';
const CHECKPOINT_KEY = 'figmapilot.checkpoints.v1';
const BACKUP_PAGE_NAME = 'FigmaPilot · Backups';
const MAX_CHECKPOINTS = 5;
const MAX_CHECKPOINT_NODES = 80;

figma.showUI(__html__, {
  width: 380,
  height: 604,
  themeColors: true,
  title: 'FigmaPilot',
});

function post(message) {
  figma.ui.postMessage(message);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clean(value, max = 240) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

function safeGet(node, property, fallback = undefined) {
  try {
    const value = node?.[property];
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function isPlanned(id) {
  return typeof id === 'string' && id.startsWith('planned:');
}

function isNodeLike(value) {
  return value && typeof value === 'object' && typeof value.type === 'string' && typeof value.id === 'string';
}

function typeOf(node) {
  return node?.type || 'UNKNOWN';
}

function nodeName(node) {
  return clean(node?.name || typeOf(node), 160);
}

function boundsOf(node) {
  try {
    const box = node.absoluteBoundingBox;
    if (box) return { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
  } catch {
    // Fall back to local geometry.
  }
  return {
    x: round(node?.x || 0),
    y: round(node?.y || 0),
    width: round(node?.width || 0),
    height: round(node?.height || 0),
  };
}

function pageOf(node) {
  let current = node;
  while (current && current.type !== 'PAGE') current = current.parent;
  return current || null;
}

function isOnCurrentPage(node) {
  return pageOf(node)?.id === figma.currentPage.id;
}

function hasChildren(node) {
  return Boolean(node) && 'children' in node && Array.isArray(node.children);
}

function shouldDescend(node, includeInstances) {
  if (!hasChildren(node)) return false;
  if (node.type === 'INSTANCE' && !includeInstances) return false;
  return ['PAGE', 'FRAME', 'GROUP', 'SECTION', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'BOOLEAN_OPERATION'].includes(node.type);
}

async function getNode(id, { required = true } = {}) {
  if (isPlanned(id)) return null;
  if (!id || typeof id !== 'string') {
    if (required) throw new Error('A Figma node id is required.');
    return null;
  }
  let node = null;
  try {
    node = figma.getNodeByIdAsync ? await figma.getNodeByIdAsync(id) : figma.getNodeById(id);
  } catch {
    node = null;
  }
  if ((!node || node.removed) && required) {
    throw new Error(`Node "${id}" was not found. It may have been deleted or belong to another file.`);
  }
  return node && !node.removed ? node : null;
}

function requireNode(node, id) {
  if (!node) throw new Error(`Node "${id}" was not found.`);
  return node;
}

async function loadPageFor(node) {
  if (!node) return;
  const page = pageOf(node);
  if (page && page.id !== figma.currentPage.id && typeof figma.setCurrentPageAsync === 'function') {
    await figma.setCurrentPageAsync(page);
  }
}

// ---------------------------------------------------------------------------
// Color and paint helpers
// ---------------------------------------------------------------------------

const NAMED_COLORS = {
  white: '#FFFFFF',
  black: '#000000',
  transparent: '#00000000',
  red: '#EF4444',
  green: '#22C55E',
  blue: '#3B82F6',
  gray: '#9CA3AF',
  grey: '#9CA3AF',
  yellow: '#FACC15',
  orange: '#F97316',
  purple: '#8B5CF6',
  pink: '#EC4899',
};

function parseColor(input, fallback = '#000000') {
  let value = input;
  if (value === undefined || value === null || value === '') value = fallback;
  if (typeof value === 'object') {
    const r = Number(value.r ?? 0);
    const g = Number(value.g ?? 0);
    const b = Number(value.b ?? 0);
    const a = Number(value.a ?? 1);
    const scale = r > 1 || g > 1 || b > 1 ? 255 : 1;
    return { r: clamp(r / scale, 0, 1), g: clamp(g / scale, 0, 1), b: clamp(b / scale, 0, 1), a: clamp(a, 0, 1) };
  }
  value = String(value).trim().toLowerCase();
  if (value === 'none' || value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (NAMED_COLORS[value]) value = NAMED_COLORS[value].toLowerCase();
  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(',').map((part) => Number(part.trim()));
    return {
      r: clamp(parts[0] / 255, 0, 1),
      g: clamp(parts[1] / 255, 0, 1),
      b: clamp(parts[2] / 255, 0, 1),
      a: clamp(parts[3] ?? 1, 0, 1),
    };
  }
  let hex = value.replace(/^#/, '');
  if (hex.length === 3 || hex.length === 4) hex = hex.split('').map((char) => char + char).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) return parseColor(fallback, '#000000');
  return {
    r: parseInt(hex.slice(0, 2), 16) / 255,
    g: parseInt(hex.slice(2, 4), 16) / 255,
    b: parseInt(hex.slice(4, 6), 16) / 255,
    a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

function colorHex(color) {
  if (!color) return null;
  const channel = (value) => Math.round(clamp(value, 0, 1) * 255).toString(16).padStart(2, '0');
  const hex = `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`.toUpperCase();
  return color.a !== undefined && color.a < 1 ? `${hex}${channel(color.a).toUpperCase()}` : hex;
}

function solidPaint(color, opacity = undefined) {
  const parsed = parseColor(color);
  return {
    type: 'SOLID',
    color: { r: parsed.r, g: parsed.g, b: parsed.b },
    opacity: opacity === undefined ? parsed.a : clamp(Number(opacity), 0, 1),
  };
}

function summarizePaint(paint) {
  if (!paint || paint.visible === false) return null;
  if (paint.type === 'SOLID') {
    return {
      type: 'SOLID',
      color: colorHex(paint.color),
      ...(paint.opacity !== undefined && paint.opacity < 1 ? { opacity: round(paint.opacity, 3) } : {}),
    };
  }
  if (paint.type?.startsWith('GRADIENT')) {
    return {
      type: paint.type,
      stops: (paint.gradientStops || []).slice(0, 8).map((stop) => ({
        color: colorHex(stop.color),
        position: round(stop.position, 3),
      })),
    };
  }
  if (paint.type === 'IMAGE') {
    return { type: 'IMAGE', scaleMode: paint.scaleMode, ...(paint.imageHash ? { imageHash: paint.imageHash } : {}) };
  }
  return { type: paint.type || 'UNKNOWN' };
}

function summarizePaints(paints) {
  if (!Array.isArray(paints)) return null;
  const visible = paints.filter((paint) => paint.visible !== false).slice(0, 6).map(summarizePaint).filter(Boolean);
  return visible.length ? visible : [];
}

function paintList(value, fallback = '#E5E7EB') {
  if (value === null || value === 'none' || value === false) return [];
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? solidPaint(item) : item));
  if (typeof value === 'object' && value.type) return [value];
  return [solidPaint(value ?? fallback)];
}

// ---------------------------------------------------------------------------
// Compact node summaries
// ---------------------------------------------------------------------------

function layoutOf(node) {
  if (!('layoutMode' in node) || node.layoutMode === 'NONE') return null;
  const layout = {
    mode: node.layoutMode,
    gap: round(node.itemSpacing || 0),
    padding: {
      top: round(node.paddingTop || 0),
      right: round(node.paddingRight || 0),
      bottom: round(node.paddingBottom || 0),
      left: round(node.paddingLeft || 0),
    },
    primaryAlign: node.primaryAxisAlignItems,
    counterAlign: node.counterAxisAlignItems,
    primarySizing: node.primaryAxisSizingMode,
    counterSizing: node.counterAxisSizingMode,
  };
  if ('layoutWrap' in node && node.layoutWrap !== 'NO_WRAP') layout.wrap = node.layoutWrap;
  return layout;
}

function textOf(node) {
  if (node.type !== 'TEXT') return null;
  const characters = typeof node.characters === 'string' ? node.characters : '';
  const font = node.fontName && node.fontName !== figma.mixed ? node.fontName : null;
  return {
    characters: characters.slice(0, 140),
    ...(characters.length > 140 ? { truncated: true } : {}),
    fontSize: node.fontSize === figma.mixed ? 'mixed' : node.fontSize,
    fontFamily: font?.family || 'mixed',
    fontStyle: font?.style || 'mixed',
    align: node.textAlignHorizontal,
    autoResize: node.textAutoResize,
  };
}

function baseSummary(node) {
  const bounds = boundsOf(node);
  const summary = {
    id: node.id,
    name: nodeName(node),
    type: node.type,
    visible: node.visible !== false,
    bounds,
  };
  if (node.locked) summary.locked = true;
  if (node.opacity !== undefined && node.opacity < 1) summary.opacity = round(node.opacity, 3);
  if ('cornerRadius' in node && node.cornerRadius !== figma.mixed && node.cornerRadius) {
    summary.radius = round(node.cornerRadius);
  }
  const fills = summarizePaints(safeGet(node, 'fills'));
  if (fills && fills.length) summary.fills = fills;
  const strokes = safeGet(node, 'strokes');
  if (Array.isArray(strokes) && strokes.length) {
    summary.strokes = { count: strokes.length, weight: round(safeGet(node, 'strokeWeight', 1)), align: safeGet(node, 'strokeAlign', 'INSIDE') };
  }
  const effects = safeGet(node, 'effects');
  if (Array.isArray(effects) && effects.some((effect) => effect.visible !== false)) {
    summary.effects = effects.filter((effect) => effect.visible !== false).length;
  }
  const layout = layoutOf(node);
  if (layout) summary.layout = layout;
  const text = textOf(node);
  if (text) summary.text = text;
  if (node.type === 'INSTANCE') {
    summary.componentId = node.componentId || null;
    summary.instance = true;
  }
  if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
    summary.component = true;
    if (node.description) summary.description = clean(node.description, 200);
  }
  if (hasChildren(node)) summary.childCount = node.children.length;
  return summary;
}

function makeTree(rootNodes, options) {
  const maxDepth = options.depth;
  const maxNodes = options.maxNodes;
  const includeHidden = options.includeHidden;
  const includeInstances = options.includeInstances;
  const counts = {};
  let visited = 0;
  let truncated = false;

  function walk(node, depth) {
    if (visited >= maxNodes) {
      truncated = true;
      return null;
    }
    if (!includeHidden && node.visible === false) return null;
    visited += 1;
    counts[node.type] = (counts[node.type] || 0) + 1;
    const item = baseSummary(node);
    if (depth < maxDepth && shouldDescend(node, includeInstances)) {
      const children = [];
      for (const child of node.children) {
        const childItem = walk(child, depth + 1);
        if (childItem) children.push(childItem);
        if (truncated) break;
      }
      if (children.length) item.children = children;
    }
    return item;
  }

  const tree = [];
  for (const node of rootNodes) {
    const item = walk(node, 0);
    if (item) tree.push(item);
    if (truncated) break;
  }

  return { tree, counts, visited, truncated };
}

// ---------------------------------------------------------------------------
// Status, scan, find, inspect
// ---------------------------------------------------------------------------

function selectionSummary() {
  return figma.currentPage.selection.map((node) => ({
    id: node.id,
    name: nodeName(node),
    type: node.type,
  }));
}

async function documentMeta() {
  let userName = '';
  try {
    userName = figma.currentUser?.name || '';
  } catch {
    userName = '';
  }
  return {
    fileName: clean(figma.root.name, 160),
    fileKey: figma.fileKey || null,
    editorType: figma.editorType,
    pageName: clean(figma.currentPage.name, 160),
    pageId: figma.currentPage.id,
    pages: figma.root.children.length,
    userName,
    pluginVersion: PLUGIN_VERSION,
    selection: selectionSummary(),
  };
}

async function toolStatus() {
  const meta = await documentMeta();
  return {
    ...meta,
    viewport: {
      center: { x: round(figma.viewport.center.x), y: round(figma.viewport.center.y) },
      zoom: round(figma.viewport.zoom, 3),
    },
    timestamp: new Date().toISOString(),
  };
}

async function localStyleCounts() {
  try {
    const [paint, text, effect] = await Promise.all([
      typeof figma.getLocalPaintStylesAsync === 'function' ? figma.getLocalPaintStylesAsync() : figma.getLocalPaintStyles(),
      typeof figma.getLocalTextStylesAsync === 'function' ? figma.getLocalTextStylesAsync() : figma.getLocalTextStyles(),
      typeof figma.getLocalEffectStylesAsync === 'function' ? figma.getLocalEffectStylesAsync() : figma.getLocalEffectStyles(),
    ]);
    return { paint: paint.length, text: text.length, effect: effect.length };
  } catch {
    return { paint: 0, text: 0, effect: 0 };
  }
}

async function toolScan(args = {}) {
  const depth = clamp(Number(args.depth || 4), 1, 8);
  const maxNodes = clamp(Number(args.maxNodes || 500), 20, 2000);
  let roots = [];
  let scope = args.nodeId ? 'node' : args.scope === 'selection' ? 'selection' : 'page';

  if (args.nodeId) {
    const node = requireNode(await getNode(args.nodeId), args.nodeId);
    roots = [node];
    scope = 'node';
  } else if (scope === 'selection') {
    roots = [...figma.currentPage.selection];
  } else {
    roots = [...figma.currentPage.children];
  }

  const result = makeTree(roots, {
    depth,
    maxNodes,
    includeHidden: Boolean(args.includeHidden),
    includeInstances: Boolean(args.includeInstances),
  });
  const styles = await localStyleCounts();
  const selection = selectionSummary();
  const topFrames = result.counts.FRAME || 0;
  const componentCount = (result.counts.COMPONENT || 0) + (result.counts.COMPONENT_SET || 0);
  const instanceCount = result.counts.INSTANCE || 0;
  const textCount = result.counts.TEXT || 0;

  const hints = [];
  const nextSuggestedTools = [];
  if (scope === 'selection' && !roots.length) {
    hints.push('Nothing is selected. Scan the page or find a specific frame first.');
    nextSuggestedTools.push('figma_scan', 'figma_find', 'figma_capture');
  }
  if (!roots.length) hints.push('The current page is empty.');
  if (result.truncated) hints.push(`The tree was truncated at ${maxNodes} nodes. Scan a specific frame with a nodeId for deeper detail.`);
  if (componentCount === 0) hints.push('No local components were seen in this scope. Check figma_library before inventing new UI primitives.');
  if (instanceCount > 0) hints.push(`${instanceCount} instance(s) found; inspect them before detaching or overriding.`);
  if (textCount > 0) hints.push('Text nodes are present; use figma_inspect on text before changing copy or typography.');
  if (!hints.length) hints.push('The scene looks readable. Capture the target frame before editing.');
  nextSuggestedTools.push('figma_capture', 'figma_library', 'figma_inspect');
  if (!selection.length) nextSuggestedTools.unshift('figma_find');

  return {
    file: { name: clean(figma.root.name, 160), key: figma.fileKey || null },
    page: { id: figma.currentPage.id, name: clean(figma.currentPage.name, 160) },
    scope,
    selection,
    summary: {
      scannedNodes: result.visited,
      topLevelNodes: roots.length,
      frames: topFrames,
      text: textCount,
      components: componentCount,
      instances: instanceCount,
      styles,
      counts: result.counts,
    },
    truncated: result.truncated,
    tree: result.tree,
    hints,
    nextSuggestedTools: [...new Set(nextSuggestedTools)],
  };
}

async function toolFind(args = {}) {
  const query = clean(args.query || '', 200).toLowerCase();
  if (!query && !(Array.isArray(args.types) && args.types.length)) {
    throw new Error('Provide a query or at least one node type.');
  }
  const match = args.match || 'all';
  const types = new Set(Array.isArray(args.types) ? args.types.map(String) : []);
  const limit = clamp(Number(args.limit || 40), 1, 200);
  const scope = args.scope || 'page';

  let roots = [];
  if (scope === 'selection') {
    roots = [...figma.currentPage.selection];
  } else if (scope === 'document') {
    await figma.loadAllPagesAsync();
    roots = figma.root.children.filter((page) => page.name !== BACKUP_PAGE_NAME);
  } else {
    roots = [figma.currentPage];
  }

  const matches = [];
  let scanned = 0;
  const maxScan = 15_000;
  const stack = roots.map((node) => ({ node, path: node.name }));
  while (stack.length && matches.length < limit && scanned < maxScan) {
    const { node, path } = stack.pop();
    scanned += 1;
    if (node.visible === false && !args.includeHidden) continue;
    const nameMatches = query && node.name.toLowerCase().includes(query);
    const textMatches = (match === 'all' || match === 'text') && node.type === 'TEXT' && node.characters?.toLowerCase().includes(query);
    const typeMatches = types.size ? types.has(node.type) : false;
    const matchesQuery = match === 'name' ? nameMatches : match === 'text' ? textMatches : !query || nameMatches || textMatches;
    if ((matchesQuery || (!query && typeMatches)) && (!types.size || types.has(node.type))) {
      const summary = baseSummary(node);
      matches.push({
        ...summary,
        path: path.split(' / ').slice(-6).join(' / '),
        ...(node.type === 'TEXT' ? { snippet: clean(node.characters, 160) } : {}),
      });
    }
    if (hasChildren(node)) {
      const label = node.type === 'PAGE' ? '' : `${node.name}`;
      const children = [...node.children].reverse();
      for (const child of children) {
        stack.push({ node: child, path: label ? `${path} / ${child.name}` : `${path} / ${child.name}` });
      }
    }
  }

  return {
    query: args.query || '',
    scope,
    scanned,
    totalMatchesReturned: matches.length,
    truncated: matches.length >= limit || scanned >= maxScan,
    matches,
  };
}

function reactionsOf(node) {
  const reactions = safeGet(node, 'reactions');
  if (!Array.isArray(reactions) || !reactions.length) return undefined;
  return reactions.slice(0, 20).map((reaction) => ({
    trigger: reaction.trigger?.type || reaction.trigger || null,
    action: reaction.action?.type || null,
    ...(reaction.action?.destinationId ? { destinationId: reaction.action.destinationId } : {}),
    ...(reaction.action?.url ? { url: reaction.action.url } : {}),
  }));
}

function fontWeightOf(node) {
  return node.fontWeight === figma.mixed ? 'mixed' : node.fontWeight;
}

function lineHeightOf(node) {
  const value = node.lineHeight;
  if (!value) return undefined;
  return value === figma.mixed ? 'mixed' : value;
}

function letterSpacingOf(node) {
  const value = node.letterSpacing;
  if (!value) return undefined;
  return value === figma.mixed ? 'mixed' : value;
}

function componentPropertiesOf(node) {
  if (!('componentProperties' in node) || !node.componentProperties) return undefined;
  const output = {};
  for (const [key, value] of Object.entries(node.componentProperties)) {
    output[key] = value && typeof value === 'object' && 'value' in value ? value.value : value;
  }
  return output;
}

function detailOf(node) {
  const bounds = boundsOf(node);
  const styleId = (property) => {
    const value = safeGet(node, property);
    return value && value !== figma.mixed ? value : null;
  };
  const detail = {
    ...baseSummary(node),
    local: { x: round(node.x || 0), y: round(node.y || 0) },
    bounds,
    constraints: safeGet(node, 'constraints'),
    styles: {
      fillStyleId: styleId('fillStyleId'),
      strokeStyleId: styleId('strokeStyleId'),
      effectStyleId: styleId('effectStyleId'),
      textStyleId: styleId('textStyleId'),
      gridStyleId: styleId('gridStyleId'),
    },
    fills: summarizePaints(safeGet(node, 'fills')),
    strokes: summarizePaints(safeGet(node, 'strokes')),
    effects: Array.isArray(safeGet(node, 'effects')) ? safeGet(node, 'effects').slice(0, 10) : null,
  };
  if (node.type === 'TEXT') {
    detail.text = {
      characters: clean(node.characters, 4000),
      fontSize: node.fontSize === figma.mixed ? 'mixed' : node.fontSize,
      fontName: node.fontName === figma.mixed ? 'mixed' : node.fontName,
      fontWeight: fontWeightOf(node),
      lineHeight: lineHeightOf(node),
      letterSpacing: letterSpacingOf(node),
      textAlignHorizontal: node.textAlignHorizontal,
      textAlignVertical: node.textAlignVertical,
      textAutoResize: node.textAutoResize,
      textCase: node.textCase,
      textDecoration: node.textDecoration,
      paragraphSpacing: node.paragraphSpacing,
      hyperlink: node.hyperlink,
    };
  }
  if ('layoutMode' in node && node.layoutMode !== 'NONE') {
    detail.layout = layoutOf(node);
    detail.layoutSizing = {
      horizontal: node.layoutSizingHorizontal,
      vertical: node.layoutSizingVertical,
    };
  }
  if (node.type === 'INSTANCE') {
    detail.instances = {
      componentId: node.componentId,
      properties: componentPropertiesOf(node),
      exposed: node.exposedInstances?.map((item) => ({ id: item.node.id, name: item.name })) || [],
    };
  }
  if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
    detail.component = {
      key: node.key,
      description: node.description || '',
      propertyDefinitions: node.componentPropertyDefinitions || null,
    };
  }
  const reactions = reactionsOf(node);
  if (reactions) detail.reactions = reactions;
  if (hasChildren(node)) {
    detail.children = node.children.slice(0, 80).map((child) => ({
      id: child.id,
      name: nodeName(child),
      type: child.type,
      bounds: boundsOf(child),
    }));
    if (node.children.length > 80) detail.childrenTruncated = true;
  }
  if (node.boundVariables && typeof node.boundVariables === 'object') {
    try {
      detail.boundVariables = JSON.parse(JSON.stringify(node.boundVariables));
    } catch {
      detail.boundVariables = { unavailable: true };
    }
  }
  if (node.type === 'SECTION' && Array.isArray(node.sectionContents)) {
    detail.sectionContents = node.sectionContents.length;
  }
  return detail;
}

async function toolInspect(args = {}) {
  const ids = Array.isArray(args.nodeIds) ? args.nodeIds.slice(0, 20) : [];
  if (!ids.length) throw new Error('Provide nodeIds to inspect.');
  const nodes = [];
  for (const id of ids) {
    const node = await getNode(id);
    if (node) nodes.push(detailOf(node));
    else nodes.push({ id, error: 'not found' });
  }
  return { count: nodes.length, nodes };
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

function encodeBase64(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const c = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    output += alphabet[(triple >> 18) & 63];
    output += alphabet[(triple >> 12) & 63];
    output += index + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : '=';
    output += index + 2 < bytes.length ? alphabet[triple & 63] : '=';
  }
  return output;
}

function bytesToText(bytes) {
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    let text = '';
    for (let index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index]);
    return text;
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function captureTargets(args) {
  if (Array.isArray(args.nodeIds) && args.nodeIds.length) {
    const nodes = [];
    for (const id of args.nodeIds.slice(0, 6)) {
      const node = await getNode(id);
      if (node) nodes.push(node);
    }
    return nodes;
  }
  if (args.scope !== 'page' && figma.currentPage.selection.length) {
    return [...figma.currentPage.selection].slice(0, 6);
  }
  return figma.currentPage.children
    .filter((node) => node.visible !== false)
    .slice(0, 3);
}

async function toolCapture(args = {}) {
  let targets = await captureTargets(args);
  targets = targets.filter((node) => node.type !== 'PAGE');
  if (!targets.length) {
    throw new Error('Nothing to capture. Select a frame or pass nodeIds/scope="page".');
  }
  const format = args.format === 'JPG' ? 'JPG' : args.format === 'SVG' ? 'SVG' : 'PNG';
  const scale = clamp(Number(args.scale || 0.5), 0.1, 2);
  const maxWidth = clamp(Number(args.maxWidth || 1200), 200, 4096);
  const images = [];
  const svgs = [];

  for (const node of targets) {
    const box = boundsOf(node);
    if (!box.width || !box.height) continue;
    if (format === 'SVG') {
      const bytes = await withTimeout(
        node.exportAsync({ format: 'SVG' }),
        20_000,
        `SVG export for "${nodeName(node)}" took too long. Capture a smaller node.`,
      );
      svgs.push({ nodeId: node.id, name: nodeName(node), svg: bytesToText(bytes) });
      continue;
    }
    const constraint =
      box.width > maxWidth ? { type: 'WIDTH', value: maxWidth } : { type: 'SCALE', value: scale };
    let bytes;
    try {
      bytes = await withTimeout(
        node.exportAsync({ format, constraint }),
        20_000,
        `Rendering "${nodeName(node)}" took too long. Select a smaller frame or lower the capture scale.`,
      );
    } catch (error) {
      throw new Error(`Could not export "${nodeName(node)}": ${error.message}`);
    }
    if (bytes.length > 4 * 1024 * 1024) {
      bytes = await withTimeout(
        node.exportAsync({ format, constraint: { type: 'WIDTH', value: 800 } }),
        20_000,
        `Rendering "${nodeName(node)}" at a smaller size took too long.`,
      );
    }
    const outputWidth = Math.min(box.width * (constraint.type === 'WIDTH' ? maxWidth / box.width : scale), maxWidth);
    const outputHeight = outputWidth * (box.height / box.width);
    images.push({
      nodeId: node.id,
      name: nodeName(node),
      format,
      mimeType: format === 'JPG' ? 'image/jpeg' : 'image/png',
      width: Math.round(outputWidth),
      height: Math.round(outputHeight),
      bytes: bytes.length,
      base64: encodeBase64(bytes),
    });
  }

  if (format === 'SVG') {
    if (!svgs.length) throw new Error('SVG export produced no content.');
    return {
      format,
      targetCount: svgs.length,
      svg: svgs[0].svg,
      svgs: svgs.length > 1 ? svgs.slice(1) : undefined,
      note: 'SVG text is included in the result. Use PNG for a visual sanity check.',
    };
  }
  if (!images.length) throw new Error('Export produced no images. The node may be empty or invisible.');
  return {
    format,
    targetCount: images.length,
    images,
    note: 'Images are downscaled for transport. Check alignment and text fit in the linked metadata.',
  };
}

// ---------------------------------------------------------------------------
// Selection, pages, library
// ---------------------------------------------------------------------------

async function toolSelect(args = {}) {
  const ids = Array.isArray(args.nodeIds) ? args.nodeIds : [];
  if (!ids.length) throw new Error('Provide nodeIds to select.');
  const nodes = [];
  const skipped = [];
  for (const id of ids) {
    const node = await getNode(id, { required: false });
    if (!node) {
      skipped.push({ id, reason: 'not found' });
      continue;
    }
    if (!isOnCurrentPage(node)) {
      skipped.push({ id, reason: 'on another page' });
      continue;
    }
    nodes.push(node);
  }
  if (!nodes.length) throw new Error(`Could not select any of those nodes. ${JSON.stringify(skipped)}`);
  figma.currentPage.selection = nodes;
  if (args.zoom !== false) figma.viewport.scrollAndZoomIntoView(nodes);
  return { selected: nodes.map((node) => ({ id: node.id, name: nodeName(node), type: node.type })), skipped };
}

async function toolPages() {
  await figma.loadAllPagesAsync();
  return {
    currentPageId: figma.currentPage.id,
    pages: figma.root.children.map((page) => ({
      id: page.id,
      name: clean(page.name, 160),
      childCount: page.children.length,
      current: page.id === figma.currentPage.id,
      backup: page.name === BACKUP_PAGE_NAME,
    })),
  };
}

function styleColor(style) {
  const paint = style.paints?.find((item) => item.type === 'SOLID');
  return paint ? colorHex(paint.color) : null;
}

async function localStyles() {
  const [paints, texts, effects] = await Promise.all([
    typeof figma.getLocalPaintStylesAsync === 'function' ? figma.getLocalPaintStylesAsync() : figma.getLocalPaintStyles(),
    typeof figma.getLocalTextStylesAsync === 'function' ? figma.getLocalTextStylesAsync() : figma.getLocalTextStyles(),
    typeof figma.getLocalEffectStylesAsync === 'function' ? figma.getLocalEffectStylesAsync() : figma.getLocalEffectStyles(),
  ]);
  return { paints, texts, effects };
}

async function toolLibrary(args = {}) {
  const limit = clamp(Number(args.limit || 150), 10, 500);
  await figma.loadAllPagesAsync();
  let components = [];
  try {
    components = figma.root.findAllWithCriteria
      ? figma.root.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] })
      : figma.root.findAll((node) => node.type === 'COMPONENT' || node.type === 'COMPONENT_SET');
  } catch {
    components = figma.root.findAll((node) => node.type === 'COMPONENT' || node.type === 'COMPONENT_SET');
  }
  components = components.filter((node) => pageOf(node)?.name !== BACKUP_PAGE_NAME).slice(0, limit);
  const styles = await localStyles();

  return {
    components: components
      .filter((node) => node.type === 'COMPONENT')
      .slice(0, limit)
      .map((node) => ({
        id: node.id,
        name: nodeName(node),
        key: node.key,
        description: clean(node.description || '', 200),
        componentSetId: node.parent?.type === 'COMPONENT_SET' ? node.parent.id : null,
        bounds: boundsOf(node),
        properties: node.componentPropertyDefinitions ? Object.keys(node.componentPropertyDefinitions) : [],
      })),
    componentSets: components
      .filter((node) => node.type === 'COMPONENT_SET')
      .slice(0, limit)
      .map((node) => ({
        id: node.id,
        name: nodeName(node),
        key: node.key,
        description: clean(node.description || '', 200),
        variants: node.children?.length || 0,
        properties: node.componentPropertyDefinitions ? Object.keys(node.componentPropertyDefinitions) : [],
      })),
    paintStyles: styles.paints.slice(0, limit).map((style) => ({
      id: style.id,
      name: style.name,
      color: styleColor(style),
      paints: summarizePaints(style.paints),
    })),
    textStyles: styles.texts.slice(0, limit).map((style) => ({
      id: style.id,
      name: style.name,
      fontName: style.fontName,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
    })),
    effectStyles: styles.effects.slice(0, limit).map((style) => ({
      id: style.id,
      name: style.name,
      effects: style.effects?.map((effect) => effect.type) || [],
    })),
    note: 'Use style ids with figma_apply op "set_style" and component ids with "create_instance".',
  };
}

// ---------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------

function readCheckpoints() {
  try {
    const parsed = JSON.parse(figma.root.getPluginData(CHECKPOINT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCheckpoints(checkpoints) {
  const compact = checkpoints.slice(0, MAX_CHECKPOINTS).map((checkpoint) => ({
    ...checkpoint,
    entries: checkpoint.entries.slice(0, MAX_CHECKPOINT_NODES).map((entry) => ({
      ...entry,
      sourceName: clean(entry.sourceName, 120),
    })),
  }));
  try {
    figma.root.setPluginData(CHECKPOINT_KEY, JSON.stringify(compact));
  } catch (error) {
    // Figma caps plugin data. Keep the newest snapshots rather than losing the index entirely.
    const reduced = compact.slice(0, 2);
    try {
      figma.root.setPluginData(CHECKPOINT_KEY, JSON.stringify(reduced));
    } catch {
      throw new Error('The checkpoint index is too large to store in this file. Use fewer nodes per checkpoint.');
    }
  }
}

async function getBackupPage() {
  await figma.loadAllPagesAsync();
  let page = figma.root.children.find((item) => item.name === BACKUP_PAGE_NAME);
  if (!page) {
    page = figma.createPage();
    page.name = BACKUP_PAGE_NAME;
    page.backgrounds = [];
  }
  return page;
}

async function toolCheckpoint(args = {}) {
  await figma.loadAllPagesAsync();
  const backupPage = await getBackupPage();
  let sources = [];
  if (Array.isArray(args.nodeIds) && args.nodeIds.length) {
    for (const id of args.nodeIds.slice(0, MAX_CHECKPOINT_NODES)) {
      const node = await getNode(id, { required: false });
      if (node) sources.push(node);
    }
  } else if (args.scope === 'page') {
    sources = [...figma.currentPage.children].slice(0, MAX_CHECKPOINT_NODES);
  } else {
    sources = [...figma.currentPage.selection].slice(0, MAX_CHECKPOINT_NODES);
  }
  if (!sources.length) throw new Error('Nothing to checkpoint. Select nodes or use scope="page".');

  const label = clean(args.label || (args.scope === 'page' ? 'Page' : 'Selection'), 80);
  const id = `cp_${Date.now().toString(36)}`;
  const frame = figma.createFrame();
  frame.name = `CP ${new Date().toISOString().slice(0, 19).replace('T', ' ')} · ${label}`;
  frame.fills = [];
  frame.clipsContent = false;
  frame.resize(10, 10);
  backupPage.appendChild(frame);

  const entries = [];
  let offsetY = 0;
  for (const source of sources) {
    const clone = source.clone();
    frame.appendChild(clone);
    clone.x = 0;
    clone.y = offsetY;
    offsetY += Math.max(20, (source.height || 20) + 40);
    entries.push({
      sourceId: source.id,
      sourceName: nodeName(source),
      parentId: source.parent?.id || figma.currentPage.id,
      index: source.parent && 'children' in source.parent ? source.parent.children.indexOf(source) : 0,
      backupId: clone.id,
      x: round(source.x || 0),
      y: round(source.y || 0),
    });
  }
  frame.resize(Math.max(10, ...sources.map((node) => node.width || 10)), Math.max(10, offsetY));

  const checkpoints = readCheckpoints();
  const checkpoint = {
    id,
    label,
    createdAt: new Date().toISOString(),
    pageId: figma.currentPage.id,
    pageName: clean(figma.currentPage.name, 160),
    scope: args.scope === 'page' ? 'page' : 'nodes',
    backupFrameId: frame.id,
    entries,
  };
  checkpoints.unshift(checkpoint);
  while (checkpoints.length > MAX_CHECKPOINTS) {
    const removed = checkpoints.pop();
    const oldFrame = await getNode(removed.backupFrameId, { required: false });
    if (oldFrame) oldFrame.remove();
  }
  writeCheckpoints(checkpoints);
  return {
    checkpointId: id,
    label,
    nodes: entries.length,
    backupFrameId: frame.id,
    note: 'Checkpoint saved on the hidden backup page. Restore if needed.',
  };
}

async function toolRestore(args = {}) {
  if (!args.checkpointId) throw new Error('Provide checkpointId.');
  await figma.loadAllPagesAsync();
  const checkpoints = readCheckpoints();
  const checkpoint = checkpoints.find((item) => item.id === args.checkpointId);
  if (!checkpoint) throw new Error(`Checkpoint "${args.checkpointId}" was not found.`);
  const restored = [];
  const errors = [];
  for (const entry of checkpoint.entries) {
    try {
      const backup = await getNode(entry.backupId);
      if (!backup) throw new Error('backup node missing');
      const parent = (await getNode(entry.parentId, { required: false })) || figma.currentPage;
      const existing = await getNode(entry.sourceId, { required: false });
      if (existing) existing.remove();
      const clone = backup.clone();
      parent.appendChild(clone);
      clone.x = entry.x;
      clone.y = entry.y;
      if ('children' in parent && Number.isInteger(entry.index)) {
        parent.insertChild(Math.min(entry.index, parent.children.length - 1), clone);
      }
      clone.name = entry.sourceName || clone.name;
      restored.push({ oldId: entry.sourceId, newId: clone.id, name: nodeName(clone) });
    } catch (error) {
      errors.push({ sourceId: entry.sourceId, error: error.message });
    }
  }
  return {
    checkpointId: checkpoint.id,
    restored: restored.length,
    errors,
    nodes: restored,
    note: 'Restored nodes have new ids. Re-scan or find them before further edits.',
  };
}

async function toolListCheckpoints() {
  return {
    checkpoints: readCheckpoints().map((checkpoint) => ({
      id: checkpoint.id,
      label: checkpoint.label,
      createdAt: checkpoint.createdAt,
      pageName: checkpoint.pageName,
      scope: checkpoint.scope,
      nodes: checkpoint.entries.length,
    })),
  };
}

// ---------------------------------------------------------------------------
// Apply: create and edit
// ---------------------------------------------------------------------------

const OP_HANDLERS = new Map();

function register(type, handler) {
  OP_HANDLERS.set(type, handler);
}

function requireEditableNode(node, id) {
  if (!node) throw new Error(`Node "${id}" was not found.`);
  if (node.type === 'PAGE' || node.type === 'DOCUMENT') throw new Error(`Node "${id}" is a ${node.type} and cannot be edited this way.`);
  return node;
}

function isDescendantOf(node, ancestor) {
  let current = node;
  while (current) {
    if (current.id === ancestor.id) return true;
    current = current.parent;
  }
  return false;
}

async function resolveParent(parentId, fallback = figma.currentPage) {
  if (!parentId) return fallback;
  if (isPlanned(parentId)) return null;
  const parent = requireNode(await getNode(parentId), parentId);
  if (!['PAGE', 'FRAME', 'GROUP', 'SECTION', 'COMPONENT', 'COMPONENT_SET'].includes(parent.type)) {
    throw new Error(`Node "${parentId}" (${parent.type}) cannot contain layers. Use a frame, group, section, component, or page.`);
  }
  return parent;
}

function place(node, parent, x, y, index) {
  if (parent) {
    parent.appendChild(node);
    if (Number.isInteger(index)) parent.insertChild(clamp(index, 0, parent.children.length - 1), node);
  }
  if (typeof x === 'number') node.x = x;
  if (typeof y === 'number') node.y = y;
  return node;
}

function applyFrameExtras(node, op) {
  if (op.fill !== undefined && op.fill !== null && op.fill !== 'none') node.fills = paintList(op.fill);
  if (op.fill === 'none' || op.fill === null) node.fills = [];
  if (op.stroke !== undefined) {
    node.strokes = paintList(op.stroke);
    if (op.strokeWeight !== undefined) node.strokeWeight = Math.max(0, Number(op.strokeWeight));
  }
  if (op.radius !== undefined) node.cornerRadius = Math.max(0, Number(op.radius));
  if (op.opacity !== undefined) node.opacity = clamp(Number(op.opacity), 0, 1);
  if (op.clipsContent !== undefined) node.clipsContent = Boolean(op.clipsContent);
  if (op.layout) applyLayout(node, op.layout);
}

function normalizeLayoutMode(mode) {
  const value = String(mode || 'VERTICAL').toUpperCase();
  if (value === 'NONE') return 'NONE';
  return value === 'HORIZONTAL' || value === 'ROW' ? 'HORIZONTAL' : 'VERTICAL';
}

function normalizeSizing(value) {
  const normalized = String(value || 'AUTO').toUpperCase();
  if (normalized === 'HUG' || normalized === 'AUTO' || normalized === 'CONTENT') return 'AUTO';
  return 'FIXED';
}

function normalizeAxisAlign(value, axis) {
  const normalized = String(value || 'MIN').toUpperCase();
  if (normalized === 'START' || normalized === 'FLEX_START') return 'MIN';
  if (normalized === 'END' || normalized === 'FLEX_END') return 'MAX';
  if (normalized === 'SPACE_BETWEEN' || normalized === 'SPACEBETWEEN') return 'SPACE_BETWEEN';
  if (normalized === 'BASELINE') return axis === 'counter' ? 'BASELINE' : 'MIN';
  return normalized;
}

function applyLayout(node, layout) {
  if (!layout || !('layoutMode' in node)) throw new Error('This node does not support auto layout.');
  const mode = normalizeLayoutMode(layout.mode);
  if (mode === 'NONE') {
    node.layoutMode = 'NONE';
    return;
  }
  node.layoutMode = mode;
  if (layout.gap !== undefined) node.itemSpacing = Math.max(0, Number(layout.gap));
  if (layout.padding !== undefined) {
    if (typeof layout.padding === 'number') {
      node.paddingTop = node.paddingRight = node.paddingBottom = node.paddingLeft = Math.max(0, layout.padding);
    } else if (typeof layout.padding === 'object') {
      if (layout.padding.top !== undefined) node.paddingTop = Math.max(0, Number(layout.padding.top));
      if (layout.padding.right !== undefined) node.paddingRight = Math.max(0, Number(layout.padding.right));
      if (layout.padding.bottom !== undefined) node.paddingBottom = Math.max(0, Number(layout.padding.bottom));
      if (layout.padding.left !== undefined) node.paddingLeft = Math.max(0, Number(layout.padding.left));
    }
  }
  if (layout.primaryAlign) node.primaryAxisAlignItems = normalizeAxisAlign(layout.primaryAlign, 'primary');
  if (layout.counterAlign) node.counterAxisAlignItems = normalizeAxisAlign(layout.counterAlign, 'counter');
  if (layout.primarySizing) node.primaryAxisSizingMode = normalizeSizing(layout.primarySizing);
  if (layout.counterSizing) node.counterAxisSizingMode = normalizeSizing(layout.counterSizing);
  if (layout.wrap !== undefined && 'layoutWrap' in node) node.layoutWrap = layout.wrap ? 'WRAP' : 'NO_WRAP';
}

async function loadFont(fontFamily = 'Inter', fontStyle = 'Regular') {
  const candidates = [
    { family: fontFamily, style: fontStyle },
    { family: 'Inter', style: 'Regular' },
  ];
  for (const candidate of candidates) {
    try {
      await figma.loadFontAsync(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  const fonts = await figma.listAvailableFontsAsync();
  if (!fonts.length) throw new Error('No fonts are available in this Figma file.');
  const fallback = fonts[0].fontName;
  await figma.loadFontAsync(fallback);
  return fallback;
}

register('create_frame', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  const parent = await resolveParent(op.parentId);
  const frame = figma.createFrame();
  frame.name = clean(op.name || 'Frame', 160);
  frame.resize(Math.max(1, Number(op.width || 400)), Math.max(1, Number(op.height || 300)));
  place(frame, parent, op.x ?? 0, op.y ?? 0, op.index);
  applyFrameExtras(frame, { fill: op.fill ?? '#FFFFFF', ...op });
  return { nodeId: frame.id, name: frame.name, type: frame.type };
});

register('create_rectangle', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  const parent = await resolveParent(op.parentId);
  const rect = figma.createRectangle();
  rect.name = clean(op.name || 'Rectangle', 160);
  rect.resize(Math.max(1, Number(op.width || 100)), Math.max(1, Number(op.height || 100)));
  place(rect, parent, op.x ?? 0, op.y ?? 0, op.index);
  applyFrameExtras(rect, { fill: op.fill ?? '#E5E7EB', ...op });
  return { nodeId: rect.id, name: rect.name, type: rect.type };
});

register('create_ellipse', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  const parent = await resolveParent(op.parentId);
  const ellipse = figma.createEllipse();
  ellipse.name = clean(op.name || 'Ellipse', 160);
  ellipse.resize(Math.max(1, Number(op.width || 100)), Math.max(1, Number(op.height || 100)));
  place(ellipse, parent, op.x ?? 0, op.y ?? 0, op.index);
  applyFrameExtras(ellipse, { fill: op.fill ?? '#E5E7EB', ...op });
  return { nodeId: ellipse.id, name: ellipse.name, type: ellipse.type };
});

register('create_text', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  const parent = await resolveParent(op.parentId);
  const font = await loadFont(op.fontFamily, op.fontStyle);
  const text = figma.createText();
  text.name = clean(op.name || 'Text', 160);
  text.fontName = font;
  text.fontSize = Math.max(1, Number(op.fontSize || 16));
  text.textAutoResize = op.width ? 'HEIGHT' : 'WIDTH_AND_HEIGHT';
  text.characters = String(op.text ?? 'Текст');
  if (op.width) text.resize(Math.max(1, Number(op.width)), text.height);
  if (op.color !== undefined) text.fills = [solidPaint(op.color)];
  if (op.align) text.textAlignHorizontal = op.align;
  if (op.lineHeight !== undefined) {
    text.lineHeight = typeof op.lineHeight === 'number' ? { unit: 'PIXELS', value: op.lineHeight } : op.lineHeight;
  }
  if (op.letterSpacing !== undefined) {
    text.letterSpacing = typeof op.letterSpacing === 'number' ? { unit: 'PIXELS', value: op.letterSpacing } : op.letterSpacing;
  }
  place(text, parent, op.x ?? 0, op.y ?? 0, op.index);
  return { nodeId: text.id, name: text.name, type: text.type, width: round(text.width), height: round(text.height) };
});

register('create_component', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  const parent = await resolveParent(op.parentId);
  const component = figma.createComponent();
  component.name = clean(op.name || 'Component', 160);
  component.resize(Math.max(1, Number(op.width || 320)), Math.max(1, Number(op.height || 200)));
  place(component, parent, op.x ?? 0, op.y ?? 0, op.index);
  applyFrameExtras(component, { fill: op.fill ?? '#FFFFFF', ...op });
  return { nodeId: component.id, name: component.name, type: component.type };
});

register('create_instance', async (op, ctx) => {
  if (ctx.dryRun) return { planned: true };
  if (!op.componentId) throw new Error('create_instance requires componentId.');
  const component = requireNode(await getNode(op.componentId), op.componentId);
  if (component.type !== 'COMPONENT') throw new Error(`Node "${op.componentId}" is a ${component.type}, not a COMPONENT.`);
  const parent = await resolveParent(op.parentId);
  const instance = component.createInstance();
  if (op.name) instance.name = clean(op.name, 160);
  place(instance, parent, op.x ?? 0, op.y ?? 0, op.index);
  if (op.width && op.height) instance.resize(Math.max(1, Number(op.width)), Math.max(1, Number(op.height)));
  if (op.properties && typeof op.properties === 'object') instance.setProperties(op.properties);
  return { nodeId: instance.id, name: instance.name, type: instance.type, componentId: component.id };
});

register('set_text', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (node.type !== 'TEXT') throw new Error(`Node "${op.id}" is a ${node.type}, not a TEXT node.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (typeof op.text !== 'string') throw new Error('set_text requires text.');
  const currentFont = safeGet(node, 'fontName', null);
  let fonts;
  if (currentFont === figma.mixed) {
    fonts = node.characters.length ? node.getRangeAllFontNames(0, node.characters.length) : [await loadFont()];
  } else {
    fonts = [currentFont || (await loadFont())];
  }
  for (const font of fonts) await figma.loadFontAsync(font);
  node.characters = op.text;
  if (op.fontFamily || op.fontStyle) {
    const font = await loadFont(op.fontFamily || fonts[0]?.family, op.fontStyle || fonts[0]?.style);
    node.fontName = font;
  }
  if (op.fontSize !== undefined) node.fontSize = Math.max(1, Number(op.fontSize));
  if (op.color !== undefined) node.fills = [solidPaint(op.color)];
  if (op.align) node.textAlignHorizontal = op.align;
  if (op.width) {
    node.textAutoResize = op.autoResize || 'HEIGHT';
    node.resize(Math.max(1, Number(op.width)), node.height);
  } else if (op.autoResize) {
    node.textAutoResize = op.autoResize;
  }
  if (op.lineHeight !== undefined) {
    node.lineHeight = typeof op.lineHeight === 'number' ? { unit: 'PIXELS', value: op.lineHeight } : op.lineHeight;
  }
  return { nodeId: node.id, characters: node.characters.length };
});

register('set_fill', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('fills' in node)) throw new Error(`Node "${op.id}" (${node.type}) has no fills.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (op.styleId) {
    node.fillStyleId = op.styleId;
    return { nodeId: node.id, styleId: op.styleId };
  }
  if (op.fill !== undefined) node.fills = paintList(op.fill);
  else if (op.color !== undefined) node.fills = paintList(op.color);
  else if (op.colors !== undefined) node.fills = paintList(op.colors);
  else throw new Error('set_fill requires color, fill, colors, or styleId.');
  return { nodeId: node.id, fills: node.fills.length };
});

register('set_stroke', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('strokes' in node)) throw new Error(`Node "${op.id}" (${node.type}) has no strokes.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (op.color !== undefined) node.strokes = [solidPaint(op.color)];
  else if (op.fill !== undefined) node.strokes = paintList(op.fill);
  if (op.weight !== undefined) node.strokeWeight = Math.max(0, Number(op.weight));
  if (op.align) node.strokeAlign = op.align;
  return { nodeId: node.id, strokes: node.strokes.length };
});

register('set_radius', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('cornerRadius' in node)) throw new Error(`Node "${op.id}" has no corner radius.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (op.radius !== undefined) node.cornerRadius = Math.max(0, Number(op.radius));
  else {
    if (op.topLeft !== undefined) node.topLeftRadius = Math.max(0, Number(op.topLeft));
    if (op.topRight !== undefined) node.topRightRadius = Math.max(0, Number(op.topRight));
    if (op.bottomLeft !== undefined) node.bottomLeftRadius = Math.max(0, Number(op.bottomLeft));
    if (op.bottomRight !== undefined) node.bottomRightRadius = Math.max(0, Number(op.bottomRight));
  }
  return { nodeId: node.id, radius: node.cornerRadius };
});

register('set_effects', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('effects' in node)) throw new Error(`Node "${op.id}" has no effects.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (op.effects === null) {
    node.effects = [];
    return { nodeId: node.id, effects: 0 };
  }
  if (!Array.isArray(op.effects)) throw new Error('set_effects requires an effects array or null.');
  node.effects = op.effects.map((effect) => {
    const type = effect.type || 'DROP_SHADOW';
    if (type === 'LAYER_BLUR' || type === 'BACKGROUND_BLUR') {
      return {
        type,
        radius: Number(effect.radius ?? 8),
        visible: effect.visible !== false,
      };
    }
    return {
      type,
      color: parseColor(effect.color || '#00000033'),
      offset: { x: Number(effect.offset?.x || 0), y: Number(effect.offset?.y || 4) },
      radius: Number(effect.radius ?? 12),
      spread: Number(effect.spread ?? 0),
      visible: effect.visible !== false,
      blendMode: effect.blendMode || 'NORMAL',
    };
  });
  return { nodeId: node.id, effects: node.effects.length };
});

register('set_opacity', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.opacity = clamp(Number(op.opacity ?? 1), 0, 1);
  return { nodeId: node.id, opacity: node.opacity };
});

register('set_visible', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.visible = Boolean(op.visible);
  return { nodeId: node.id, visible: node.visible };
});

register('set_locked', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.locked = Boolean(op.locked);
  return { nodeId: node.id, locked: node.locked };
});

register('move', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (typeof op.x === 'number') node.x = op.x;
  if (typeof op.y === 'number') node.y = op.y;
  return { nodeId: node.id, x: round(node.x), y: round(node.y) };
});

register('resize', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  const width = Number(op.width ?? node.width);
  const height = Number(op.height ?? node.height);
  if (!(width > 0) || !(height > 0)) throw new Error('resize requires positive width/height.');
  node.resize(width, height);
  return { nodeId: node.id, width: round(node.width), height: round(node.height) };
});

register('rename', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!op.name) throw new Error('rename requires name.');
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.name = clean(op.name, 160);
  return { nodeId: node.id, name: node.name };
});

register('reparent', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  const parent = await resolveParent(op.parentId);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (!parent) throw new Error('reparent requires a real parentId.');
  if (isDescendantOf(parent, node)) throw new Error('Cannot reparent a node into itself or one of its descendants.');
  parent.appendChild(node);
  if (Number.isInteger(op.index)) parent.insertChild(clamp(op.index, 0, parent.children.length - 1), node);
  if (typeof op.x === 'number') node.x = op.x;
  if (typeof op.y === 'number') node.y = op.y;
  return { nodeId: node.id, parentId: parent.id };
});

register('duplicate', async (op, ctx) => {
  const source = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { planned: true };
  const clone = source.clone();
  const parent = op.parentId ? await resolveParent(op.parentId) : source.parent;
  if (parent) parent.appendChild(clone);
  if (op.name) clone.name = clean(op.name, 160);
  if (typeof op.x === 'number') clone.x = op.x;
  else if (op.offset !== false) clone.x = (source.x || 0) + 24;
  if (typeof op.y === 'number') clone.y = op.y;
  else if (op.offset !== false) clone.y = (source.y || 0) + 24;
  return { nodeId: clone.id, name: nodeName(clone), type: clone.type };
});

register('delete', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  const name = nodeName(node);
  const type = node.type;
  node.remove();
  return { deleted: true, name, type };
});

register('group', async (op, ctx) => {
  const ids = Array.isArray(op.ids) ? op.ids : [];
  if (ids.length < 2) throw new Error('group requires at least two node ids.');
  const nodes = [];
  for (const id of ids) nodes.push(requireEditableNode(await getNode(id), id));
  const parent = nodes[0].parent;
  if (!nodes.every((node) => node.parent?.id === parent?.id)) {
    throw new Error('All grouped nodes must share the same parent.');
  }
  if (ctx.dryRun) return { planned: true };
  const group = figma.group(nodes, parent);
  group.name = clean(op.name || 'Group', 160);
  return { nodeId: group.id, name: group.name, type: group.type };
});

register('arrange', async (op, ctx) => {
  const ids = Array.isArray(op.ids) ? op.ids : [];
  if (!ids.length) throw new Error('arrange requires ids.');
  const nodes = [];
  for (const id of ids) nodes.push(requireEditableNode(await getNode(id), id));
  if (ctx.dryRun) return { dryRun: true, count: nodes.length };
  const direction = op.direction === 'column' ? 'column' : op.direction === 'grid' ? 'grid' : 'row';
  const gap = Math.max(0, Number(op.gap ?? 16));
  const startX = Number(op.startX ?? Math.min(...nodes.map((node) => node.x || 0)));
  const startY = Number(op.startY ?? Math.min(...nodes.map((node) => node.y || 0)));
  if (direction === 'row') {
    let x = startX;
    for (const node of nodes) {
      node.x = x;
      node.y = startY;
      x += node.width + gap;
    }
  } else if (direction === 'column') {
    let y = startY;
    for (const node of nodes) {
      node.x = startX;
      node.y = y;
      y += node.height + gap;
    }
  } else {
    const columns = Math.max(1, Number(op.columns || Math.ceil(Math.sqrt(nodes.length))));
    const cellWidth = Math.max(...nodes.map((node) => node.width)) + gap;
    const cellHeight = Math.max(...nodes.map((node) => node.height)) + gap;
    nodes.forEach((node, index) => {
      node.x = startX + (index % columns) * cellWidth;
      node.y = startY + Math.floor(index / columns) * cellHeight;
    });
  }
  return { arranged: nodes.length, direction, gap };
});

register('set_auto_layout', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('layoutMode' in node)) throw new Error(`Node "${op.id}" (${node.type}) does not support auto layout.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  applyLayout(node, {
    mode: op.mode || op.layout?.mode || 'VERTICAL',
    gap: op.gap ?? op.layout?.gap,
    padding: op.padding ?? op.layout?.padding,
    primaryAlign: op.primaryAlign ?? op.layout?.primaryAlign,
    counterAlign: op.counterAlign ?? op.layout?.counterAlign,
    primarySizing: op.primarySizing ?? op.layout?.primarySizing,
    counterSizing: op.counterSizing ?? op.layout?.counterSizing,
    wrap: op.wrap ?? op.layout?.wrap,
  });
  return { nodeId: node.id, layout: layoutOf(node) };
});

register('set_constraints', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('constraints' in node)) throw new Error(`Node "${op.id}" has no constraints.`);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  if (op.horizontal) node.constraints = { ...node.constraints, horizontal: op.horizontal };
  if (op.vertical) node.constraints = { ...node.constraints, vertical: op.vertical };
  return { nodeId: node.id, constraints: node.constraints };
});

register('set_style', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  const changed = [];
  if (op.fillStyleId !== undefined) {
    if (!('fillStyleId' in node)) throw new Error('This node does not support fill styles.');
    node.fillStyleId = op.fillStyleId || '';
    changed.push('fillStyleId');
  }
  if (op.strokeStyleId !== undefined) {
    if (!('strokeStyleId' in node)) throw new Error('This node does not support stroke styles.');
    node.strokeStyleId = op.strokeStyleId || '';
    changed.push('strokeStyleId');
  }
  if (op.textStyleId !== undefined) {
    if (!('textStyleId' in node)) throw new Error('This node does not support text styles.');
    node.textStyleId = op.textStyleId || '';
    changed.push('textStyleId');
  }
  if (op.effectStyleId !== undefined) {
    if (!('effectStyleId' in node)) throw new Error('This node does not support effect styles.');
    node.effectStyleId = op.effectStyleId || '';
    changed.push('effectStyleId');
  }
  if (!changed.length) throw new Error('set_style requires at least one style id.');
  return { nodeId: node.id, changed };
});

register('set_component_properties', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (node.type !== 'INSTANCE') throw new Error('set_component_properties only works on instances.');
  if (!op.properties || typeof op.properties !== 'object') throw new Error('Provide a properties object.');
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.setProperties(op.properties);
  return { nodeId: node.id, properties: componentPropertiesOf(node) };
});

register('swap_component', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (node.type !== 'INSTANCE') throw new Error('swap_component only works on instances.');
  if (!op.componentId) throw new Error('swap_component requires componentId.');
  const component = requireNode(await getNode(op.componentId), op.componentId);
  if (component.type !== 'COMPONENT') throw new Error('componentId must point to a COMPONENT.');
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  node.swapComponent(component);
  return { nodeId: node.id, componentId: component.id };
});

function base64ToBytes(input) {
  const base64 = String(input).replace(/^data:[^,]+,/, '');
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const cleanInput = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  const output = [];
  for (let index = 0; index < cleanInput.length; index += 4) {
    const a = alphabet.indexOf(cleanInput[index]);
    const b = alphabet.indexOf(cleanInput[index + 1]);
    const c = alphabet.indexOf(cleanInput[index + 2]);
    const d = alphabet.indexOf(cleanInput[index + 3]);
    output.push((a << 2) | (b >> 4));
    if (c >= 0) output.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) output.push(((c & 3) << 6) | d);
  }
  return new Uint8Array(output);
}

register('set_image', async (op, ctx) => {
  const node = requireEditableNode(await getNode(op.id), op.id);
  if (!('fills' in node)) throw new Error(`Node "${op.id}" has no fills.`);
  if (!op.base64) throw new Error('set_image requires base64 image data.');
  if (ctx.dryRun) return { nodeId: node.id, dryRun: true };
  const image = figma.createImage(base64ToBytes(op.base64));
  node.fills = [
    {
      type: 'IMAGE',
      imageHash: image.hash,
      scaleMode: op.scaleMode || 'FILL',
    },
  ];
  return { nodeId: node.id, imageHash: image.hash, scaleMode: op.scaleMode || 'FILL' };
});

function bindValue(value, results) {
  if (typeof value === 'string' && /^\$\d+$/.test(value)) {
    const index = Number(value.slice(1));
    const result = results[index];
    if (!result || !result.nodeId) {
      throw new Error(`Cannot resolve "${value}": operation ${index} did not return a node id.`);
    }
    return result.nodeId;
  }
  if (Array.isArray(value)) return value.map((item) => bindValue(item, results));
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, item] of Object.entries(value)) output[key] = bindValue(item, results);
    return output;
  }
  return value;
}

function containsPlanned(value) {
  if (typeof value === 'string') return isPlanned(value);
  if (Array.isArray(value)) return value.some(containsPlanned);
  if (value && typeof value === 'object') return Object.values(value).some(containsPlanned);
  return false;
}

async function toolApply(args = {}) {
  const ops = Array.isArray(args.ops) ? args.ops.slice(0, 100) : [];
  if (!ops.length) throw new Error('Provide at least one operation in ops.');
  const results = [];
  const changedNodeIds = [];
  const errors = [];
  const dryRun = Boolean(args.dryRun);

  for (let index = 0; index < ops.length; index += 1) {
    const raw = ops[index];
    let prepared;
    try {
      if (!raw || typeof raw !== 'object' || !raw.type) throw new Error('Each op needs a type.');
      const handler = OP_HANDLERS.get(raw.type);
      if (!handler) throw new Error(`Unknown op type "${raw.type}".`);
      prepared = bindValue(raw, results);
      if (dryRun && containsPlanned(prepared) && !String(prepared.type).startsWith('create_')) {
        results.push({ index, type: prepared.type, ok: true, planned: true, skipped: true });
        continue;
      }
      const output = await handler(prepared, { dryRun, results });
      const entry = {
        index,
        type: prepared.type,
        ok: true,
        ...(output || {}),
      };
      entry.type = prepared.type;
      if (output?.type && output.type !== prepared.type) entry.nodeType = output.type;
      if (dryRun && !entry.nodeId && !entry.planned) entry.planned = true;
      if (dryRun && !entry.nodeId) entry.nodeId = `planned:${index}`;
      results.push(entry);
      if (entry.nodeId && !isPlanned(entry.nodeId)) changedNodeIds.push(entry.nodeId);
    } catch (error) {
      const entry = {
        index,
        type: raw?.type || 'unknown',
        ok: false,
        error: { message: error.message },
      };
      results.push(entry);
      errors.push({ index, type: raw?.type || 'unknown', message: error.message });
      if (!args.continueOnError) break;
    }
  }

  return {
    dryRun,
    requested: ops.length,
    applied: results.filter((item) => item.ok && !item.skipped).length,
    failed: errors.length,
    changedNodeIds,
    results,
    errors,
    ...(dryRun ? { note: 'Dry run only. No document changes were made; planned node ids are placeholders.' } : {}),
  };
}

async function toolNotify(args = {}) {
  const message = clean(args.message || 'FigmaPilot', 180);
  figma.notify(message, { timeout: clamp(Number(args.timeout || 3500), 1000, 10000) });
  return { notified: true, message };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

const TOOLS = {
  status: toolStatus,
  scan: toolScan,
  find: toolFind,
  inspect: toolInspect,
  capture: toolCapture,
  select: toolSelect,
  pages: toolPages,
  library: toolLibrary,
  checkpoint: toolCheckpoint,
  restore: toolRestore,
  list_checkpoints: toolListCheckpoints,
  apply: toolApply,
  notify: toolNotify,
};

async function execute(tool, args) {
  const handler = TOOLS[tool];
  if (!handler) throw new Error(`Unknown FigmaPilot tool "${tool}".`);
  return handler(args || {});
}

figma.ui.onmessage = async (message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'exec') {
    try {
      const result = await execute(message.tool, message.args);
      post({ type: 'result', id: message.id, ok: true, result });
    } catch (error) {
      post({
        type: 'result',
        id: message.id,
        ok: false,
        error: { message: error?.message || String(error), stack: String(error?.stack || '').slice(0, 1200) },
      });
    }
    return;
  }
  if (message.type === 'hello') {
    try {
      post({ type: 'hello', id: message.id, ok: true, data: await documentMeta() });
    } catch (error) {
      post({ type: 'hello', id: message.id, ok: false, error: { message: error.message } });
    }
    return;
  }
  if (message.type === 'notify') {
    figma.notify(clean(message.message || 'FigmaPilot', 180));
    return;
  }
  if (message.type === 'close') {
    figma.closePlugin();
  }
};

figma.on('selectionchange', () => {
  post({ type: 'selection', selection: selectionSummary() });
});

figma.on('currentpagechange', () => {
  post({ type: 'page', pageId: figma.currentPage.id, pageName: figma.currentPage.name });
});
