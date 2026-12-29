# zcode-cli-packager

把开源仓库 [zai-org/ZCode](https://github.com/zai-org/ZCode) 的 `apps/zcode-cli` 打包成**只依赖 Node.js 的独立发行 zip** 的一组脚本。

产物:一个 zip,解压到任意位置、把其中 `bin` 目录加入 PATH,即可在终端使用 `zcode`(全屏交互 TUI 与无头 `-p` 模式均可),不依赖 ZCode 桌面客户端与源码仓库。

## 前置条件(打包机)

- Windows 10+(打包用到系统自带 bsdtar 与 win-x64 资产)
- Node.js >= 22(构建与运行都需要)
- pnpm 10.x(上游仓库 mise.toml 钉住 10.33.2)
- git

## 用法

```sh
node scripts/build.mjs                    # 全流程:clone/pull → 安装依赖 → 构建 → 组装 → zip
node scripts/build.mjs --pull             # 已有仓库时先 git pull --ff-only
node scripts/build.mjs --skip-install     # 复用已安装的依赖
node scripts/build.mjs --skip-build       # 复用已构建的 dist,仅组装 + 打包
```

产物:

- `<out>` 目录:可运行的独立安装(等同解压 zip 后的样子)
- `<out>/releases/zcode-cli-<版本>-win-x64.zip`:发行包

默认路径:**工作产物落在运行脚本时所在的目录(cwd)**——在目录 X 中运行,上游仓库克隆到 `X\ZCode`,产物在 `X\zcode-cli`。可用环境变量覆盖(重定向了用户目录的机器建议设置):

| 环境变量 | 默认值 | 含义 |
| --- | --- | --- |
| `ZCODE_REPO_DIR` | `<运行目录>\ZCode` | 上游源码仓库位置(不存在会自动 clone) |
| `ZCODE_CLI_OUT` | `<运行目录>\zcode-cli` | 产物目录 |

本机安装:把产物目录下的 `bin` 加入用户 PATH,或运行 `powershell -File scripts/add-to-path.ps1 -Entry <产物目录>\bin`(不传 `-Entry` 时默认 `%USERPROFILE%\zcode-cli\bin`)。

## 产物布局

```
zcode-cli/
├── README.txt            面向使用者的说明
├── package.json          zcode-cli-standalone
├── bin/
│   ├── zcode.cmd         启动器(CMD/PowerShell,%~dp0 相对解析)
│   └── zcode             启动器(Git Bash,dirname 相对解析)
└── agent/
    ├── zcode.cjs         CLI 主程序(esbuild bundle)
    ├── provider/zcode-builtin.json   内置生产 provider 配置
    ├── THIRD-PARTY-NOTICES.md
    └── node_modules/
        ├── @zcode/tui/               TUI 运行时(官方 SEA 资产收集器输出)
        ├── playwright-core/          bundle external
        ├── koffi/                    bundle external
        └── @napi-rs/keyring/         bundle external(含各平台预编译包)
```

## Linux 二进制(SEA 单文件)

`scripts/build-sea-linux.mjs` 在 Windows 主机上交叉构建 **linux-x64 SEA 单文件二进制**(内嵌 Node 运行时、搜索工具、TUI、插件与 provider 配置,目标机无需安装 Node):

```sh
node scripts/build-sea-linux.mjs            # 同样支持 --pull / --skip-install / --skip-build
```

产物:`<out>/releases/zcode-cli-<版本>-linux-x64.tar.gz`(内含 `zcode-linux-x64` 与 Linux 版 README)。目标机:`chmod +x zcode-linux-x64` 后加入 PATH 即可。

注意:上游 SEA 构建会从 nodejs.org/dist 下载 linux-x64 Node 二进制(约 25 MB,SHA256 校验);macOS 目标需要 macOS 主机做 ad-hoc 签名,本脚本未覆盖。

## 原理简述

- `apps/zcode-cli` 的构建脚本(esbuild)把 4 个包声明为 external:`@zcode/tui`、`playwright-core`、`koffi`、`@napi-rs/keyring`,其余全部打进 `zcode.cjs`。
- 因此独立包 = bundle + 这 4 个 external + TUI 运行时资产 + provider 配置。
- TUI 运行时直接复用上游官方 SEA 资产收集器(`scripts/sea-tui-assets.mjs` 的 `collectSeaTuiAssets`)铺到 `agent/node_modules/@zcode/tui`,node-bundle 模式下 ESM 正好从该路径解析;收集器还会补上 `package.json`(SEA 不需要,但 node-bundle 解析需要)。
- 构建期前置:`packages/shared` 需要 `tsc -b packages/shared --force` 产物(即上游 `build:sea:prepare` 的第一步),脚本已包含;CLI bundle 构建需 `ZCODE_ENV=production` 以内嵌生产 provider 配置。

## 已知限制

- Windows node-bundle zip 中搜索工具 rg/ugrep **未内嵌**(SEA 形态才内嵌)。裸机使用若发现搜索降级,安装 ripgrep 进 PATH 即可。
- 上游大版本重构构建布局后,脚本可能需要跟进调整。
- 打包流程按 Windows 主机编写(资产收集目标 win-x64/linux-x64、bsdtar 打包);Linux 二进制为交叉构建产物,建议在真实 Linux 环境跑一次 `zcode doctor` 验证。
