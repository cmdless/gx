#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { GxError, prepare, resolveCommit, say } from './cache.js';
import { findBin, findPackage } from './target.js';

const USAGE = `usage: gx [options] <repo>[#ref] [args...]

Runs a package's bin from a git repo at a commit, as npx runs one from the
registry: cloned, installed and built once per commit, in the temp folder.

  <repo>             github:owner/repo, git+https://..., git+ssh://... -
                     anything npm installs from git; #ref is a branch, tag,
                     commit or semver:<range>, the default branch if left out
  -w, --workspace    the package in the repo, by its path or name - the
                     root package if left out
  --build <script>   a root script to run once for the commit before the bin,
                     such as its build - repeat it for more, run in order
  --bin <name>       which of the package's bins, if it has several and none
                     is named after it
  -h, --help
  -v, --version`;

type Options = { spec: string; args: string[]; workspace?: string; builds: string[]; bin?: string };

function parse(argv: string[]): Options | undefined {
  const builds: string[] = [];
  let workspace: string | undefined;
  let bin: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = () => {
      const next = inline ?? argv[++i];
      if (next === undefined) throw new GxError(`${flag} takes a value`);
      return next;
    };
    switch (flag) {
      case '-h': case '--help': return undefined;
      case '-v': case '--version':
        console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
        process.exit(0);
      case '-w': case '--workspace': workspace = value(); break;
      case '--build': builds.push(value()); break;
      case '--bin': bin = value(); break;
      case '--': {
        const [spec, ...args] = argv.slice(i + 1);
        return spec === undefined ? undefined : { spec, args, workspace, builds, bin };
      }
      default:
        if (arg.startsWith('-')) throw new GxError(`no option ${flag}`);
        return { spec: arg, args: argv.slice(i + 1), workspace, builds, bin };
    }
  }
  return undefined;
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (!options) {
    console.error(USAGE);
    return 1;
  }
  const { sha, urls } = await resolveCommit(options.spec);
  const { dir, repo, pm } = await prepare(sha, urls, options.builds);
  try {
    const pkg = await findPackage(repo, pm, options.workspace);
    const bin = await findBin(pkg, options.bin);
    if (!existsSync(bin)) throw new GxError(`${bin} isn't there - does it need --build?`);
    return await exec(bin, options.args, [join(pkg, 'node_modules', '.bin'), join(repo, 'node_modules', '.bin')]);
  } catch (error) {
    if (error instanceof GxError) say(`(the commit is cached in ${dir} - delete it to start over)`);
    throw error;
  }
}

// the bin, with node, in this folder - its exit is gx's
function exec(bin: string, args: string[], paths: string[]) {
  const PATH = [...paths, process.env.PATH].filter(Boolean).join(delimiter);
  const child = spawn(process.execPath, [bin, ...args], { stdio: 'inherit', env: { ...process.env, PATH } });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  // the terminal sends ^C to the bin too - gx waits for it to exit
  const ignore = () => { };
  process.on('SIGINT', ignore);
  process.on('SIGTERM', forward);
  process.on('SIGHUP', forward);
  return new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      process.off('SIGINT', ignore);
      process.off('SIGTERM', forward);
      process.off('SIGHUP', forward);
      if (signal) process.kill(process.pid, signal);
      resolve(code ?? 1);
    });
  });
}

main().then(code => process.exitCode = code, error => {
  say(error instanceof GxError ? error.message : error?.stack ?? String(error));
  process.exitCode = 1;
});
