#!/usr/bin/env node
// Shared helpers for driving the upstream zai-org/ZCode repository.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Work products default to the CALLER's working directory: running a script in
// directory X clones the upstream repo to X\ZCode and builds the package in
// X\zcode-cli. Explicit ZCODE_REPO_DIR / ZCODE_CLI_OUT environment variables
// always take precedence (e.g. machines with redirected profiles).
export const resolvePaths = () => ({
  repo: resolve(process.env.ZCODE_REPO_DIR ?? join(process.cwd(), "ZCode")),
  out: resolve(process.env.ZCODE_CLI_OUT ?? join(process.cwd(), "zcode-cli")),
});

// shell:false by default so arguments may contain spaces (paths under the
// caller's cwd); commands that only exist as .cmd shims on Windows (pnpm) must
// pass shell:true. When shell mode is on, args carrying glob/brace characters
// get double-quoted so neither sh globs nor cmd mangles them.
const quoteForShell = (arg) =>
  /[\s*?{}"'\\]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg;

export const run = (command, args, { cwd = null, env = {}, shell = false } = {}) => {
  const useShell = process.platform === "win32" && shell;
  const rendered = useShell ? args.map(quoteForShell).join(" ") : args.join(" ");
  console.log(`[build] ${command} ${rendered}`);
  const result = spawnSync(useShell ? `${command} ${rendered}` : command, useShell ? [] : args, {
    cwd: cwd ?? undefined,
    stdio: "inherit",
    shell: useShell,
    env: { ...process.env, ZCODE_ENV: "production", ...env },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${rendered} failed (exit ${result.status})`);
  }
};

export async function ensureRepo({ repo, pull = false }) {
  if (!existsSync(repo)) {
    await mkdir(dirname(repo), { recursive: true });
    await run("git", ["clone", "--depth", "1", "https://github.com/zai-org/ZCode.git", repo], {
      cwd: dirname(repo),
    });
  } else if (pull) {
    await run("git", ["pull", "--ff-only"], { cwd: repo });
  }
}

// pnpm only exists as a .cmd shim on Windows, so it runs through the shell.
// The {dir}... selector installs dependencies for EVERY apps/zcode-cli package
// plus their workspace dependencies — the SEA asset collectors reference all of
// them (node-repl-host runtime, plugins, skills), not just the @zcode/cli
// closure. zcode-cli (sub-workspace root) carries the build toolchain devDeps
// (esbuild, tsx) that packages resolve by walking up; @zcode/zcode-cua keeps
// the upstream root "prepare" hook working.
export const installDeps = ({ repo }) =>
  run(
    "pnpm",
    [
      "install",
      "--frozen-lockfile",
      "--filter={./apps/zcode-cli/packages/*}...",
      "--filter=zcode-cli",
      "--filter=@zcode/zcode-cua",
    ],
    { cwd: repo, shell: true },
  );

export const buildOutputs = async ({ repo }) => {
  // Canonical SEA-grade build prep, defined upstream as "build:sea:prepare":
  // builds every apps/zcode-cli package plus their workspace dependencies, so
  // the node-bundle AND the SEA asset collectors (node-repl-host runtime,
  // plugins, skills) are all present. Invoking the upstream script by name
  // avoids re-encoding its workspace filter expressions here.
  // ZCODE_ENV=production embeds the production provider config.
  await run("pnpm", ["run", "build:sea:prepare"], { cwd: repo, shell: true });
};

export const readUpstreamVersion = async ({ repo }) =>
  JSON.parse(await readFile(resolve(repo, "package.json"), "utf8")).version;
