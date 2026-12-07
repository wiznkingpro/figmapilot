![FigmaPilot connects a Figma document to an AI agent through a local bridge](preview.svg)

# FigmaPilot

FigmaPilot gives an AI agent **eyes and hands** in Figma Desktop. It is not another chat panel inside Figma: it is a local bridge that lets an MCP-capable agent inspect the real file, see rendered pixels, reuse the design system, apply batched edits, and verify the result.

## What it adds

- **Scene understanding** — a compact semantic tree of the current page, with bounds, auto-layout, fills, text snippets, component counts, and design-system hints.
- **Real vision** — exports the selection or target frames as PNG/JPG so the agent can check spacing, hierarchy, and text fit.
- **Precise inspection** — typography, fills, strokes, effects, constraints, variants, component properties, reactions, and style ids.
- **Batched editing** — frames, text, auto layout, components, instances, styles, grouping, arranging, and image fills. Created ids can be chained with `$0`, `$1` inside one call.
- **Safety** — checkpoints on a dedicated backup page, a read-only switch in the plugin UI, and a local-only pairing token.
- **A playbook** — the MCP server ships an operating protocol that teaches the agent to inspect before editing, reuse components, checkpoint destructive work, and verify visually.

## How to use

1. Install the Figma development plugin from `plugin/manifest.json`: **Figma Desktop → Plugins → Development → Import plugin from manifest**.
2. Start the bridge: `npm start` in the FigmaPilot folder. The AI client can also start it automatically.
3. Open **Plugins → Development → FigmaPilot** and press **Подключить**. On the first run no pairing code is needed; later `npm run pair` prints a fresh code.
4. Connect the MCP server (`bridge/mcp-server.js`) to the agent. In DSH, install this bundle. In another client, add a stdio MCP server with the same command.
5. Keep the FigmaPilot plugin window open while the agent works.

## Limits

- The plugin UI is the transport. Closing it disconnects the agent.
- The bridge binds to `127.0.0.1:3847`; the manifested domain is fixed, so changing the port requires updating `plugin/manifest.json`.
- The bridge and Figma must run on the same machine.
- Checkpoints restore content, not stable node ids. Restored nodes get new ids.
- Figma plugin APIs cannot undo the plugin's own edits as a single transaction; use checkpoints for risky work.
- No Figma REST token is used. The plugin only touches the open file.
