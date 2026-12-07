export const PLAYBOOK = `# FigmaPilot operating protocol

You are working inside a real Figma file through the FigmaPilot plugin. Treat the user's file as production work: inspect first, make small confident changes, and verify visually.

## The loop

1. **Orient** — call \`figma_status\`. If the plugin is offline, ask the user to open Figma Desktop → Plugins → Development → FigmaPilot and press "Подключить".
2. **Read** — call \`figma_scan\` (compact scene tree + design-system summary) and/or \`figma_find\`. Never invent node ids; use ids returned by the tools.
3. **See** — for visual or spatial work call \`figma_capture\` before editing. It returns a real PNG of the selection/frame.
4. **Plan** — decide the smallest set of operations. Check \`figma_library\` before drawing anything that may already exist as a component or style.
5. **Protect** — call \`figma_checkpoint\` before destructive edits, bulk moves, or page-wide changes.
6. **Act** — send one \`figma_apply\` batch. Chain newly created nodes with \`$0\`, \`$1\`… instead of guessing ids. Use \`dryRun: true\` when unsure.
7. **Verify** — capture again and/or scan the changed area. Confirm alignment, spacing, text fit, and layer names. Fix what looks wrong.
8. **Report** — state what changed, which frames are affected, and any follow-up the user may want.

## Craft rules

- Prefer auto layout. New frames that contain children should get a \`layout\` block; do not leave a pile of absolutely positioned layers.
- Reuse local components, variants, and styles. Detached copies are a last resort.
- Use the file's existing spacing, radius, typography, and color conventions. Read them from \`figma_scan\` / \`figma_library\`; do not impose a new visual language.
- Name layers like a careful designer would (\`Card / Header\`, \`Icon / Search\`), not \`Frame 427\`.
- Preserve the user's language in UI copy and text content.
- Do not delete, replace, or restyle unrelated layers. Keep edits inside the requested scope.
- If a request is ambiguous, inspect the file and make the most defensible choice; mention the assumption instead of stalling.

## Safety

- A checkpoint is required before \`delete\`, page-wide \`reparent\`, or more than ~10 destructive operations.
- Never hide the backup page or edit checkpoint frames.
- If a tool returns \`plugin_offline\`, do not retry in a loop; tell the user exactly what to open.
- Do not claim visual success without a fresh capture or scan after the change.
`;

export const TOOL_REFERENCE = `# FigmaPilot tool reference

| Tool | When to use |
| --- | --- |
| \`figma_status\` | First call; file/page/selection and connection state. |
| \`figma_scan\` | Read the page as a compact semantic tree; returns hints and design-system counts. |
| \`figma_find\` | Locate nodes by name, text, or type without dumping the whole page. |
| \`figma_inspect\` | Exact fills, typography, auto-layout, constraints, variants, reactions. |
| \`figma_capture\` | See real pixels (PNG/JPG) or get SVG. |
| \`figma_select\` | Put the user's attention on nodes; optionally zoom. |
| \`figma_apply\` | The only write tool. Batch semantic ops, chain ids with \`$0\`. |
| \`figma_checkpoint\` | Snapshot selection/page before risky work. |
| \`figma_restore\` | Restore a checkpoint (node ids will change). |
| \`figma_list_checkpoints\` | See available safety snapshots. |
| \`figma_pages\` | List pages and the current page. |
| \`figma_library\` | Local components, component sets, paint/text/effect styles. |
| \`figma_notify\` | Show a short toast in Figma for the human. |

## Apply ops

\`create_frame\`, \`create_rectangle\`, \`create_ellipse\`, \`create_text\`, \`create_component\`, \`create_instance\`,
\`set_text\`, \`set_fill\`, \`set_stroke\`, \`set_radius\`, \`set_effects\`, \`set_opacity\`, \`set_visible\`, \`set_locked\`,
\`move\`, \`resize\`, \`rename\`, \`reparent\`, \`duplicate\`, \`delete\`, \`group\`, \`arrange\`,
\`set_auto_layout\`, \`set_constraints\`, \`set_style\`, \`set_component_properties\`, \`swap_component\`, \`set_image\`.

Every op has \`type\`; most target an existing node with \`id\`. Create ops accept \`parentId\` and return \`nodeId\`.
String values exactly equal to \`$N\` are replaced with the node id returned by op N. Example:

\`\`\`json
{"ops":[
  {"type":"create_frame","name":"Card","x":0,"y":0,"width":320,"height":200,"layout":{"mode":"VERTICAL","gap":16,"padding":24}},
  {"type":"create_text","parentId":"$0","text":"Hello","fontSize":20},
  {"type":"set_fill","id":"$0","color":"#FFFFFF"}
]}
\`\`\`
`;

const opTypes = [
  'create_frame',
  'create_rectangle',
  'create_ellipse',
  'create_text',
  'create_component',
  'create_instance',
  'set_text',
  'set_fill',
  'set_stroke',
  'set_radius',
  'set_effects',
  'set_opacity',
  'set_visible',
  'set_locked',
  'move',
  'resize',
  'rename',
  'reparent',
  'duplicate',
  'delete',
  'group',
  'arrange',
  'set_auto_layout',
  'set_constraints',
  'set_style',
  'set_component_properties',
  'swap_component',
  'set_image',
];

const object = (properties, required = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

const nodeIds = {
  type: 'array',
  items: { type: 'string' },
  minItems: 1,
  maxItems: 20,
  description: 'Figma node ids, for example ["12:34"].',
};

export const TOOLS = [
  {
    name: 'figma_status',
    timeoutMs: 15_000,
    description:
      'Start here. Returns Figma connection state, file name, current page, pages, current selection, viewport, and the plugin version. Does not modify anything.',
    inputSchema: object({}),
  },
  {
    name: 'figma_scan',
    timeoutMs: 30_000,
    description:
      'Read the current Figma scene as a compact semantic tree. Returns top-level structure, bounds, fills, auto-layout, text snippets, selection, design-system counts, hints, and suggested next tools. Call before making changes. Use depth/maxNodes to keep large files readable.',
    inputSchema: object({
      scope: { type: 'string', enum: ['page', 'selection'], description: 'Root of the scan. Default "page".' },
      nodeId: { type: 'string', description: 'Optional node id to scan instead of the whole page.' },
      depth: { type: 'integer', minimum: 1, maximum: 8, description: 'Tree depth. Default 4.' },
      maxNodes: { type: 'integer', minimum: 20, maximum: 2000, description: 'Hard node budget. Default 500.' },
      includeHidden: { type: 'boolean', description: 'Include hidden layers. Default false.' },
      includeInstances: { type: 'boolean', description: 'Descend into instance internals. Default false.' },
    }),
  },
  {
    name: 'figma_find',
    timeoutMs: 30_000,
    description:
      'Find nodes by name, text content, or type. Returns ids, layer paths, bounds, and short text snippets. Use this instead of scanning a huge page when you know what you are looking for.',
    inputSchema: object({
      query: { type: 'string', description: 'Case-insensitive substring. Empty query returns nodes matching types.' },
      match: { type: 'string', enum: ['all', 'name', 'text'], description: 'What to search. Default "all".' },
      types: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional Figma node types, e.g. ["FRAME","TEXT","COMPONENT","INSTANCE"].',
      },
      scope: { type: 'string', enum: ['page', 'selection', 'document'], description: 'Where to search. Default "page".' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max matches. Default 40.' },
    }),
    required: ['query'],
  },
  {
    name: 'figma_inspect',
    timeoutMs: 30_000,
    description:
      'Get precise properties for up to 20 nodes: geometry, fills, strokes, effects, corner radius, auto-layout, constraints, typography, component/variant data, reactions, style ids, and child summaries. Use when scan is not detailed enough.',
    inputSchema: object({ nodeIds }, ['nodeIds']),
  },
  {
    name: 'figma_capture',
    timeoutMs: 60_000,
    description:
      'See the design as pixels. Exports selected nodes, explicit node ids, or (for a page) up to three top-level frames as PNG/JPG and returns image content. Supports SVG for vector inspection. Use before and after visual changes. Large frames are downscaled by default.',
    inputSchema: object({
      nodeIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 6,
        description: 'Nodes to export. Defaults to current selection.',
      },
      scope: { type: 'string', enum: ['selection', 'page'], description: 'Target when nodeIds is empty. Default "selection".' },
      format: { type: 'string', enum: ['PNG', 'JPG', 'SVG'], description: 'Export format. Default PNG.' },
      scale: { type: 'number', minimum: 0.1, maximum: 2, description: 'Scale for PNG/JPG. Default 0.5 to keep exports fast.' },
      maxWidth: { type: 'integer', minimum: 200, maximum: 4096, description: 'Downscale wider nodes to this width. Default 1200.' },
    }),
  },
  {
    name: 'figma_select',
    timeoutMs: 15_000,
    description:
      'Set the current Figma selection to the given node ids and optionally zoom to it. Useful to show the human what you are working on.',
    inputSchema: object(
      {
        nodeIds,
        zoom: { type: 'boolean', description: 'Scroll and zoom to the selection. Default true.' },
      },
      ['nodeIds'],
    ),
  },
  {
    name: 'figma_apply',
    timeoutMs: 120_000,
    description:
      'Apply a batch of semantic edits in one transaction-like call. Supports auto layout, frames, text, components, instances, styles, grouping, arranging, and image fills. Chain created node ids with "$0", "$1" (op index). Use dryRun to validate first. Returns per-op results and changed node ids.',
    inputSchema: object({
      ops: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        description: 'Ordered operations. Each has a `type`; see the tool reference resource.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: opTypes },
          },
          required: ['type'],
          additionalProperties: true,
        },
      },
      dryRun: { type: 'boolean', description: 'Validate and resolve targets without changing the file. Default false.' },
      continueOnError: { type: 'boolean', description: 'Keep applying later ops after a failed op. Default false.' },
    }, ['ops']),
  },
  {
    name: 'figma_checkpoint',
    timeoutMs: 60_000,
    description:
      'Create a safety snapshot of the current selection or the page top level. Backups are placed on a "FigmaPilot · Backups" page and recorded in plugin data. Call before destructive or bulk work.',
    inputSchema: object({
      scope: { type: 'string', enum: ['selection', 'page'], description: 'What to snapshot. Default "selection".' },
      nodeIds: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'Optional explicit nodes.' },
      label: { type: 'string', description: 'Short human-readable label, e.g. "Before card redesign".' },
    }),
  },
  {
    name: 'figma_restore',
    timeoutMs: 60_000,
    description:
      'Restore a previously created checkpoint. Replaces the recorded source nodes with clones from the backup. Node ids change; use figma_find afterwards. Use only when the user wants a rollback.',
    inputSchema: object({ checkpointId: { type: 'string' } }, ['checkpointId']),
  },
  {
    name: 'figma_list_checkpoints',
    timeoutMs: 15_000,
    description: 'List safety checkpoints stored in this file (newest first), with label, scope, and node counts.',
    inputSchema: object({}),
  },
  {
    name: 'figma_pages',
    timeoutMs: 15_000,
    description: 'List all pages in the file, their child counts, and which page is current. Does not switch pages.',
    inputSchema: object({}),
  },
  {
    name: 'figma_library',
    timeoutMs: 45_000,
    description:
      'Inventory the local design system: components, component sets and variants, paint styles, text styles, effect styles. Check before creating a new component or color.',
    inputSchema: object({
      limit: { type: 'integer', minimum: 10, maximum: 500, description: 'Max items per category. Default 150.' },
    }),
  },
  {
    name: 'figma_notify',
    timeoutMs: 10_000,
    description: 'Show a short non-blocking toast inside Figma. Use sparingly for human-facing progress or completion notes.',
    inputSchema: object({
      message: { type: 'string', description: 'Toast text, max 180 characters.' },
      timeout: { type: 'integer', minimum: 1000, maximum: 10000, description: 'Milliseconds. Default 3500.' },
    }, ['message']),
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));
