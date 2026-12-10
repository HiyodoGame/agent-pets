# PetDeck — Agent Pets 桌面宠物

Windows 优先的 Agent 桌面宠物：透明、无边框、置顶的小窗常驻桌面，通过本机 bridge（HTTP + SSE）观察本地 Agent 会话、编排任务并验收交付。主面板使用自定义标题栏按需打开；会话内容与缓存全部留在本机。

## 桌面版前置条件

- Windows 10/11 与 Microsoft Edge WebView2（安装器可在缺失时下载 bootstrapper）
- 安装包自带 Node.js 24 运行时，运行桌面版无需预装 Node；**源码开发**仍需要 Node.js 24+（npm 脚本与前端构建），开发态优先使用 `npm run fetch-node` 生成的内置运行时
- 开发构建还需要 Rust 1.90+、Cargo 和 Visual Studio MSVC 工具链
- 本地 Agent CLI 均为可选；缺失只影响对应卡片：
  - **Codex**：读取 `~/.codex/sessions` rollout jsonl；`codex exec` 注入为实验能力，失败降级剪贴板。
  - **Claude**：读取 `~/.claude/projects/*.jsonl`，使用 headless `claude -p --verbose --output-format stream-json`。
  - **opencode**：v2 由 `opencode api session.list` 自动发现后台服务，无需手动启动 `serve`；仅 v1 回退观察依赖本地 `opencode serve`，默认 `http://127.0.0.1:4096`。
  - **kimi work**：hosted web Agent，仅观察层，注入恒为剪贴板交接。
  - **Kimi Code**：读取 `~/.kimi/sessions/*/*/context.jsonl`，仅观察层（注入恒剪贴板）。
  - **zcode**：读取 `~/.zcode/cli/db/db.sqlite` 的只读副本，仅观察层（注入恒剪贴板）。
  - **DeepSeek Harness**：读取 `~/.dsh/sessions/*/*/session.v4.jsonl.zstd`（多帧 zstd），仅观察层（注入恒剪贴板）。
  - **Cursor**：读取 `~/.cursor/projects/*/agent-transcripts/*/*.jsonl`，仅观察层（注入恒剪贴板）。
  - **Gemini CLI**：读取 `~/.gemini/tmp/*/chats/session-*.jsonl`，仅观察层（注入恒剪贴板；本机未安装时无数据）。

> 真实 CLI 的兼容性尚未在所有适配器上逐一完成安装版实测。现有自动化测试使用 fake spawn/fetch/adapter；首次接入时请小步验证，不以测试替代真机结论。

## 桌面开发与运行

```bash
npm ci
npm run tauri:dev
```

桌面应用自动完成以下操作，无需手动开两个终端：

- 每次启动生成随机 token，并选择可用的 loopback 端口。
- 启动和退出时管理 `server/bridge.mjs` Node 子进程。
- 显示透明宠物；拖拽手柄移动位置并自动记住位置。
- 单击宠物展开项目摘要、DND 收件箱和主面板入口。
- 托盘提供显示宠物、打开面板、免打扰、开机启动和退出；开机启动默认关闭。
- 关闭宠物或主面板只会隐藏；退出应用才回收 bridge。

内置 Node 运行时缺失、损坏或 bridge 组件缺失时，宠物会显示「安装可能不完整/已损坏」的明确错误；开发态才回退系统 Node，不会自动切换到演示数据。

## Windows 安装包

```bash
npm run tauri:build
```

NSIS 安装包输出到 `src-tauri/target/release/bundle/nsis/`。安装器包含前端、应用图标、WebView2 检查、`server/` bridge resources，以及官方 Node.js **v24.18.0** 运行时与许可全文（`resources/third-party/nodejs/`）；本地实测安装包 31,101,832 B（29.66 MB），安装后主占用约 107.0 MB。首次构建会由 `beforeBuildCommand` 自动执行 `npm run fetch-node`（按官方 SHASUMS256 校验并缓存）。

本地打包含签名更新产物时，需要设置签名私钥（见 [自动更新与签名](../docs/自动更新与签名.md)）：

```bash
TAURI_SIGNING_PRIVATE_KEY="$(cat <私钥路径>)" \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<密码> \
npm run tauri:build
```

## 自动更新

桌面版在「右键宠物 → 宠物设置 → 自动更新」检查 GitHub Releases；打开设置会自动检查一次，但下载与安装必须由用户确认。更新包使用 Tauri 签名校验，发布流程与密钥管理见 [自动更新与签名](../docs/自动更新与签名.md)。

> v0.1.0 未内置 updater，需要手动安装 v0.1.1 一次；从 v0.1.1 起可在应用内自动更新。

## 语言 / Language

界面支持中文与 English。入口：右键宠物 →「宠物设置」→「语言」。切换会即时更新应用界面与原生托盘菜单，并保存在本机（`petdeck.locale`）。首次启动跟随系统语言，非中文系统默认 English。

> 演示模式的样例会话/事件内容是中文示例数据，不影响真实链路与界面语言。

## 宠物成长

使用驱动的轻量成长，不引入饥饿或衰减惩罚：

- 完成任务：+10 XP
- 抚摸宠物：+2 XP（30 秒冷却，防止连点刷经验）
- 连续活跃天数自动累计；等级、称号与进度保存在本机
- 宠物快捷面板显示等级、称号、进度条与完成任务数；侧栏底部显示等级

等级阈值与文案见 `src/flows/shared/pet/growth.ts` 与 `src/i18n/messages.ts`。

## 跨机器会话（SSH observe）

设置 `PETDECK_REMOTE_HOSTS=me@build-box,dev2` 后重启 PetDeck。远程主机的 Claude Code / Codex 会话会以只读形式出现在今日页「观察中的会话」，带 `@host` 标记；可在抽屉里复制交接包，但远程会话不可注入。需要远程主机有 `node`，且本机已配置 SSH 密钥与 `known_hosts`。

安全细节、限制与验证方式见 [远程会话](../docs/远程会话.md)。

## Web 开发/演示预览

Web 版用于开发、设计走查和演示，不再是默认产品形态：

```bash
npm run dev   # http://localhost:5173
```

界面的 demo 开关是唯一使用模拟数据的路径。真实模式断连时展示最后已知状态与新鲜度标记，不回退 mock。

如需在 Web 真实模式下手动运行 bridge，可使用两个终端：

```bash
# 终端 1
PETDECK_BRIDGE_TOKEN=<本地随机值> npm run bridge

# 终端 2，VITE token 必须与上面一致
VITE_PETDECK_BRIDGE_TOKEN=<本地随机值> npm run dev
```

| 变量 | 作用 |
| --- | --- |
| `PETDECK_BRIDGE_TOKEN` | bridge 进程读取；缺失时拒绝启动。读端点（agents/sessions/events）与 inject 同样要求此 token |
| `VITE_PETDECK_BRIDGE_TOKEN` | Web 前端读取；读取与注入请求携带 `X-Petdeck-Token`，SSE 走 `?token=` 查询参数 |
| `PETDECK_BRIDGE_ORIGINS` | 逗号分隔的额外允许 Origin；桌面 Origin 已内置 |
| `PETDECK_BRIDGE_PORT` | Web 手动模式端口，默认 `5199`；桌面版自动选择 |

参考 `.env.example`（仅占位值）。Vite 不会自动把 `.env` 变量传给独立 Node 进程。

## 文档

- [用户手册](../docs/用户手册.md)：安装、接入、日常使用与故障排查。
- [真机实测矩阵与环境检查](../docs/真机实测矩阵.md)：运行 `node scripts/verify-local.mjs --md` 生成自动检查表（只读观察，不执行注入）。
- [变更历史](../CHANGELOG.md)。

## 质量门

```bash
npm run docs:check && npm run typecheck && npm test && npm run lint && npm run build && npm run check:contrast
npx playwright install chromium && npm run test:e2e
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri:build -- --no-bundle
```

`test:e2e` 除演示冒烟外还包含 axe-core 无障碍扫描（`e2e/a11y.spec.ts`）：演示控制台与桌宠窗口在深浅两套主题下各扫一遍，critical / serious 阻断，完整结果附在 `test-results/axe-<主题>.json`；检查项与证据见[无障碍检查表](../docs/无障碍检查表.md)。
