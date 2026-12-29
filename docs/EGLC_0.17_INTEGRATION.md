# EGLC 0.17.0 接入说明（EGObsidian LSPosed 模块）

本模块日志存储由旧的仿 JSONL `EgLogStore` 切换为真实 EGLC 0.17.0（纯 Rust SDK）：
Rust Core 经 JNI 桥写入分段 JSONL，查询 / 导出 / 统计 / 健康状态全部走 SDK 真实实现，
旧的自拼 JSONL 存储逻辑已删除。

## 1. 改动与新增文件

| 文件 | 状态 | 说明 |
| --- | --- | --- |
| `eglc-jni/` | 新增 | Rust JNI 工程：`src/lib.rs`、`examples/host_smoke.rs`、`Cargo.toml`、`.cargo/config.toml`、`README.md` |
| `module/libs/libeglc_jni.so` | 新增 | arm64-v8a release 产物（唯一 ABI） |
| `module/src/.../EglcNative.java` | 新增 | JNI 声明 + `System.loadLibrary("eglc_jni")`，native 方法名与 Rust 导出符号严格匹配 |
| `module/src/.../EgLogStore.java` | 重写 | 初始化、级别、写入脱敏、查询 / 导出 / 统计 / 健康；删除旧仿 JSONL 逻辑 |
| `module/src/.../EgmModuleLogTools.kt` | 重写 | `query_mcp_logs` / `export_mcp_logs` / `mcp_status` |
| `tools/eglc_validate.py` | 新增 | 逐行对照 schema 校验 JSONL |
| `docs/EGLC_0.17_INTEGRATION.md` | 新增 | 本文档 |

未改动：公共接线文件、JS、`build.sh`、其他模块源文件、`eglc-jni/vendor/eglc` 内置 SDK。

## 2. Core 配置（`EgLogStore.init` → `nativeInit`）

- `app_id = "Obsidian"`（宿主项目名，不写 SDK 名）；
- `dir = <context.filesDir>/eg_obsidian_logs/`（宿主私有目录，不使用外部存储 / 共享目录；
  `getApplicationContext()` 为 null 时回退传入 context）；
- `min_level`：init 默认 `info`，运行期 `setMinLevel(String)` 调整，支持
  `trace/debug/info/warn/error/fatal`；非法值被原生层忽略并保留当前级别；
- 保留策略（自动清理开启，不可关闭）：`max_files=8`、`max_total_bytes=64 MiB`、
  `max_age_days=7`；
- `queue_capacity=0`（同步写，队列满不丢记录）；
- 一进程一个 Core：重复 init 幂等，保留已打开的 Core；
- `.so` 缺失、目录不可写或 SDK 异常时：`available=false`，记录错误信息，
  后续 `record/recordDiag/recordBridge` 为安全 no-op（仅 Log.w），不崩溃宿主、不伪造 JSONL。

## 3. 写入语义

### 3.1 target 与级别

| target | 用途 | 级别映射 |
| --- | --- | --- |
| `mcp.tool.call` | 真实 MCP 工具调用：工具名、耗时、成败、参数安全摘要 | 成功 `info`，失败 `error` |
| `mcp.diag` | 模块生命周期、配置变更等诊断事件 | 成功 `info`，失败 `warn` |
| `mcp.bridge` | WebView 桥探测 / 超时 / 候选切换等传输事件 | 成功 `info`，失败 `warn` |

### 3.2 脱敏（SDK 不做裁剪，由宿主写入前处理）

- 绝不落盘：token、Authorization、密码、WebDAV 凭据、笔记正文 / 内容、frontmatter 值、手机号；
- `record(tool, durationMs, ok, error, args)` 的 `args` 只记安全摘要：
  工具名、路径 basename / 大小、字段名；`content/newText/oldText/value/frontmatter/password/
  token/authorization/body` 等键只记 `<redacted>` / 长度；数组 / 对象记类型与长度；
- `error` / `detail` / `message`：单行化；正则脱敏 `Authorization`、`Bearer`、
  `token/password/secret/cookie/credential`、手机号；截断 300 字符；
- 记录的 `fields` 必须是合法 JSON 对象字符串；非法对象由 SDK 包装为 `_raw`，不自行拼接 JSONL。

## 4. `EgLogStore` 公开 API

### 4.1 写入与生命周期

```java
public static void init(Context ctx)          // 永不抛出
public static void setMinLevel(String level)
public static void record(String tool, long durationMs, boolean ok, String error, JSONObject args)
public static void recordDiag(String event, boolean ok, String detail)
public static void recordBridge(String message, boolean ok, long durationMs)
public static void flush()
```

### 4.2 查询 `queryJson(String requestJson)`

请求字段（均可 null / 缺省容错）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `minLevel` / `maxLevel` | String | 级别边界，`trace/debug/info/warn/error/fatal` |
| `fromNs` / `toNs` | Number | 纳秒时间戳，0/缺省不限 |
| `targetPrefix` | String | target 前缀，区分大小写 |
| `keyword` | String | 关键字，ASCII 忽略大小写，匹配 target/message/fields/file |
| `cursor` | String | 上一页 `nextCursor` |
| `limit` | Number | 1–500，默认 50 |
| `order` | String | `newest`（默认）/ `oldest` |
| `includeStats` | Boolean | 是否附带统计快照，默认 false |

成功返回：

```json
{
  "ok": true,
  "items": [ { "seq": 1798335086753084, "ts_ns": 1798335086753105611, "ts": "...",
               "level": "info", "target": "mcp.tool.call", "message": "...",
               "fields": { }, "file": "...", "line": 0, "thread": 1 } ],
  "nextCursor": "rev:0#12",
  "hasMore": true,
  "count": 50,
  "stats": { "records": 120, "bytes": 32000, "segments": 1, "dropped": 0,
             "oldestNs": 0, "newestNs": 0 }
}
```

失败返回 `{ "ok": false, "error": "..." }`。查询走 `Core.query(&Query)` 真实 `Page`，
游标为 SDK 格式（旧序 `<seg>#<offset>`；新序 `rev:<seg>#<offset>`）。

### 4.3 导出 `exportJson(String requestJson)`

请求过滤字段同查询（`limit` 0/缺省表示导出全部匹配记录；导出默认 `oldest` 序）。
路径由宿主决定，不接受调用方任意路径：

```
<filesDir>/eg_obsidian_logs/exports/eg_obsidian-<UTC yyyyMMddHHmmss>-<6 位随机>.jsonl
```

成功返回 `{ "ok": true, "path": "...", "count": 8 }`；失败 `{ "ok": false, "error": "..." }`。
导出走 `Core.export(&Query, &out)`，文件内容与 `Page::to_jsonl()` 逐字节一致。

### 4.4 统计与健康

```java
public static JSONObject statsJson()   // records/bytes/segments/dropped/oldestNs/newestNs
public static JSONObject healthJson()  // engine/sdkVersion/available/error/dir/health/stats
```

`healthJson()` 中 `health` 为原生快照：`queued/dropped/failedWrites/lastFailure/
lastFailureNs/minLevel/appId/dir`；不泄露 token。

### 4.5 兼容入口

`query(Double, String, String, Boolean, Double, Boolean)` 保留给只读的
`ObsidianJsInterface` 面板调用，内部转调 `queryJson`（旧的工具名精确过滤 / 仅失败 /
最近 N 分钟语义在 EGLC 查询模型下不直接支持，面板新需求请使用 `query_mcp_logs`）。

## 5. MCP 工具（EgmModuleLogTools，EGM 0.4）

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `query_mcp_logs` | `min_level, max_level, from_ns, to_ns, target_prefix, keyword, cursor, limit, order, include_stats`（均可空；`from_ns/to_ns/limit` 为 `Double?`，纳秒时间戳在 Double 53 位精度内安全；`order` `newest`/`oldest`，默认 `newest`） | `{ ok, items, nextCursor, hasMore, count, stats? }` |
| `export_mcp_logs` | `min_level, max_level, from_ns, to_ns, target_prefix, keyword, order, limit?`（0/缺省全部；默认 `oldest`） | `{ ok, path, count }` |
| `mcp_status` | 无 | 保留 `mcp`（enabled/running/starting/port/boundPort/effectivePort/mode/whitelistIps/lastError/requestCount/hasToken/tokenMask）与 `log` 对象：`{ engine:"eglc", sdkVersion:"0.17.0", available, error, dir, health, stats }` |

EGM 0.4 回调序列化已核对：`String/Boolean/Number/Map/List/JSONObject/JSONArray` 均支持，
工具返回 `JSONObject` 正常映射为 structuredContent + JSON text。

## 6. JNI 桥设计

- 状态：`static CORE: OnceLock<Mutex<Option<Core>>>`；
- 入口：`#[no_mangle] extern "system"`，函数命名
  `Java_io_github_elegantgeek_egobsidian_EglcNative_<method>`；
- 每个入口 `catch_unwind(AssertUnwindSafe(...))`，panic → 错误 JSON，不跨 FFI unwind；
- 字符串经 `jni` crate `JNIString` 转 Rust `String`（modified UTF-8 → UTF-8，中文安全）；
- 导出符号与 `EglcNative` native 方法一一对应（见 `eglc-jni/README.md` 列表）。

## 7. 构建与产物校验

### 7.1 构建命令

```bash
export PATH="$HOME/.local/bin:$PATH"
export ANDROID_HOME="$HOME/android-sdk"
export NDK_HOME="$HOME/android-sdk/ndk/28.2.13676358"
export ANDROID_NDK_HOME=$NDK_HOME
cd EG-Obsidian/eglc-jni
RUSTFLAGS="--remap-path-prefix=$HOME/eglc=eglc --remap-path-prefix=$HOME/Doubao/chats/38461071146616322/EG-Obsidian=EGObsidian --remap-path-prefix=$HOME/.cargo=cargo --remap-path-prefix=$HOME/.rustup=rustup -C link-arg=-Wl,-z,max-page-size=16384" cargo ndk -t arm64-v8a build --release --offline
cp target/aarch64-linux-android/release/libeglc_jni.so ../module/libs/libeglc_jni.so
```

### 7.2 产物实测（v0.3.5 清理后重建，内置 `eglc-jni/vendor/eglc` 源码 + 路径重映射）

- 架构：ELF 64-bit ARM aarch64，`stripped`，dynamically linked；
- 大小：**594,912 字节（约 581 KiB）**；
- SHA-256：
  `da298ab25b9aefd3681bdce124032a70dcf0e0d8ad9526c532e933fe974a86fc`；
- `readelf -lW` LOAD 段对齐：**0x4000（16 KiB）**，满足 Android 15/16 16 KiB 页要求；
- `NEEDED`：`libdl.so`、`libc.so`（无 liblog / 第三方依赖）；
- `nm -D` 导出 8 个 `EglcNative` 符号，与 Java 声明匹配。

## 8. 验证结果（主机侧，可复现）

| 验证项 | 结果 |
| --- | --- |
| 主机冒烟 `examples/host_smoke.rs` | 通过：写入 8 条（六级别 + diag + bridge），`records=8 exported=8` |
| 级别过滤 `min_level=warn` | 仅返回 warn/error/fatal + bridge warn，共 4 条 |
| target 前缀过滤 `mcp.tool.` | 6 条工具调用，前缀全部匹配 |
| 关键字过滤（中文“记录”） | 命中对应 message |
| 时间窗过滤 `0..now` | 覆盖全部 8 条 |
| `Page::to_jsonl()` 与导出文件 | 逐字节一致；导出条数与页条数一致 |
| Schema 校验 | 8 条记录全部通过 `eglc-log.schema.json`（`jsonschema` 2020-12） |
| 轮转裁剪 | 小段大小 / `max_files=2` 压力写入 400 条后，分段数 ≤ 2 |
| Kotlin 编译 | `kotlinc` 2.4.20（embeddable）编译两个 `.kt`，0 error |
| Java 编译 | `javac --release 8` 编译全部 `.java`（android-35 + egm 0.4 + libxposed + kotlin stdlib），0 error |

### 8.1 复现命令

```bash
cd EG-Obsidian/eglc-jni
cargo run --offline --example host_smoke -- --out /tmp/eglc_smoke.jsonl
python3 ../tools/eglc_validate.py /tmp/eglc_smoke.jsonl \
  --schema eglc-jni/vendor/eglc/schema/eglc-log.schema.json
```

## 9. 真实限制与未验证项

1. **未在真机 / 模拟器上跑通 JNI**：`.so` 已按 arm64-v8a release 构建并通过符号 / 对齐 /
   依赖校验，Kotlin/Java 主机侧编译通过，但未在 Android 进程内加载 `libeglc_jni.so` 做
   端到端写入 / 查询验证；首次真机安装后需打开模块一次确认 `available=true`。
2. **异步队列未启用**：`queue_capacity=0` 同步写；未验证 `health().queued` 排队 / 排空路径。
3. **`from_ns/to_ns` 经 `Double` 传输**：纳秒时间戳（约 1.79e15）在 Double 2^53 精度内，
   不丢精度；若后续需要更宽时间范围或微秒以上精度，应改为 String/long 参数。
4. **旧面板兼容查询为近似语义**：工具名精确过滤、仅失败、最近 N 分钟等旧参数未映射到
   EGLC Query；新面板请用 `query_mcp_logs` 完整参数。
5. **未覆盖 32 位 ABI**：仅构建 `arm64-v8a`；`armv7` 未构建（`.cargo/config.toml` 已预留
   16 KiB 链接参数）。
6. **`export_new` 原子占名未使用**：导出文件名由时间戳 + 6 位随机生成，碰撞概率极低；
   如需要严格原子占名，可后续切到 SDK `export_new`。
7. **导出上限**：`limit=0/缺省` 表示不限制条数，SDK 内部按 `MAX_PAGE_LIMIT = 10_000` 截断；
   超过 1 万条的导出需分批翻页或直连 SDK 读取。
