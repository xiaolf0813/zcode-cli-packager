#!/usr/bin/env node
// Full pipeline: ensure repo -> install deps -> build outputs -> assemble
// standalone package -> zip. Windows-first (bsdtar, win-x64 assets).
//
// Flags:
//   --pull          git pull --ff-only when the repo already exists
//   --skip-install  reuse installed node_modules
//   --skip-build    reuse existing dist outputs (assemble + zip only)
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildOutputs, ensureRepo, installDeps, readUpstreamVersion, resolvePaths, run } from "./upstream.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const { repo, out } = resolvePaths();
const flags = new Set(process.argv.slice(2));
if (existsSync(resolve(process.cwd(), "scripts", "build.mjs")) && existsSync(resolve(process.cwd(), ".git"))) {
  console.warn("[build] NOTE: running inside the packager checkout itself; prefer a dedicated work directory");
}

await ensureRepo({ repo, pull: flags.has("--pull") });
if (!flags.has("--skip-install")) await installDeps({ repo });
if (!flags.has("--skip-build")) await buildOutputs({ repo });
const version = await readUpstreamVersion({ repo });

// assemble the standalone package (pass the resolved paths down explicitly,
// so a directly-invoked assemble.mjs always agrees with this run)
const assemble = resolve(scriptDir, "assemble.mjs");
console.log(`[build] node ${assemble}`);
{
  const result = spawnSync(process.execPath, [assemble], {
    stdio: "inherit",
    env: { ...process.env, ZCODE_ENV: "production", ZCODE_REPO_DIR: repo, ZCODE_CLI_OUT: out },
  });
  if (result.status !== 0) throw new Error(`assemble failed (exit ${result.status})`);
}

// zip the product tree (staging copy keeps releases/ out of the archive)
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
  // Direct exe spawn (no shell) so paths with spaces stay intact.
  const tar = process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  await run(tar, ["-a", "-cf", zipPath, "-C", staging, outBasename]);
  console.log(`[build] release -> ${zipPath}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
console.log(`[build] done (${version})`);
