// A repo at a commit, cloned, installed and built once into the temp folder,
// and shared by every gx run of that commit after.
//
//   <tmp>/gx/<sha>/
//     repo/            the clone - renamed in only once it's installed
//     built/<script>   one for each --build script that has finished
//     lock/            held while anything above is being made

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import git from '@npmcli/git';
import npa from 'npm-package-arg';
import pacote from 'pacote';

export class GxError extends Error { }

export type PackageManager = 'npm' | 'pnpm';

// the commit a git spec names now, and where it can be cloned from - a
// hosted shortcut (github:owner/repo) over https, then ssh, as npm does
export async function resolveCommit(spec: string) {
  const parsed = npa(spec);
  if (parsed.type !== 'git') throw new GxError(`${spec} isn't a git repo - for a package from the registry, use npx`);
  const resolved = npa(await pacote.resolve(spec));
  const sha = resolved.gitCommittish;
  if (!sha) throw new GxError(`couldn't find the commit ${spec} is at`);
  const urls = parsed.hosted?.default === 'shortcut'
    ? [parsed.hosted.https({ noCommittish: true }), parsed.hosted.sshurl({ noCommittish: true })]
    : [resolved.fetchSpec!];
  return { sha, urls };
}

export const cacheRoot = () => join(tmpdir(), 'gx');

// The repo at sha, ready to run: cloned and installed if it isn't, and each
// of builds run if it hasn't been - all while holding the commit's lock, so
// two runs never make the same thing at once
export async function prepare(sha: string, urls: string[], builds: string[]) {
  const dir = join(cacheRoot(), sha);
  const repo = join(dir, 'repo');
  const done = (script: string) => join(dir, 'built', encodeURIComponent(script));
  if (existsSync(repo) && builds.every(script => existsSync(done(script)))) return { dir, repo, pm: await packageManager(repo) };

  await mkdir(dir, { recursive: true });
  const unlock = await lock(join(dir, 'lock'));
  try {
    if (!existsSync(repo)) await install(dir, repo, sha, urls);
    const pm = await packageManager(repo);
    for (const script of builds) {
      if (existsSync(done(script))) continue;
      say(`running ${script}`);
      await run(pm, ['run', script], repo, `${script} failed`);
      await mkdir(join(dir, 'built'), { recursive: true });
      await writeFile(done(script), '');
    }
    return { dir, repo, pm };
  } finally {
    await unlock();
  }
}

// clone and install into a folder of its own, then rename it to repo - so
// repo is only ever there whole
async function install(dir: string, repo: string, sha: string, urls: string[]) {
  for (const entry of await readdir(dir)) {
    if (entry.startsWith('repo.')) await rm(join(dir, entry), { recursive: true, force: true });
  }
  const temp = await mkdtemp(join(dir, 'repo.'));
  try {
    say(`cloning ${sha}`);
    await cloneFrom(urls, sha, temp);
    const pm = await packageManager(temp);
    say(`installing with ${pm}`);
    await run(pm, installArgs(pm, temp), temp, 'install failed');
    await rename(temp, repo);
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

async function cloneFrom(urls: string[], sha: string, target: string) {
  let last: unknown;
  for (const url of urls) {
    try {
      return await git.clone(url, sha, target);
    } catch (error) {
      last = error;
      await rm(target, { recursive: true, force: true });
      await mkdir(target);
    }
  }
  throw new GxError(`couldn't clone ${urls.join(' or ')}: ${(last as Error)?.message ?? last}`);
}

// the repo's package manager: what its packageManager field says, or its
// lockfile's - npm if neither says
export async function packageManager(repo: string): Promise<PackageManager> {
  const declared = (await readJson(join(repo, 'package.json')))?.packageManager;
  if (typeof declared === 'string') {
    const name = declared.split('@')[0];
    if (name === 'npm' || name === 'pnpm') return name;
    throw new GxError(`the repo uses ${name}, and gx runs npm and pnpm`);
  }
  return existsSync(join(repo, 'pnpm-lock.yaml')) ? 'pnpm' : 'npm';
}

function installArgs(pm: PackageManager, repo: string) {
  if (pm === 'pnpm') return existsSync(join(repo, 'pnpm-lock.yaml')) ? ['install', '--frozen-lockfile'] : ['install'];
  const locked = existsSync(join(repo, 'package-lock.json')) || existsSync(join(repo, 'npm-shrinkwrap.json'));
  return [locked ? 'ci' : 'install', '--no-audit', '--no-fund'];
}

// a package manager's command, its output on stderr so gx's stdout is only
// ever the bin's
export function run(pm: PackageManager, args: string[], cwd: string, failed: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(pm, args, { cwd, stdio: ['ignore', 2, 2], shell: process.platform === 'win32' });
    child.on('error', error => reject((error as NodeJS.ErrnoException).code === 'ENOENT'
      ? new GxError(`${pm} isn't installed`) : error));
    child.on('exit', code => code === 0 ? resolve() : reject(new GxError(failed)));
  });
}

// A lock is a folder with its holder's pid in it, renamed into place whole -
// a rename onto a folder that's there fails, so only one run gets it. One
// whose holder has died is taken over.
async function lock(path: string) {
  let waiting = false;
  for (; ;) {
    const mine = await mkdtemp(`${path}.`);
    await writeFile(join(mine, 'pid'), String(process.pid));
    try {
      await rename(mine, path);
      return () => rm(path, { recursive: true, force: true });
    } catch (error) {
      await rm(mine, { recursive: true, force: true });
      if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
    const pid = Number(await readFile(join(path, 'pid'), 'utf8').catch(() => ''));
    if (pid && !alive(pid)) {
      await rm(path, { recursive: true, force: true });
      continue;
    }
    if (!waiting) say(`waiting for another gx (pid ${pid}) to finish preparing`);
    waiting = true;
    await sleep(250);
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function readJson(path: string) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

export const say = (message: string) => process.stderr.write(`gx: ${message}\n`);
