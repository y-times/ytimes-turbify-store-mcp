import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Writes the values before a change to <dir>/<store>-<UTC time>-<action>-<hash>.json (folder 0700, file 0600: it can hold
 * customer data for orders) and returns the path.
 */
export async function saveBackup(dir: string, storeId: string, action: string, ids: string[], data: Record<string, unknown>): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  const hash = createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 6);
  const file = join(dir, `${storeId}-${stamp}-${action}-${hash}.json`);
  await writeFile(file, JSON.stringify({ store: storeId, action, saved_utc: new Date().toISOString(), ...data }, null, 2), { mode: 0o600 });
  return file;
}
