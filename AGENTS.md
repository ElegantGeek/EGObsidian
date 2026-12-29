# 项目开发规范 — EGObsidian

- 项目：EGObsidian｜不改官方 Obsidian APK，以 LSPosed 模块纯注入方式提供本地 MCP、WebDAV 云端备份与 EGLC 日志；全部界面 1:1 融入 Obsidian 原生风格｜平台 Android（LSPosed，arm64-v8a）
- 已启用 skill：

  | skill | 负责面 |
  |---|---|
  | eglc | 日志 SDK、Android JNI 与 MCP 日志查询 |
  | egm | 本地 MCP 服务端、工具与具体 IPv4 bindAddresses 绑定（EGM 0.7.0 / skill V2.0.1） |
  | egr | 发布流程与 GitHub Release |
  | egabout | 关于页引用清单核对 |
  | eglink | 连接设备、装 APK 与 MCP 接入配置 |

- 约定：
  - 以上 skill 一律跟随用户环境中的最新版执行，不写死、不沿用旧版本号；每次使用前刷新对应 SKILL.md。
  - 项目固定由 egdev 调度、egspec 维护本规范与项目登记（不参与勾选）。
  - UI 不启用 egui 或其他 UI skill：手写注入 DOM/CSS/JS，1:1 保持 Obsidian 原生 CSS 变量、字体、间距、控件和深浅色主题；模块本身不提供独立界面或 launcher。设置项优先交互式（chips / stepper / Obsidian 原生开关 / 分段），仅 URL、账号、密码、远端目录、关键字等必要项保留输入框；密码框提供显示/隐藏，危险操作（重置 Token）两步确认。
  - 免 root / LSPatch 版本由用户自行处理，本项目不负责。
  - 配置默认值按明确产品要求设置；旧版本持久化配置升级时必须做一次性迁移，不能因旧值残留导致默认行为失效。官方远端三开关（隐藏官方同步/发布入口、拦截官方远端域名、禁用 Sync/Publish 核心插件）默认开启，仍允许用户手动关闭。
  - 手机操作保持克制：最终 APK 只安装一次，禁止反复 force-stop / am start / 反复拉起 Obsidian；禁止未经用户同意重启手机；真机 UI 与交互验证由用户手动确认并截图。
  - 目录与构建：`module/` Android 模块与 `build.sh`；`js/` 注入前端；`eglc-jni/` EGLC Android JNI；`dist/` APK 与 `verification-report.json`；`docs/` 集成说明与 review。
  - 品牌/应用可见名称统一为 **EGObsidian**（EG + Obsidian，中间无空格）；仅项目目录名 `EG-Obsidian`、包名 `io.github.elegantgeek.egobsidian` 与既有签名证书 DN（历史沿用）例外。
  - 发布与版本：未获用户明确指示不创建 GitHub 仓库或 Release；版本变更同步 `module/version.properties`、README、CHANGELOG 与验证报告。
- 偏差审计：
  - v0.3.7（本轮）：撤销 v0.3.6 在手机端隐藏原生 `.setting-page-titlebar` 及相邻 `.setting-page-content` 顶部间距覆盖的两条 CSS，并删除首组 `margin-top:0`，恢复原生 titlebar 正常显示/占位，解决真机内容顶到屏幕最上方与原生 `←`/`X` 重叠；保留 v0.3.6 去重（无同名 group heading/重复行说明/底部状态）、一级 desc 精简、stepper 无 `mod-stepper` 单行完整、chips 紧凑与原生页面栈/返回/滑动；修正认知：v0.3.6 截图灰字「端口」是 group heading 不是 titlebar。`verify_v020.py` 升级 0.3.7/15 并改为禁止隐藏原生 titlebar / 覆盖相邻间距，`test_ui_controls.js` 同步替换断言；verify PASS=23/WARN=1/FAIL=0/INFO=1，迁移/toggle/UI 全绿；未操作手机，待主代理安装确认后再发布。
  - 本轮按 egdev V5.0.2 继承检查：原 `AGENTS.md` 缺少「偏差审计 / 待验证 / 引用清单」三块，已按 egspec 六块模板补齐。
  - 本轮范围为「补齐规范并登记」：未修改业务代码、未重新构建 APK。
  - v0.2.4：历史保活组件（原 4.0.0 / WebView 1.0.0）已从代码、依赖、构建脚本、运行时接线、注入面板、文档与引用清单中彻底移除。
  - v0.3.6（历史，titlebar 隐藏部分已在 v0.3.7 撤销）：按 v0.3.5 截图精简二级页并修复溢出：手机端 CSS 隐藏重复原生 `.setting-page-titlebar`（保留顶部返回标题，非手机保留原生 titlebar），收敛 `setting-page-content` 顶部间距；9 个二级页首组改无标题 `beginGroup(content, '')`，删同名分组标题、重复行说明与底部 `addStatus`，一级 9 个入口 desc 精简为一句话；`settingRow` 不再给 `eg-stepper` 加 `mod-stepper`，`eg-control-wide` 面板内全宽，stepper 5 控件适配 360dp；chips `gap: 5px` / `padding: 4px 9px`。保留原生 `openPage`/`closePage` 返回、EGM 0.7.0 列表、保存保持滚动、官方三开关、无 EGK。verify 升级 0.3.6/13 并新增去重/无 mod-stepper/手机隐藏 titlebar 检查；本机 verify PASS=23/WARN=1/FAIL=0/INFO=1，迁移/toggle/UI 全绿；未操作手机、暂未发布。
  - v0.3.5（本轮）：改为 Obsidian 原生 SettingPage 二级页：`createSettingPage` 按原生 `Od` 建 `setting-page vertical-tab-content`（+`eg-panel`）/`setting-page-titlebar`/`setting-page-content` 与 `display/hide`，`openSubpage` 调 `app.setting.openPage(page)`（原生生成标题栏、返回按钮、滑动与 pageStack）；删除 `installBackIntercept`/`handleSystemBack`/`Capacitor.notifyListeners` 包装/DOM backbutton/Escape/`panelState.subpage`/`primaryScroll`/`openPrimary`/`backToPrimary`/`scrollPanelToTop`/`renderSubpageHeader`/`.eg-subpage-*`/标题栏 CSS 覆盖/`sectionTitle`；`tab.renderTab`/`display` 渲染一级，`tab.update` 滚动保持；二级页 `display` 渲染到 `page.containerEl`，页面内 `save()` 捕获 `page.rootEl` 滚动、仅重渲染 `page.containerEl` 后恢复；`closePage` 原生调用 `activeTab.renderTab` 回一级；DOM 兜底无 `openPage` 时 inline 二级页 + 原生 action「返回一级」，不接管返回键；保留 9 个二级页/原生分组卡/EGM 0.7.0 统一 IPv4 列表/滚动保持/chips/stepper/WebDAV/日志/无 EGK；`test_ui_controls.js` 219 项（mock openPage/closePage/renderTab/保存保持 page 与滚动），`verify_v020.py` 用 `native_page_lifecycle` 替换返回拦截检查；未操作手机。
  - v0.3.4（历史）：按真机截图/录屏修两点：① UI 与 Obsidian 1.16.2 原生设置页 1:1——全部内容改为 `setting-group`（`setting-item setting-item-heading` + `setting-items` 圆角卡片），开关行 `mod-toggle`，二级入口 `mod-navigable tappable` + `setting-item-value` + `setting-item-chevron` 内嵌 lucide chevron SVG（`egIcon`，`viewBox="0 0 24 24"`、`stroke="currentColor"`），二级页 `setting-page-titlebar` + `clickable-icon setting-page-back-button`（lucide chevron-left）+ `setting-page-title` + `setting-page-content` 并用 `.eg-panel ... .setting-page-back-button { display:inline-flex !important; }` 覆盖 mobile 隐藏，状态/按钮改用原生 `setting-item eg-status-row`/`mod-action` 行，不再裸挂 `.setting-item` 或 `eg-section-title`；② 系统返回键拦截 `installBackIntercept` 包装 `window.Capacitor.Plugins.App.notifyListeners`（`backButton`/`backbutton` 且 `handleSystemBack()` 可见+二级页时消费并 `backToPrimary`，否则透传），并监听 DOM `backbutton` 与 `Escape` 捕获；一级页放行原生返回；设置 tab/DOM 面板初始化安装、App 未就绪重试；保持 9 个二级入口/EGM 0.7.0 统一列表/滚动保持/chips/stepper/WebDAV/日志/无 EGK；`test_ui_controls.js` 增至 202 项，`verify_v020.py` 新增 `native_settings_dom`、`system_back_intercept`；未操作手机。
  - v0.3.3（历史）：按真机截图反馈将选择型/列表型设置收进二级入口/二级页：一级页仅保留概览与摘要入口行（Obsidian 原生 `setting-item` 风格 + `›`，整行点击/Enter/Space，`subpageEntry`），二级页顶部「‹ 返回」；`ui.panelState.subpage` 维护当前二级页，`openSubpage` 记录 `primaryScroll` 并复位顶部、`openPrimary`/`backToPrimary` 恢复一级滚动、二级页内 `save()` 重渲染保持当前页与滚动、`tab.display()` 回一级；9 个二级页（mcp.port / mcp.network / mcp.tools / webdav.connection / webdav.interval / webdav.excludes / webdav.snapshots / log.level / log.query），一级保留启用开关/状态/复制重置/自动备份/备份状态/快照入口/官方远端三开关；EGM 0.7.0 bindAddresses/全选清空刷新/离线保留/chips/stepper/密码显隐/Token 两步确认/WebDAV/日志/EGLC 0.17.0 均保持，不引入 EGK；`test_ui_controls.js` 增至 158 项，`verify_v020.py` 新增 `subpage_navigation`；未操作手机。
  - v0.3.2：按 `egm` V2.0.1 / SDK 0.7.0 升级：`module/libs/egm-0.7.0.aar`（官方 SHA-256 `3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07`）替换旧 0.6 AAR，`build.sh` 路径与 SHA-256 强校验；移除 `EgmNetworkAddress.isLoopback` 引用与 4 参构造，`SettingsStore.currentNonLoopbackIps()` 按 `address.equals("127.0.0.1")` 判回环；`ObsidianJsInterface.networkItems()` 将 `EgmNetworks.list()` 展平为**单一多选 IPv4 列表**（含 127.0.0.1 且去重，异常兜底回环）；监听网卡 UI 删除固定锁定回环行，127.0.0.1 与其它网卡同为普通开关，新增「全选」「清空」「刷新网卡」，清空/最后一项取消回退 `["127.0.0.1"]`，离线已选保留；`normalizeSettings` 不再强制补回环（仅空列表回退）；schema 保持 6（兼容旧 `bindAddresses`）；保留 v0.3.1 滚动保持与移动端紧凑 CSS 修复；不重新引入 EGK；文档重命名 `docs/EGM_0.7_INTEGRATION.md`；`verify_v020.py` 升级至 0.3.2/9 与 0.7.0 检查；未操作手机。
  - v0.3.1：修复真机反馈的设置页点击开关/控件后整页重渲染跳回顶部：`renderPanel` 在 `empty(container)` 前捕获 container/祖先/设置宿主/root/window 滚动位置，重建后同步 + requestAnimationFrame + setTimeout 0/60ms 恢复；`save()`（含 skipRender stepper）、tab update/display、重置 Token、刷新网卡、自定义规则删除统一走 `rerenderPreservingScroll`/`scheduleScrollRestore`；移动端 `.eg-chips`/`.eg-chip`/`.eg-stepper`/`.eg-step-btn`/`.eg-stepper-value` 用 !important 压回横向紧凑布局（不继承移动端 `.button` 整行宽），锁定回环开关改为清晰开启态 + 已锁定文案。
  - v0.3.0：按 `egm` V2.0.0 / SDK 0.6.0 升级：替换 旧 0.6 AAR（官方 SHA-256 校验），`EgmService` 改用 `EgmServer.Builder.bindAddresses` + `EgmNetworks` + `EgmClientPrompt`，移除 `EgmNetworkMode`/`networkMode`/`selectedIps`/通配监听旧语义；`SettingsStore` schema 6 迁移（loopback/selected/all → 具体 IPv4 列表）；注入前端交互化（端口 stepper、监听网卡开关、WebDAV 间隔 chips、排除项预设开关+自定义规则折叠保留、日志 chips、密码显隐、Token 两步确认）；EGLC 保持 0.17.0（已是当前最新），未改 WebDAV 备份/恢复与官方远端三开关语义。
  - 已启用 skill 为 `eglc、egm、egr、egabout、eglink`；`egui` 未启用。本轮未操作手机、未提交/发布 GitHub。
- 待验证 / 遗留：
  - v0.3.7 已构建 `dist/eg-obsidian-module-0.3.7.apk`（`0.3.7 / 15`，11,175,747 B，SHA-256 `bb553a3b41913f9b83b4841bac158d9041607a5f5ad7174cdcce1bbb24069ae9`），主机侧 verify（PASS=23/WARN=1/FAIL=0/INFO=1）、迁移（15 项）、toggle（28 项）、UI 控件 232 项全通过；未操作手机、未提交/发布。待主代理安装后确认 9 个二级页均在原生 titlebar 下方正常留白、无重叠，且 stepper/chips/去重保持；完整端到端回归同 v0.3.5 仍未验证。
  - v0.3.6 已构建 `dist/eg-obsidian-module-0.3.6.apk`（`0.3.6 / 13`，11,192,131 B，SHA-256 `f4613b55dad2ab782c99d639d8076b582f4f266e5c8d7e0026440defb44d0086`），主机侧 verify（PASS=23/WARN=1/FAIL=0/INFO=1）、迁移（15 项）、toggle（28 项）、UI 控件 232 项全通过；已由主代理安装到一加 13 并核对 versionName/versionCode/APK SHA-256 一致、Obsidian 已打开一次；本轮未操作手机。v0.3.6 去重标题/stepper 溢出/chips 紧凑的真机截图视觉仍待用户确认；其余端到端回归项同 v0.3.5 仍未验证。
  - v0.3.5 已完成 Review 清理与 GitHub 发布：发布仓库 `https://github.com/ElegantGeek/EGObsidian`（public，main），tag `v0.3.5`，Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.5`。
  - 最终 APK：`dist/eg-obsidian-module-0.3.5.apk`（`0.3.5 / 12`，11,192,131 B，SHA-256 `d737acea02c11ac3765bbb691505cce9065b7dc0bd2054748dfc583cc6020b08`）；发布集 4 文件位于 `versions/0.3.5/`（Artifact / Source / CHANGELOG / SHA256SUMS），与 GitHub Release 资产一致。
  - 清理：7 份内部过程文档移至仓库外 `EG-Obsidian-internal/`；签名 `egobsidian.jks`、`keystore.properties` 移至 `~/.egobsidian-signing/`（700/600），仓库与公开面无 keystore/私钥/本机绝对路径；`eglc-jni/vendor/eglc/` 内置 EGLC 0.17.0 SDK 源码，`libeglc_jni.so` 以路径重映射重建（594,912 B，SHA-256 `da298ab25b9aefd3681bdce124032a70dcf0e0d8ad9526c532e933fe974a86fc`，无本机绝对路径字符串）；修复 generic_credential 误报（行为不变）；新增 AGPL-3.0 `LICENSE` 与完整 `.gitignore`。
  - 验证：verify（PASS=23/WARN=1/FAIL=0/INFO=1）、迁移（15 项）、toggle（28 项）、UI 控件（219 项）全通过；已对照原生 `Od/openPage/closePage/openTab/onHistoryBack/renderTab` 完成 review；`egr check` 本地与远端 0 命中、`egr github audit` 公开面无敏感命中。
  - 真机：v0.3.5 (12) 已在一加 13 / Android 16 / ColorOS 17（Obsidian 1.16.2）安装，用户确认设置页视觉与原生二级页/返回体验「效果完美」；仍未做完整端到端回归：页面内保存保持滚动、监听网卡统一列表与 EGM 0.7.0 网络漂移重绑、EGLC 真机落盘/导出、21 个 MCP 工具逐一调用、WebDAV 真实服务器往返加密备份/恢复（如实保留为未验证项）。
  - v0.3.4 已构建 `dist/eg-obsidian-module-0.3.4.apk`（`0.3.4 / 11`，11,192,131 B，SHA-256 `642959e70a1bdba65a4073b79448f2288e7b0c838d3600f495c410df1c98144c`），主机侧 verify（PASS=23/WARN=1/FAIL=0/INFO=1）、迁移（15 项）、toggle（28 项）、UI 控件（202 项）全通过；真机安装由主代理通过 eglink 完成，原生设置分组/导航行/标题栏视觉、系统返回键/手势优先关闭二级页、二级页内保存保持滚动、监听网卡统一列表、EGM 0.7.0 地址绑定与网络漂移重绑、EGLC 落盘、MCP 21 工具、WebDAV 往返运行态尚未验证。
  - v0.3.3 已构建 `dist/eg-obsidian-module-0.3.3.apk`（`0.3.3 / 10`，11,192,131 B，SHA-256 `1cd3ac67a6f61b76bb236a19894e7a1f8c244f41457f1d05d5cc940748a5143d`），主机侧 verify（PASS=21/WARN=1/FAIL=0）、迁移（15 项）、toggle（28 项）、UI 控件（158 项）全通过；真机安装由主代理通过 eglink 完成，二级入口/返回滚动恢复/监听网卡统一多选列表（全选/清空/刷新/127 回退）、EGM 0.7.0 地址绑定与网络漂移重绑、EGLC 落盘、MCP 21 工具、WebDAV 往返运行态尚未验证。
  - v0.3.2 已构建 `dist/eg-obsidian-module-0.3.2.apk`（`0.3.2 / 9`，11,175,747 B，SHA-256 `2ec01f89e8f4707360e3b601cc4bf1e6ceab66ca11a7ff0a9498590c59c64406`），主机侧 verify（PASS=20/WARN=1/FAIL=0）、迁移（15 项）、toggle（28 项）、UI 控件（118 项）全通过；真机安装由主代理通过 eglink 完成，EGLC 落盘、MCP 21 工具、WebDAV 往返与交互 UI 运行态尚未验证。
  - v0.3.1 已构建 `dist/eg-obsidian-module-0.3.1.apk`（`0.3.1 / 8`，11,175,747 B，SHA-256 `75b6bd68e8a19b3d7ac63e0a4dcdc7d8d6f9696d743ad5de6cfa7c924d7ab023`）并通过主机静态校验（含 `scroll_and_compact_css`）、schema 5→6 迁移测试、toggle DOM 与 UI 控件（含滚动保持 helper 与紧凑 CSS）测试；真机安装由主代理通过 eglink 完成，EGLC 落盘、MCP 21 工具、WebDAV 往返与交互 UI 运行态尚未验证。
  - v0.3.0 历史产物 `dist/eg-obsidian-module-0.3.0.apk`（`0.3.0 / 7`）保留。
  - 首次真机覆盖安装需确认一级页只显示概览/摘要入口、进入二级页与返回恢复滚动正常、二级页内开关/stepper/chips 保存重渲染不跳回一级或顶部、旧配置 schema 5→6 迁移后 `bindAddresses` 符合预期、官方三开关原值保持、监听网卡统一多选列表（含 127.0.0.1 普通项/全选/清空/刷新）正常、EGM 0.7.0 IP 变化重绑正常、宿主日志无相关报错（未操作手机）。
  - v0.2.4 历史保活移除首次真机覆盖安装验证仍未执行（保留为遗留项）。
  - `eglink` 真机连接/安装链路本轮未继续执行；AGENTS.md 登记与 egabout 引用清单核对以本机 CLI 输出为准。
  - GitHub 仓库已发布 v0.3.5、v0.3.6 与 v0.3.7：v0.3.7 Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.7`（public、main、tag `v0.3.7`，4 个资产，Latest）；v0.3.6 Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.6`；v0.3.5 历史版本目录与 Release 保留不动。
- 引用清单（关于页展示）：
  | 名称（项目 / 组件） | 一句说明（版本可写实际使用版本或最新版） |
  |---|---|
  | EGM | 本地 Streamable HTTP MCP 服务端 SDK（当前 0.7.0） |
  | EGLC | 纯 Rust 日志 SDK 与 Android JNI 桥（当前 0.17.0） |
  | libxposed API | LSPosed 模块 API 102（仅编译期依赖） |
  | Kotlin Stdlib / kotlin-reflect | Kotlin 运行时与反射库（2.4.20） |
  | jni | EGLC Rust 侧的 Java Native Interface 绑定 crate（0.21.1） |
  | Obsidian | 被注入的宿主 Android 应用（不随模块分发） |
  | WebDAV 快照备份引擎 | 模块内纯 JavaScript 实现的 WebDAV 内容寻址快照备份/恢复引擎 |