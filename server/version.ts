import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';

function findPackageJson(): { version: string } {
  let dir = import.meta.dirname;
  for (let i = 0; i < 5; i++) {
    const candidate = join(dir, 'package.json');
    if (existsSync(candidate)) {
      return JSON.parse(readFileSync(candidate, 'utf-8'));
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { version: '0.0.0' };
}

export const APP_VERSION = findPackageJson().version;
