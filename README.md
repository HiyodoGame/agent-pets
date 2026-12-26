# Agent Pets / PetDeck

Windows 优先的 Agent 桌面宠物：通过本机 bridge 观察本地 Agent 会话，编排任务并验收交付，以透明桌宠展示状态；观察会话可通过复制交接包回到对应工具。会话内容与缓存默认留在本机。

## 从哪个目录开始

应用源码位于 **`petdeck/`**，仓库根目录没有 `package.json`。开发与运行入口：

```bash
cd petdeck
npm ci
npm run tauri:dev
```

桌面安装包自带 Node.js 24 运行时，只需 Windows 10/11 与 WebView2，装完即可使用；源码开发需要 Node.js 24+，开发构建还需要 Rust 和 Visual Studio MSVC 工具链。NSIS 安装包约 30 MB，安装后主占用约 107 MB（含约 88 MB 的 Node 运行时）。完整环境说明见 [petdeck/README.md](petdeck/README.md)，安装与日常使用见 [用户手册](docs/用户手册.md)。

## 文档入口

- [文档索引](docs/README.md)：现行文档、技术勘察、历史资料的定位与维护规则。
- [开发规范](docs/开发规范.md)：产品基线、证据分级（A/B/C）、版本与发布规则。
- [统一路线图](docs/ROADMAP.md)：当前唯一开发计划；历史 Phase 计划不再并行维护。
- [2026-12-15 P0 修复实施记录](docs/2026-12-15-P0修复实施记录.md)：本轮修复范围、本地验证与残余边界（A 级；已合入 master 并回填 2026-12-16 真实 CI 与 rc.2 发布记录，尚无 B 级验收）。
- [2026-12-25 可用性实测与计划调整](docs/2026-12-25-可用性实测与计划调整.md)：本机真实数据下的轮询阻塞与全站离线实测、12-26 修复后复测、opencode 探测结论与实施（本地实测，非 B 级；两项修复不在 rc.2 安装包内）。
- [自用日志](docs/自用日志.md)：连续 7 天真实自用记录（截至 2026-12-26 尚未开始，可用性门槛未通过）。
- [重新设计入口](docs/重新设计/01-产品定义-v0.md)：已确认的产品定义与交互基线、架构草案及 M5 历史计划。
- [变更历史](CHANGELOG.md)：版本事实与发布记录。
- [真机实测矩阵](docs/真机实测矩阵.md)：区分自动化测试、合成测试与真实环境验证；rc.1 与 rc.2 发布安装包记录均为 0 条。

## 仓库分区

| 路径 | 定位 |
| --- | --- |
| `petdeck/` | 当前应用、bridge、Tauri 桌面壳及开发说明 |
| `docs/` | 当前用户/运维文档、技术勘察与统一路线图 |
| `petdeck/docs/` | 宠物美术与皮肤规范，不放项目开发计划 |
| `docs/superpowers/` | 已完成 Phase 的历史设计与实施计划，仅作追溯 |
| `archive/` | 阶段快照及恢复说明 |
| `spark-output/`、`spike/` | 早期设计链产物和技术验证，不代表当前实现状态 |

当前代码与文档以 `master` 为基线；`.superpowers/worktrees/` 是历史工作区，不是另一套现行源码或计划。当前最新候选发布为 [v1.0.0-rc.2](https://github.com/HiyodoGame/agent-pets/releases/tag/v1.0.0-rc.2)（2026-12-16 以 pre-release 发布，不是正式 v1.0；stable 通道仍为 `v0.2.0`）。PR #4 已把 P0 修复、同 SHA 发布门禁和文档基线合入 `master`；PR #5 合入后 tag 的真实 CI/Desktop/Release 门禁通过，签名构建只生成安装包、`.sig`、`rc.json` 并以 pre-release 发布。rc.1 的旧安装包不含这些修复。客户端还没有 rc 更新通道，rc.2 安装包需从发布页手动下载，B 级验收尚未开始（B=0）。**rc.2 不含 2026-12-26 合入的两项可用性修复**（观察轮询不再阻塞事件循环、opencode CLI 解析），在会话量较大的机器上会复现真实模式全站离线；修复随下一候选发布。

## 质量检查

以下命令可直接从仓库根目录运行：

```bash
npm --prefix petdeck run docs:check
npm --prefix petdeck run typecheck
npm --prefix petdeck test
npm --prefix petdeck run lint
npm --prefix petdeck run build
npm --prefix petdeck run check:contrast
npm --prefix petdeck run test:e2e
cargo fmt --check --manifest-path petdeck/src-tauri/Cargo.toml
cargo test --manifest-path petdeck/src-tauri/Cargo.toml
```

发布、签名与应用内更新见 [自动更新与签名](docs/自动更新与签名.md)。
