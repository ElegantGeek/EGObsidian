# EGObsidian × EGM 0.7.0 接入说明（v0.3.2）

本文记录 EGObsidian v0.3.2 对 **EGM 0.7.0（skill V2.0.1，纯 IPv4、单一具体地址多选列表绑定）** 的实际接入方式。
当前仅支持 arm64-v8a；不包含 EGM UI / Compose，不改变「纯 LSPosed 注入、无组件、无自建 Service/通知」红线；EGK 已彻底移除且不重新引入。

## 1. 依赖与官方产物

- 依赖文件：`module/libs/egm-0.7.0.aar`（已删除旧 0.6 / 0.4 AAR）。
- 来源：官方发布集 `EGM-0.7.0.aar（官方发布集）`。
- SHA-256：`3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07`
  （与官方 `EGM-SHA256SUMS-v0.7.0.txt` 一致，构建脚本内做强校验）。
- AAR 内含：
  - `classes.jar`（51,747 B）
  - `jni/arm64-v8a/libegm_jni.so`（8,820,520 B，SHA-256 `e3996dc0d29d16868e08de805c4e74736662df4c608599a8aff309d8dd32ec51`）
  - `proguard.txt`（含 `EgmClientPrompt` 公共 API keep 规则）
  - 合并清单含 `INTERNET`（模块自身仍显式声明 `INTERNET` / `ACCESS_NETWORK_STATE`）。
- 构建脚本：`module/build.sh` 使用 `EGM_AAR=$ROOT/libs/egm-0.7.0.aar`，解压后参与 javac/d8 与打包。
- 编译依赖（本地 AAR 不走 POM，需显式提供）：`kotlin-stdlib-2.4.20.jar`、`kotlin-reflect-2.4.20.jar`；
  `libxposed-api-102.jar` 仅编译不打入 APK；EGLC JNI 保持 0.17.0（已是当前最新）。

## 2. EGM 0.7.0 唯一网络模型：bindAddresses 多选具体 IPv4

0.6.0 已移除「三网络模式」（无 `EgmNetworkMode` / `Selected` / `All` / 通配监听），0.7.0 延续**具体 IPv4 地址列表**唯一模型，并进一步移除 `EgmNetworkAddress` 的回环专用字段：

```java
EgmServer.Builder builder = new EgmServer.Builder();
builder.setBindAddresses(new ArrayList<String>(effectiveBindAddresses)); // 至少一个合法具体 IPv4
builder.setPort(port);
builder.setToken(token.isEmpty() ? null : token);
builder.setPath(ModuleConfig.MCP_PATH);
builder.setInstructions(instructions);
builder.setMaxConcurrent(8);
builder.setTaskEnabled(false);
builder.setShutdownTimeoutMs(10000);
EgmServer server = builder.build();
server.start(); // 后台线程执行，禁止主线程
```

- `bindAddresses` 默认 `["127.0.0.1"]`；**不自动叠加回环**：只列 `127.0.0.1` = 仅本机；
  需要局域网/VPN 访问时同时列出具体 IP 与 `127.0.0.1`（是否包含回环由用户勾选决定）。
- 校验：所有地址经 `EgmNetworks.INSTANCE.validateIpLiteral(raw)` 规范化；拒绝通配地址、IPv6、方括号、
  主机名、非法 IPv4、链路本地、组播、广播；空列表由宿主兜底为 `127.0.0.1`，绝不把空列表传给 SDK（SDK 会抛 `EgmException`）。
- **0.7.0 API 变化**：
  - `EgmNetworkAddress(String address, String interfaceName, String displayName)` 3 参构造；
    不再有 `isLoopback` 字段/构造；宿主需要区分回环时按 `"127.0.0.1".equals(address)` 自行判断
    （`SettingsStore.currentNonLoopbackIps()` 旧 `all` 迁移过滤即按地址字面量判断）。
  - `EgmNetworks.INSTANCE.list()` 枚举结果**已包含 `127.0.0.1` 且按地址去重**；
    SDK 无单独的 `127.0.0.1` 回环开关或专用 API。
  - `ObsidianJsInterface.networkItems()` 展平 `EgmNetworks.list()` 为**单一多选 IPv4 列表**（不特殊过滤回环，
    127.0.0.1 只是普通一项；异常时兜底补回环候选）；`EgmNetworkAddress.endpoint(port, path)` 继续用于 URL 预览。
- 状态：`server.status()` 返回 `EgmStatus(addr, port, addrs, path, running, tools, raw)`，无 `mode`；
  `addrs` 为实际绑定的 `ip:port` 列表（统一端口），绝不出现通配地址。
- 提示词：`EgmClientPrompt.build(server)` / `EgmClientPrompt.build(addrs, port, path, token)` 仍与 0.7.0 兼容；
  `ObsidianJsInterface.copyAiConfig()` 与 `EgmService.buildAiConfigText(token)` 均走官方 API。
- Token：`EgmToken.generate()` / `EgmToken.mask()` 与 0.6.0 兼容，状态/日志不回显明文 token。

## 3. EgmService 接入点与生命周期

文件：`module/src/io/github/elegantgeek/egobsidian/EgmService.java`

1. **配置入口**：`applyConfig(boolean enabled, int preferredPort, String authToken, List<String> bindAddresses)`
   - 只把规范化后的 `bindAddresses` 保存为期望配置（离线已选 IP 保留在配置中）；
   - 配置地址集合、端口、token 变化时后台重启服务；无变化不重复重启。
   - `restart()` 强制按当前配置后台重启。
2. **离线地址处理（`effectiveBindAddresses`）**
   - 启动时仅绑定 `bindAddresses` 中当前在线的具体 IPv4；
   - 若配置地址全部离线或为空，安全回退为仅绑定 `127.0.0.1`，避免整组绑定回滚失败；
   - `NetworkCallback`（防抖 1500ms）监听网络变化，有效绑定集合变化时后台重启重绑；
   - 面板对已选但当前离线的 IPv4 保留显示并标注「当前离线，保留已选；上线前不会监听」。
3. **端口**：`pickCandidatePort` 在具体地址上逐一 `ServerSocket` 预探测（1024–65535），
   端口冲突顺延候选；首选端口释放后重新回收（20s 防抖）。服务启动失败（如端口全部占用）写入
   `lastError`，不伪造状态。
4. **单线程后台执行**：`EXECUTOR` 串行执行 `applyConfig/restart/shutdown`；`start/stop/destroy` 均不在主线程。
5. **状态与诊断**：
   - `isRunning()/isStarting()/getBoundPort()/getEffectivePort()/getEffectiveAddrs()/getEffectiveBindAddresses()`
   - 日志只记绑定地址、端口、尝试次数与耗时；状态/日志不回显明文 token（脱敏用 `EgmToken.mask`）。
6. **工具与指令**：`ObsidianTools.holders()` 注册 21 个工具（vault/backup 18 + 日志/状态 3）；
   `ToolInvoker.instructions()` 提供说明；`buildClientPrompt()` 在运行中优先 `EgmClientPrompt.build(server)`。

## 4. 配置模型（schema 6，保持兼容）

文件：`module/src/io/github/elegantgeek/egobsidian/SettingsStore.java`

`mcp` 配置字段：

```json
{
  "mcp": {
    "enabled": true,
    "port": 27125,
    "bindAddresses": ["127.0.0.1"],
    "toolRead": true,
    "toolWrite": true,
    "toolDelete": true,
    "autoSaveActive": false
  }
}
```

- `ModuleConfig.PREFS_SCHEMA_VERSION = 6`（**0.7.0 不需要升 schema 7**：`bindAddresses` 仍是具体 IPv4 字符串数组，
  与 0.6.0 数据完全兼容；127.0.0.1 从固定行变成普通列表项不影响已有默认值）。
- `defaults()` 中 `mcp.bindAddresses = ["127.0.0.1"]`；不写旧网络字段。
- 读取顺序：先对持久化原始 JSON 执行 `migrateLocked`（避免默认 `bindAddresses` 掩盖旧字段），
  再与默认值 `deepMerge`，然后 `validateAndClamp`，旧 schema 立即落盘。
- **schema 5 → 6 迁移策略**（`migrateLocked`）：
  - `networkMode=loopback` → `["127.0.0.1"]`；
  - `networkMode=selected` → `["127.0.0.1"]` + 旧 `selectedIps` 中合法 IPv4（保留已选 IP，包括当时离线的 IP）；
  - `networkMode=all` → `["127.0.0.1"]` + **迁移时刻** `EgmNetworks.list()` 枚举到的非回环具体 IPv4
    （按 `address.equals("127.0.0.1")` 过滤回环，去重保序；枚举失败时仅保留回环）；
  - 更早的 `bindLan=true` + `whitelistCsv`：有合法白名单 → `127.0.0.1 + 白名单`；空白名单 → 同 all 候选；
    `bindLan=false` → 仅回环；
  - 迁移后清理 `networkMode / selectedIps / bindLan / whitelistCsv / keepalive`。
- 校验（`validateAndClamp`）：端口范围 1024–65535（非法回退 27125）；`bindAddresses` 经
  `EgmNetworks.validateIpLiteral` 校验、去重保序，非法项丢弃并记数量；**允许仅选非回环地址**（不强制补 127.0.0.1）；
  仅当结果为空时回退 `["127.0.0.1"]`。
- 官方远端三开关与 logging 配置保持不变；schema < 4 仍一次性强制官方三开关 true；
  schema 4/5 升级不重置用户保存的官方开关值；`keepalive` 在加载/保存时清理。

## 5. 运行时 / mcp_status 字段

`ObsidianJsInterface.buildRuntime()` 的 `runtime`（不含旧 `networkMode` / `mode` / `selectedIps` / `allowAll` / `whitelistIps`）：

- `bindAddresses`：配置列表（`JSONArray`，来自 `SettingsStore.getBindAddressesJson()`）
- `effectiveBindAddresses`：当前实际绑定 IP 列表
- `effectiveAddrs`：当前实际/预期 `ip:port` 列表
- `port` / `boundPort` / `effectivePort`
- `availableIps`：`getNetworkCandidates()` 枚举的统一候选 IPv4（`{ip,label,iface,endpoint}`，**含 127.0.0.1**，0.7.0 `list()` 已去重）
- `mcpStatus`、`lastError`、`tokenMask`、`hasToken` 等既有字段

`EgmModuleLogTools.kt` 的 `mcp_status.mcp` 同步返回 `bindAddresses` / `effectiveBindAddresses` / `effectiveAddrs` /
`port` / `boundPort` / `effectivePort`，不返回旧模式字段；`ObsidianJsInterface` 不接收外部旧 mode/allowAll 别名。

## 6. 注入前端（JS）迁移与交互

文件：`js/eg_obsidian_inject.js`（`VERSION='0.3.2'`，`HeadScript.java` 由构建脚本重新生成）

- `DEFAULT_SETTINGS.mcp.bindAddresses = ['127.0.0.1']`。
- `normalizeSettings` 同步迁移旧配置：
  - `loopback` → `['127.0.0.1']`；
  - `selected` → `['127.0.0.1']` + 合法 `selectedIps`；
  - `all` → `['127.0.0.1']` + 尝试通过 `window.EGObsidianNative.getNetworkCandidates()` 同步枚举的当前候选 IP
    （原生层通常已先完成迁移，JS 作为兜底）；
  - 清理 `networkMode / selectedIps / bindLan / whitelistCsv / keepalive`；
  - **0.7.0 起不再强制补 127.0.0.1**：`127.0.0.1` 只是列表普通项，允许用户取消；仅当结果为空时回退 `['127.0.0.1']`。
- `settings_get` 回包只返回 `mcp.bindAddresses`，不返回旧模式字段。
- 交互化 UI（保持 Obsidian 原生配色/CSS 变量，无外部库）：
  - MCP 端口：stepper（`−100 / −1 / +1 / +100`，支持长按连续步进）+ 常用端口 chips；
  - **监听网卡（EGM 0.7.0 统一列表）**：删除固定锁定 `127.0.0.1` 行；`EgmNetworks.list()` 展平为单一多选 IPv4 列表，
    `127.0.0.1 · 本机回环` 与其他网卡一样是普通开关，可勾选/取消；提供「全选」「清空」「刷新网卡」；
    未选中的 IPv4 不监听；全部取消时回退 `127.0.0.1`（至少保留一个地址，不向 SDK 传空列表）；
    离线已选 IP 保留显示并标注「当前离线，保留已选；上线前不会监听」；说明文案：
    「EGM 0.7.0 只监听勾选的具体 IPv4；127.0.0.1 与其它网卡同为普通可选项。未勾选的地址不会开放端口；至少保留一个地址（清空或全部离线时回退 127.0.0.1）。」
  - WebDAV 间隔：30 秒 / 1 分钟 / 5 分钟 / 15 分钟 / 30 分钟 / 1 小时 chips（非预设历史值追加当前 chip）；
  - 排除项：7 个预设（`.obsidian/workspace*.json`、`.obsidian/eg-obsidian/`、`.obsidian/cache/`、
    `.obsidian/plugins/`、`.trash/`、`.git/`、`.DS_Store`）逐项开关（开启=排除/不备份）；
    旧配置中不在预设内的规则保留在默认折叠的「保留的自定义规则 N 条」区，可展开/移除，不静默丢失；
  - 日志：最低记录级别、级别筛选、target、每页条数、排序均为 chips；自定义 target 前缀仅在选中「自定义」时展开；
    关键字保留输入用于搜索；
  - 密码框带显示/隐藏按钮；重置 Token 为 4 秒两步确认。
  - 保留 v0.3.1 修复：`renderPanel` 在 `empty(container)` 前捕获并在渲染后同步 + rAF + 60ms 恢复滚动；
    移动端 stepper 单行 / chips 横向紧凑 CSS（`!important` 覆盖原生整行 `.button`）。

## 7. 主机侧验证

- `python3 tools/verify_v020.py`：版本 `0.3.2 / 9`、EGM 0.7.0 AAR SHA-256、APK 仅
  `libegm_jni.so` + `libeglc_jni.so`（STORED）、16KB 对齐、v2/v3 签名、`EgmClientPrompt`/`bindAddresses`
  接入、无 `isLoopback` / 旧三模式字段、统一多选监听列表（无固定锁定回环行，含全选/清空/刷新）、
  UI 交互控件、无 EGK 残留等。
- `python3 tools/test_settings_migration.py`：EGM 0.7.0 3 参 `EgmNetworkAddress` stub、schema 0/2/3/4/5→6、
  loopback/selected/all 迁移、旧字段清理、官方三开关 false 保持、`bindAddresses` 校验、
  schema 6 仅选非回环地址不强制补回环、`savePatch` JSONArray 往返。
- `node tools/test_toggle_dom.js`：`ui.toggle`（含通用锁定状态回归）。
- `node tools/test_ui_controls.js`：chips/stepper DOM 行为、滚动保持 helper、紧凑 CSS、排除项预设/自定义保留、
  IPv4 校验、EGM 0.7.0 统一监听列表（无锁定回环行、全选/清空/刷新/空列表回退）、旧 UI 反模式扫描。
- 真机安装与运行态验证未执行（本轮按要求不操作手机，安装由主代理通过 eglink 执行）。
