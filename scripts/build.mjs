#!/usr/bin/env node
// Full pipeline: ensure repo -> install deps -> build shared dist + CLI bundle
// -> assemble standalone package -> zip. Windows-first (bsdtar, win-x64 assets).
//
// Flags:
//   --pull          git pull --ff-only when the repo already exists
//   --skip-install  reuse installed node_modules
//   --skip-build    reuse existing dist outputs (assemble + zip only)
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
// Work products default to the CALLER's working directory: running the script
// in directory X clones the upstream repo to X\ZCode and builds the package in
// X\zcode-cli. Explicit ZCODE_REPO_DIR / ZCODE_CLI_OUT environment variables
// always take precedence (e.g. machines with redirected profiles).
const repo = resolve(process.env.ZCODE_REPO_DIR ?? join(process.cwd(), "ZCode"));
const out = resolve(process.env.ZCODE_CLI_OUT ?? join(process.cwd(), "zcode-cli"));
const flags = new Set(process.argv.slice(2));
if (existsSync(resolve(process.cwd(), "scripts", "build.mjs")) && existsSync(resolve(process.cwd(), ".git"))) {
  console.warn("[build] NOTE: running inside the packager checkout itself; prefer a dedicated work directory");
}

const run = (command, args, { cwd = repo } = {}) => {
  console.log(`[build] ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: cwd ?? undefined,
    stdio: "inherit",
    shell: process.platform === "win32", // resolve pnpm.cmd etc.
    env: { ...process.env, ZCODE_ENV: "production" },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status})`);
  }
};

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

// 1. ensure the upstream repository
if (!existsSync(repo)) {
  await mkdir(dirname(repo), { recursive: true });
  run("git", ["clone", "--depth", "1", "https://github.com/zai-org/ZCode.git", repo], {
    cwd: dirname(repo),
  });
} else if (flags.has("--pull")) {
  run("git", ["pull", "--ff-only"]);
}
const { version } = await readJson(resolve(repo, "package.json"));

// 2. install the CLI dependency closure (upstream root workspace)
if (!flags.has("--skip-install")) {
  run("pnpm", [
    "install",
    "--frozen-lockfile",
    "--filter", "@zcode/cli...",
    "--filter", "@zcode/zcode-cua", // root "prepare" hook typechecks this package
    "--filter", "zcode-cli", // sub-workspace root devDeps (turbo, esbuild, tsx...)
  ]);
}

// 3. build outputs
if (!flags.has("--skip-build")) {
  // upstream build:sea:prepare step 1: some SEA/TUI asset collectors require it
  run("pnpm", ["exec", "tsc", "-b", "packages/shared", "--force"]);
  // CLI bundle; ZCODE_ENV=production embeds the production provider config
  run("pnpm", ["--filter", "@zcode/cli...", "build"]);
}

// 4. assemble the standalone package (pass the resolved paths down explicitly,
//    so a directly-invoked assemble.mjs always agrees with this run)
const assemble = resolve(scriptDir, "assemble.mjs");
console.log(`[build] node ${assemble}`);
{
  const result = spawnSync(process.execPath, [assemble], {
    stdio: "inherit",
    env: { ...process.env, ZCODE_ENV: "production", ZCODE_REPO_DIR: repo, ZCODE_CLI_OUT: out },
  });
  if (result.status !== 0) throw new Error(`assemble failed (exit ${result.status})`);
}

// 5. zip the product tree (staging copy keeps releases/ out of the archive)
const staging = await mkdtemp(join(tmpdir(), "zcode-cli-zip-"));
try {
  const outBasename = out.split(/[\\/]/).pop();
  const packageStaging = join(staging, outBasename);
  await mkdir(packageStaging, { recursive: true });
  for (const entry of ["agent", "bin", "package.json", "README.txt"]) {
    await cp(resolve(out, entry), resolve(packageStaging, entry), { recursive: true });
  }
  await mkdir(resolve(out, "releases"), { recursive: true });
  const zipPath = resolve(out, "releases", `zcode-cli-${version}-win-x64.zip`);
  // Windows ships bsdtar as System32\tar.exe; -a infers zip from the extension.
  const tar = process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  run(tar, ["-a", "-cf", zipPath, "-C", staging, outBasename], { cwd: undefined });
  console.log(`[build] release -> ${zipPath}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
console.log(`[build] done (${version})`);
