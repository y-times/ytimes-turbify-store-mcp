import { homedir } from 'node:os';
import { join } from 'node:path';
import { ID_PATTERN } from './fields.ts';

export interface Config {
  storeId: string;
  token: string;
  readOnly: boolean;
  backupDir: string;
  catalogUrl?: string;
  queryUrl?: string;
  orderUrl?: string;
  customStatusUrl?: string;
  problem?: string;   // set when the server cannot call the API; every tool then explains how to fix the setup
}

export const SETUP_HELP = 'Set TURBIFY_STORE_ID (the store ID, e.g. yhst-12345678901234 or mystore) and TURBIFY_API_TOKEN '
  + '(the API token Turbify e-mailed for your Partner ID; see Store Manager > Real-Time Links > API Settings) in the MCP server\'s environment. Claude Desktop: Settings > Extensions > Turbify Store > Configure. '
  + 'Claude Code: claude mcp add --env TURBIFY_STORE_ID=... --env TURBIFY_API_TOKEN=... --transport stdio turbify-store -- npx -y ytimes-turbify-store-mcp@latest';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const storeId = (env.TURBIFY_STORE_ID ?? '').trim();
  const token = (env.TURBIFY_API_TOKEN ?? '').trim();
  const cfg: Config = {
    storeId, token,
    readOnly: /^(1|true|yes|on)$/i.test((env.TURBIFY_READ_ONLY ?? '').trim()),
    backupDir: (env.TURBIFY_BACKUP_DIR ?? '').trim() || defaultBackupDir(env),
    catalogUrl: env.TURBIFY_CATALOG_URL?.trim() || undefined,
    queryUrl: env.TURBIFY_CATALOG_QUERY_URL?.trim() || undefined,
    orderUrl: env.TURBIFY_ORDER_URL?.trim() || undefined,
    customStatusUrl: env.TURBIFY_CUSTOM_STATUS_URL?.trim() || undefined,
  };
  // An unset Claude Desktop setting can arrive as the literal "${user_config.x}"
  const unset = (v: string) => v === '' || v.startsWith('${');
  if (unset(storeId) || unset(token)) cfg.problem = 'The store ID or API token is not set. ' + SETUP_HELP;
  else if (!ID_PATTERN.test(storeId)) cfg.problem = `TURBIFY_STORE_ID "${storeId}" is not a store ID (letters, digits and - only). ` + SETUP_HELP;
  if (cfg.backupDir.startsWith('${')) cfg.backupDir = defaultBackupDir(env);
  return cfg;
}

/** Per-user state folder: Windows %LOCALAPPDATA%, macOS ~/Library/Application Support, else $XDG_STATE_HOME or ~/.local/state. */
export function defaultBackupDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const home = env.HOME || env.USERPROFILE || homedir();
  let base: string;
  if (platform === 'win32') base = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  else if (platform === 'darwin') base = join(home, 'Library', 'Application Support');
  else base = env.XDG_STATE_HOME || join(home, '.local', 'state');
  return join(base, 'ytimes-turbify-store-mcp', 'backups');
}
