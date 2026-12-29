# EGObsidian v0.3.0 设置页交互说明

> 本文描述 v0.3.0 的交互式设置页（v0.2.0 历史说明已归档到仓库外内部文档）。

## 1. 设计原则

- 保持 Obsidian 原生 1:1 风格：手写 DOM/CSS，不引入 egui/外部库；使用 Obsidian CSS 变量（`--background-primary`、`--background-secondary`、`--interactive-accent`、`--text-normal`、`--text-on-accent`、`--background-modifier-border` 等），深浅色主题一致。
- **尽量交互式而非输入式**：单选/枚举/范围/筛选使用 chips、stepper、Obsidian 原生开关；必须自由输入的项才保留输入框。
- 所有 chips / 按钮 / 开关具备明显可点击感（边框、圆角、hover、focus-visible、active 缩放、选中高亮 `is-selected` / `is-enabled`）。
- 所有操作立即持久化（`bridge.saveSettings(patch)`），关键状态实时反馈。

## 2. MCP 区

- **启用 MCP 服务**：原生开关。
- **端口**：`ui.stepper`（`−100 / −1 / 值 / +1 / +100`），范围 1024–65535；长按 450ms 后每 90ms 连续步进；值显示为 `<span>` 非输入框；步进调用 `save({mcp:{port}}, true)` 不整页重绘，保持长按连续。
- **常用端口**：chips（27125 / 27126 / 8765 / 8080 / 3000；非预设当前值追加「当前」chip）。
- **监听网卡**（EGM 0.6.0 具体 IPv4）：
  - （v0.3.2 已废弃此固定行）原 `127.0.0.1 · 本机回环` 固定锁定行在 EGM 0.7.0 起改为统一多选列表中的普通项；详见第 8 节。
  - 「刷新网卡」按钮清缓存重新枚举；离线已选 IPv4 保留在列表并标「当前离线，保留已选」。
  - 文案（v0.3.2 起）：「EGM 0.7.0 只监听勾选的具体 IPv4；127.0.0.1 与其它网卡同为普通可选项。未勾选的地址不会开放端口；至少保留一个地址（清空或全部离线时回退 127.0.0.1）。」
- 读/写/删除工具、写活动文件前先保存：原生开关（既有行为不变）。
- 状态行显示 `mcpStatus`、`effectiveAddrs`、token 掩码、lastError。
- 按钮：复制 AI 客户端配置（官方 `EgmClientPrompt`）、复制 Authorization、重置 Token（4 秒两步确认：首次点击变「确认重置」并加警示样式，4 秒内再点才执行，超时自动还原）。

## 3. WebDAV 区

- URL / 账号 / 密码 / 远端目录：保留输入框；密码使用 `ui.passwordField`（`type=password` + 「显示/隐藏」按钮，`aria-pressed` 同步）；引导页密码框同步使用。
- 自动备份：原生开关。
- 自动备份间隔：chips：30 秒 / 1 分钟 / 5 分钟 / 15 分钟 / 30 分钟 / 1 小时；历史非预设值追加当前值 chip；最小 20 秒。
- **排除项（开启的项不备份）**：
  - 预设 7 项，各一行开关（名称 + 路径说明 + 「开启的项不备份」）：
    1. 工作区布局 — `.obsidian/workspace*.json`
    2. EGObsidian 数据 — `.obsidian/eg-obsidian/`
    3. Obsidian 缓存 — `.obsidian/cache/`
    4. 社区插件 — `.obsidian/plugins/`
    5. 回收站 — `.trash/`
    6. Git 版本库 — `.git/`
    7. macOS 元数据 — `.DS_Store`
  - 解析 `parseExcludesState`：旧 `.obsidian/workspace.json` / `.obsidian/workspace-mobile.json` 自动归并到 `workspace*.json`；不在预设内的规则进入 `custom`，不静默丢失。
  - 开启/关闭任一项后通过 `composeExcludes(selected, custom)` 写回规范行列表（预设按固定顺序 + 自定义规则去重追加）。
  - 自定义规则 >0 时显示「保留的自定义规则 N 条」行 + 展开/收起按钮（默认折叠），展开后逐条展示，「移除」按钮可删除该条并写回。
- 快照列表/测试连接/立即备份/刷新/恢复逻辑保持既有行为。

## 4. 官方远端区

三项开关保持既有行为与默认开启：隐藏官方同步/发布入口、拦截官方远端域名、禁用 Sync/Publish 核心插件。

## 5. 日志区

- 启用日志：原生开关。
- 最低记录级别：六级 chips（trace/debug/info/warn/error/fatal），保存到 `logging.level`。
- 日志级别筛选：全部 + 六级 chips（`lq.minLevel`），选中后自动重查。
- target 列表：全部 / mcp.tool / mcp.diag / mcp.bridge / app / ui / 自定义 chips；选「自定义」时才显示自定义 target 前缀输入行，选中其它项隐藏；旧自定义值自动映射为「自定义」。
- 关键字：保留文本输入（搜索必需）。
- 每页条数：50/100/200 chips；排序：最新优先/最早优先 chips；选中后自动重查。
- 查询/加载更多/导出 JSONL、日志列表渲染保持既有行为；chips 选中态使用 `is-selected` + `aria-pressed=true`。

## 6. 配置 schema v6 / 旧配置兼容

- `mcp.bindAddresses` 默认 `['127.0.0.1']`；`normalizeSettings` 迁移旧 `networkMode`/`selectedIps`（及更早 `bindLan`/`whitelistCsv`）：loopback → 仅回环；selected → 回环 + 合法已选 IP；all → 回环 + 尝试同步 `getNetworkCandidates()` 候选（原生层已优先迁移），并清理旧字段与 `keepalive`。
- 始终保留 `127.0.0.1` 且置于列表首位；`settings_get` 不回传密码/token/cryptoKey，仅回传 `mcp.bindAddresses` 等安全字段。
- 原生 `SettingsStore` schema 6 迁移见 `docs/EGM_0.6_INTEGRATION.md`；旧官方三开关值保持不变。

## 7. v0.3.1 真机反馈修复

### 7.1 保存后滚动位置保持

- `ui.captureScrollState(container)` 在 `renderPanel()` 执行 `empty(container)` 之前捕获滚动位置：当前 container、其所有 `parentElement` 祖先、`.vertical-tab-content-container` / `.setting-tab-content` / `.vertical-tab-content` / `.modal-content` / `.eg-panel`、`document.scrollingElement` / `documentElement` / `body`，以及 `window`（scrollX/scrollY）。
- `renderPanel()` 重建完成后调用 `ui.scheduleScrollRestore(_scrollState)`：同步恢复一次，再用 `requestAnimationFrame` 双帧恢复与 `setTimeout 0ms / 60ms` 兜底恢复，防止 Android WebView 在 DOM 重组后异步把滚动置零。
- `ui.rerenderPreservingScroll(container, preSaved)` 统一用于：`save()` 保存后的整页重渲染、设置 tab `update()/display()`、重置 Token 成功后的重渲染。
- `save(patch, true)`（stepper 的免重渲染保存）与刷新网卡按钮在调用前后手动 `captureScrollState` / `scheduleScrollRestore`；监听网卡开关、常用端口/间隔/日志 chips、排除项开关与自定义规则移除均经 `save()` 走滚动保持。
- 日志列表仅局部重建 `logList`，不触发整页 `empty(container)`；首启引导 overlay 与快照列表不会清空设置面板，不存在滚动归零路径。

### 7.2 移动端控件布局（Obsidian mobile CSS 覆盖）

- 移动端原生 `.button` 可能携带 `width: 100%` 等规则导致本模块控件被撑成整行；`.eg-chip` / `.eg-step-btn` 通过 `!important` 显式恢复紧凑宽度：
  - `.eg-chips { display:flex !important; flex-wrap:wrap !important; justify-content:flex-start !important; gap:6px !important; }`
  - `.eg-chip, .eg-panel .button.eg-chip { width:auto !important; flex:0 0 auto !important; white-space:nowrap; border-radius:999px; }`
  - `.eg-stepper { display:flex !important; flex-wrap:nowrap !important; width:100%; gap:6px !important; }`
  - `.eg-stepper .eg-step-btn.button, .eg-step-btn { width:auto !important; flex:0 0 auto !important; min-width:40px !important; height:36px; }`
  - `.eg-stepper-value { width:68px; height:36px; inline-flex; centered; white-space:nowrap; background:var(--background-secondary); color:var(--text-normal); border:1px solid var(--background-modifier-border); }`
- `settingRow` 会为 chips / stepper / password 的 control 容器添加 `eg-control-wide`（`flex:1 1 240px; max-width:100%`），确保移动端窄屏下控件仍横向排布且不被挤压。
- 锁定回环 `127.0.0.1 · 本机回环（已锁定）`：`.checkbox-container.is-locked` 不再 0.65 半透明，改为 `opacity:1; pointer-events:none; cursor:not-allowed`；开启态 `is-enabled` 保留 0.92 不透明度高亮，并同步 `is-locked-on` 类，避免灰球误导。


## 8. v0.3.2 EGM 0.7.0 监听网卡统一列表

- 删除 `127.0.0.1 · 本机回环（已锁定）` 固定行及 `toggle(true, null, true)` 调用；原生 `ObsidianJsInterface.networkItems()` 不再过滤回环，将 `EgmNetworks.list()`（0.7.0 已含 127.0.0.1 且按地址去重）展平为单一多选 IPv4 列表，异常时兜底补 `{ip:"127.0.0.1", iface:"lo", label:"本机回环"}`。
- 统一列表中 `127.0.0.1 · 本机回环` 与其它网卡一样是普通开关，可勾选/取消，meta 提示「本机回环 · 普通可选项（可勾选/取消）」；不再有 SDK 回环专用 API/固定锁定开关。
- 操作区提供「全选」「清空」「刷新网卡」：「全选」合并当前已选与全部候选去重（空则回退回环）；「清空」保存 `bindAddresses: ['127.0.0.1']`，绝不向 SDK 传空列表；取消最后一项同样回退 `['127.0.0.1']`。
- 离线已选 IPv4 继续追加显示并标「当前离线，保留已选；上线前不会监听」；`normalizeSettings` 不再强制补 127.0.0.1（仅空列表回退）。
- 保留 v0.3.1 滚动保持 helper 与移动端 chips/stepper 紧凑 CSS；`.checkbox-container.is-locked` 样式保留为通用 helper 兼容（当前 UI 无调用者）。
- 测试：`tools/test_ui_controls.js` 增加 0.7.0 统一列表/无锁定行/全选清空刷新/清空与最后一项回退/离线已选显示/不强制回环断言（118 项）；`tools/test_settings_migration.py` EGM 0.7.0 三参 stub + schema 6 仅选非回环保留（15 项）。


## 9. v0.3.3 二级导航重构

- 一级页只保留概览与摘要入口行：`ui.subpageEntry(title, desc, summary, onOpen)` 生成 Obsidian `setting-item` 风格行（`.eg-subpage-entry`，`role=button`、`tabindex=0`，整行点击 + Enter/Space 触发，右侧 `.eg-subpage-summary` 摘要 + `.eg-subpage-arrow` `›`）。
- 状态：`ui.panelState.subpage` 保存当前二级页 key；`openSubpage(container,key)` 在 `!ps.subpage` 时把 `captureScrollState(container)` 存入 `ps.primaryScroll`，置 `_forceScrollTop=true` 后重建并复位面板/祖先/根滚动到顶部；`openPrimary(container)` / `backToPrimary` 清空 subpage、把一级滚动状态作为 `_scrollRestoreOverride` 交回 `renderPanel` 恢复；`tab.update` 保持当前二级页与滚动，`tab.display` 调用 `openPrimary` 回一级。
- 二级页内 `save()` 正常重渲染：`renderPanel` 读取并保留 `ps.subpage`，捕获当前二级页滚动并恢复；不回到一级、不跳顶部。`scrollPanelToTop` 用零化后的滚动状态列表复用 `scheduleScrollRestore`（同步 + rAF + 0/60ms）。
- 二级页路由与内容：
  - `mcp.port`：水平 stepper（−100/−1/值/+1/+100 单行）+ 常用端口 chips + 端口说明；
  - `mcp.network`：EGM 0.7.0 统一 IPv4 多选列表（127.0.0.1 普通可选项、无固定锁定行）+ 全选/清空/刷新网卡 + 离线已选保留 + 空列表回退 127.0.0.1；
  - `mcp.tools`：读工具、写工具、删除工具、写活动文件前先保存；
  - `webdav.connection`：服务器地址、账号、密码（显示/隐藏）、远端目录、测试连接；
  - `webdav.interval`：30 秒/1 分钟/5 分钟/15 分钟/30 分钟/1 小时 chips（非预设追加当前值）；
  - `webdav.excludes`：7 项预设开关（开启=不备份）+ 旧自定义规则折叠区/移除；
  - `webdav.snapshots`：快照列表、恢复确认、刷新；
  - `log.level`：trace/debug/info/warn/error/fatal chips；
  - `log.query`：等级/target/每页/排序 chips、自定义 target 展开、关键字、查询/加载更多/导出 JSONL、状态行与日志列表。
- 一级摘要：端口 `27125`；监听网卡 `已选 N 个地址`；工具权限 `读/写/删 已开` / `部分开启` / `已关`；连接配置 `已配置/未配置`；备份间隔 `5 分钟` 等；排除项 `已排除 N 项`；快照列表 `N 个快照 / 查看快照`（未加载时 `查看快照`）；最低记录级别 `info` 等；日志查询 `共 N 条 / 最近查询`（查询后更新）。一级仍保留启用 MCP/日志/自动备份开关、MCP 状态/端点/Token/复制/重置、备份状态/立即备份/刷新快照、官方远端三开关。
- 测试：`tools/test_ui_controls.js` 158 项（含 subpageEntry DOM/键盘、openSubpage/openPrimary 状态、一级无长列表与摘要静态检查）；`tools/verify_v020.py` 新增 `subpage_navigation`（PASS=21/WARN=1/FAIL=0/INFO=1）。
- 产物：`dist/eg-obsidian-module-0.3.3.apk`，11,192,131 B，SHA-256 `1cd3ac67a6f61b76bb236a19894e7a1f8c244f41457f1d05d5cc940748a5143d`，`0.3.3 (10)`；未操作手机。


## 10. v0.3.4 原生设置页 1:1 + 系统返回键拦截

### 10.1 原生 DOM/CSS 结构

- 分组：`ui.settingGroup(title)` 生成 `.setting-group` > `.setting-item.setting-item-heading`（`.setting-item-name` + `.setting-item-control`）+ `.setting-items` 圆角卡片；renderPanel 用 `beginGroup(root, title)` 把所有行挂进 `.setting-items`。一级 4 个分组：MCP 服务、WebDAV 云端备份、官方远端、日志；二级页每页一个或多个分组。
- 行类型：
  - 开关：`ui.settingRow` 检测 `checkbox-container` 自动加 `.mod-toggle`（手机端保持横向）。
  - 二级入口：`ui.subpageEntry` → `.setting-item.mod-navigable.tappable.eg-subpage-entry`，`role="button"` `tabindex="0"`；control 内 `.setting-item-value.eg-subpage-summary` + `.setting-item-chevron.eg-subpage-arrow` 内嵌 lucide chevron-right SVG（`egIcon`：`createElementNS('http://www.w3.org/2000/svg','svg')`、`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`M9 18l6-6-6-6`）。
  - 二级页标题栏：`renderSubpageHeader(title)` → `.setting-page-titlebar` > `.clickable-icon.setting-page-back-button`（`aria-label="返回上一级"` + lucide chevron-left `M15 18l-6-6 6-6`）+ `.setting-page-title`，后接 `.setting-page-content`。
  - CSS 兜底：`.eg-panel .setting-page-titlebar .setting-page-back-button { display: inline-flex !important; }` 覆盖 `.is-phone ... .setting-page-back-button { display:none }`。
  - 状态/操作：`ui.statusRow` → `.setting-item.eg-status-row` 内 `.setting-item-description.eg-status-line`；`addActionRow` 把按钮组放进 `.setting-item.mod-action`（control 内 `.eg-button-row`）；快照/日志列表放在原生 setting-group 卡片中，快照行使用 `.setting-item.eg-snapshot-row`；不再有 `.setting-item` 直接挂 `.vertical-tab-content`，不再调用 `self.sectionTitle` / `.eg-section-title`。

### 10.2 系统返回键（Capacitor / DOM / Escape）

- `installBackIntercept()` 在设置 tab 安装与 DOM 兜底面板打开时调用（单例 `_backInterceptInstalled`、`_backDomInstalled` 防重复）；若 `window.Capacitor.Plugins.App.notifyListeners` 未就绪，250ms 重试最多 20 次。
- 包装 `AppPlugin.notifyListeners`：当 `eventName` 为 `backButton` 或 `backbutton` 且 `handleSystemBack()` 返回 true → 直接 return 消费事件；否则调用原方法透传 Obsidian 原生返回。包装函数标记 `__egBackWrapped` 防重复包装。
- `handleSystemBack()`：要求 `this.panel` 存在、`document.body.contains(panel)`、可见（`offsetParent !== null` 或 `getClientRects().length > 0`）且 `this.panelState.subpage` 非空；满足则 `backToPrimary(panel)` 并返回 true，否则 false（一级页不拦截）。
- 额外在 `document` 捕获阶段监听 `backbutton` 与 `keydown Escape`：仅在 `handleSystemBack()` 为 true 时 `preventDefault + stopImmediatePropagation` 并已回一级；一级页/隐藏面板不吞事件。
- 单测：`tools/test_ui_controls.js` mock `Capacitor.Plugins.App.notifyListeners` + Obsidian 回调，验证二级页消费且回调不触发并回一级、一级页透传、隐藏/脱离文档面板透传、DOM backbutton 与 Escape 二级页拦截/一级页透传；并验证原生 setting-group/settingRow/入口/状态行 DOM 与 openSubpage/openPrimary 状态。
- 验证：`tools/verify_v020.py` 新增 `native_settings_dom`、`system_back_intercept`，`js_no_external_cdn` 放行标准 SVG 命名空间 → PASS=23/WARN=1/FAIL=0/INFO=1；`test_ui_controls.js` 202 项 ALL PASS。
- 产物：`dist/eg-obsidian-module-0.3.4.apk`，11,192,131 B，SHA-256 `642959e70a1bdba65a4073b79448f2288e7b0c838d3600f495c410df1c98144c`，`0.3.4 (11)`；未操作手机。


## 11. v0.3.5 原生 SettingPage 二级页（直接复用 Obsidian 原生机制）

### 11.1 原生 API 接入

- `ui.createSettingPage(key, title)`：严格对应 Obsidian 1.16.2 的 `Od` 类——`rootEl = el('div', 'setting-page vertical-tab-content')`（附加 `eg-panel` 便于自定义控件 CSS）、`titlebarEl = setting-page-titlebar`、`containerEl = setting-page-content`；返回 `{ title, rootEl, titlebarEl, containerEl, _egPage: key, _egDisplayed, display(), hide() }`。`display()` 调 `renderSubpage(key,page)` 把二级页内容渲染到 `page.containerEl`。
- `ui.openSubpage(key,title)`：若 `app.setting.openPage` 可用，创建新 page 并调用 `app.setting.openPage(page)`。原生 `openPage` 负责：pageStack 入栈、清空 `titlebarEl` 并生成 `clickable-icon setting-page-back-button`（`A(u,"lucide-chevron-left")`）+ `setting-page-title`、清空 `containerEl`、调用 `display()`、`updatePageTitle()`、插入 `rootEl` 并 `slide.play` 动画。不传、不写任何自定义标题栏/返回按钮。
- tab 对象补齐原生必需方法：`renderTab: function () { self.renderPanel(container); }`（`openTab`/`closePage` 调用）、`display: function () { self.renderPanel(container); }`、`update: function () { self.rerenderPreservingScroll(container); }`、`hide`；`containerEl` 为 `vertical-tab-content`。
- 原生生命周期：`openTab` 会 `clearPageStack()` 再 `renderTab()`；`closePage` 会 `page.hide()`、弹栈、`slide.play(back)`，然后 `activeTab.renderTab()` 重绘一级。`renderPanel(container)` 一级渲染捕获/恢复 `container` 滚动。

### 11.2 页面内保存与滚动

- `renderPanel(container, pageKey, pageObj)` 统一渲染一级与二级：`isSubpage = !!(pageKey && pageObj)`；`scrollRoot = pageObj && pageObj.rootEl ? pageObj.rootEl : container`；开始先 `captureScrollState(scrollRoot)`，结束恢复。
- 二级页 `save()`：先 `captureScrollState(scrollRoot)` → `bridge.saveSettings` → 成功后 `self.renderSubpageContent(pageKey, pageObj, savedScroll)`：只清空并重渲染 `page.containerEl`，再 `scheduleScrollRestore(savedScroll)` 恢复 `page.rootEl` 滚动；不会调用 `renderPanel(container)` 退回一级。`page.display()` 走 `renderSubpage` → `renderSubpageContent`（打开时 `page.rootEl` scrollTop 为 0，自然在顶部）。
- 一级页 `save()`：继续 `rerenderPreservingScroll(container, savedScroll)`。
- 快照/日志/刷新网卡等异步刷新均只操作当前页 DOM；网卡刷新滚动目标改为 `scrollRoot`（`page.rootEl`）。

### 11.3 删除的自定义实现（避免双接管）

- 删除 `installBackIntercept` / `handleSystemBack` / `Capacitor.Plugins.App.notifyListeners` 包装 / DOM `backbutton` / Escape 捕获；Android 系统返回交给 Obsidian：`dt.addListener("backButton") → ui.back → setting.onHistoryBack → popScreen → closePage → activeTab.renderTab`。
- 删除 `panelState.subpage` / `primaryScroll` / `_forceScrollTop` / `_scrollRestoreOverride` / `openPrimary` / `backToPrimary` / `scrollPanelToTop`。
- 删除 `renderSubpageHeader`、`clickable-icon setting-page-back-button` 手写、`aria-label 返回上一级`、`egIcon('chevron-left')`、`.eg-subpage-entry/.eg-subpage-summary/.eg-subpage-arrow` 类、`.eg-panel .setting-page-titlebar` 样式覆盖（不再覆盖手机端原生隐藏规则）；删除 `sectionTitle` 与 `.eg-section-title`。
- DOM 兜底（`app.setting` 不存在或 `openPage` 不可用）：`openDomPanel` 简单渲染一级；`openSubpage` 退回 `fallbackPage`（`rootEl/containerEl = host`、`_egFallback: true`）inline 渲染二级页，并在首个原生 `setting-item` action 行提供「返回一级」按钮；不接管系统返回键、不引回自定义 back hack。

### 11.4 Review 对照原生 app.js

- 对照 `/tmp/obs_css/app.js`：`Od` 结构（`setting-page vertical-tab-content` + `setting-page-titlebar` + `setting-page-content`）、`openPage` 的 titlebar/container 清空与 `display()` 调用、`closePage` 的 `activeTab.renderTab()`、`openTab` 的 `clearPageStack()` + `renderTab()`、`onHistoryBack` 的 `slide.reverse() || closePage()`、`renderTab` 的 `settingItems.length>0 ? qc(this) : this.display()` 全部核对；本实现 `settingItems` 为空数组 + `renderTab` 显式渲染一级，符合原生 duck-type 调用。
- 确认无自造返回逻辑、无 pageStack 双接管、运行时 JS 无 `.eg-subpage-*` / `notifyListeners` / `installBackIntercept` / `setting-page-back-button` / `renderSubpageHeader` 引用；系统返回、顶部返回、左缘滑动、tab 切换、DOM 兜底均安全。
- 测试：`tools/test_ui_controls.js` 219 项 ALL PASS（含 mock openPage/closePage/renderTab/页面保存保持当前 page 与滚动）；verify 新增 `native_page_lifecycle` 并更新 `subpage_navigation`/`native_settings_dom`，**PASS=23/WARN=1/FAIL=0/INFO=1**；迁移 15 项、toggle 28 项 ALL PASS。
- 产物：`dist/eg-obsidian-module-0.3.5.apk`，11,192,131 B，SHA-256 `d737acea02c11ac3765bbb691505cce9065b7dc0bd2054748dfc583cc6020b08`，`0.3.5 (12)`；未操作手机。


## 12. v0.3.6 设置二级页去重与 stepper 溢出修复

### 12.1 去掉重复标题与说明

- 手机端（`.is-phone .modal.mod-settings`）隐藏二级页自身的重复 `.setting-page-titlebar`，只保留顶部原生返回标题作为唯一标题；非手机/桌面保留原生 titlebar 返回按钮。配套 `.setting-page-content` 顶部 `padding-top: 8px` 且首组 `margin-top: 0`，避免留大空白。
- 9 个二级页首组统一改为无标题卡片 `beginGroup(content, '')`，不再生成与页面标题同名的分组标题；仅日志结果、备份快照等真正独立分区保留标题。
- 行标题/说明去重：端口行改「端口号」（`1024–65535，冲突自动顺延。`），常用端口 desc 省略；监听网卡顶部单句说明，`127.0.0.1` 行 meta 仅「本机回环」并去掉 label/iface 重复；排除项顶部仅「开启的项不备份。」、每项 desc 去掉重复后缀；连接配置/备份间隔/快照/日志级别/日志筛选删重复说明与底部重复状态；一级 9 个入口 description 精简为一句话，右侧摘要保留。
- 保留全部功能：`app.setting.openPage`/`closePage` 原生二级页与返回、9 个二级入口、native setting-group 卡、EGM 0.7.0 统一 IPv4 列表、页面内保存保持滚动、官方三开关默认 true、无 EGK。

### 12.2 stepper 溢出修复

- `settingRow` 不再给自定义 `eg-stepper` 行加原生 `mod-stepper`，避免手机端原生横向 info+control 挤压控件；自定义行保留 `eg-control-wide` 并额外设置 `width: 100%; flex: 1 1 100%`，info 在上、stepper 全宽在下。
- `.eg-stepper` 保持 `flex-wrap: nowrap`，按钮 `min-width: 36px`、值 `64px`，5 个控件在 360dp 内容宽内完整显示；`.eg-chips` 收紧为 `gap: 5px`，chip `padding: 4px 9px`、`min-height: 30px`，避免 5 个端口 chips 出现 4+1 孤行（若仍换行不溢出）。

### 12.3 校验与产物

- `verify_v020.py` 升级 0.3.6/13：新增检查无 `row.classList.add('mod-stepper')`、手机隐藏重复 titlebar CSS、顶部间距收敛、chips 紧凑间距、9 个二级页首组无标题且无同名分组、无重复底部说明、一级 desc 精简；`test_ui_controls.js` 同步新增断言。
- 结果：verify **PASS=23 WARN=1 FAIL=0 INFO=1**；迁移 15 项、toggle 28 项、UI 控件全 **ALL PASS**。
- 产物：`dist/eg-obsidian-module-0.3.6.apk`，11,192,131 B，SHA-256 `f4613b55dad2ab782c99d639d8076b582f4f266e5c8d7e0026440defb44d0086`，`0.3.6 (13)`；本轮未操作手机、未发布 GitHub（主代理安装确认后再按 egr 发布）。

## 13. v0.3.7 撤销手机端隐藏原生 titlebar（修复顶部重叠）

### 13.1 根因与修正

- Obsidian 1.16.2 phone sidebar-layout 中 `.setting-page-titlebar` 本身就是顶部标题栏/占位（高度 `--modal-header-height` + sticky），并非重复标题；v0.3.6 截图中的灰字「端口」实际是被删除的页内 group heading。
- 删除以下 CSS（及首组 `margin-top: 0` 规则），恢复原生 titlebar 显示/占位与 `setting-page-content` 默认起始位置，内容不再与顶部原生 `←`/`X` 重叠：
  - `.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar { display: none !important; }`
  - `.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar + .setting-page-content { padding-top: 8px !important; }`
  - `.setting-page.eg-panel > .setting-page-content > .setting-group:first-child { margin-top: 0; }`
- 保留 v0.3.6 去重、精简 desc、stepper 无 `mod-stepper` 单行完整、chips 紧凑、原生 `openPage`/`closePage` 页面栈/返回/滑动；不使用负 margin 或其他顶部间距覆盖。
- 9 个二级页仍通过 `createSettingPage` 创建 `setting-page-titlebar` 占位并交由原生 `app.setting.openPage` 生成 `← 标题 X`，全部页面统一从原生 titlebar 下方开始。

### 13.2 校验与产物

- `tools/verify_v020.py` 升级 0.3.7/15：去掉隐藏 titlebar / 顶部间距收敛检查，新增 `setting-page-titlebar` 元素存在与禁止隐藏/覆盖相邻 content 间距检查；`tools/test_ui_controls.js` 用 `native_titlebar_preserved_not_hidden` 替换 `phone_hides_duplicate_titlebar`。
- 结果：verify **PASS=23 WARN=1 FAIL=0 INFO=1**；迁移 15 项、toggle 28 项、UI 控件 232 项 **ALL PASS**。
- 产物：`dist/eg-obsidian-module-0.3.7.apk`，11,175,747 B，SHA-256 `bb553a3b41913f9b83b4841bac158d9041607a5f5ad7174cdcce1bbb24069ae9`，`0.3.7 (15)`；本轮未操作手机、未发布（待主代理安装确认后再按 egr 发布）。

## 14. v0.3.8 安全加固：主 WebView 白名单与 session nonce

- **WebView 白名单**：仅信任 `http(s)://localhost`（scheme 限 http/https、host 严格等于 localhost、禁止 userinfo）；`attach` 在 URL 未知/不可信时不挂接口；`getCandidates/getWebView/collectCandidatesOnMain/onJsResult/invoke` 全链路仅保留/更新/求值可信 WebView；`onPageFinished` 可信才 attach+ensureScriptInjected，不可信 detach；`ensureScriptInjected(w,url)` 校验可信 URL；`loadUrl` 仅记录 URL。
- **Session nonce**：`ObsidianJsInterface` 进程级 SecureRandom 32 字节 Base64URL nonce，全部 15 个 `@JavascriptInterface` 方法首参 `String session` 并在入口 guard；JSON 失败返回 UNAUTHORIZED，void 直接 return；内部互调传同一 session。
- **注入/桥**：`WebViewBridge.buildInjectionScript()` 先写 `window.__EG_OBSIDIAN_SESSION__` 再执行 HeadScript（幂等），postResult 携带 nonce；JS 顶部读取并 delete 该值，空则 fail closed；`bridge.call` prepend nonce；`legacyCandidateIps` 走 `bridge.call('getNetworkCandidates')`，无直接裸调。
- **测试**：verify 新增 `webview_url_whitelist`/`js_session_nonce`/`no_global_injection`/`egabout_check`/`references_consistency`；UI 测试新增 `session_nonce_bridge_guard`（233 项）；`egabout check .` PASS。
- **源码卫生**：`lspatch/lspatch.jar` 移至 `~/.egobsidian-tools/lspatch.jar`；`lspatch/patch.sh` 默认外部路径并对缺失给清晰提示（不自动下载）；源码包不再含该 jar。
- 产物：`dist/eg-obsidian-module-0.3.8.apk`，`0.3.8 (16)`，11,192,131 B，SHA-256 `2ce1e662ab7d594343d5359ff9999f570ff5008e2e4c290f6c634aef4326c056`；本轮未操作手机、未发布（待主代理安装确认后再按 egr 发布）。

