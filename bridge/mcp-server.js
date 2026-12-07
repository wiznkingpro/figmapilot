import { VERSION } from './config.js';
import { createMcpServer } from './mcp-core.js';

const server = createMcpServer();
process.stderr.write(`FigmaPilot MCP ${VERSION} ready\n`);

process.on('uncaughtException', (error) => {
  process.stderr.write(`FigmaPilot MCP uncaught: ${error?.stack || error}\n`);
});
process.on('unhandledRejection', (error) => {
  process.stderr.write(`FigmaPilot MCP rejection: ${error?.stack || error}\n`);
});

process.stdin.on('end', () => {
  server.close().finally(() => {
    process.exitCode = 0;
  });
});
