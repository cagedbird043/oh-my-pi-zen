# Changelog

## [Unreleased]

## [19.9.0-zen.1] - 2026-12-30

### Breaking Changes

- 生图和语音合成改用 eval 中的 `media.image.gen`、`media.image.edit` 和 `media.speech.speak`，需启用 eval。审批规则改用 `media`，配置项 `media.enabled`（默认开启）替代 `generate_image.enabled` 和 `speechgen.enabled`。
  Image generation and speech now require eval. Use `media.image.gen`, `media.image.edit` and `media.speech.speak`. Update approvals to `media` and replace `generate_image.enabled` and `speechgen.enabled` with `media.enabled` (on by default).

### Changed

- 跟进上游 19.9.0。用 `@media` 调用音视频、图片和 3D 工具。使用图片角色时保留 Zen 的模型回退、透明背景和质量选项，返回文件路径而不把生成图放回模型上下文。
  Updated to upstream 19.9.0. Use `@media` for audio, video, images and 3D. Image roles retain Zen’s model fallback, transparent backgrounds and quality controls, returning file paths without feeding generated images back into model context.
- 协作访客和 RPC 客户端可以查看已保存的模型预设及当前选择。`/usage` 区分 Codex 购买的点数和已存的额度重置次数。
  Collaboration guests and RPC clients can see saved model presets and the active selection. `/usage` distinguishes purchased Codex credits from saved resets.

## [19.8.15-zen.1] - 2026-12-28

### Changed

- 跟进上游 19.8.15。支持向兼容模型发送视频、转录音视频片段，`/btw` 旁问可以搜索代码和网页。
  Updated to upstream 19.8.15. Send video to compatible models, transcribe audio and video clips, and search code and the web from `/btw`.
- `/reload` 可热更新扩展和自定义工具。`/extended-context` 只影响当前会话，长期默认值请在 `/settings` 中设置。
  `/reload` refreshes extensions and custom tools in place. `/extended-context` now applies only to the current session; set the default in `/settings`.

### Fixed

- 大会话压缩保存和长时间运行的 Bash 循环不再拖慢输入。压缩后保留已回答的表单，避免重复提问。
  Saving large compacted sessions and long-running Bash loops no longer slow typing. Answered forms survive compaction so you aren't asked again.

## [19.8.14-zen.1] - 2026-12-24

### Added

- 网页 collab 支持斜杠命令、提示词模板和技能。输入 `/` 打开命令列表，命令在主机上执行，结果只显示给发起的访客。
  Web collab guests can run slash commands, prompt templates and skills. Type `/` for the list; commands run on the host and answer only the guest who sent them.
- 网页 collab 新增面板：切换模型和推理强度、浏览和恢复会话、回退历史与分支、旁聊、修改主机设置。凭据不会显示在网页上。
  Web collab now has panels for models and effort, saved sessions, history and branches, side questions and host settings. Credentials never appear there.
- 网页 collab 可以渲染代码高亮、Mermaid、SVG、表格图表、提示框、标签页、图片和网页嵌入，支持粘贴和拖拽图片。远程内容点击后才加载。
  Web collab renders highlighted code, Mermaid, SVG, table charts, callouts, tabs, images and embeds, and accepts pasted or dropped images. Remote content loads only on click.
- `/collab pair` 将手机或浏览器与本机配对。配对后打开网页就能看到并进入本机的会话，不再需要链接。用 `/collab devices` 查看设备，用 `/collab unpair` 撤销。
  `/collab pair` pairs a phone or browser with this machine, which then lists and opens its sessions without a link. See devices with `/collab devices` and revoke one with `/collab unpair`.
- 已配对的设备可以开启通知：任务完成、出错或等待回答时，浏览器会收到推送。通知内容端到端加密，由本机直接发给浏览器厂商的推送服务。
  Paired devices can turn on notifications for finished or failed runs and waiting questions. They are end-to-end encrypted and go from this machine straight to the browser vendor's push service.

### Changed

- 跟进上游 19.8.14。更新改动了您设置过的选项的默认值时，omp 会询问一次保留原值还是改用新默认值。
  Updated to upstream 19.8.14. When an update changes the default of a setting you configured, omp asks once whether to keep your value or use the new default.
- 使用 `steeringTarget: aside` 时，快速按两次 Enter 可以把消息直接发给正在运行的任务。
  With `steeringTarget: aside`, press Enter twice quickly to send a message straight to the running agent.
- 有设备配对时，即使 `collab.autoStart` 为 `off`，每个会话也会自动共享并允许控制。只想提供只读会话时设为 `view`。
  While a device is paired, every session is shared with control access even if `collab.autoStart` is `off`. Set it to `view` to share read-only.
- 主机执行 `/new` 或恢复其他会话后，可写的网页访客会自动进入新会话。
  Writable web guests now follow the host into the new session after `/new` or a resume.

### Fixed

- 网页会话标题跟随 `/rename` 更新，标题里的图标不再显示为方块。
  The web session title now follows `/rename`, and its icons no longer show as boxes.

## [19.8.12-zen.1] - 2026-12-24

### Changed

- 跟进上游 19.8.12。任务进行中发送的消息默认进入旁聊（`steeringTarget: aside`）。
  Updated to upstream 19.8.12. Messages sent during a task now default to a side conversation (`steeringTarget: aside`).
- 默认不执行模型写在普通文本里的工具调用和编辑。单次编辑涉及的文件必须属于同一个仓库。
  Tool calls and edits written as plain text no longer run by default. Each edit call must stay within one repository.

## [19.8.11-zen.1] - 2026-12-23

### Changed

- 跟进上游 19.8.11。通过 Stencil Cloud 使用 Grok Imagine 生图时，支持指定画幅和最多五张参考图。
  Updated to upstream 19.8.11. Grok Imagine on Stencil Cloud now supports aspect ratios and up to five reference images.

## [19.8.8-zen.1] - 2026-12-22

### Changed

- 跟进上游 19.8.8。
  Updated to upstream 19.8.8.
- 默认使用上游的会话级模型预设。`/models` 的角色和思考强度调整也只影响当前会话；要跨会话保存，请设置 `modelRoleStorage: global`。
  Model presets now use upstream session storage by default. Role and effort edits in `/models` stay in the current session; set `modelRoleStorage: global` to persist them across sessions.

## [19.8.6-zen.1] - 2026-12-20

### Changed

- 跟进上游 19.8.6。
  Updated to upstream 19.8.6.

## [19.8.2-zen.1] - 2026-12-18

### Changed

- 跟进上游 19.8.2。
  Updated to upstream 19.8.2.

## [19.7.0-zen.2] - 2026-12-16

### Added

- 通过免密 SSH 与其他机器上的 OMP 双向通信。读取 `agent://<host>/peers?all` 查看实例，写入 `agent://<host>/<pid>` 发消息，接收端可直接回复。
  Message OMP instances over passwordless SSH. Read `agent://<host>/peers?all` to discover peers and write `agent://<host>/<pid>` to send a message. Replies use the same connection.

## [19.7.0-zen.1] - 2026-12-16

### Changed

- 跟进上游 19.7.0。
  Updated to upstream 19.7.0.
- 切换或清除模型预设只影响当前会话，恢复时沿用该选择。配置中的 `modelPreset` 只决定新会话的默认预设。
  Switching or clearing a model preset stays with the current session across resumes. The `modelPreset` setting keeps its value for new sessions.

## [19.6.1-zen.2] - 2026-12-15

### Fixed

- `judge`、`judge_batch` 和自动判定仅使用原生判定后端，不再把聊天模型选中的标签当作 100% 的置信度。
  Single, batch, and automatic judgments now require a native judgment backend instead of treating a chat model's label as 100% confidence.

## [19.6.1-zen.1] - 2026-12-14

### Changed

- 跟进上游 19.6.1。`/modelpreset switch` 设置新会话的默认预设；会话内的预设修改用 `/modelpreset save` 保存。
  Updated to upstream 19.6.1. `/modelpreset switch` sets the default preset for new sessions; use `/modelpreset save` to save session edits.
- 多文件 diff 按文件分段显示，等文件名和行类型确定后再写入滚动历史。
  Multi-file diffs now show separate file sections and enter scrollback once file names and line types are known.

## [19.6.0-zen.1] - 2026-12-14

### Changed

- 跟进上游 19.6.0，支持 `/precise` 模式和兼容模型的 `/effort persistent`。
  Updated to upstream 19.6.0 with `/precise` mode and `/effort persistent` on supported models.

## [19.5.1-zen.1] - 2026-12-12

### Changed

- 跟进上游 19.5.1。
  Updated to upstream 19.5.1.

### Fixed

- Codex 后台刷新客户端版本时保留符号链接。共享记录更新后，新会话能用新版本获取模型列表。
  Codex client version refreshes now preserve symlinks, so new sessions use the updated shared version for model discovery.
- 保存 MCP、SSH、模型图标、置顶会话和任务代理缓存时保留用户目录中的文件链接。
  Saving MCP servers, SSH hosts, model icons, pinned sessions and the task agent cache now preserves symlinks in the user agent directory.

## [19.4.11-zen.1] - 2026-12-11

### Changed

- 跟进上游 19.4.11。
  Updated to upstream 19.4.11.

## [19.4.8-zen.1] - 2026-12-08

### Changed

- 跟进上游 19.4.8。
  Updated to upstream 19.4.8.

## [19.4.6-zen.1] - 2026-12-07

### Changed

- 跟进上游 19.4.6。
  Updated to upstream 19.4.6.

## [19.4.3-zen.3] - 2026-12-05

### Fixed

- 子代理遇到临时断线会续跑：保留已收到的工具结果，告知子代理哪些调用未执行、哪些结果未知，不会自动重跑中断的工具。
  Subagents recover from transient disconnects, keeping completed tool results and reporting skipped or unknown outcomes without automatically re-running interrupted tools.

## [19.4.3-zen.2] - 2026-12-05

### Changed

- `ask` 默认等待 120 秒；无人应答时提交表单当前值并继续。设置 `ask.timeout: 0` 可关闭超时。
  `ask` now submits the current form values after 120 seconds without an answer and continues. Set `ask.timeout: 0` to disable the deadline.

### Fixed

- 恢复内置 Codex 目录遗漏的 GPT-5.6 Sol、GPT-5.6 Terra 和 Daybreak Blue 模型。
  Restored GPT-5.6 Sol, GPT-5.6 Terra, and Daybreak Blue in the bundled Codex catalog.

## [19.4.3-zen.1] - 2026-12-04

### Changed

- 跟进上游 19.4.3。
  Updated to upstream 19.4.3.

## [19.4.1-zen.1] - 2026-12-02

### Changed

- 跟进上游 19.4.1。
  Updated to upstream 19.4.1.

## [19.4.0-zen.1] - 2026-11-30

### Changed

- 跟进上游 19.4.0。
  Updated to upstream 19.4.0.

### Fixed

- 进入或退出子代理视图时自动重绘当前会话的终端滚动历史。
  Entering or leaving a subagent view redraws the current session's terminal scrollback.

## [19.3.0-zen.2] - 2026-11-30

### Fixed

- 在子代理视图中可直接用 `/redraw` 恢复当前会话的滚动历史，无需返回主会话。
  Use `/redraw` in a subagent view to restore its scrollback without returning to the main session.

## [19.3.0-zen.1] - 2026-11-29

### Changed

- 跟进上游 19.3.0，保留 Zen 的流式输出逐行定稿、`/redraw` 和会话模型预设。
  Rebased onto upstream 19.3.0, retaining Zen's line-by-line scrollback, `/redraw`, and session model presets.

### Fixed

- 吸收上游对独立图片裁切、流式代码块滚动历史和 Tern 画面恢复的修复。
  Includes upstream fixes for clipped standalone images, streaming code scrollback, and Tern surface recovery.

## [19.2.1-zen.2] - 2026-11-27

### Added

- Windows x64 用户可通过 Bun 安装 Zen。
  Windows x64 users can install Zen with Bun.

## [19.2.1-zen.1] - 2026-11-26

### Changed

- 跟进上游 19.2.1 的响应式终端界面，保留 Zen 的流式输出逐行定稿和 `/redraw`。
  Adopt the upstream 19.2.1 reactive terminal UI with Zen's line-by-line scrollback and `/redraw`.
- `archive.grepContext()` 搜索会话正文并返回命中前后的对话轮次。
  `archive.grepContext()` finds matching messages and returns surrounding conversation turns.

### Fixed

- `/resume` 继续默认选中当前会话，删除确认默认选「否」。
  `/resume` selects the current session by default and starts delete confirmation on No.

## [19.1.1-zen.1] - 2026-11-24

### Changed

- 跟进上游 19.1.1，保留 Zen 的 KDE 隔离桌面、会话模型预设、Termux 支持和浏览器中继接管修复。
  Rebased onto upstream 19.1.1, retaining Zen's isolated KDE desktop, session model presets, Termux support, and browser relay tab borrowing fix.

### Fixed

- 合入上游的原生搜索卡死、GPT-6.2 会话压缩后丢失推理上下文，以及 Codex WebSocket 续接丢失路由信息修复。
  Includes upstream fixes for native search hangs, lost GPT-6.2 reasoning context after compaction, and lost Codex WebSocket continuation routing.
- `/resume` 打开即选中当前会话，即使它还没有标题；删除确认默认选「否」，避免退格后顺手回车误删会话。
  `/resume` focuses the current session even before it has a title; deletion defaults to No to prevent accidental removal.

## [19.1.0-zen.2] - 2026-11-22

### Fixed

- 修复用 `app: "relay"` 接管 Chrome 已打开标签页时一直卡到超时：npm 版 CLI 现在内置打过补丁的 Puppeteer，不再加载 npm 上未打补丁的版本。
  Fixed borrowing an open Chrome tab with `app: "relay"` hanging until timeout: the npm CLI now bundles the patched Puppeteer instead of loading the unpatched npm copy.

## [19.1.0-zen.1] - 2026-11-22

### Breaking Changes

- 上游把 `xd://` 工具迁到 Bash 命令，文档主题迁到 `help://`；`tools.xdev*` 配置改为 `tools.commands`、`tools.commandDocs`、`tools.commandInline`、`tools.commandNotices`。
  Upstream replaces `xd://` tools with Bash commands, moves doc topics to `help://`, and renames the corresponding settings.
- Chrome 扩展改用原生消息主机，沿用按加载目录计算的扩展 ID。升级后可运行 `omp browser-relay install --no-chrome` 注册消息主机；旧 relay 端口和令牌选项已移除。
  The Chrome extension now uses native messaging and keeps its directory-based ID. Run `omp browser-relay install --no-chrome` to register the host without launching Chrome; the old relay port and token options are gone.
- 上游移除 Gemini CLI OAuth 和 `tui.completeScrollback`，保留 Antigravity；终端滚动历史由 TUI 自动管理。
  Upstream removes Gemini CLI OAuth and `tui.completeScrollback`. Antigravity remains available; the TUI manages scrollback automatically.

### Changed

- 跟进上游 19.1.0，保留模型预设恢复、Codex Decisions、原生搜索与生图、流式按行定稿、KDE 隔离桌面和 Termux 支持。
  Rebased onto upstream 19.1.0, retaining model preset restoration, Codex Decisions, native search and image generation, streamed line settlement, isolated KDE desktops, and Termux support.
- `archive.search` 支持上游的索引检索；`archive.grep` 仍可按字面量或正则搜索逐条消息和工具结果。
  `archive.search` uses upstream indexed search; `archive.grep` still scans individual messages and tool results with literal or regex queries.
- 生图用量计入会话统计，仍保留供应商返回的实际尺寸，不把生成图回填模型上下文。
  Image usage now counts toward session totals, while preserving the provider's returned dimensions and keeping generated images out of model context.

## [18.22.2-zen.1] - 2026-11-18

### Breaking Changes

- 跟随上游移除 `seance` agent 与 `/seance` 命令。
  Upstream removes the `seance` agent and `/seance` command.

### Changed

- 跟进上游 18.22.2，保留 zen 的会话预设恢复、原生搜索与生图、流式按行定稿、KDE 隔离桌面及 Android 支持。
  Rebased onto upstream 18.22.2, retaining zen session presets, native search and image generation, streamed line settlement, isolated KDE desktops, and Android support.
- 合并上游的桌面输入、无障碍读取、终端性能和新版模型选择器改进。
  Includes upstream desktop input, accessibility, terminal performance, and model picker improvements.

## [18.20.0-zen.4] - 2026-11-13

### Fixed

- OpenAI 兼容 provider 的原生网页搜索改用 Responses 流式请求，避免非流式连接重置；保留 JSON 响应兼容，并拒绝失败、未完成或截断的搜索结果。
  Native web search for OpenAI-compatible providers now streams Responses requests to avoid non-streaming connection resets, retaining JSON response compatibility and rejecting failed, incomplete, or truncated searches.

## [18.20.0-zen.3] - 2026-11-13

### Added

- 会话记住所选模型预设，恢复时使用该预设的最新配置，保留之后单独调整的模型和思考等级；切换会话不会覆盖全局默认配置。
  Sessions remember their selected model preset, restore its latest definition, and retain subsequent model and thinking overrides without overwriting global defaults.
- `/modelpreset` 列表标记并定位当前预设；单独调整后的配置显示 `Current (modified)`。
  The `/modelpreset` picker marks and focuses the current preset, showing `Current (modified)` after individual adjustments.

## [18.20.0-zen.2] - 2026-11-13

### Added

- 新增 `openai-codex/gpt-6-luna-decisions` 独立 judge 条目，复用 Codex OAuth 登录调用 Decisions API；设为 judge 后可用于内置语义 `find`，保留 Luna 聊天模型。
  Added a dedicated `openai-codex/gpt-6-luna-decisions` judge using Codex OAuth; assign it to the judge role to power semantic `find` while retaining the Luna chat model.

## [18.20.0-zen.1] - 2026-11-13

### Breaking Changes

- 跟随上游移除 `task.file`、`taskFile` 与 todo 的 `blocked` 状态及 `block/unblock` 操作；旧阻塞任务恢复为待办。
  Upstream removes `task.file`, `taskFile`, and todo's `blocked` state and `block/unblock` operations; saved blocked tasks resume as pending.
- `secrets.yml` 正则改用 Rust 语法，不再支持前后查找与反向引用；旧会话中的旧式秘密占位符不再展开，使用该功能时需新开会话。
  `secrets.yml` uses Rust regex syntax without lookarounds or backreferences; legacy secret placeholders no longer expand in old sessions, so start a new session when using this feature.

### Changed

- 跟进上游 18.20.0，保留全部 zen 功能、未知 provider 图片预算修复与生图功能；合并长会话、缓存、文件监听和桌面操作修复。
  Rebased onto upstream 18.20.0, retaining all zen features, the undeclared image-limit fix, and image generation, with improvements to long sessions, caching, file watching, and desktop operations.
- 子代理支持上游的顺序步骤，继续清理可选参数空占位；流式按行定稿保留新版表格列宽行为。
  Subagents support upstream ordered steps while retaining optional-placeholder cleanup; streamed line settlement preserves the updated table-width behavior.

### Fixed

- KDE 隔离桌面保留文本输入与菜单操作，并合并上游 AX 超时、取消和安全读取修复；关闭宿主 computer 会话后可再次使用。
  The isolated KDE desktop retains text input and menus alongside upstream AX timeout, cancellation, and safe-read fixes; host computer sessions can be used again after closing.

## [18.18.8-zen.1] - 2026-11-11

### Changed

- 跟进上游 18.18.8，保留全部 zen 功能和未知 provider 图片预算修复；合并流式滚动历史、会话切换、重试路由、进程清理及表单交互修复。
  Rebased onto upstream 18.18.8, retaining all zen features and the undeclared image-limit fix, with improvements to streamed scrollback, session switching, retry routing, process cleanup, and form interaction.
- 流式按行定稿与上游长表格列宽锁定协同工作，保留段落、代码块和超屏表格的滚动历史。
  Streamed line settlement now works with upstream table-width locking, preserving scrollback for paragraphs, code blocks, and tables taller than the screen.

### Fixed

- collab 过载恢复和欢迎超时重连继续协商尾页快照与压缩，不会退回完整、未压缩的历史下载。
  Collab overload recovery and welcome-timeout rejoins retain tail-snapshot and compression negotiation instead of downloading full, uncompressed history.

## [18.18.3-zen.1] - 2026-11-09

### Changed

- 跟进上游 18.18.3，保留全部 zen 功能；合并缓存保持、会话切换、eval 状态恢复与内置 shell 修复。
  Rebased onto upstream 18.18.3, retaining all zen features and incorporating fixes for prompt-cache reuse, session transitions, eval state recovery, and the built-in shell.
- `ask` 采用上游新的 HTML 表单接口，可展示图片和 SVG；Claude、Gemini 默认不再被强推委派，eager 委派设置仅影响主代理。
  `ask` adopts upstream's new HTML form interface with image and SVG support; Claude and Gemini are no longer pushed to delegate by default, and eager delegation settings apply only to the main agent.

### Fixed

- 自定义 provider 未声明图片上限时不再默认限制为 5 张，连续看图保留旧图与缓存前缀；显式图片上限、请求体大小和归档预算继续生效。
  Custom providers without a declared image limit no longer default to five images: successive image reads preserve historical images and their cache prefix, while explicit image limits, request-body limits, and archive budgets remain enforced.
- OpenAI 多参考图编辑使用数组字段，xAI 生图保留请求的横竖画幅；collab 与 HTML 导出显示新版生图提示词、数量和渲染参数。
  OpenAI multi-reference edits use array fields, xAI image generation preserves the requested canvas ratio, and collab and HTML exports show the new image prompt, count, and rendering controls.

## [18.18.0-zen.1] - 2026-11-07

### Changed

- 跟进上游 18.18.0，保留全部 zen 功能，包括流式按行定稿、`/redraw`、KDE 隔离桌面、Termux、collab 大会话优化、会话正文搜索、AnySearch、内置生图和可选 PipeWire。
  Rebased onto upstream 18.18.0, retaining all zen features, including streamed line settlement, `/redraw`, the isolated KDE desktop, Termux, large-session collab optimizations, transcript search, AnySearch, built-in image generation, and optional PipeWire.

### Fixed

- Termux 上 `/debug` 的 work profile 和过长 IPC socket 的兜底目录改放 `$TMPDIR`，不再因无法写入 `/tmp` 失败。
  On Termux, the `/debug` work profile and the fallback directory for over-long IPC sockets now live under `$TMPDIR` instead of failing on the unwritable `/tmp`.

## [18.17.0-zen.1] - 2026-11-07

### Changed

- 跟进上游 18.17.0，保留全部 zen 功能，包括流式按行定稿、`/redraw`、KDE 隔离桌面、Termux、collab 大会话优化、会话正文搜索、AnySearch、内置生图和可选 PipeWire；上游新增的后台自动更新同样从 zen npm 包安装。
  Rebased onto upstream 18.17.0, retaining all zen features, including streamed line settlement, `/redraw`, the isolated KDE desktop, Termux, large-session collab optimizations, transcript search, AnySearch, built-in image generation, and optional PipeWire; upstream's new background auto-update also installs from the zen npm packages.
- 上游新的内置 shell 引擎可在 Termux（android-arm64）上运行，终端设置、进程列表与信号处理按 Linux 方式工作。
  Upstream's new built-in shell engine runs on Termux (android-arm64), with terminal settings, process listing, and signal handling following Linux behavior.
- `tools.xdevDocs` 为 `catalog` 时，eval 工具说明只列出扩展文档链接、按需读取，不再内联约 19 KB 的 computer 文档。
  With `tools.xdevDocs` set to `catalog`, the eval tool description links extension docs for on-demand reading instead of inlining the ~19 KB computer documentation.
- bash 拦截器提示改用专用工具时，要求在同一轮里并行调用。
  When the bash interceptor redirects a command to a dedicated tool, it now asks for those calls to run in parallel in one turn.

## [18.16.0-zen.2] - 2026-11-03

### Fixed

- 子模块或仓库通过 `--reference`/`--shared` 借用共享对象池时，isolated task 不再因 `Alternates form a cycle` 无法建立基线。
  Isolated tasks no longer fail with `Alternates form a cycle` when a repository or submodule borrows objects from a shared pool via `--reference`/`--shared`.

### Changed

- 内置 git 引擎升级到 gitoxide 0.88（jj-lib 0.46）；三方合并与 git 一致，相邻行的改动视为冲突。
  The built-in git engine moves to gitoxide 0.88 (jj-lib 0.46); three-way merges now match git and treat edits on adjacent lines as conflicts.

## [18.16.0-zen.1] - 2026-11-03

### Changed

- 跟进上游 18.16.0，保留全部 zen 功能，包括流式按行定稿、`/redraw`、KDE 隔离桌面、Termux、collab 大会话优化、会话正文搜索、AnySearch、内置生图和可选 PipeWire。
  Rebased onto upstream 18.16.0, retaining all zen features, including streamed line settlement, `/redraw`, the isolated KDE desktop, Termux, large-session collab optimizations, transcript search, AnySearch, built-in image generation, and optional PipeWire.
- 离线 HTML 导出采用上游的流式写入，降低大会话导出时的内存占用，同时保留内嵌查看器、Markdown 和语法高亮，无需联网即可查看。
  Offline HTML exports use upstream's streaming writer to reduce memory use for large sessions while retaining the embedded viewer, Markdown, and syntax highlighting without network access.

## [18.15.0-zen.2] - 2026-11-02

### Fixed

- 未安装 PipeWire 的 Linux/VPS 现在也能正常启动 omp；仅在调用 Wayland 屏幕捕获时加载相关库，缺库或库不兼容时明确提示原因和安装建议。
  Linux/VPS hosts without PipeWire can now start omp normally; the runtime is loaded only for Wayland screen capture, with actionable diagnostics for missing or incompatible libraries.

## [18.15.0-zen.1] - 2026-11-02

### Changed

- 跟进上游 18.15.0，保留全部 zen 功能补丁，包括流式按行定稿、`/redraw`、KDE 隔离桌面、Termux、collab 优化、会话正文搜索、AnySearch 和内置生图。
  Rebased onto upstream 18.15.0, retaining all zen feature patches, including streamed line settlement, `/redraw`, the isolated KDE desktop, Termux, collab optimizations, transcript search, AnySearch, and built-in image generation.
- 原生 task 的可选参数空占位兼容保留，并遵循上游新增的逐次模型选择权限；普通角色路由不变。
  Native task calls retain optional-placeholder compatibility while respecting upstream per-call model permissions; ordinary role routing is unchanged.
- npm 发布包的仓库地址更新为迁移后的 `cagedbird043/oh-my-pi-zen`。
  Published npm packages now point to the migrated `cagedbird043/oh-my-pi-zen` repository.

## [18.14.0-zen.2] - 2026-10-31

### Added

- Eval 的 `archive` 新增 `grepContext()`：流式搜索会话正文并返回命中前后的对话轮次，JS 和 Python 均可用。
  Eval `archive` gains `grepContext()`: stream-search transcript bodies and return surrounding conversation turns in JavaScript and Python.
- AnySearch 并入内置 `web_search` 及其回退链，通过 `/login anysearch` 保存 key；未登录也能搜索，但会提示用户和模型登录，以免被限流。
  AnySearch joins built-in `web_search` and its fallback chain with `/login anysearch`; anonymous searches still work but warn the user and model to log in to avoid rate limits.
- 重写内置 `generate_image`：单个自然语言提示词，支持透明背景、1–4 张并行、尺寸和质量（默认 high）；模型由 `image` 角色回退链决定，可在 `models.yml` 用 `api: openai-images` 声明中转站图片模型并与 Codex 登录混用；如实返回实际尺寸和质量，输出到不覆盖的临时文件。
  Rewrite built-in `generate_image`: one natural-language prompt with transparent backgrounds, 1–4 parallel images, size, and quality (default high); the `image` role fallback chain picks the model, relay image models can be declared in `models.yml` with `api: openai-images` and mixed with Codex login; actual size and quality are reported, and output goes to non-overwriting temporary files.

### Fixed

- 启动时不再因插件的纯类型依赖触发自动下载而卡住；zen 扩展使用当前宿主的 SDK 状态。
  Startup no longer stalls on automatic downloads for type-only plugin dependencies; zen extensions share the current host's SDK state.
- 中转站的 HTTP/2 流中断等临时故障会自动重试，补齐 sub2api 流内错误分类：区分额度耗尽与瞬时限流，需要管理员处理的上游凭据错误不再重试。
  Gateway HTTP/2 stream failures and other transient sub2api in-band errors are now retried; exhausted quotas are distinguished from throttling, and upstream credential failures that need an administrator are no longer retried.
- 修复原生 task 调用把可选参数的空占位误当成显式输入而被拒绝的问题，普通子代理、seance 和批量调用都已覆盖，真正错误的参数仍会报错。
  Native task calls no longer reject empty optional placeholders as explicit arguments across ordinary, seance, and batch spawns; genuinely invalid arguments are still refused.

## [18.14.0-zen.1] - 2026-10-30

### Added

- 支持在 Android 9 及以上的 Termux 官方 Bun 中安装和运行，提供 bionic 原生的 android-arm64 addon。
  Support installation and execution with Termux's native Bun on Android 9 and later using a bionic-native android-arm64 addon.

### Changed

- 跟进上游 18.14.0。
  Rebased onto upstream 18.14.0.
- 隔离的 agent 桌面通过 `apps.open` 启动浏览器时会提示改用 browser 工具，主机桌面不受影响。
  Browser launches through `apps.open` on the isolated agent desktop now direct agents to the browser tool; host desktop launches are unchanged.

### Fixed

- HTML 导出内嵌会话查看器、Markdown 解析和语法高亮库，无需联网即可显示会话。
  HTML exports embed the session viewer, Markdown parser, and syntax highlighter so sessions can be viewed offline.

## [18.13.3-zen.8] - 2026-10-30

### Added

- zen 更新日志随 npm 包分发，启动更新提示与 `/changelog` 分组展示 zen 和上游更新；发布前校验日志，npm 发布成功后自动创建 GitHub Release。
  Ship zen release notes with npm packages, group zen and upstream changes in startup notices and `/changelog`, and validate notes before publishing and creating a GitHub Release.

### Fixed

- KDE 桌面操作：`type()` 中的换行和 Tab 按真实按键发送，并替换选中文本、在光标处插入。
  KDE computer use: newlines and Tabs in `type()` are sent as real keys, and typing replaces the selection and inserts at the caret.
- KDE 桌面操作：Qt 应用的菜单可以列出子项并执行命令；Qt 文本控件（如 KCalc 显示屏）能读出值，隐藏控件的 `setValue` 会报错而不是静默成功。
  KDE computer use: Qt application menus list submenus and run commands; Qt text controls such as the KCalc display report their value, and `setValue` on hidden controls fails instead of silently succeeding.
- KDE 桌面操作：使用 fcitx5/Rime 时输入的文字不再被输入法改写；剪贴板兜底会先读回确认，绝不粘贴用户原有的剪贴板内容；部分送达的文字不会重复输入。
  KDE computer use: typed text is no longer rewritten by fcitx5/Rime; the clipboard fallback verifies its contents before pasting and never pastes the user's previous clipboard; partially delivered text is never typed twice.
- KDE 桌面操作：`apps.open` 会返回新窗口，不再抢走用户焦点；没有窗口的后台进程（如 `dolphin --daemon`）不再妨碍启动；接管期间弹出的对话框关闭后焦点也会归还。
  KDE computer use: `apps.open` returns the new window without stealing focus, windowless daemons such as `dolphin --daemon` no longer block launching, and focus returns after dialogs opened during takeover.
- KDE 桌面操作：同名对话框可以正确读取无障碍树；agent 桌面内的输入不再提示接管。
  KDE computer use: accessibility trees of same-titled dialogs resolve correctly, and input inside the agent desktop no longer reports a takeover.
- KDE 桌面操作：Qt 与 GTK 应用中的拖放可以正常使用；QML 输入框（如系统设置搜索）的输入会读回确认；接管后的输出会如实报告焦点是否已归还。
  KDE computer use: drag and drop works in Qt and GTK applications, input into QML fields such as the System Settings search is verified by reading it back, and takeover output reports whether focus actually returned.
- agent 桌面：剪贴板为空时读取返回空字符串；桌面里的应用可以使用主机音频。
  Agent desktop: reading an empty clipboard returns an empty string, and applications inside it can use host audio.
- agent 桌面：里面的应用可以使用主机的 KWallet/Secret Service 和通知，Chrome 等浏览器能沿用主人的登录状态；不再自动拉起额外的钱包进程。
  Agent desktop: applications inside it use the host KWallet/Secret Service and notifications, so browsers such as Chrome keep the user's sign-ins, and no extra wallet daemons are started.

## [18.13.3-zen.7] - 2026-10-29

### Added

- 支持 KDE Plasma 原生桌面操作：列出窗口、按窗口截图、直接输入，并可接管与归还焦点。
  Added native KDE Plasma computer use with window discovery, per-window screenshots, direct input, and focus takeover and release.
- 新增隔离的 agent 桌面，使用独立 KWin、D-Bus 和辅助功能会话；可通过 `computer.agentDesktop()` 启动，并用 `/desk` 显示、隐藏或关闭。
  Added an isolated agent desktop with its own KWin, D-Bus, and accessibility session; start it with `computer.agentDesktop()` and show, hide, or close it with `/desk`.

## [18.13.3-zen.6] - 2026-10-29

### Added

- 新增 `/redraw` 命令，从对话记录重建终端滚动历史。
  Added `/redraw` to rebuild terminal scrollback from the transcript.

### Changed

- 流式输出按完整显示行逐步定稿，多行段落和代码块无需等整块完成即可进入终端滚动历史。
  Streaming output now settles complete display lines incrementally, allowing multiline paragraphs and code blocks to enter terminal scrollback before the whole block finishes.

### Fixed

- 修复流式代码高亮未复位 ANSI 样式时，颜色泄漏到后续终端内容的问题。
  Fixed streamed code highlighting leaking ANSI styles into subsequent terminal content when reset codes were missing.

## [18.13.3-zen.5] - 2026-10-29

### Added

- 发布可独立部署的 Linux x64 collab relay，无需安装运行时；自托管更新支持健康检查与失败回滚。
  Added a standalone Linux x64 collab relay requiring no installed runtime, with health-checked self-hosted updates and rollback on failure.

## [18.13.3-zen.4] - 2026-10-29

### Changed

- 优化 npm 包发布流程，缩短整套 zen 包的发布等待时间。
  Improved npm publishing to reduce the wait for a complete zen package release.

## [18.13.3-zen.3] - 2026-10-29

### Changed

- 所有 zen 包统一通过 npm 可信发布，去除 collab-web 发布对长期 token 的依赖。
  All zen packages now use npm trusted publishing, removing the collab-web release dependency on a long-lived token.

## [18.13.3-zen.2] - 2026-10-28

### Added

- 发布不含站点统计脚本的 collab-web 静态站点 npm 包，并提供可自动更新的自托管部署方式。
  Added a collab-web static-site npm package without site analytics, with automatically updated self-hosted deployment support.

### Changed

- 协作会话优先加载最新消息，按需获取历史记录，并在加密前压缩数据，大会话加入更快。
  Collaboration sessions now load recent messages first, fetch history on demand, and compress data before encryption for faster joins to large sessions.

## [18.13.3-zen.1] - 2026-10-28

### Added

- 首个 npm 版：基于上游 18.13.3，以 `@oh-my-pi-zen/*` 包名发布；支持 Linux x64、Linux arm64 和 macOS arm64，Linux x64 原生模块包含 Wayland/PipeWire 支持。
  First npm release based on upstream 18.13.3, published as `@oh-my-pi-zen/*` for Linux x64, Linux arm64, and macOS arm64, with Wayland/PipeWire support in the Linux x64 native module.

### Changed

- `omp update` 与启动版本检查改用 zen npm 包；通过 Bun 同步更新 CLI 与匹配版本的原生模块。
  `omp update` and startup version checks now use zen npm packages, updating the CLI and matching native modules together through Bun.
