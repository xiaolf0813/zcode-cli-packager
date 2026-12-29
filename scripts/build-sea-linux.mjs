#!/usr/bin/env node
// Build the Linux (linux-x64) SEA single-file binary of the ZCode agent CLI and
// package it into <out>/releases/. The upstream SEA builder works on a Windows
// host: it generates the SEA blob from the CLI bundle + embedded assets (TUI,
// plugins, skills, provider config, search tools) and injects it with postject.
// The resulting ELF needs no Node on the target machine.
//
// Flags: --pull / --skip-install / --skip-build (same meaning as build.mjs)
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { buildOutputs, ensureRepo, installDeps, readUpstreamVersion, resolvePaths, run } from "./upstream.mjs";

const { repo, out } = resolvePaths();
const flags = new Set(process.argv.slice(2));

await ensureRepo({ repo, pull: flags.has("--pull") });
if (!flags.has("--skip-install")) await installDeps({ repo });
if (!flags.has("--skip-build")) await buildOutputs({ repo });
const version = await readUpstreamVersion({ repo });

// Pre-seed the upstream node binary cache with a colon-safe extraction. The
// upstream downloader caches the linux tarball correctly, but its extraction
// step runs `tar -xf <absolute path>` — on a Windows host both GNU tar and
// bsdtar misread the drive colon as a remote host ("Cannot connect to D:").
// Extracting with cwd-relative paths and the System32 bsdtar (built-in xz)
// avoids that; upstream then short-circuits on the already-extracted binary.
async function sha256File(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function ensureLinuxNodeBinary({ repo }) {
  if (process.platform !== "win32") return; // non-Windows hosts extract fine upstream
  const nodeVersion = process.version.slice(1);
  const nodeCache = resolve(repo, "apps/zcode-cli/packages/cli/dist/sea-node-cache");
  const versionDir = resolve(nodeCache, `v${nodeVersion}`);
  const artifact = `node-v${nodeVersion}-linux-x64.tar.xz`;
  const artifactPath = resolve(versionDir, artifact);
  const extractRoot = resolve(versionDir, "linux-x64");
  const nodePath = resolve(extractRoot, `node-v${nodeVersion}-linux-x64`, "bin", "node");
  if (existsSync(nodePath)) return;

  const shasums = await (await fetch(`https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`)).text();
  const expected = shasums
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name === artifact)?.[0];
  if (!expected) throw new Error(`SHASUMS256.txt has no entry for ${artifact}`);

  await mkdir(versionDir, { recursive: true });
  if (!existsSync(artifactPath) || (await sha256File(artifactPath)) !== expected) {
    console.log(`[sea-linux] downloading ${artifact}`);
    const response = await fetch(`https://nodejs.org/dist/v${nodeVersion}/${artifact}`);
    if (!response.ok) throw new Error(`Failed to download ${artifact}: HTTP ${response.status}`);
    const tempDestination = `${artifactPath}.download`;
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tempDestination));
    await rename(tempDestination, artifactPath);
    const actual = await sha256File(artifactPath);
    if (actual !== expected) throw new Error(`Checksum mismatch for ${artifact}`);
  }

  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  await mkdir(extractRoot, { recursive: true });
  await run(tar, ["-xf", artifact, "-C", "linux-x64"], { cwd: versionDir });
  if (!existsSync(nodePath)) throw new Error(`Extracted archive did not contain ${nodePath}`);
}

await ensureLinuxNodeBinary({ repo });

// upstream SEA cross-build for linux-x64
await run(
  "node",
  [resolve(repo, "apps/zcode-cli/packages/cli/scripts/build-sea.mjs"), "--target", "linux-x64"],
  { cwd: repo },
);

// package: tar.gz holding the binary + a short Linux-specific README
const builtBinary = resolve(repo, "apps/zcode-cli/packages/cli/dist/zcode-linux-x64");
const staging = resolve(out, ".stage-sea");
await rm(staging, { recursive: true, force: true });
const packageStaging = resolve(staging, "zcode");
await mkdir(packageStaging, { recursive: true });
await copyFile(builtBinary, resolve(packageStaging, "zcode-linux-x64"));
await chmod(resolve(packageStaging, "zcode-linux-x64"), 0o755);
await writeFile(
  resolve(packageStaging, "README.txt"),
  `ZCode CLI Linux 二进制(linux-x64,SEA 单文件)
版本:ZCode ${version}(源码构建自 github.com/zai-org/ZCode)

内嵌 Node 运行时与全部资产(搜索工具、TUI、插件、provider 配置),目标机无需安装 Node。

安装:
  chmod +x zcode-linux-x64
  sudo cp zcode-linux-x64 /usr/local/bin/zcode    # 或将所在目录加入 PATH

常用命令:
  zcode               全屏交互 TUI
  zcode --mode yolo   yolo 权限模式
  zcode -p "任务"     无头单次执行
  zcode doctor        健康检查

登录:
  zcode login zai                   浏览器授权
  zcode login zai --no-browser      无桌面环境时打印授权 URL

数据目录:~/.zcode
`,
);
await mkdir(resolve(out, "releases"), { recursive: true });
const tarPath = resolve(out, "releases", `zcode-cli-${version}-linux-x64.tar.gz`);
const tar = process.platform === "win32"
  ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
  : "tar";
await run(tar, ["-czf", tarPath, "-C", staging, "zcode"]);
await rm(staging, { recursive: true, force: true });
console.log(`[sea-linux] release -> ${tarPath}`);
console.log(`[sea-linux] done (${version})`);
