// An app's folder from its name; scripts/app_dirs.py says where apps live.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** `apps/<app>` or `apps/hyperfeed/products/<app>`, relative to the repository root. */
export function appDir(app) {
  const product = `apps/hyperfeed/products/${app}`;
  return existsSync(join(ROOT, product)) ? product : `apps/${app}`;
}
