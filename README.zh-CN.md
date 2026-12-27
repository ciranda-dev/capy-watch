<h1 align="center">Capy for Apple Watch</h1>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center">戴在手腕上的 Capy：查看你的房间、打开消息、以你自己的身份回复，身边不需要 iPhone。</p>

<p align="center">
  <img alt="许可证：AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue">
  <img alt="watchOS" src="https://img.shields.io/badge/watchOS-lightgrey">
</p>

## 为什么在手表上用 Capy

- **你自己账号下的一台设备。** 在保存着你 24 个单词的设备上输入一个简短的验证码，手表就关联到你的 Capy 账号，并按你其他设备显示的样子读取你的房间：消息、编辑、回应、置顶、投票、照片、文件和语音消息，房间的名称和图片，谁被封禁、禁言或移除，以及你的联系人。你也可以在手表上回应、投票和编辑自己的消息。
- **不需要 iPhone。** 它通过基于 HTTP 的中继自行连接到点对点网络，中继从不持有它的密钥：Noise 端到端运行，中继只转发密文。如果你的 iPhone 上装有 Capy，它无需输入验证码即可关联，并通过每个组织自己的网关访问该组织的房间。
- **直达你的房间。** 关联后，打开即是你的房间，每个房间都带有所属组织的名称；之后你在其他设备上加入的房间也会同步到手表。
- **谁有空。** 每位发送者的状态显示在其名字下方，直到状态清除。
- **你的联系人。** 你的联系人列在手表上；发起聊天或处理请求请在 iPhone 上操作。
- **你的语言。** English、Português、Español、العربية、简体中文、Français、Italiano、Deutsch、Nederlands、Polski、Русский、Українська、Türkçe、日本語、한국어 和 हिन्दी。
- **和 Capy 的其他部分一样点对点。** 它从保存各个房间的盲节点读取房间内容，并以轻量写入者的身份写入，由你的其他设备接收。[`DESIGN.md`](DESIGN.md) 说明了具体做法、它会检查什么以及它做不到什么。

所有这些都是 JavaScript，在 watchOS 上的 [Bare](https://github.com/holepunchto/bare) 中由 QuickJS-NG 运行；Swift 只用于 watchOS 要求的部分：应用入口、各个界面、启动 Bare 并传递其消息的桥接层，以及原生媒体功能（麦克风、Opus、WebP）。

## 平台

| 系统                  | 版本  | 状态    |
| --------------------- | ----- | ------- |
| watchOS 10 或更高版本 | 0.1.4 | Beta 版 |

## 安装

Capy for Apple Watch 未在 App Store 上架：请[从源代码构建](#从源代码构建)。

## 整体构成

| 仓库                                                                    | 说明                                                                   |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [capy](https://github.com/ciranda-dev/capy)                             | 适用于 macOS、Windows 和 Linux 的桌面应用（Electron）                  |
| [capy-mobile](https://github.com/ciranda-dev/capy-mobile)               | 适用于 iPhone 和 Android 的手机应用（Expo、React Native）              |
| **capy-watch**（本仓库）                                                | 基于 Bare 的 Apple Watch 应用                                          |
| [capy-worker](https://github.com/ciranda-dev/capy-worker)               | 每个应用都运行的 Pear-end：房间、通话、文件、设备和设备端 AI           |
| [capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway) | 通过 HTTP 将手表接入点对点网络的中继，不做托管                         |
| [capy-kit](https://github.com/ciranda-dev/capy-kit)                     | 公司为 Capy 自建的服务器：盲中继、盲节点、引导节点、手表网关和推送网关 |

Capy Enterprise（面向公司的组织、角色、席位和许可证）是 capy-worker 的商业扩展，由 Ciranda 开发：[capy.ciranda.dev/enterprise](https://capy.ciranda.dev/enterprise)。

## 从源代码构建

需要装有 Xcode 26 的 macOS、Node 24 或更高版本，以及 [XcodeGen](https://github.com/yonaskolb/XcodeGen)。引擎来自 [bare-watchos](https://github.com/ciranda-dev/bare-watchos) 的一份检出（Bare v1.40.2、bare-kit v3.5.2、bare-kit-swift v2.6.1），需在其中用它的 `./build.sh` 构建：

```sh
BARE_WATCHOS=../bare-watchos ./build.sh
```

该脚本会链接这份检出中的 Bare Kit（QuickJS-NG）并取用其 watchOS 预构建文件，构建 worklet 加载的其他原生插件，链接它们并打包 worklet（`app/worklet.bundle`、`app/notification.bundle`），生成 Xcode 项目，并为 watchOS 模拟器以及 watchOS 设备（不签名）构建应用。修改 JavaScript 后，运行 `./build.sh bundle app`；依赖项变更后，依次运行 `./build.sh bundle`、`npm run notices`，再运行 `./build.sh app`。

中继和盲节点是构建设置：`CAPY_RELAY_URL`（发布版中为 https；Debug 构建指定 `http://127.0.0.1:49443`）和 `CAPY_BLIND_PEERS`（以逗号分隔）：

```sh
BARE_KIT_LOCAL=1 xcodebuild -project app/CapyWatch.xcodeproj -scheme CapyWatch -configuration Release \
  -destination 'generic/platform=watchOS' CODE_SIGNING_ALLOWED=NO \
  CAPY_RELAY_URL=https://relay.example.com/v1/relay CAPY_BLIND_PEERS=<key> build
```

`CAPY_RELAY_URL=<https address> ./build.sh release` 会为 watchOS 设备和模拟器生成 Release 构建，连同其授权（entitlements）进行临时（ad hoc）签名，压缩为 zip 并附上 SHA-256，放在 `build/release` 中。`v*` 标签会在 GitHub 上运行此命令（`.github/workflows/release.yml`，使用仓库变量 `CAPY_RELAY_URL` 和 `CAPY_BLIND_PEERS`），并将构建产物附加到该版本发布中，供 iPhone 上的 Capy 嵌入。

要在模拟器中与这台 Mac 上的成员进行测试，先启动 `node tools/member.js`，再用 `RUN_ARGS='-blindPeers <the key it printed> -autoLink 1 -openRoom 1'` 运行 `./build.sh run`，然后把手表显示的验证码输入 `member.js`：手表会打开房间，显示 Ana 的消息、照片和语音消息，接着是她的置顶、编辑、回应、投票、文件，以及房间的新名称和图片。要在手表上运行，请在 `app/project.yml` 的设置中添加你自己的 `DEVELOPMENT_TEAM`。

## 测试

```sh
npm install
npm test             # Node, then Bare
npm run lint
```

这些测试让手表在本地测试网中运行，测试网中有一个真实的盲节点，以及像 [capy-worker](https://github.com/ciranda-dev/capy-worker) 那样运行的其他人的设备。`./build.sh test` 会在 watchOS 模拟器中运行应用的 Swift 测试（`app/Tests`）。

## 目录结构

| 文件夹             | 内容                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `index.js`, `lib/` | 手表端：关联、房间、它打开的推送、它保留的数据                                                        |
| `app/`             | watchOS 应用（XcodeGen `project.yml`）：worklet、SwiftUI 界面、通知扩展                               |
| `test/`            | 让手表在本地测试网中运行的测试，测试网中有一个真实的盲节点，以及像 capy-worker 那样运行的其他人的设备 |
| `proof/`           | `DESIGN.md` 引用的实测运行记录，以及 `bare.sh`：用于在这台 Mac 上运行它们的 Bare 加 QuickJS-NG        |
| `tools/`           | `member.js`：供模拟器运行使用的本地测试网、中继和成员                                                 |
| `vectors/`         | capy-worker 生成的 Capy 线路数据格式的测试向量，以及媒体测试样例（[`vectors/`](vectors/README.md)）   |
| `docs/`            | 应用的视觉设计、第三方代码，以及探测程序的测量结果（`FINDINGS.md`）                                   |

## 项目

|                                                                                 |                                                    |
| ------------------------------------------------------------------------------- | -------------------------------------------------- |
| [DESIGN.md](DESIGN.md)                                                          | 手表端如何工作、检查什么、做不到什么，并附实测数据 |
| [docs/VISUAL-DESIGN.md](docs/VISUAL-DESIGN.md)                                  | 应用的视觉设计                                     |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                              | 如何构建、测试和提交拉取请求                       |
| [SECURITY.md](SECURITY.md)                                                      | 如何私下报告漏洞                                   |
| [SUPPORT.md](SUPPORT.md)                                                        | 问题、缺陷和功能请求                               |
| [行为准则](https://github.com/ciranda-dev/.github/blob/main/CODE_OF_CONDUCT.md) | 我们如何相处                                       |

由 [Ciranda](https://ciranda.dev) 基于 Holepunch 的 [Bare](https://github.com/holepunchto/bare) 和 HyperDHT 构建，并使用 [bare-watchos](https://github.com/ciranda-dev/bare-watchos)。

## 帮助

如需帮助或有疑问，请发邮件至 support@ciranda.dev。如果发现缺陷或有想法，请提交 [issue](https://github.com/ciranda-dev/capy-watch/issues)。安全问题请参阅 [SECURITY.md](SECURITY.md)；隐私问题请发邮件至 privacy@ciranda.dev；有关 Capy Enterprise、许可证或报价，请发邮件至 hello@ciranda.dev。

## 许可证

[AGPL-3.0-only](LICENSE)。第三方代码保留其各自的许可证（[`docs/THIRD-PARTY.md`](docs/THIRD-PARTY.md)，以及 `app/Watch/Design/Fonts/` 中的字体），`patches/` 中的补丁沿用其所修补项目的许可证。Capy 和 Myna 的名称与徽标归 Ciranda 所有（[TRADEMARKS.md](TRADEMARKS.md)）：分支项目必须使用自己的名称和徽标。贡献内容按 [CLA](CLA.md) 接收。

Capy Enterprise 可通过 Ciranda 的商业许可证获得：https://capy.ciranda.dev/enterprise
