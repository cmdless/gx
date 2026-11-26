# @cmdless/gx

npx for git: runs a package's bin straight from a git repo — a workspace in a monorepo included — cloned, installed and built once per commit, then reused until the ref moves.

```
npx @cmdless/gx [options] <repo>[#ref] [args...]
```

```
npx @cmdless/gx github:owner/repo
npx @cmdless/gx -w packages/cli github:owner/repo#main --some-flag
npx @cmdless/gx --build build -w @owner/app github:owner/repo#v1.2.0
```

- `<repo>` — anything npm installs from git: `github:owner/repo`, `owner/repo`, `git+https://…`, `git+ssh://…`. `#ref` is a branch, tag, commit or `semver:<range>`; the default branch if left out.
- `-w, --workspace <path or name>` — the package in the repo to run, by its path or its name. The root package if left out.
- `--build <script>` — a root script to run once for the commit before the bin — its build, say. Repeat it for more; they run in order.
- `--bin <name>` — which of the package's bins, when it has several and none is named after the package.

Options come before the repo; everything after it goes to the bin, which runs with node in the folder you ran gx in, with its stdio, and its exit code is gx's.

## What it does

1. Resolves the ref to a commit (`git ls-remote`, through [pacote](https://github.com/npm/pacote), as npm does).
2. If that commit isn't in the cache, clones it (shallowly, where the host allows) and installs it with the repo's package manager — pnpm if its `packageManager` field or a `pnpm-lock.yaml` says so, npm otherwise — `npm ci` or `pnpm install --frozen-lockfile` when there's a lockfile. An install runs the root `prepare` script, as installing from git always has.
3. Runs each `--build` script that hasn't finished for that commit before.
4. Runs the bin.

Each commit is cached once, whatever's run from it, in `<temp folder>/gx/<commit>`:

```
repo/             the clone, installed - there only once the install finished
built/<script>    each --build script that finished
lock/             while a run is preparing it; other runs wait
```

The temp folder is cleared by the system, so there's nothing to clean up. If a run fails after the install, gx says where the commit is cached — delete that folder to start it over.

Only the ref's lookup needs the network once a commit is cached, and that lookup is every run — it's how gx knows the ref hasn't moved.

## Monorepos

With npm workspaces or pnpm, a package's bin is only linked where something depends on it — so gx doesn't use the links: it reads the bin from the package's `package.json` and runs it itself, with the package's and the root's `node_modules/.bin` on `PATH`.

A bin that's built needs its build: `--build` with a root script. A script that builds just one app — `"build:cli": "npm run build -w packages/core -w packages/cli"` — keeps the first run short, and other apps from the same commit run their own builds when they're first asked for.

## Limits

- npm and pnpm; a repo whose `packageManager` is yarn is refused.
- Bins are run with node.
- Builds of two apps from one commit can clean the same shared output — a `rimraf dist` in a shared package — while the other app runs from it.
