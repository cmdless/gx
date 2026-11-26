// Which package in the repo, and which of its bins - chosen as npx would.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { GxError, readJson } from './cache.js';
import type { PackageManager } from './cache.js';

type Workspace = { name: string; path: string };

// the package a -w names, by its path in the repo or its name - the repo's
// root package without one
export async function findPackage(repo: string, pm: PackageManager, workspace?: string) {
  if (workspace === undefined) return repo;
  const byPath = resolve(repo, workspace);
  const rel = relative(repo, byPath);
  if (!rel.startsWith('..') && !isAbsolute(rel) && existsSync(join(byPath, 'package.json'))) return byPath;
  const all = await workspaces(repo, pm);
  const found = all.find(each => each.name === workspace);
  if (!found) throw new GxError(`no workspace ${workspace} - there's ${all.map(each => each.name).join(', ') || 'none'}`);
  return found.path;
}

async function workspaces(repo: string, pm: PackageManager): Promise<Workspace[]> {
  const [command, args] = pm === 'pnpm'
    ? ['pnpm', ['ls', '--recursive', '--depth', '-1', '--json']]
    : ['npm', ['query', '.workspace']];
  const { stdout } = await promisify(execFile)(command, args, { cwd: repo, shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  return (JSON.parse(stdout) as Workspace[])
    .filter(each => each.name && each.path && resolve(each.path) !== resolve(repo))
    .map(({ name, path }) => ({ name, path }));
}

// the file a package's bin runs: its only one, or the one named after it,
// or the one asked for
export async function findBin(dir: string, asked?: string) {
  const pkg = await readJson(join(dir, 'package.json'));
  if (!pkg) throw new GxError(`${dir} has no package.json`);
  const name: string = pkg.name ?? '';
  const unscoped = name.replace(/^@[^/]+\//, '');
  const bins: Record<string, string> = typeof pkg.bin === 'string' ? { [unscoped]: pkg.bin } : pkg.bin ?? {};
  const names = Object.keys(bins);
  const what = name || 'the root package';
  if (names.length === 0) throw new GxError(`${what} has no bin - pick a workspace with -w`);
  const chosen = asked ?? (names.length === 1 ? names[0] : names.includes(unscoped) ? unscoped : undefined);
  if (chosen === undefined) throw new GxError(`${what} has bins ${names.join(', ')} - pick one with --bin`);
  if (!(chosen in bins)) throw new GxError(`${what} has no bin ${chosen} - there's ${names.join(', ')}`);
  return join(dir, bins[chosen]);
}
