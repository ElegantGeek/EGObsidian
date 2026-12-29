# EGObsidian
> 面向 Obsidian Android 的 LSPosed 模块：原生 1:1 设置页、EGM 0.7.0 Streamable HTTP MCP 服务、EGLC 0.17.0 Rust JNI 日志与 WebDAV 内容寻址快照备份

## 功能
- WebView 安全加固（v0.3.8）：JS 接口仅服务主 WebView 且仅信任 http(s)://localhost；所有 @JavascriptInterface 方法首参强制进程级随机 session nonce（常量时间校验、fail closed），外部 WebView/iframe/跳转页面不可挂接口、不注入 HeadScript、不可调用接口；注入前先写 nonce、JS 读取即删除，bridge.call 自动携带 nonce
- 工程质量：tools/finalize_readme.py 幂等维护 README 关于与致谢/许可证区块（egabout 引用核对 PASS）；lspatch.jar 不入库不进源码包，patch.sh 外部工具路径+缺失清晰提示
- Obsidian 原生 1:1 设置页：通过 app.setting.openPage(page) 使用原生 SettingPage（setting-page vertical-tab-content / setting-page-titlebar / setting-page-content），标题栏、返回按钮、左缘滑动、pageStack 与 Android 系统返回全部交回 Obsidian 原生 onHistoryBack -> closePage -> activeTab.renderTab；二级页保留原生 .setting-page-titlebar 顶部标题/返回与 sticky 占位，不隐藏、不覆盖其 CSS（v0.3.7 撤销了 v0.3.6 误隐藏 titlebar 与 padding-top 的规则，内容从原生 setting-page-content 正常位置开始，不与顶部 ←/X 按钮重叠）；9 个二级页去重同名分组/重复行标题与说明，自定义 stepper 行不再加 mod-stepper 并以全宽列布局修复横向溢出，chips 间距收紧
- 9 个设置二级页（端口、监听网卡、工具权限、连接配置、备份间隔、排除项、快照列表、最低记录级别、日志查询与导出）+ 一级概览/摘要入口，全部使用原生 setting-group / setting-item-heading / setting-items / mod-toggle / mod-navigable 结构
- EGM 0.7.0 Streamable HTTP MCP 服务：具体 IPv4 多选 bindAddresses（默认 127.0.0.1:27125，不自动叠加回环，空列表回退 127.0.0.1）、Bearer Token 鉴权、端口冲突顺延、网络漂移自动重绑，共 21 个 MCP 工具
- 18 个 vault/WebDAV 工具与 3 个模块自建工具（query_mcp_logs / export_mcp_logs / mcp_status）；写操作串行队列、路径安全、活动编辑器未保存保护与 SHA-256 乐观锁
- EGLC 0.17.0 真实 Rust JNI 日志：libeglc_jni.so 调用 EGLC Core，同步落盘私有目录，六级别、自动脱敏、自动清理、游标分页、JSONL 导出与健康快照；eglc-jni/vendor/eglc 内置 SDK 源码，构建采用路径重映射避免泄露本机绝对路径
- WebDAV 内容寻址快照备份与恢复：AES-GCM 加密、内容寻址对象、快照索引、恢复前自动 pre-restore 快照、本地冲突副本、手动与按间隔自动备份
- 首次引导页提供 WebDAV 云端备份入口；官方远端隐藏/域名拦截/Sync 与 Publish 核心插件禁用三开关默认开启且可手动关闭
- 移除 EGK/保活依赖，模块壳仅含 libxposed API 102，无 Activity/Service/Receiver/Provider，仅 INTERNET 与 ACCESS_NETWORK_STATE 权限

## 技术栈 / 目录
- 技术栈：Java、Kotlin、JavaScript、Rust、LSPosed (libxposed API 102)、EGM 0.7.0、EGLC 0.17.0
- 关键目录：module/、js/、eglc-jni/、tools/、docs/、lspatch/

## 构建与运行
```bash
# 安装依赖
下载 Release APK 并安装；无需 Gradle，主机侧构建需 Android SDK 35、JDK 17、Node.js、Rust 与 cargo-ndk。LSPatch patch 为可选辅助，工具 jar 不入库也不入源码包（默认读取 ${LSPATCH_JAR:-$HOME/.egobsidian-tools/lspatch.jar}，缺失只提示不自动下载）。

# 构建
bash module/build.sh

# 运行
在 LSPosed 管理器中启用 EGObsidian 并勾选 Obsidian（md.obsidian），重启 Obsidian 进程；打开 Obsidian 设置中的 EGObsidian 标签页。

# 测试 / 校验
python3 tools/verify_v020.py && python3 tools/test_settings_migration.py && node tools/test_toggle_dom.js && node tools/test_ui_controls.js && egabout check . && egspec validate --project .
```

## 使用
1. 安装 dist/eg-obsidian-module-0.3.8.apk（或 Release 资产 EGObsidian-Artifact-v0.3.8-Android-arm64-v8a.apk）。
2. 打开 LSPosed 管理器，在模块中启用 EGObsidian，并在作用域中勾选 Obsidian（md.obsidian）。
3. 强制停止并重新打开 Obsidian，进入 设置 -> EGObsidian；首次引导页也会显示「配置云端备份」入口。
4. 一级页保留 MCP 启用、状态/端点/Token 快捷操作、WebDAV 自动备份/状态/备份操作、官方远端三开关与日志启用；点击端口/监听网卡/工具权限/连接配置/备份间隔/排除项/快照列表/最低记录级别/日志查询与导出进入 Obsidian 原生二级页。
5. MCP 默认端点为 http://127.0.0.1:27125/mcp（Streamable HTTP，Bearer Token）；面板可复制 AI 客户端配置与 Authorization，或在两步确认后重置 Token。
6. 修改模块 APK 后需重新安装并重启 Obsidian 进程；支持 Android 8+（minSdk 26，targetSdk 35）arm64-v8a，已在 Android 16 / ColorOS 17 真机验证设置页与二级页返回体验。

## 版本与发布
- 当前版本：0.3.8
- 产物 / 下载：GitHub Releases：https://github.com/ElegantGeek/EGObsidian/releases

## 关于与致谢

EGObsidian 基于以下组件与开源项目构建：

- **EGLC**：纯 Rust 日志 SDK 与 Android JNI 桥；`eglc-core`、`eglc-export`、`eglc-query`、`eglc-storage` 以 vendor 源码内置，JNI 绑定使用 `jni` crate。
- **EGM**：本地 Streamable HTTP MCP 服务端 SDK。
- **Kotlin Stdlib / kotlin-reflect**：Kotlin 运行时与反射库。
- **libxposed API**：LSPosed 模块 API（仅编译期依赖）。
- **WebDAV 快照备份引擎**：模块内纯 JavaScript 实现的 WebDAV 内容寻址快照备份/恢复引擎。
- **Obsidian**：被注入的宿主 Android 应用（不随模块分发）。

## 许可证

本项目采用 **AGPL-3.0-or-later** 许可证，详见 [LICENSE](LICENSE)。
