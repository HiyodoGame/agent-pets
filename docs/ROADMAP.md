# 统一路线图

> 更新：2026-12-10
>
> 基线：`master` / 1.0.0-rc.1（2026-12-10 打 tag、推送并公开发布，现为 GitHub Latest；上一版公开发布为 v0.2.0）。2026-11-20 起项目进入重新设计，主线以[重新设计文档](重新设计/01-产品定义-v0.md)为准：M1 单 Agent、M2 多 Agent/调度/决策、M3 验收/产物/合并、M4 经理/提案/日报均已实施并完成真实端点与 Tauri 验收（2026-11-21）；2026-11-21 制定 [M5 计划](重新设计/09-M5-实施计划.md)（桌面打磨与 v1.0-rc），先发 0.2.0 作为更新链路与自用周基线。本文的 P0/P1 只保留 v0.1.x 的发布与收尾事项，不再作为新功能计划；历史 Phase 文档与调研报告只用于追溯。
>
> 重新设计入口：[产品定义](重新设计/01-产品定义-v0.md) · [交互与信息架构](重新设计/02-交互与信息架构-v1.md) · [架构与技术选型](重新设计/03-架构与技术选型-v2.md) · [M1](重新设计/05-M1-实施计划.md) · [M2](重新设计/06-M2-实施计划.md) · [M3](重新设计/07-M3-实施计划.md) · [M4](重新设计/08-M4-实施计划.md) · [M5](重新设计/09-M5-实施计划.md)

## 已收口，不再作为待办

| 阶段 | 结论 | 追溯入口 |
| --- | --- | --- |
| Phase 1 | 原型、四类核心流程、本地 bridge、接力与埋点已完成 | [Phase 1 归档](../archive/phase-1-2026-11-14/INDEX.md) |
| Phase 2 | 离线缓存、部分同步、连接状态机与事件去重已完成 | [历史实施计划](superpowers/plans/2026-11-13-phase2-offline-partial-sync.md) |
| Phase 3 / review remediation | 注入安全、状态真实性、可靠性、质量门与首屏优化等 10 项已收口 | [历史实施计划](superpowers/plans/2026-11-14-review-remediation.md) |
| v0.1.1 | 桌面发布、自动更新、i18n、成长、看板、SSH observe 与适配器扩展已发布 | [CHANGELOG](../CHANGELOG.md) |
| v0.1.2 | 文档/计划收口、演示限流修复与构建警告治理已完成 | [CHANGELOG](../CHANGELOG.md) |
| v0.1.3 | 修复生产包主窗口空白与真实数据适配器；项目分组归一化；无 Node 启动提示；真实 GitHub Releases 更新链路已验证 | [CHANGELOG](../CHANGELOG.md) |
| v0.2.0 | Agent 控制台五页与 11 状态生命周期、多 Agent 调度、验收/打回/合并/清理、经理与日报、SQLite v4；opencode 真机打回重跑；M5 计划落地 | [CHANGELOG](../CHANGELOG.md) |

2026-11-16 调研报告中的 P0–P2 建议大多已进入上述版本，**不要从该报告重新开一套并行 backlog**。

## 当前计划

### P0：补齐真实发布链路的证据

- [x] 自动更新传输链路：v0.1.1 → v0.1.2 的传输段曾实测，但 v0.1.2 生产窗口空白使该项长期无法验收；根因于 2026-11-20 定位为 `BrowserRouter` 匹配不到 `/index.html`，修复后 `tauri:build` 生产包复核正常。当天先以本地签名端点跑通 0.1.2 → 0.1.3 的发现、下载、验签、静默安装、重启与「已是最新」检查，并完成验签负向测试；随后发布 **v0.1.3**，用已安装的 0.1.2 经真实 GitHub Releases `latest.json` 完成同样的端到端更新，更新后主窗口面板正常、再次检查已是最新（见[审计报告 7.7](2026-11-20-功能可用性审计.md)）。
- [x] 使用至少一台真实 SSH 主机验证 Claude/Codex 远程只读观察、失败隔离与 stale 恢复。2026-11-20 在本机 127.0.0.1:22 启动真实 SSH 服务端（ssh2 1.17.0，非 OpenSSH sshd），用真实 OpenSSH_for_Windows_9.5p1 客户端跑通 9/9 场景：ed25519 publickey、严格 host key、认证失败、单主机失败隔离、总失败后 stale 保留与恢复、ConnectTimeout 8s（实测 8.26s）、inject 降级且零远程执行；证据 `output/ssh-e2e/report.json`（未入库）。**边界**：服务端在本机回环而非独立物理远程机，未覆盖 OpenSSH sshd；远程行仍无 cwd/projectId，面板按主机聚合。详见[真机实测矩阵](真机实测矩阵.md#2026-11-20-ssh-端到端复核真实协议本机回环)。
- [ ] 在没有预装 Node 24 的干净 Windows 环境验证 NSIS 首启提示；在具备 Gemini CLI 的环境补 observe 实测（首启的一半将由 M5 W7「内置 Node」消除：装包自带 node.exe，不再依赖系统 Node）。2026-11-20 已做的部分：PATH 隔离启动真实安装包，面板正确显示「未检测到 Node.js，请安装 Node.js 24 后重启 PetDeck」；Gemini 用官方结构 fixture 经真实 bridge 读出会话。**仍待**：真正未装 Node 的机器，以及装有 Gemini CLI 的机器。结果统一回填[真机实测矩阵](真机实测矩阵.md)。

完成标准：每项都有环境、版本、日期和结果；不能用 fake/spawn 测试代替真机结论。

### P1：处理已确认的体验与工程尾项

- [x] 修复演示模式限流倒计时结束后停在中间态的问题；倒计时结束显示手动重试，已通过纯逻辑测试和真实浏览器验证。
- [x] 已移除未使用的 Seti 字体声明与完整版 Lottie 的 `eval` 警告。手工依赖分组虽在构建产物尺寸上生效，却造成生产模块初始化错误，已撤回；主路由约 1,427 kB 与按需 Mermaid 662 kB 的提示保留，未提高警告阈值。
- [x] 遗留 `review-remediation` worktree 的全部修改与未跟踪文件已保存为 `stash@{0}`（`3c1fbea`）；旧 worktree 和 16 个已合并本地分支已清理，远程分支未改动。
- [x] 落地设计与交互规范：三层令牌、侧边导航、四流程页面、真实追问串行发送、接力修订保护和演示/外观跨窗口同步；浏览器已验证浅深色、720px、键盘入口、真实离线、演示追问与完整接力。
- [x] 完成桌宠侧挂面板与主窗口避让；真实 Tauri 已验证 150% 缩放下的展开收起、事件/快捷/设置面板、语言同步和主窗口打开。修复 Spark 嵌套浅色主题覆盖与桌宠状态语言订阅；负坐标和窗口边界由几何单元测试覆盖，未冒充多显示器真机结论。

- [ ] 修复会话生命周期与归属链路：running 现在产生 started 事件，完成/卡住/等拍板与系统通知统一携带 Agent、项目和任务；真实项目按 cwd/来源标识分组，通知深链使用复合会话 ID，启动 SSE 回放不触发提示。桌宠快捷面板、会话优先区、侧栏和看板已改为可识别任务视图，项目看板不再串项。自动化、浏览器、真实 bridge 生命周期、DND、原生事件卡与深链均已实测；**唯一未勾选项**是 Windows 系统 toast 的视觉呈现。2026-11-20 检查发现本机 `HKCU\Software\Microsoft\Windows\CurrentVersion\PushNotifications\ToastEnabled=0`（系统级关闭 toast）；应用侧 `Notification.permission='granted'` 且插件返回 true、构造通知不抛错，但未擅自改用户系统设置，视觉仍待确认。
- [x] 消除项目分组的两个噪声源（2026-11-20 审计新增）：① `%TEMP%\` 下的接力注入临时目录被当作真实项目；② 父子目录拆成两个项目。口径定为「子目录归并到最近的 git 工作树根，系统临时目录单独成桶（临时目录内的真 git 检出仍按项目处理）」，实现于 `server/project-root.mjs` + `server/bridge.mjs` + `src/adapters/session-identity.ts`；真实生产包面板从 13 个项目降到 12 个，`CatWanted` 合并为 6 会话，出现「临时目录」桶。
- [x] 修复暂停/继续从未真正生效（2026-11-25 全面检查新增）：`server/runtime/process-control.mjs` 用 `-Command -` 把脚本经 stdin 交给 Windows PowerShell 5.1，C# here-string 吞掉剩余输入后 exit 0，任务被标为「已暂停」而 Agent 继续运行；改为 `-EncodedCommand` 后以真实进程树验证挂起/恢复（挂起窗口 CPU 时间为 0），同时补 process-control 脚本/结果映射与 supervisor 挂起接线单测。边界：未在 Tauri 面板上点击复核，证据见[真机实测矩阵](真机实测矩阵.md#2026-11-25-暂停继续真实进程树验证非-tauri-ui)。

### P2 扩展（2026-12-01 实施，未发布）

- [x] GitHub PR / CI：待合并任务推送分支并创建 PR，同步 PR 状态与 `statusCheckRollup`，PR 合并后自动标记任务；PR 存在时本地合并/打回/放弃被拒绝。
- [x] 远程 SSH 主机 UI：设置页维护主机列表，下一轮观察生效，留空回退环境变量。
- [x] 成长成就：任务数、连续天数、抚摸次数与等级解锁徽章。
- [ ] 团队协作/多机同步：需要账户、云端 relay 与冲突策略，未排期；当前只做单机 + SSH 只读观察。

### P1 商用功能（2026-12-01 实施，未发布）

- [x] 项目详情页：项目元信息、任务分组、运行/待处理/验收/合并统计、最近活动与项目内新建任务。
- [x] 每 Agent 并发上限与默认模型（Claude Code 支持 `--model`；其他 Agent 明确标注不支持）。
- [x] 运行中补话/纠偏：停止当前运行后基于同一会话续接，并关闭未回答决策。
- [x] 经理对话按项目隔离；经理请求可取消。
- [x] 经理流式输出（OpenAI 兼容 SSE）与 Claude Code CLI 订阅后端（无需 API Key）。
- [x] 汇报页用量与成本卡（近 7/30 天、按 Agent 拆分；SQLite v7 持久化 run 的 cost/token）。
- [x] 对比度基线与门禁（`npm run check:contrast`，接入 CI/Desktop/Release）；10px 元信息提升到 11px；今日页与设置页顺序调整。
- [x] 商用方向与清单：开源核心 + 商业版、Windows 优先、Authenticode 接入说明、隐私/Beta 清单（[商用化准备](商用化准备.md)）。
- [x] 真实 CLI 契约检查脚本（`check:cli-contracts`，本机运行）与 UI E2E（Playwright 演示模式冒烟，接入 CI）。
- [ ] 商业版功能边界与许可证法律评审（需外部评审后执行）。

### 商用前 P0 加固（2026-12-01 实施，未发布）

- [x] 权限语义如实标注，非 git 自动写入需显式确认（服务端 `UNISOLATED_APPROVAL_REQUIRED`）。
- [x] 决策超时不再进入待验收，超时卡片仍可回答；停止任务时关闭未回答决策。
- [x] 修复依赖任务自动调度：提案依赖任务保持排队，父任务验收/合并后自动开始。
- [x] 验收标准独立为 `tasks.acceptance`（SQLite v5），新建/验收面板分别展示。
- [x] 任务删除、项目移除、失败任务清理与 SQLite 数据库备份。
- [x] 首次使用三步清单、桌面文件夹选择器、演示模式覆盖整个控制台。
- [x] 外部 Claude/Codex/opencode 会话进入今日「外部会话」，与桌宠口径一致；运行时托管会话除外。

### M5：桌面打磨与 v1.0-rc（2026-11-21 制定）

范围、验收与排期见 [M5 实施计划](重新设计/09-M5-实施计划.md)。出口：连续自用一周无阻断问题，发 v1.0-rc。

进度（2026-12-10）：W0–W9 已完成；改写后的 Desktop CI 与 Release 干跑已在真实 runner 上跑通（见[真机实测矩阵](真机实测矩阵.md#2026-11-24-ci-实跑github-actions-windows-latest)）。rc 版本号定为 **1.0.0-rc.1**（四处已同步，NSIS 与 updater manifest 均验证支持预发布号）；2026-12-10 已推送 `v1.0.0-rc.1` tag，Release 工作流实跑通过并生成草稿 Release（安装包 29.8 MB、`.sig`、`latest.json` 三件套齐全），同日贴入发布说明后人工发布，`release:check` 对真实 `latest.json` 通过，现为 GitHub Latest（非 pre-release，已装 0.2.0 的客户端可在应用内看到）。axe serious/moderate 已于 2026-12-10 修复并接入 e2e 门禁（Chromium 演示模式，未在 WebView2 复扫，见[无障碍检查表](无障碍检查表.md#7-自动化扫描)）；该修复在 tag 之后合入 master，**不在 rc.1 安装包内**，随下一版发布。剩余缺口：发布后的 rc 应用内升级复跑（已装 0.2.0 → rc.1 的发现 / 下载 / 验签 / 安装 / 重启）、真正无 Node 的干净机、W9 跨 Windows 用户负向、错误 pubkey 负向。

- [x] W0 0.2.0 快照与发布链路基线（M1–M4 写入 CHANGELOG、四处版本同步、tag v0.2.0 走 release.yml；2026-11-21 用户授权）
- [x] W1 运行状态卡、诊断包导出与托盘状态项（2026-11-21 完成；健康检查/深探测、白名单脱敏 ZIP、托盘「本地服务 · 重启」）
- [x] W2 崩溃恢复：中断横幅与同会话续跑、DB 损坏兜底、队列自愈、残留 worktree 清理（2026-11-21 完成；`crash-*.json` 现场留证、`quick_check` 失败备份重建、启动自动 drain、残留 worktree 清理；2026-11-22 真机 taskkill 两次与同会话续跑通过）
- [x] W3 日志留存：运行时与 sidecar 文件日志，按天/5 MB 轮转保留 7 天（2026-11-21 完成；JSON 行 + 脱敏、`/api/storage` 与设置页存储卡）
- [x] W4 更新流程：设置页入口、下载进度、失败分类与发布清单（2026-11-21 完成；「关于与更新」卡、`update-progress` 事件、三分类文案、`npm run release:check`；2026-11-22 发布版 0.1.3→0.2.0 真实升级通过）
- [x] W5 性能与可访问性：事件窗口化（2000 条 + before 分页）、合批渲染、a11y 检查表（2026-11-21 完成；`useFocusTrap`、`aria-live` 状态播报、减弱动效、`scripts/seed-events.mjs`、《无障碍检查表》；2026-11-22 5000 事件首屏 40–56 ms、键盘验收合并与 axe 0 critical）
- [x] W6 Cursor 转录接入：今日页「观察中的会话」，只读、不进任务板与验收（2026-11-21 完成；`/api/observe/sessions` 聚合、只读转录抽屉、Agents 观察卡；本机 15 会话/Cursor 5 条烟测通过，隐藏推理不进转录；2026-11-22 真机 UI 查看通过）
- [x] W7 安装包内置 Node 24 sidecar（2026-11-21 完成；官方 v24.18.0 node.exe + 许可全文随包，release 优先内置且不回退 PATH；安装包 31.1 MB / 安装后 107.0 MB，均在底线内；2026-11-22 PATH 剥离系统 Node 与删 node.exe 负向通过）
- [x] W8 用户手册重写与真机实测矩阵回填（2026-11-22 完成；11 节手册 + 五分钟走通、M5 W1–W9 真机段与未实测边界；按手册在隔离目录从零安装并走通项目→任务→验收→合并→清理→日报→诊断包，健康检查 1.5→5 s 修复后保持「实时」；真正无 Node 机器仍未跑）
- [x] W9 密钥落盘加固（DPAPI；**rc 阻断项**，不可推迟到 M5.1）（2026-11-21 完成；Windows DPAPI CurrentUser 加密经理密钥、启动迁移明文、失败降级并在运行状态卡标注；单测 4 + 6，真实往返成功；2026-11-22 设置页/SQLite 密文/重启验证通过，跨用户负向未做）

### 已知风险与依赖跟踪

- **i18next（经 `sparkdesign` 传递）**：2026-11-25 全面检查时 `npm audit --registry=https://registry.npmjs.org` 报 2 条 moderate（GHSA-6jcc-5g8w-32mx / CVE-2026-63402：`addResourceBundle(deep, overwrite)` 的原型链 DoS，影响 `<26.3.4`）。处理：`package.json` 的 `overrides` 提升到 `i18next@26.7.2`（`react-i18next@16.6.6` 的 peer 为 `>=25.10.9`；26.0.0 的破坏性变更只删除了 v24 起已废弃的选项），`npm audit` 归零。核查结论：构建产物不含 i18next 核心（`addResourceBundle` 未进 bundle），本应用也未调用该 API，实际暴露面为零。`sparkdesign` 自身仍声明 `^25.8.7`，升级该包时先复核，视情况移除 override。
  > 注：本机默认 registry（npmmirror）不实现 `/-/npm/v1/security/*`，直接 `npm audit` 会返回 `NOT_IMPLEMENTED`，必须加 `--registry=https://registry.npmjs.org` 才有结果。

### 已知取舍（2026-11-25 观察状态真机修复）

- **状态时效**：各适配器用真实写入时间（jsonl/wire/db 的 mtime 或 `time.updated`）判定 `running`，静默超过 60 分钟降级为 `unknown`。牺牲「超长静默任务」的实时显示，换取被中断的 turn 不再永久挂在「正在工作」。
- **桌宠 24h 口径**：桌宠只统计近 24 小时有写入的会话；观察页仍展示全部最近 5 条。历史会话不再挤占「正在工作/待处理」名额。
- **observe-only 的边界**：Claude 的 AskUserQuestion 与权限确认只能被「看到」，不能从宠物回写终端。桌宠提供复制选项与跳转会话；真正的批准仍在 Claude TUI。若未来要做一键作答，需要改走 SDK/ACP 托管，而不是 observe 层。
- **Claude Notification hook**：写入 `~/.claude/settings.json` 的 `hooks.Notification`，命令指向 PetDeck 内置 node 与 `<数据目录>/hooks/claude-notify.mjs`。安装/卸载 PetDeck 不会自动删除该条；升级内置 node 路径变化时需同步更新命令。原始 settings 已备份为 `settings.json.bak-petdeck-<ts>`。

### 候选事项（未进入当前迭代）

以下事项只有经过单独评估并移动到上面的优先级后才执行：

- OpenClaw、Antigravity 等新适配器；网页 Agent 注入与 observe-only Agent 的自动注入。
- DevEco Code 从 observe-only 升级为可注入：先验证 `deveco run`/ACP 的 headless 语法（本机 0.2.6 尚未验证）。
- 更多皮肤、macOS/鸿蒙、团队协作、自动编排与离线指令队列。
- 运行时 schema 校验、更完整的组件渲染/E2E 自动化。
- 收敛 oxlint 的 26 条 warning（`react(set-state-in-effect)`、cleanup 读 ref、渲染期 `new Date`、`only-export-components`）：2026-11-25 逐条核查后多数是与 SSE、计时器、localStorage 同步的既有模式，rc 前不批量改写；要动就按文件确认后加注释豁免，而不是关规则。

## 维护方式

1. 新事项只写入本文，注明优先级、验证方式和完成标准；完成版本移入 `CHANGELOG.md`。
2. 历史计划保留当时的步骤和勾选状态，只添加归档状态头，不逐段“现代化”历史内容。
3. 真机状态只回填实测矩阵；功能说明同步用户手册与开发 README；文档结构见[文档索引](README.md)。
