#!/usr/bin/env node
/** ytimes-turbify-store-mcp: MCP server (stdio) for the Turbify Catalog API. Configuration: environment variables, see README. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.ts';
import { createServer, SERVER_NAME, SERVER_VERSION } from './server.ts';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write(SERVER_VERSION + '\n');
  process.exit(0);
}
if (args.includes('--help')) {
  process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}: MCP server (stdio) for the Turbify Catalog API.
Environment: TURBIFY_STORE_ID, TURBIFY_API_TOKEN (required); TURBIFY_READ_ONLY=true (no write tools);
TURBIFY_BACKUP_DIR (backups of changed/deleted items). Start it from an MCP client, not by hand.
`);
  process.exit(0);
}

const cfg = loadConfig();
// stdout carries the protocol: diagnostics go to stderr only, and never the token
process.stderr.write(`${SERVER_NAME} ${SERVER_VERSION}: store ${cfg.storeId || '(not set)'}${cfg.readOnly ? ', read-only' : ''}${cfg.problem ? ' - ' + cfg.problem : ''}\n`);
const server = createServer(cfg);
await server.connect(new StdioServerTransport());
