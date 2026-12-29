#!/usr/bin/env node
// Assemble a standalone ZCode agent CLI package that depends only on Node.js,
// not on the development repository. Layout mirrors the agent/ subtree of the
// upstream unified distribution (zai-org/ZCode scripts/build-zcode.mjs):
//   <out>/bin/zcode, bin/zcode.cmd      launchers resolving agent/ relative to self
//   <out>/agent/zcode.cjs               CLI bundle (esbuild output)
//   <out>/agent/provider/zcode-builtin.json
//   <out>/agent/node_modules/@zcode/tui/...    official SEA TUI assets
//   <out>/agent/node_modules/<externals>/...   bundle externals + dependency trees
import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

// Defaults resolve against the CALLER's working directory; explicit
// ZCODE_REPO_DIR / ZCODE_CLI_OUT environment variables take precedence.
const repo = resolve(process.env.ZCODE_REPO_DIR ?? join(process.cwd(), "ZCode"));
const out = resolve(process.env.ZCODE_CLI_OUT ?? join(process.cwd(), "zcode-cli"));
const stage = resolve(out, ".stage");
const agent = resolve(out, "agent");
const cliDist = resolve(repo, "apps/zcode-cli/packages/cli/dist");
const cliPkgJson = resolve(repo, "apps/zcode-cli/packages/cli/package.json");
const rootVersion = JSON.parse(await readFile(resolve(repo, "package.json"), "utf8")).version;
const { collectSeaTuiAssets, seaTuiAssetPrefix } = await import(
  pathToFileURL(resolve(repo, "apps/zcode-cli/packages/cli/scripts/sea-tui-assets.mjs")).href,
);

const pathExists = async (path) => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};

// The script owns this exact set inside <out>; anything else is left untouched.
for (const entry of ["agent", "bin", "package.json", "README.txt", "assemble.mjs"]) {
  await rm(resolve(out, entry), { recursive: true, force: true });
}

// 1. bundle + adjacent runtime resources
await cp(resolve(cliDist, "zcode.cjs"), resolve(agent, "zcode.cjs"));
await chmod(resolve(agent, "zcode.cjs"), 0o755);
await cp(resolve(cliDist, "provider"), resolve(agent, "provider"), { recursive: true });
await cp(resolve(cliDist, "THIRD-PARTY-NOTICES.md"), resolve(agent, "THIRD-PARTY-NOTICES.md"));
console.log("[assemble] staged agent bundle + provider config + notices");

// 2. TUI runtime via the official SEA asset collector (win-x64 target content;
//    the collected JS is platform-independent)
const { assets, manifest } = await collectSeaTuiAssets({
  root: resolve(repo, "apps/zcode-cli"),
  stagingDirectory: resolve(stage, "tui-assets"),
  target: "win-x64",
});
for (const file of manifest.files) {
  const destination = resolve(agent, file.path);
  await mkdir(dirname(destination), { recursive: true });
  await cp(assets[`${seaTuiAssetPrefix}${file.path}`], destination);
  await chmod(destination, file.mode ?? 0o644);
}
console.log(`[assemble] staged ${manifest.files.length} TUI runtime files`);

// 3. TUI package.json fallback: SEA never needs it, but node-bundle ESM
//    resolution of "@zcode/tui" does.
const tuiPkgDir = resolve(agent, "node_modules", "@zcode", "tui");
if (!(await pathExists(resolve(tuiPkgDir, "package.json")))) {
  await cp(resolve(repo, "apps/zcode-cli/packages/tui/package.json"), resolve(tuiPkgDir, "package.json"));
  console.log("[assemble] added @zcode/tui package.json (manifest did not carry it)");
}

// 4. bundle externals + their dependency trees (mirrors the upstream
//    zcode-distribution copyRuntimePackageTree logic)
const requireFromCli = createRequire(cliPkgJson);
const shouldCopyPath = (packageDirectory, source) => {
  const rel = relative(packageDirectory, source);
  if (!rel) return true;
  const parts = rel.split(sep);
  return !parts.includes("node_modules") && !parts.includes(".git");
};
const resolvePkgJsonPath = async (fromRequire, name) => {
  try {
    return fromRequire.resolve(`${name}/package.json`);
  } catch (error) {
    if (error?.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    let current = dirname(fromRequire.resolve(name));
    for (;;) {
      const candidate = resolve(current, "package.json");
      if (await pathExists(candidate)) {
        const json = JSON.parse(await readFile(candidate, "utf8"));
        if (json.name === name) return candidate;
      }
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
};
const seen = new Set();
const copyPackageTree = async (name) => {
  if (seen.has(name)) return;
  seen.add(name);
  const pkgJsonPath = await resolvePkgJsonPath(requireFromCli, name);
  const packageDirectory = dirname(pkgJsonPath);
  const destination = resolve(agent, "node_modules", ...name.split("/"));
  await mkdir(dirname(destination), { recursive: true });
  await cp(packageDirectory, destination, {
    dereference: true, // pnpm links to the virtual store; ship real files
    force: true,
    recursive: true,
    filter: (source) => shouldCopyPath(packageDirectory, source),
  });
  const json = JSON.parse(await readFile(pkgJsonPath, "utf8"));
  const dependencies = Object.assign({}, json.dependencies, json.optionalDependencies);
  for (const dependencyName of Object.keys(dependencies)) {
    try {
      await copyPackageTree(dependencyName);
    } catch (error) {
      if (!Object.hasOwn(json.optionalDependencies ?? {}, dependencyName)) throw error;
      console.warn(`[assemble] optional package ${dependencyName} unavailable; skipped`);
    }
  }
};
for (const name of ["playwright-core", "koffi", "@napi-rs/keyring"]) {
  await copyPackageTree(name);
}
console.log(`[assemble] staged externals: ${[...seen].join(", ")}`);

// 5. launchers (resolve agent/ relative to the launcher's own location)
await mkdir(resolve(out, "bin"), { recursive: true });
await writeFile(
  resolve(out, "bin", "zcode.cmd"),
  `@echo off\r\nnode "%~dp0..\\agent\\zcode.cjs" %*\r\n`,
);
await writeFile(
  resolve(out, "bin", "zcode"),
  `#!/bin/sh\nexec node "$(dirname "$0")/../agent/zcode.cjs" "$@"\n`,
  { mode: 0o755 },
);

// 6. package root metadata + user-facing README
await writeFile(
  resolve(out, "package.json"),
  `${JSON.stringify({ name: "zcode-cli-standalone", private: true, type: "module", version: rootVersion }, null, 2)}\n`,
);
await writeFile(
  resolve(out, "README.txt"),
  `ZCode CLI 独立发行包(win-x64)
版本:ZCode ${rootVersion}(源码构建自 github.com/zai-org/ZCode)

要求:Node.js >= 22(唯一运行时依赖)

安装:
  1. 解压本 zip 到任意目录(路径可含空格)
  2. 把解压出来的 zcode-cli\\bin 目录加入 PATH
  3. 新开终端,运行 zcode 即可

常用命令:
  zcode               全屏交互 TUI
  zcode --mode yolo   yolo 权限模式
  zcode -p "任务"     无头单次执行
  zcode doctor        健康检查
  zcode login zai     浏览器授权登录(与桌面版 ZCode 共享凭据)

数据目录:%USERPROFILE%\\.zcode(凭据/配置/会话;与桌面版 ZCode 共享)

说明:
  - agent\\provider\\zcode-builtin.json 为内置生产 provider 配置,离线可用
  - 模型调用走 Z.AI 端点,需要 GLM Coding Plan 或 API 凭据
`,
);
await rm(stage, { recursive: true, force: true });
console.log(`[assemble] done -> ${out}`);
