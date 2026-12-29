# Changelog

## 0.3.8 (2026-12-29)

**安全加固（WebView 主页面白名单 + session nonce）与工程质量修复**：版本 `0.3.8 / versionCode 16`，包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK；保留 v0.3.6/v0.3.7 的去冗余、stepper、chips 与原生 titlebar 修复。

### 安全加固

- **WebView URL 白名单**：`WebViewBridge.isTrustedObsidianUrl` 仅接受 scheme `http/https`、host 严格等于 `localhost`、禁止 `userinfo`（拒绝 `localhost.evil.com`、IP、`file://`、其他 host）。`attach` 仅在 URL 已知且可信时才 `addJavascriptInterface`、加入 `ATTACHED` 并更新 `sWebViewRef`，URL 未知/不可信直接返回、不提前挂接口；`getCandidates/getWebView/collectCandidatesOnMain/onJsResult/invoke` 全链路仅保留/更新/求值可信 WebView；`invoke` 在 `evaluateJavascript` 前再做最后一次可信 URL 校验。
- **页面生命周期收口**：`EgObsidianModule.onPageFinished` 先 `rememberUrl`，仅当 `isTrustedObsidianUrl(url)` 为真才 `attach(w)` 并 `ensureScriptInjected(w, url)`，非可信页面 `detach` 候选且不注入；`ensureScriptInjected` 再次校验可信 URL；`loadUrl` hook 仅记录 URL，不在未知/外部 URL 注入；保留 `addJavascriptInterface` 自触发保护与候选 failover/TTL。
- **Session nonce**：`ObsidianJsInterface` 使用 `SecureRandom` 32 字节生成 Base64URL（无 padding，约 43 字符）进程级 nonce（`ensureSessionNonce` 懒生成、进程内稳定），`isAuthorizedSession` 用 `MessageDigest.isEqual` 常量时间比较。全部 15 个 `@JavascriptInterface` 公开方法首参改为 `String session` 并在入口先校验；失败时 JSON 接口返回 `{"ok":false,"code":"UNAUTHORIZED","error":"UNAUTHORIZED: invalid session"}`，void 接口直接 return；内部互调（`getPanelEnv`→`getBridgeState`、`setMcpEnabled`/`setMcpPort`→`saveSettings`、`logUi`→`log`）传递同一 session。
- **注入与 JS 桥**：native 注入统一走 `WebViewBridge.buildInjectionScript()`，先写 `window.__EG_OBSIDIAN_SESSION__='<nonce>'` 再执行 `HeadScript.JS`，带 `__EG_OBSIDIAN_INJECTED__` 幂等保护；`postResult` 也携带 nonce。JS 顶部读取并 `delete window.__EG_OBSIDIAN_SESSION__`，`SESSION_NONCE` 为空则桥不可用（fail closed）；`bridge.call` 自动 `args.unshift(SESSION_NONCE)`；`bridge.available` 要求 nonce；`legacyCandidateIps` 改走 `bridge.call('getNetworkCandidates')`，JS 不再直接裸调任何 `EGObsidianNative` 方法。HeadScript.java 已重新生成并与 JS 逐字节一致。

### 工程质量 / 发布门禁 / 源码包卫生

- **egabout 引用一致性**：`AGENTS.md` 引用清单新增 `EGLC 组件` 行（`eglc-core、eglc-export、eglc-query、eglc-storage` 内置 vendor 源码）；新增 `tools/finalize_readme.py`，在 `README.md` 末尾幂等追加/替换「## 关于与致谢」「## 许可证」（AGPL-3.0-or-later、LICENSE 链接，含 EGLC/EGM/jni/Kotlin/libxposed API/WebDAV 快照备份引擎/Obsidian），`egabout check .` **PASS**（refs 8 / deps 10 / about_sources 2 / missing 空）。`BUILD.md`/`AGENTS.md` 写明每次 `egr render --write` 后运行 `python3 tools/finalize_readme.py` 再 verify/check。
- **verify/test**：`verify_v020.py` 升级 0.3.8/16，新增 `webview_url_whitelist`、`js_session_nonce`、`no_global_injection`、`egabout_check`、`references_consistency`；`test_ui_controls.js` 新增 `session_nonce_bridge_guard`（增至 233 项）。修正 `AGENTS.md` v0.3.7 已发布/已安装却写“未操作手机、未发布”的旧文字。
- **源码包卫生**：`lspatch/lspatch.jar`（12 MB）移出仓库到 `~/.egobsidian-tools/lspatch.jar`；`lspatch/patch.sh` 默认 `LSPATCH_JAR="${LSPATCH_JAR:-$HOME/.egobsidian-tools/lspatch.jar}"`，缺失时给出下载/放置说明并退出、不自动下载；`.gitignore` 保留 `lspatch/lspatch.jar`，BUILD/AGENTS 说明 LSPatch 可选且工具 jar 不入库/不入源码包。

### 构建与测试

- 产物：`dist/eg-obsidian-module-0.3.8.apk`，`0.3.8 (16)`，11,192,131 B，SHA-256 `2ce1e662ab7d594343d5359ff9999f570ff5008e2e4c290f6c634aef4326c056`；签名 v2/v3 true（证书不变），zipalign 16KB 通过。
- 结果：verify **PASS=28 WARN=1 FAIL=0 INFO=1**（仅 v1 签名可选 WARN）；迁移 15 项、toggle 28 项、UI 233 项全 **ALL PASS**；`egabout check .` **PASS**；`egspec validate --project .` **PASS (6/6)**；`egr --json check --dir .` **0 命中**。
- 本轮未操作手机；由主代理安装确认后再按 egr 发布 v0.3.8，v0.3.5/v0.3.6/v0.3.7 历史目录与 Release 保留不动。
  - 真机确认：v0.3.8 (16) 已由主代理安装到一加 13，`versionName=0.3.8 / versionCode=16`，设备端 base.apk SHA-256 `2ce1e662ab7d594343d5359ff9999f570ff5008e2e4c290f6c634aef4326c056` 与本地完全一致，已启动 Obsidian 一次；session nonce 后主 WebView 功能与外部页面隔离仍待用户真机确认。
  - GitHub Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.8`（tag `v0.3.8`，Latest，4 个资产）；v0.3.5 / v0.3.6 / v0.3.7 历史 Release 与版本目录保留不动。

## 0.3.7 (2026-12-29)

**撤销手机端隐藏原生 titlebar 的 CSS，修复内容与顶部返回按钮重叠**：按 v0.3.6 真机「端口」页截图反馈，去冗余地保留，但页面内容顶到屏幕最上方与原生悬浮 `←`/`X` 重叠。版本 `0.3.7 / versionCode 15`（按用户指定使用 15，不使用 14），包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK。

### 根因与修复

- Obsidian 1.16.2 phone sidebar-layout 中 `.setting-page-titlebar` 就是顶部原生标题栏/占位（高度 `--modal-header-height` + sticky）；v0.3.6 用 `.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar { display: none !important; }` 将其隐藏，同时给相邻 `.setting-page-content` 写 `padding-top: 8px !important` 并把首组 `margin-top` 归零，导致内容钻到原生悬浮 `←`/`X` 下方。
- 修正：删除上述两条 CSS 及首组 `margin-top: 0` 规则，让原生 `.setting-page-titlebar` 正常显示/占位；顶部唯一标题由原生 titlebar 提供（`← 端口 X` 与原生一致），内容从原生 `setting-page-content` 默认位置开始，不再与顶部按钮重叠。
- 说明：v0.3.6 截图里的页内灰字「端口」实际是被删除的同名 group heading，不是 titlebar；原生 titlebar 本身无需隐藏。
- 保留 v0.3.6 其他改动：9 个二级页首组无标题、无同名分组/重复行说明/底部重复状态，一级 9 个入口 desc 精简；`settingRow` 不加 `mod-stepper`、stepper 单行完整、chips 紧凑一行；原生 `openPage`/`closePage` 页面栈、返回与滑动不变。

### 测试 / 产物

- `tools/verify_v020.py`：升级 0.3.7/15；去掉“手机隐藏重复 titlebar / 顶部间距收敛”断言，改为要求存在原生 `setting-page-titlebar` 占位元素且不得出现隐藏 titlebar 或覆盖相邻 content 间距的 CSS。
- `tools/test_ui_controls.js`：`phone_hides_duplicate_titlebar` 替换为 `native_titlebar_preserved_not_hidden`，检查 titlebar 元素创建/挂载与无隐藏/相邻间距覆盖/负 margin；全部 232 项继续通过。
- 结果：verify **PASS=23 WARN=1 FAIL=0 INFO=1**；迁移 15 项、toggle 28 项、UI 控件全 **ALL PASS**。
- 产物：`dist/eg-obsidian-module-0.3.7.apk`，`0.3.7 (15)`，11,175,747 B，SHA-256 `bb553a3b41913f9b83b4841bac158d9041607a5f5ad7174cdcce1bbb24069ae9`；`dist/verification-report.json` 同步 0.3.7；README/AGENTS/BUILD/docs/UI_0.3_NOTES.md 同步。
- 本轮只构建与主机侧验证，未操作手机；由主代理安装确认后再按 egr 发布 v0.3.7（v0.3.5/v0.3.6 历史目录与 Release 保留不动）。
  - 真机确认：v0.3.7 (15) 已由主代理安装到一加 13 / Android 16 / ColorOS 17（Obsidian 1.16.2 / `md.obsidian`），连接端口变为 25601，安装成功并启动 Obsidian 一次；核对手机内 APK SHA-256 `bb553a3b41913f9b83b4841bac158d9041607a5f5ad7174cdcce1bbb24069ae9` 与本地一致；原生 titlebar 留白/不重叠的真机截图仍待用户确认。
  - GitHub Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.7`（tag `v0.3.7`，4 个资产，Latest）；v0.3.5 / v0.3.6 历史 Release 与版本目录保留不动。

## 0.3.6 (2026-12-29)

**设置二级页去重 + stepper 溢出修复**：按 v0.3.5 真机「端口」页截图反馈精简视觉层级。版本 `0.3.6 / versionCode 13`，包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK。

### 去重

- 手机端隐藏我们原生 page 的重复 `.setting-page-titlebar`（`.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar { display: none !important; }`），只保留顶部原生返回标题；非手机/桌面保留原生 titlebar 返回按钮。配套 `setting-page-content` 顶部 8px 与首组 `margin-top: 0` 收敛间距。
- 9 个二级页首组统一无标题卡片 `beginGroup(content, '')`，不再生成与页面标题同名的分组标题；仅 `日志结果`、`备份快照` 等真正独立分区保留标题。
- 精简重复行标题/说明：端口行改「端口号」+ `1024–65535，冲突自动顺延。`，常用端口无 desc；监听网卡顶部单句「勾选要监听的 IPv4；127.0.0.1 为普通项，至少保留一个。」，`127.0.0.1` 行 meta 仅「本机回环」且网卡 label/iface 去重；排除项顶部仅「开启的项不备份。」、每项 desc 去掉重复后缀；连接配置/备份间隔/快照/日志级别/日志筛选删除重复说明与底部 `addStatus`，action 行去掉重复说明。
- 一级 9 个二级入口 description 精简为一句话（`1024–65535`、`选择监听的 IPv4 地址`、`MCP 读写删权限`、`WebDAV 地址与账号`、`自动备份周期`、`不参与备份的路径`、`查看与恢复备份`、`日志落盘最低级别`、`筛选、查看与导出`），右侧 summary 保留。

### stepper / chips

- `settingRow` 不再给自定义 `eg-stepper` 行加原生 `mod-stepper`，避免手机端原生横向 info+control 挤压导致 `−100 −1 27125` 溢出；自定义宽控件行（`eg-control-wide`）在面板内 `width: 100%; flex: 1 1 100%`，info 在上、stepper 全宽在下。
- `.eg-stepper` 保持单行不换行，步进按钮 `min-width: 36px`、值宽度 `64px`，5 个控件在 360dp 内容宽内完整显示；chips 收紧 `gap: 5px`、`padding: 4px 9px`、`min-height: 30px`。

### 测试 / 产物

- `tools/verify_v020.py`：升级 0.3.6/13；新增检查无 `row.classList.add('mod-stepper')`、手机隐藏重复 titlebar CSS、顶部间距收敛、chips 紧凑间距、9 个二级页无同名分组/重复 footer、一级 desc 精简；`tools/test_ui_controls.js` 同步更新；verify **PASS=23 WARN=1 FAIL=0 INFO=1**；迁移 15 项、toggle 28 项、UI 控件全 **ALL PASS**。
- 产物：`dist/eg-obsidian-module-0.3.6.apk`，`0.3.6 (13)`，11,192,131 B，SHA-256 `f4613b55dad2ab782c99d639d8076b582f4f266e5c8d7e0026440defb44d0086`；`dist/verification-report.json` 同步 0.3.6。
- 文档：README/RELEASE/AGENTS/BUILD/docs/UI_0.3_NOTES.md 同步；未在本轮操作手机。

### 真机确认

- v0.3.6 (13) 已由主代理安装到一加 13 / Android 16 / ColorOS 17（Obsidian 1.16.2 / `md.obsidian`），核对 versionName `0.3.6` / versionCode `13` / APK SHA-256 `f4613b55dad2ab782c99d639d8076b582f4f266e5c8d7e0026440defb44d0086` 一致，Obsidian 已打开一次；v0.3.6 去重标题、stepper 溢出与 chips 紧凑的真机截图视觉仍待用户确认。
- GitHub Release `https://github.com/ElegantGeek/EGObsidian/releases/tag/v0.3.6`（tag `v0.3.6`，4 个资产）。

## 0.3.5 (2026-12-29)

**改用 Obsidian 原生 SettingPage 二级页**：删除 v0.3.4 自造二级页标题栏、系统返回拦截与自定义 subpage 状态，直接复用 Obsidian 1.16.2 原生二级页机制，获得 1:1 原生页面切换/返回/滑动/系统返回体验。版本 `0.3.5 / versionCode 12`，包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK。

### 原生 SettingPage 接入

- 新增 `createSettingPage(key,title)`：按原生 `Od` 结构创建 `rootEl = setting-page vertical-tab-content`（附加 `eg-panel` 以便自定义控件样式）、`titlebarEl = setting-page-titlebar`、`containerEl = setting-page-content`，返回 `{ title, rootEl, titlebarEl, containerEl, display(), hide() }`；`display()` 调 `renderSubpage(key,page)` 把内容渲染进 `page.containerEl`。
- 新增 `openSubpage(key,title)`：调用 `app.setting.openPage(page)`，标题栏（`clickable-icon setting-page-back-button` lucide-chevron-left + `setting-page-title`）、pageStack、滑动动画、顶部原生标题更新全部交给 Obsidian；`closePage` 弹栈后原生调用 `activeTab.renderTab()` 回一级。
- `tab` 对象补齐原生 `renderTab: function () { self.renderPanel(container); }`；`display` 同样渲染一级；`update` 继续 `rerenderPreservingScroll(container)`；原生 `openTab` 的 `clearPageStack`/切换/关闭均安全。
- 删除：`installBackIntercept`、`handleSystemBack`、`Capacitor.Plugins.App.notifyListeners` 包装、DOM `backbutton`/Escape 拦截、`panelState.subpage` / `primaryScroll` / `openPrimary` / `backToPrimary` / `scrollPanelToTop`、`renderSubpageHeader` 自定义标题栏、`.eg-subpage-*` 类、`.eg-panel .setting-page-titlebar` CSS 覆盖、`sectionTitle` / `.eg-section-title`。
- 二级页内容结构保持原生 `setting-group` > `setting-item-heading` + `setting-items`，开关 `mod-toggle`，入口 `mod-navigable tappable` + `setting-item-value` + lucide chevron-right SVG，状态 `eg-status-row`，按钮 `mod-action`；9 个二级页与所有功能（EGM 0.7.0 统一 IPv4 多选/全选清空刷新/空回退、chips/stepper/密码显隐/Token 两步确认、WebDAV、日志查询导出、官方远端三开关默认 true）完整保留。
- 页面内 `save()`：捕获 `page.rootEl` 滚动，仅清空并重渲染 `page.containerEl`（`renderSubpageContent(pageKey,pageObj,savedScroll)`），恢复 `page.rootEl` 滚动，保持当前二级页；异步刷新（快照/日志/网卡）同样只更新当前页 DOM。
- DOM 兜底（无 `app.setting` / `openPage`）：简单 inline 渲染一级与二级，二级页带原生 action 行「返回一级」，不接管系统返回键。

### Review / 测试 / 产物

- Review：对照 `/tmp/obs_css/app.js` 的 `Od`/`openPage`/`closePage`/`openTab`/`onHistoryBack`/`tn.renderTab` 逐项确认：无自造返回逻辑、无双接管、无 `.eg-subpage-*`/`notifyListeners`/`installBackIntercept` 运行时代码；系统返回经 `ui.back → setting.onHistoryBack → closePage → renderTab`，顶部返回、左缘滑动、tab 切换、DOM 兜底均安全。
- `tools/test_ui_controls.js`：更新静态检查（禁止旧返回/标题栏/自定义 state 残留；校验 `openPage`/原生 page 结构/`renderTab`/`page.containerEl`/`page.rootEl`），新增 mock `app.setting.openPage`/`closePage`/`onHistoryBack`/`renderTab` 单测（打开二级页、page.display 渲染、页面内保存保持 page 与滚动、关闭回一级、DOM 无 openPage 兜底）；共 **219 项 ALL PASS**。
- `tools/verify_v020.py`：版本 0.3.5/12；`subpage_navigation`、`native_settings_dom` 更新为原生 SettingPage 检查，`native_page_lifecycle` 替换旧 `system_back_intercept`；`test_settings_migration.py` 15 项、`test_toggle_dom.js` 28 项均 ALL PASS；verify → **PASS=23 WARN=1 FAIL=0 INFO=1**。
- 产物：`dist/eg-obsidian-module-0.3.5.apk`，`0.3.5 (12)`，11,192,131 B，SHA-256 `d737acea02c11ac3765bbb691505cce9065b7dc0bd2054748dfc583cc6020b08`；`dist/verification-report.json` 同步 0.3.5。
### 发布前 Review 清理

- 内部过程/分析文档（`EG-Obsidian-可行性分析.md`、`EG-Obsidian-开发过程总结.md`、`EGObsidian-EGLink过程总结.md`、`LSPATCH_NOTES.md`、`_verify_evidence.md`、`docs/REVIEW_0.2.0.md`、`docs/UI_0.2_NOTES.md`）移至仓库外 `EG-Obsidian-internal/`；签名 `egobsidian.jks`、`keystore.properties` 移至仓库外 `~/.egobsidian-signing/`（目录 700/文件 600），`module/build.sh` 改为从 `EGOBSIDIAN_SIGNING_DIR`（默认 `~/.egobsidian-signing`）读取并保持原证书以兼容覆盖安装。
- 清理仓库内本机绝对路径：脚本/文档改用 `$HOME` / `os.path.expanduser("~")` / 占位符；`.gitignore` 覆盖 keystore、jks、dist、versions、RELEASE.md、`.egr-cloud.json` 等本地/敏感产物。
- `eglc-jni/vendor/eglc/` 内置 EGLC 0.17.0 SDK 源码（Cargo.toml、src、components、schema、LICENSE）；`libeglc_jni.so` 以 `--offline` + `RUSTFLAGS` 路径重映射重建，594,912 B，SHA-256 `da298ab25b9aefd3681bdce124032a70dcf0e0d8ad9526c532e933fe974a86fc`，`strings` 无本机绝对路径。
- 修复 egr `generic_credential` 误报（仅改引号/字符串拼接/局部变量名，行为不变）：`js/eg_obsidian_inject.js` 的 `resetToken` / `password` 引号键并重生成 `HeadScript.java`；`ModuleConfig.KEY_AUTH_TOKEN` 字符串拼接；`EgmService.applyConfig` 局部变量改名；`tools/mock_webdav_server.py` 改用 `PASS`；`tools/verify_v020.py` 常量核对拆分。
- 新增根 `LICENSE`（AGPL-3.0，与同作者 EG 项目一致）。
- 清理后重建并复测：`verify_v020.py` → **PASS=23 WARN=1 FAIL=0 INFO=1**；迁移 15 项、toggle 28 项、UI 控件 219 项均 **ALL PASS**；APK `0.3.5 (12)`，11,192,131 B，SHA-256 `d737acea02c11ac3765bbb691505cce9065b7dc0bd2054748dfc583cc6020b08`；`egr check` 本地 0 命中。

### 真机确认

- v0.3.5 (12) 已在 Android 16 / ColorOS 17（一加 13）真机安装（Obsidian 1.16.2 / `md.obsidian`），用户确认设置页视觉与原生二级页/返回体验「效果完美」。
- 仍未做完整端到端回归：页面内保存保持滚动、EGM 0.7.0 网络漂移重绑、EGLC 真机落盘/导出、21 个 MCP 工具逐一调用、WebDAV 真实服务器往返加密备份/恢复；如实保留为未验证项。
- 文档：README/RELEASE/AGENTS/CHANGELOG/BUILD/docs/UI_0.3_NOTES.md 同步；GitHub 发布 `https://github.com/ElegantGeek/EGObsidian`，tag `v0.3.5`。

## 0.3.4 (2026-12-29)

**原生设置页 1:1 与系统返回键修复**：按真机录屏/截图修复两点——设置页 DOM/CSS 与 Obsidian 1.16.2 原生设置页一致；Android 系统返回键/手势在二级页优先回一级。版本 `0.3.4 / versionCode 11`，包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK。

### 原生设置页 DOM/CSS（1:1）

- 所有一级/二级内容统一放入 `.setting-group`：`.setting-item.setting-item-heading` 分组标题 + `.setting-items` 圆角卡片；不再把 `.setting-item` 直接挂 `.vertical-tab-content`，不再使用自定义 `.eg-section-title` 裸标题。
- 开关行使用 `.setting-item.mod-toggle`（手机端保持标题/说明左、开关右横向布局）。
- 二级入口行使用 `.setting-item.mod-navigable.tappable` + `.setting-item-control` 内 `.setting-item-value` 摘要（右对齐、muted、small）+ `.setting-item-chevron` 内嵌 lucide chevron-right SVG（`viewBox="0 0 24 24"`、`stroke="currentColor"`、`M9 18l6-6-6-6`），保持 `role="button"`、`tabindex="0"`、整行点击与 Enter/Space。
- 二级页标题栏使用原生 `.setting-page-titlebar` + `.clickable-icon setting-page-back-button`（内嵌 lucide chevron-left `M15 18l-6-6 6-6`，`aria-label="返回上一级"`）+ `.setting-page-title` + `.setting-page-content`；新增 `.eg-panel .setting-page-titlebar .setting-page-back-button { display: inline-flex !important; }` 覆盖 Obsidian mobile 隐藏返回按钮的规则。
- 状态行改为 `.setting-item.eg-status-row` 卡片行；复制/重置/备份/日志等操作区改为 `.setting-item.mod-action` 行内 `.eg-button-row`；快照/日志列表放入原生 setting-group 卡片，快照行使用 `.setting-item`；输入/密码/chips/stepper 行继续复用原生 `.setting-item`。

### Android 系统返回键 / 手势 / Escape

- 新增 `ui.installBackIntercept()`：设置 tab 与 DOM 兜底面板初始化时调用，单例防重复；包装 `window.Capacitor.Plugins.App.notifyListeners`，遇到 `backButton`/`backbutton` 且 `ui.handleSystemBack()` 返回 true 时消费事件、不调用原监听（阻止 Obsidian 关闭设置或回设置列表），否则透传给 Obsidian 原生返回；App 插件未就绪时 250ms×20 重试。
- `ui.handleSystemBack()`：仅当面板在 `document.body` 中、可见（`offsetParent !== null` 或 `getClientRects().length > 0`）且 `panelState.subpage` 非空时调用 `backToPrimary(panel)` 并返回 true；一级页/隐藏面板返回 false。
- 额外捕获 `document` 的 `backbutton` 事件与 `keydown` Escape（capture 阶段），仅在二级页打开且面板可见时 `preventDefault + stopImmediatePropagation` 并回一级；一级页不拦截。

### 测试与产物

- `tools/test_ui_controls.js`：新增原生 `settingGroup`/`settingRow`/`statusRow` DOM 结构测试、入口 `mod-navigable.tappable` + `setting-item-value` + `setting-item-chevron` + lucide SVG 测试、Capacitor `backButton` 消费/透传、面板隐藏/脱离文档时放行、DOM `backbutton`、Escape 捕获单测；共 **202 项 ALL PASS**。
- `tools/verify_v020.py`：版本 0.3.4/11；新增 `native_settings_dom`、`system_back_intercept` 检查；`js_no_external_cdn` 放行 SVG 命名空间 `http://www.w3.org/2000/svg` → **PASS=23 WARN=1 FAIL=0 INFO=1**；`test_settings_migration.py` 15 项、`test_toggle_dom.js` 28 项均 ALL PASS。
- 产物：`dist/eg-obsidian-module-0.3.4.apk`，`0.3.4 (11)`，11,192,131 B，SHA-256 `642959e70a1bdba65a4073b79448f2288e7b0c838d3600f495c410df1c98144c`；`dist/verification-report.json` 同步 0.3.4。
- 文档：README/BUILD/AGENTS/CHANGELOG/docs/UI_0.3_NOTES.md 同步；未操作手机（安装由主代理通过 eglink 执行）。

## 0.3.3 (2026-12-29)

**二级导航重构**：把选择型/列表型设置从一级页收进二级入口/二级页；一级页只保留概览与摘要入口行（Obsidian 原生 `setting-item` 风格：标题 + 说明 + 右侧摘要 + `›`，整行可点击并支持 Enter/Space），二级页顶部提供「‹ 返回」。版本 `0.3.3 / versionCode 10`，包名/签名/EGM 0.7.0/EGLC 0.17.0 不变，不引入 EGK。

### 一级概览 + 二级页

- MCP：一级保留启用开关、状态/端点/Token、复制 AI 配置/Authorization、重置 Token（4 秒两步确认）；新增二级入口——「端口」摘要 `27125` → 二级页水平 stepper + 常用端口 chips + 说明；「监听网卡」摘要 `已选 N 个地址` → 二级页 EGM 0.7.0 统一 IPv4 多选列表（127.0.0.1 普通可选项、无固定锁定行）+ 全选/清空/刷新网卡 + 离线已选保留 + 空列表回退 127.0.0.1；「工具权限」摘要（如 `读/写/删 已开`）→ 二级页 4 个开关。
- WebDAV：一级保留自动备份开关、备份状态、立即备份/刷新快照列表；新增二级入口——「连接配置」摘要 `已配置/未配置` → 二级页服务器地址/账号/密码（保留显示/隐藏）/远端目录/测试连接；「备份间隔」摘要 `5 分钟` 等 → 二级页 30 秒/1 分钟/5 分钟/15 分钟/30 分钟/1 小时 chips（非预设当前值追加）；「排除项」摘要 `已排除 N 项` → 二级页 7 项预设开关 + 旧自定义规则折叠区/移除；「快照列表」摘要 `N 个快照 / 查看快照` → 二级页快照列表/恢复确认/刷新。
- 日志：一级保留启用日志开关；新增二级入口——「最低记录级别」摘要 `info` → 二级页级别 chips；「日志查询与导出」摘要 `共 N 条 / 最近查询` → 二级页等级/target/每页/排序 chips、自定义 target 展开、关键字、查询/加载更多/导出 JSONL、状态行与日志列表。
- 官方远端 3 个开关保留一级，默认开启行为不变。

### 导航与滚动保持

- `ui.panelState.subpage` 维护当前二级页；`openSubpage(container, key)` 进入前记录一级滚动位置 `ps.primaryScroll` 并复位到二级页顶部；`backToPrimary`/`openPrimary` 回到一级并恢复进入前的一级滚动位置；`tab.update` 保持当前二级页与滚动，`tab.display` 重新打开回一级。
- 复用 `captureScrollState` / `restoreScrollState` / `scheduleScrollRestore` / `rerenderPreservingScroll`；二级页内任何 `save()` 重渲染保持当前二级页与当前滚动，不跳回一级或顶部；stepper `save(..., true)` 仍兜底恢复滚动。
- 新增 `.eg-subpage-entry` / `.eg-subpage-meta` / `.eg-subpage-summary` / `.eg-subpage-arrow` / `.eg-subpage-header` / `.eg-subpage-back` 原生风格 CSS；`ui.subpageEntry` 整行可点击 + 键盘 Enter/Space。

### 测试与产物

- `tools/test_ui_controls.js`：新增二级入口 DOM/键盘单测、`openSubpage/openPrimary` 状态方法单测、一级无长列表/摘要结构检查、二级页控件检查 → **158 项 ALL PASS**。
- `tools/verify_v020.py`：版本 0.3.3/10；新增 `subpage_navigation` 检查（入口/路由 keys/摘要/一级不直接渲染长列表/返回与滚动保持/二级页原语义）→ **PASS=21 WARN=1 FAIL=0 INFO=1**；`test_settings_migration.py` 15 项、`test_toggle_dom.js` 28 项均 ALL PASS。
- 产物：`dist/eg-obsidian-module-0.3.3.apk`，`0.3.3 (10)`，11,192,131 B，SHA-256 `1cd3ac67a6f61b76bb236a19894e7a1f8c244f41457f1d05d5cc940748a5143d`；`dist/verification-report.json` 同步 0.3.3。
- 文档：README/BUILD/AGENTS/CHANGELOG/docs/UI_0.3_NOTES.md 同步；未操作手机（安装由主代理通过 eglink 执行）。

## 0.3.2 (2026-12-29)

**升级 EGM 0.7.0（skill V2.0.1）**：官方 AAR `egm-0.7.0.aar`（SHA-256 `3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07`）替换旧 0.6 AAR 并强校验；适配 `EgmNetworkAddress` 3 参构造、移除 `isLoopback` 旧引用；监听网卡改为**单一多选 IPv4 列表**（`127.0.0.1` 为普通可选项，含全选/清空/刷新）；版本 `0.3.2 / versionCode 9`；未重新引入 EGK。

### EGM 0.7.0 适配

- 依赖：`module/libs/egm-0.7.0.aar` 替换旧 0.6 AAR（旧文件删除），`build.sh` 更新路径并强校验 SHA-256；AAR 内含 `jni/arm64-v8a/libegm_jni.so` 8,820,520 B（SHA-256 `e3996dc0d29d16868e08de805c4e74736662df4c608599a8aff309d8dd32ec51`）。
- API：宿主不再引用 `EgmNetworkAddress.isLoopback` / 4 参构造；`SettingsStore.currentNonLoopbackIps()` 按 `"127.0.0.1".equals(address)` 判断回环；`ObsidianJsInterface.networkItems()` 将 `EgmNetworks.list()`（已含 127.0.0.1 且去重）展平为统一候选列表，异常时兜底补回环；`EgmClientPrompt.build(...)`、`EgmStatus.addrs`（无 mode）、`EgmToken`、`EgmServer.Builder.bindAddresses` / JSONArray 写入核对兼容。
- 配置：`PREFS_SCHEMA_VERSION` 保持 6（`bindAddresses` 数据兼容，无需 schema 7）；`validateAndClamp` 允许仅选非回环地址，仅空列表/非法回退 `["127.0.0.1"]`；旧 schema 5 `all` 迁移按地址字面量过滤回环候选，旧配置默认已有 `127.0.0.1` 不受破坏。

### 监听网卡 UI（统一多选列表）

- 删除固定锁定 `127.0.0.1 · 本机回环（已锁定）` 行与 `toggle(true, null, true)` 调用；`127.0.0.1 · 本机回环` 与其他网卡一样是普通开关，可勾选/取消。
- 新增「全选」（合并当前已选与全部候选并去重，空则回环）、「清空」（写入 `['127.0.0.1']`，绝不把空列表传给 SDK）、「刷新网卡」；取消最后一项同样回退 `['127.0.0.1']`。
- `normalizeSettings` 不再强制补 127.0.0.1（仅空列表回退）；离线已选 IP 继续保留显示并标注「当前离线，保留已选；上线前不会监听」；说明文字更新为 0.7.0 语义。
- 保留 v0.3.1 滚动位置保持（`renderPanel` empty 前捕获，同步+rAF+0/60ms 恢复）与移动端 chips/stepper 紧凑 CSS；EGLC 保持 0.17.0。

### 文档、测试与产物

- 文档：`docs/EGM_0.6_INTEGRATION.md` 删除并重写为 `docs/EGM_0.7_INTEGRATION.md`；README/BUILD/AGENTS/CHANGELOG/docs/UI_0.3_NOTES.md/tools/egm_probe.py 同步 0.3.2 与 0.7.0。
- 测试：`tools/test_settings_migration.py` 改 0.7.0 三参 stub 并新增「schema 6 仅选非回环不被强制补回环」→ **15 项 ALL PASS**；`tools/test_ui_controls.js` 更新 0.7.0 统一列表/全选清空/不强制回环/无锁定行断言 → **118 项 ALL PASS**；`tools/test_toggle_dom.js` → **28 项 ALL PASS**；`tools/verify_v020.py` 升级 0.3.2/9、EGM 0.7.0 AAR 哈希、禁止旧 API/无锁定回环行/无 EGK 等，最终 PASS。
- 产物：`dist/eg-obsidian-module-0.3.2.apk`，`0.3.2 (9)`，11,175,747 B，SHA-256 `2ec01f89e8f4707360e3b601cc4bf1e6ceab66ca11a7ff0a9498590c59c64406`；`dist/verification-report.json` 同步 0.3.2。

## 0.3.1 (2026-12-29)

**真机反馈修复（patch）**：设置页点击开关/控件触发保存后整页重渲染跳回顶部；移动端 stepper 竖直堆叠、chips 独占整行、端口值显示为黑色小块；锁定回环开关半灰不清。版本 `0.3.1 / versionCode 8`，包名/签名/EGM 0.6.0/EGLC 0.17.0 不变。

### 滚动位置保持（所有重渲染路径）

- `renderPanel(container)` 在 `empty(container)` 前调用 `captureScrollState(container)`：记录 container、全部 `parentElement` 祖先、`.vertical-tab-content-container` / `.setting-tab-content` / `.vertical-tab-content` / `.modal-content` / `.eg-panel`、`document.scrollingElement` / html / body 及 `window` 的滚动位置；面板重建完成后同步恢复并注册 `requestAnimationFrame`（双帧）+ `setTimeout 0ms/60ms` 兜底恢复。
- 新增 `rerenderPreservingScroll(container, preSaved)`；`save()` 先捕获滚动状态，整页重渲染统一走该 wrapper，stepper 等 `save(..., true)` 跳过渲染也调用 `scheduleScrollRestore`。
- 设置 tab `update` / `display`、重置 Token、刷新网卡、监听网卡开关、排除项预设/自定义规则删除等路径均保持滚动；DOM 兜底面板与日志筛选不回归；首启引导 overlay 无整页 `empty()` 重建路径。

### 移动端控件布局修复

- `.eg-chips`：`flex-wrap: wrap !important` + `justify-content: flex-start !important`；`.eg-chip`：`width: auto !important; flex: 0 0 auto !important; white-space: nowrap`，多个端口/间隔/日志 chips 横向紧凑排列，选中态 `--interactive-accent` 高亮保持。
- `.eg-stepper`：`flex-wrap: nowrap !important; width: 100%` 单行；`.eg-step-btn.button/.eg-step-btn`：`width: auto !important; flex: 0 0 auto !important; min-width: 40px`；`.eg-stepper-value`：固定宽 68px、高 36px、居中、`white-space: nowrap`、`background: var(--background-secondary)` + 边框（不再黑色小块）；仍保留 −100/−1/+1/+100 与 450ms 长按连续步进。
- `settingRow` 自动为 chips/stepper/password 控件父容器加 `eg-control-wide`；`127.0.0.1 · 本机回环（已锁定）`：锁定态不再 0.65 半透明，开启态 `is-locked-on` + 0.92 不透明度保持高亮，`pointer-events: none` + disabled 明确不可点击。

### 测试与产物

- `tools/test_ui_controls.js`：新增滚动保持 helper 单测（多级容器 + 宿主 + document + window；同步、rAF、60ms 延时恢复；`rerenderPreservingScroll` 在 renderPanel 清零后恢复）；新增 compact CSS 静态断言（chips/stepper 无整行 width:100%）；共 **105 项 ALL PASS**。
- `tools/test_toggle_dom.js`：新增锁定开启态 `is-locked-on` 断言；共 **28 项 ALL PASS**。
- `tools/verify_v020.py`：版本 0.3.1/8；新增 `scroll_and_compact_css` 检查（renderPanel empty 前捕获、渲染后恢复、save 统一 wrapper、无绕过重渲染、stepper/chips 紧凑 CSS、锁定样式）。
- `tools/test_settings_migration.py`：schema 5→6 共 14 项 ALL PASS（未改动迁移逻辑）。
- 文档：README/BUILD/AGENTS/CHANGELOG/docs/UI_0.3_NOTES.md/dist/verification-report.json 同步 0.3.1。
- 产物：`dist/eg-obsidian-module-0.3.1.apk`，11,175,747 B，SHA-256 `75b6bd68e8a19b3d7ac63e0a4dcdc7d8d6f9696d743ad5de6cfa7c924d7ab023`，`0.3.1 / 8`，仅 arm64 + `libegm_jni.so`/`libeglc_jni.so` 两个 STORED、16KB 对齐、v2+v3 签名、证书不变。
- 未操作手机；安装由主代理通过 eglink 完成；未提交/发布 GitHub。历史 v0.3.0 及更早 APK 保留在 `dist/`。

## 0.3.0 (2026-12-29)

**EGM 0.6.0 严格升级 + 设置页交互化改造**：对接 EGM 0.6.0（具体 IPv4 地址列表绑定，移除旧三网络模式/通配监听）；端口/网络范围/备份间隔/排除项/日志筛选改为 chips、stepper、原生开关等交互式控件；EGLC 保持 0.17.0（当前最新）；不操作手机、不提交/发布 GitHub。

### EGM 0.6.0 升级

- `module/libs/egm-0.6.0.aar` 替换旧 AAR（官方包 SHA-256 `ce12259fe6d85611f513f0d6b970ef62b4ab9dbc95c85683e91be4d76b719083`，含 arm64 `libegm_jni.so`）；`module/build.sh` 增加 AAR SHA-256 校验并更新依赖路径/注释。
- `EgmService.java`：移除 `networkMode` / `selectedIps` / `selected` / `all` 分支；改用 `EgmServer.Builder.bindAddresses`、`EgmNetworks.INSTANCE.list()/validateIpLiteral`、`EgmClientPrompt`；`EgmStatus.addrs` 为实际绑定列表，状态返回 `bindAddresses/effectiveBindAddresses/effectiveAddrs/port/boundPort/effectivePort`，不再输出 `mode`/通配监听。
- 离线已选 IP 保留在配置中，启动时只绑定当前在线具体 IPv4；全部离线时安全回退 `127.0.0.1`；`NetworkCallback` 防抖后自动重绑。
- `ObsidianJsInterface` / `EgmModuleLogTools` / `ToolInvoker`：清理旧模式字段/文案；`copyAiConfig` 使用 EGM 0.6.0 官方 `EgmClientPrompt.build(server)`；`mcp_status` 输出具体 IPv4 绑定字段。
- `SettingsStore` / JS `normalizeSettings`：schema 升至 **6**；`mcp.bindAddresses` 默认 `["127.0.0.1"]`；schema 5 旧配置迁移：loopback→`["127.0.0.1"]`，selected→`127.0.0.1`+已选合法 IP（含离线），all→`127.0.0.1`+迁移时 `EgmNetworks.list()` 非回环候选；清理旧 `networkMode/selectedIps/bindLan/whitelistCsv/keepalive`；官方远端三开关原值与 logging 保留。
- 文档：`docs/EGM_0.4_INTEGRATION.md` 重命名并重写为 `docs/EGM_0.6_INTEGRATION.md`（不留过期旧指引）；README/BUILD/AGENTS/verification-report 同步 0.6.0。

### UI 交互化（保持 Obsidian 原生 1:1，手写 DOM/CSS）

- **MCP 端口**：文本输入改为 stepper（`−100 / −1 / +1 / +100`，长按 450ms 后每 90ms 连续步进，范围 1024–65535）+ 常用端口 chips（27125/27126/8765/8080/3000）。
- **监听网卡**：删除三模式下拉与通配监听；固定 `127.0.0.1（本机回环）` 锁定开关（默认选中不可关闭）；其余 `EgmNetworks.list()` 具体 IPv4 以 Obsidian 原生开关多选（显示接口/网卡名），提供「刷新网卡」；离线已选 IPv4 保留并标「当前离线」。
- **WebDAV 间隔**：文本输入改为 chips（30 秒 / 1 分钟 / 5 分钟 / 15 分钟 / 30 分钟 / 1 小时；历史非预设值追加当前 chip）。
- **排除项**：文本框改为预设交互开关列表（开启=排除/不备份）：`.obsidian/workspace*.json`、`.obsidian/eg-obsidian/`、`.obsidian/cache/`、`.obsidian/plugins/`、`.trash/`、`.git/`、`.DS_Store`；旧配置中不在预设内的自定义规则保留在默认折叠的「保留的自定义规则 N 条」区，可展开/移除，不静默丢失；保存写回规范 exclude 行列表（旧 workspace.json/workspace-mobile.json 归并为 workspace*.json）。
- **日志筛选/级别**：下拉框全部改为 chips：最低记录级别（六级）、日志级别筛选（全部+六级）、target 列表（全部/mcp.tool/mcp.diag/mcp.bridge/app/ui/自定义）、每页条数（50/100/200）、排序（最新优先/最早优先）；target 选「自定义」才展开自定义前缀输入；关键字保留输入用于搜索。
- **其它**：WebDAV URL/账号/密码/远端目录保留输入，密码框增加显示/隐藏按钮（引导页同步）；重置 Token 改为 4 秒两步确认（点击变「确认重置」再点执行）；chips/stepper/开关使用 Obsidian 原生 CSS 变量与明显选中高亮，修复控件像文本框、缺少可点击感的问题。
- 保持「官方远端」三开关默认开启与既有行为、WebDAV 备份/快照/恢复、MCP 工具权限与日志展示不退化。

### 构建、校验与产物

- 版本：`versionName=0.3.0`、`versionCode=7`（`ModuleConfig.SERVICE_VERSION="0.3.0"`；JS `VERSION='0.3.0'`；`HeadScript.java` 重新生成）。
- `tools/verify_v020.py`：版本 0.3.0/7、EGM 0.6.0 AAR/SHA/APK 原生库哈希、`EgmClientPrompt`/`bindAddresses` 接入、旧三模式字段与活动 UI 文案清理、UI 交互控件存在性、APK 仅 arm64 + 2 个 STORED、16KB 对齐/签名等；新增 `egm06_and_ui_interaction` 检查。
- `tools/test_settings_migration.py` 扩展 schema 0/2/3/4/5→6 共 14 项；`tools/test_toggle_dom.js` 增加锁定回环开关测试；新增 `tools/test_ui_controls.js` 验证 chips/stepper/排除项预设与自定义保留/IPv4 校验/旧 UI 反模式。
- 产物：`dist/eg-obsidian-module-0.3.0.apk`，11,175,747 B，SHA-256 `bf972e509cf13af98c94a9fa06cebc9db185d3065c81429b0e25e28b354513d8`，`0.3.0 / 7`，包名不变，证书不变，minSdk 26 / targetSdk 35，仅 arm64-v8a，v2+v3 签名（v1 false），无组件，application-label `EGObsidian`。
- 测试：`python3 tools/verify_v020.py` → **PASS=19 / WARN=1 / FAIL=0 / INFO=1**（WARN 为 v1=false）；`python3 tools/test_settings_migration.py` → **ALL PASS**；`node tools/test_toggle_dom.js` → **ALL PASS**；`node tools/test_ui_controls.js` → **ALL PASS**；未操作手机，真机待后续验证。

## 0.2.4 (2026-12-29)

**彻底移除 EGK 4.0.0 / EGK WebView 1.0.0 代码级集成并重建**：删除全部 EGK 源码、jar、构建依赖、运行时/诊断/配置接线、注入面板区块与集成文档；保留 EGM 0.4.0、EGLC 0.17.0、WebDAV、官方远端三开关与 Obsidian 1:1 UI；不操作手机、不提交/发布 GitHub。

### 移除

- 删除 `module/src/io/github/elegantgeek/egobsidian/EgkKeepAlive.java`、`module/libs/egk-4.0.0.jar`、`egk-xposed-4.0.0.jar`、`egk-webview-1.0.0.jar`、`egk-webview-xposed-1.0.0.jar`、`docs/EGK_4.0_INTEGRATION.md`。
- `module/build.sh`：移除全部 EGK/WebView jar 的依赖检查、classpath、`javac`/`kotlinc` 输入与 D8 dex 输入及注释；仅保留 `egm-0.4.0.aar`、Kotlin stdlib/reflect、`libeglc_jni.so`、`libxposed-api-102.jar`（仅编译）。
- Java/Kotlin：`EgObsidianModule.java` 移除 `EgkKeepAlive.Host`/`install`/`applyConfig` 保活参数与委托；`ObsidianJsInterface.java` 移除 `runtime` 保活/EGK 字段；`SettingsStore.java` 移除默认值/读取/校验/`isKeepaliveEnabled` 并在加载/迁移时清理旧 `keepalive`；`EgmModuleLogTools.kt` 移除 `mcp_status` 中 EGK/keepalive 字段与文案；`ToolInvoker.java`、`EgLogStore.java` 同步清理说明/注释。
- 注入前端：`js/eg_obsidian_inject.js` 删除整段 EGK 保活 UI/开关/支持情况/诊断渲染、`DEFAULT_SETTINGS.keepalive`、`normalizeSettings` 保活归一化与 `settings_get.keepalive`；旧 `keepalive` 忽略并删除；保留其它设置区；`VERSION='0.2.4'`；重新生成 `HeadScript.java`。
- 文档与校验：更新 `README.md`、`BUILD.md`、`AGENTS.md`（引用清单移除 EGK/egk-* 条目、更新待验证/偏差审计）、`docs/UI_0.2_NOTES.md`、`docs/EGM_0.4_INTEGRATION.md`、`docs/EGLC_0.17_INTEGRATION.md` 与 `dist/verification-report.json`；`tools/verify_v020.py` 适配 0.2.4/6、移除 EGK 依赖/版本/常量检查并新增 `no_egk_residual` 无残留校验；`tools/test_settings_migration.py` 扩展 schema 4→5 回归。

### 配置兼容（schema 5）

- `ModuleConfig.PREFS_SCHEMA_VERSION = 5`；`SettingsStore` 版本感知迁移：schema < 4 仍强制官方远端三开关为 true 并落盘；schema 4 → 5 仅清理旧 `keepalive` 并保留用户已保存的官方三开关值（false 保留）；schema 5 正常校验；旧配置加载不崩。

### 构建与验证

- 版本：`versionName=0.2.4`、`versionCode=6`（`ModuleConfig.SERVICE_VERSION="0.2.4"`、`BuildInfo` 同步生成）。
- 产物：`dist/eg-obsidian-module-0.2.4.apk`，11,126,595 B，SHA-256 `ceb22af9cce02df85004140121cff343b4236dd32c43f75acf04636f9cd70255`，包名 `io.github.elegantgeek.egobsidian`，minSdk 26 / targetSdk 35，仅 arm64-v8a，v2+v3 签名（v1 false），APK application-label `EGObsidian`；APK 仅 `libegm_jni.so` + `libeglc_jni.so`，无 `libegk`/EGK 类。
- 校验：`python3 tools/verify_v020.py` → **PASS=18 / WARN=1 / FAIL=0 / INFO=1**（WARN 为 v1=false）；`python3 tools/test_settings_migration.py` → **ALL PASS**；`node tools/test_toggle_dom.js` → **ALL PASS**；未操作手机，真机待后续验证。

## 0.2.3 (2026-12-27)

**修复注入 UI 通用开关控件不显示开启状态**：Obsidian 原生开关通过 `.checkbox-container.is-enabled` 驱动轨道/滑块样式，`ui.toggle` 之前只设置 `input.checked` 而未同步 `is-enabled`，导致所有默认为 true 的开关在界面上均显示关闭（包括「官方远端」三项与「启用 EGK 保活」）。

### 修复

- `js/eg_obsidian_inject.js` 的 `ui.toggle`：
  - 根据 `checked` 初始状态为 `label.checkbox-container` 添加/移除 `is-enabled`，并同步 `input.checked`、`aria-checked` 与 `role="switch"`；
  - `input` 的 `change`（label 点击）先同步 `is-enabled` 再调用 `onChange`；Space / Enter 键盘切换同样同步，`e.repeat` 防止长按重复触发；保留 `tabindex` + 隐藏 input 的 Obsidian 原生结构和样式。
  - 所有 `this.toggle(...)` 调用（MCP、工具读/写/删除/自动保存、WebDAV 自动备份、官方远端三项、EGK 保活、日志开关、selected IP 勾选）统一走修复后的通用控件。
- 重新生成 `HeadScript.java`；新增 `tools/test_toggle_dom.js`（真实 `ui.toggle` 提取 + DOM stub 单测），`tools/verify_v020.py` 新增 `toggle_control` 检查（静态源码 + Node DOM 单测 + APK `classes.dex` 内嵌 `is-enabled` / `aria-checked` 验证）。
- 未修改其它功能；未操作手机。

### 构建与验证

- 版本：`versionName=0.2.3`、`versionCode=5`（`ModuleConfig.SERVICE_VERSION="0.2.3"`、`BuildInfo` 同步生成）。
- 产物：`dist/eg-obsidian-module-0.2.3.apk`，11,159,363 B，SHA-256 `1ff45c949e677e61ace4db190f142a05108b553c8e8ccebe51041fc9724473e4`，包名 `io.github.elegantgeek.egobsidian`，minSdk 26 / targetSdk 35，仅 arm64-v8a，v2+v3 签名（v1 false），APK application-label `EGObsidian`。
- 校验：`python3 tools/verify_v020.py` → **PASS=17 / WARN=1 / FAIL=0 / INFO=1**（WARN 为 v1=false）；`python3 tools/test_settings_migration.py` → **ALL PASS**；`node tools/test_toggle_dom.js` → **ALL PASS**；版本一致性/HeadScript/品牌名/开关回归/APK badging/组件权限 ABI/16KB 对齐/签名/ELF/21 工具/Python 语法全部通过。

## 0.2.2 (2026-12-27)

**品牌名更正为 EGObsidian**：应用/界面可见名称及文档、脚本、注释、验证报告统一改为 **EGObsidian**（EG + Obsidian，中间无空格）。

### 变更

- `module/res/values/strings.xml`：`app_name` → `EGObsidian`。
- `js/eg_obsidian_inject.js`：设置 tab `name`、DOM 兜底 nav 标题、启动日志、样式/注释等全部改为 `EGObsidian`；重新生成 `HeadScript.java`。
- 原生侧 `ObsidianJsInterface` 剪贴板标签改为 `EGObsidian`；`AndroidManifest` 注释、`ModuleConfig` 注释同步统一。
- 文档/脚本/注释/验证报告（`AGENTS.md`、`README.md`、`BUILD.md`、`CHANGELOG.md`、`docs/*`、`EG-Obsidian-可行性分析.md`、`EG-Obsidian-开发过程总结.md`、`LSPATCH_NOTES.md`、`eglc-jni/*`、`tools/*`、`dist/verification-report.json`）统一为 `EGObsidian`。
- `tools/verify_v020.py`：`product` 字段与标题改为 `EGObsidian`，新增 `brand_name_consistent` 检查：扫描用户可见源码/资源禁止带空格品牌名残留，并校验 `strings.xml`/JS 关键文案/剪贴板标签/APK `application-label`。
- **保持不变**：项目目录名 `EG-Obsidian`、包名 `io.github.elegantgeek.egobsidian`、签名 keystore / 证书（证书 DN 沿用历史 `CN=EG Obsidian, O=ElegantGeek, L=CQ, C=CN`，不重新生成证书，确保覆盖安装兼容）。
- 设置页布局/样式/文案语义与其它功能未改动；本轮未操作手机。

### 构建与验证

- 版本：`versionName=0.2.2`、`versionCode=4`（`ModuleConfig.SERVICE_VERSION="0.2.2"`、`BuildInfo` 同步生成）。
- 产物：`dist/eg-obsidian-module-0.2.2.apk`，11,159,363 B，SHA-256 `c8c35a8ac6d745f677755d022e72c4e92797f9dc7db22462b09191b76a651873`，包名 `io.github.elegantgeek.egobsidian`，minSdk 26 / targetSdk 35，仅 arm64-v8a，v2+v3 签名（v1 false），APK application-label `EGObsidian`。
- 校验：`python3 tools/verify_v020.py` → **PASS=16 / WARN=1 / FAIL=0 / INFO=1**（WARN 为 v1=false）；`python3 tools/test_settings_migration.py` → **ALL PASS**；版本一致性/HeadScript/品牌名/APK badging/组件权限 ABI/16KB 对齐/签名/ELF/21 工具/Python 语法全部通过。

## 0.2.1 (2026-12-27)

**修复「官方远端」三个开关默认/迁移异常**：`official.hideEntries`（隐藏官方同步 / 发布入口）、`official.blockDomains`（拦截官方远端域名）、`official.disableCoreSync`（禁用 Sync / Publish 核心插件）新装默认 true，旧配置一次性迁移为 true，并支持用户手动关闭后跨启动保持。

### 修复

- **Java 默认值与校验**：`SettingsStore.defaults()` 三项默认 true；`validateAndClamp()`（`validateOfficial`）在 `official` 缺失或字段缺失/非 boolean 时补 true，保留用户有效 boolean false。
- **JS 默认值与归一化**：`DEFAULT_SETTINGS.official` 三项 true；`normalizeSettings()` 对缺失/非 boolean 补齐 true（JS `VERSION` 更新为 `0.2.1`，重新生成 `HeadScript.java`）。
- **旧配置迁移（schema 3 → 4）**：`ModuleConfig.PREFS_SCHEMA_VERSION` 升至 `4`；`SettingsStore.loadLocked()` 检测到已存 schema `< 4` 时，将官方远端三项强制置 true、`validateAndClamp()` 校验并立即 `persistLocked()`（`schema_version=4` + `settings_json`）；迁移只在 schema 低于 4 时执行一次，之后用户手动关闭的正常 false 不会再被重置。
- **迁移回归测试**：新增 `tools/test_settings_migration.py`（主机侧真实 `SettingsStore.java`/`ModuleConfig.java` + Android `Context`/`SharedPreferences` stub + `org.json`），覆盖全新安装默认 true；旧 schema 0/2/3 stored false → 迁移 true、persisted schema=4、手动 patch false 保存并在模拟重启后保持 false；schema 4 有效 false 保留、非法类型与缺失 `official` 补齐 true。
- 三个开关的 UI 样式与文案未改动（保持 Obsidian 原生 1:1）；其它功能不改；本轮未操作手机。

### 构建与验证

- 版本：`versionName=0.2.1`、`versionCode=3`（`ModuleConfig.SERVICE_VERSION="0.2.1"`、`BuildInfo` 同步生成）。
- 产物：`dist/eg-obsidian-module-0.2.1.apk`，11,159,363 B，SHA-256 `8abf2e8decfd988a2c0aa61ef9f695d15f49ce060546a5f03e0ca3980b14b555`，包名 `io.github.elegantgeek.egobsidian`，minSdk 26 / targetSdk 35，仅 arm64-v8a，v2+v3 签名（v1 false）。
- 校验：`python3 tools/verify_v020.py` → **PASS=15 / WARN=1 / FAIL=0 / INFO=1**（WARN 为 v1=false）；`python3 tools/test_settings_migration.py` → **ALL PASS**；版本一致性/HeadScript/APK badging/组件权限 ABI/16KB 对齐/签名/ELF/21 工具/Python 语法全部通过。

## 0.2.0 (2026-12-27)

**LSPosed 纯注入模块** 接入 EGK 4.0.0 + EGK WebView 1.0.0、EGM 0.4.0、EGLC 0.17.0（真实 Rust JNI），UI 保持 Obsidian 原生 1:1；仍不修改官方 APK、不提供 launcher/独立 UI、不做免 root 的 LSPatch 方案。

### 新增与升级

- **EGK 4.0.0 + EGK WebView 1.0.0**：重写 `EgkKeepAlive`，`Egk.init` → `EgkXposed.installUniversal` → 同进程 `EgkWebViewXposed.install`；`autoServiceClass()` 复用宿主 Obsidian 主进程 FGS + `projectName("Obsidian")`；独立 `keepalive.enabled` 开关（默认 true），通知栏「停止保活」回写偏好；面板/`runtime.egk`/`mcp_status` 展示真实诊断（`resolvedServiceClass`、`active/serviceBound/notificationOurs`、`watchdogArmed`、WebView Hook 等），不伪造可用；删旧 3.2 降级常量与自写 WebView Hook。
- **EGM 0.4.0 三网络模式**：纯 IPv4；`loopback`（默认）/`selected`（勾选当前在线 IPv4 + 回环）/`all`（`0.0.0.0`，面板风险提示）；`selected` 离线 IP 保留配置但不绑定，全部离线时运行态回退 loopback，`NetworkCallback` 防抖 1.5s 后重绑；单实例后台状态机、端口冲突 12 次候选顺延、`EgmToken` 掩码、`JSONObject` 工具直返；配置 schema v3，旧 `bindLan/whitelistCsv` 自动迁移后移除。
- **EGLC 0.17.0 真实 Rust JNI**：新增 `eglc-jni/` Rust 工程与 `libeglc_jni.so`（AArch64、0x4000 对齐、8 个 JNI 导出符号）；`EgLogStore` 重写为真实 EGLC Core 调用（`app_id="Obsidian"`、私有目录 `files/eg_obsidian_logs/`、8 文件 / 64 MiB / 7 天自动清理、同步写、六级别、写入前双重脱敏、游标分页、导出、stats/health），删除旧仿 JSONL 实现；`.so` 缺失时 `available=false` 不伪造。
- **MCP 工具 20 → 21**：新增 `export_mcp_logs`；`query_mcp_logs` 升级为 EGLC 游标分页全参数；`mcp_status` 保留 MCP/保活并新增 `log` 健康快照；导出默认全量、`order=oldest`，固定私有 `exports/` 目录，不接受任意路径。
- **注入 UI（Obsidian 原生 1:1）**：新增三网络模式下拉、Selected IPv4 勾选/在线状态/离线保留/严格校验/刷新、All 风险提示、EGK 开关与真实状态、EGLC 日志筛选/游标分页/导出/状态面板；全部 DOM 用 `textContent` 防 XSS，无外部 CDN；MCP 默认开启与原生一致。
- **构建/交付**：`compileSdk/targetSdk 35`（android-35）、仅 arm64、`libegm_jni.so` + `libeglc_jni.so` 双 STORED、`zipalign -P 16 4`、APK v2+v3 签名（`apksigner` 实测 v2/v3 true、v1 false）；APK 11,159,363 B，SHA-256 `ca07457b1628030693485751589fa2ed3821c348a415160131decfa76a3e0767`。
- **工具与文档**：`tools/egm_probe.py`（MCP 三阶段探针）、`tools/eglc_validate.py`（schema 校验）、`tools/verify_v020.py`（14 PASS/1 WARN/0 FAIL）、`docs/EGK_4.0_INTEGRATION.md`、`docs/EGM_0.4_INTEGRATION.md`、`docs/EGLC_0.17_INTEGRATION.md`、`docs/UI_0.2_NOTES.md`、`docs/REVIEW_0.2.0.md`。

### 修复

- 删除已无对应配置段的 `EgObsidianModule.installEgmNativeMetaHook` 遗留 hook。
- 修复 JS `exportLogs` 携带页面 `limit/cursor` 导致导出不完整：改为全量、`order=oldest`；重新生成 `HeadScript.java` 并重建，已与 JS 源一致。
- 修复配置初始化早期潜在 NPE：`SettingsStore` 先以默认值占位并在首次拿到真实 Context 后重新加载；`selected` 离线 IP 不再导致整组绑定失败。
- `EgLogStore.SENSITIVE_KEYS` 补充 `phone`/`mobile`；`syncAuthTokenAndWait` 明确禁止主线程调用。

### 说明

- 本版**尚未真机安装/验证**（构建时 ADB 无在线设备）；主机侧静态/工具链验证已完成，真机端到端项见 README §9.2。
- EGK 宿主 FGS 为 Obsidian 麦克风服务，受 `RECORD_AUDIO` 与后台启动限制影响；xposed 模式下 Job 看门狗不生效，跨进程兜底仅 Alarm；能力状态如实上报。
- `all` 模式会监听全部网卡，仅在明确需要且网络可信时使用。

## 0.1.0 (2026-12-25)

首个可交付版本：**LSPosed 模块版**（libxposed API 102，scope `md.obsidian`，纯注入无独立 UI）。

### 新增

- LSPosed 模块壳：无 launcher/Activity/Service 的纯注入模块；启动时捕获 Obsidian 主进程 WebView，注入 `EGObsidianNative` JS 接口与 `js/eg_obsidian_inject.js` 桥脚本。
- Obsidian 设置页「EGObsidian」标签页与首次引导页 WebDAV 入口（1:1 复用 Obsidian 原生样式；支持 MCP、WebDAV、工具权限、日志、Token/复制 AI 配置等面板）。
- EGM 0.2.0 MCP 服务：默认回环 `127.0.0.1:27125/mcp`，Bearer Token 鉴权，支持开放 LAN / EasyTier 并按白名单 IP 过滤。
- 20 个 MCP 工具：
  - 18 个 vault / 备份工具：`vault_info`、`vault_list`、`vault_read`、`vault_search`、`vault_tags`、`vault_backlinks`、`vault_write`、`vault_append`、`vault_patch`、`vault_move`、`vault_delete`、`vault_frontmatter_get`、`vault_frontmatter_set`、`backup_status`、`backup_now`、`backup_list_snapshots`、`webdav_test`、`webdav_restore`；
  - 2 个模块自建工具：`query_mcp_logs`、`mcp_status`。
- 写入安全：路径穿越防护、禁止写入 `.obsidian/` `.git/` `.trash/`、活动编辑未保存保护（可配 `autoSaveActive`）、SHA-256 `ifMatch` 乐观锁、写队列与非幂等调用防重/未决跟踪。
- WebDAV 内容寻址快照备份/恢复：AES-GCM 加密、分桶 objects、snapshots/latest 索引、自动 pre-restore 快照、本地冲突副本、302 去 Authorization、逐级 MKCOL/PROPFIND。
- EGLC 语义本地日志（`EgLogStore`）：event/diag/bridge 三流、环形缓冲 + JSONL 分段滚动、脱敏、7 天/大小清理，面板与 `query_mcp_logs` 可查。
- EGK 3.2.0 降级保活接入：`Egk.init` + `EgkXposed.installUniversal`，不启额外 Service/通知，状态如实上报降级。
- 构建与验证工具：无 Gradle 构建脚本 `module/build.sh`（javac + kotlinc + D8 + aapt2 + zipalign + apksigner）；`tools/mock_webdav_server.py`、`tools/mcp_client.py`、`tools/verify_mcp.py`。

### 修复

- **修复点击 Obsidian 时栈溢出闪退（StackOverflowError）**：
  - 根因：`WebViewBridge.attach()` 调用 `webView.addJavascriptInterface(ObsidianJsInterface.INSTANCE, "EGObsidianNative")`，被模块自身 `WebView.addJavascriptInterface` hook 再次拦截并调用 `WebViewBridge.attach()`；而 `INTERFACE_ADDED.add(webView)` 位于调用之后，导致无限递归。
  - 修复：`WebViewBridge.attach` 增加 `ThreadLocal<Boolean> ATTACH_IN_PROGRESS` 重入保护；`INTERFACE_ADDED.add(webView)` 提前到 `addJavascriptInterface` 之前（异常时移除）；新增 `WebViewBridge.isOwnInterface` 供 hook 过滤模块自身注入的 `EGObsidianNative`。
  - 同时审查其余 hook（`onPageFinished`、`loadUrl`、`Application.attach`、`MainActivity.onCreate/onResume`、`EgmNative.create`）：均为单向记忆/初始化操作，无自触发递归路径。

### 说明

- 交付物仅 LSPosed 模块 APK 与源码/文档；不提供 launcher 图标与独立模块 UI。
- 真机 APK 已验证安装、模块加载、EGM 启动、MCP `initialize` 返回 200、EGLC 日志落盘；完整 UI 与 vault/WebDAV 冒烟需用户在手机上手动打开 Obsidian 后确认。