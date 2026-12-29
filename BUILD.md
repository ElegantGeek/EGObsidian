# 构建说明（EGObsidian v0.3.8，LSPosed 模块版）

本工程**不使用 Gradle**，由 `module/build.sh` 串联 `javac + kotlinc + D8 + aapt2 + zipalign + apksigner` 构建单个模块 APK；EGLC 的 Rust JNI 库 `libeglc_jni.so` 作为预编译产物位于 `module/libs/`。

## 1. 前置依赖

| 依赖 | 说明 |
| --- | --- |
| JDK 17+ | `JAVA_HOME` 或 `$HOME/jdk-17.0.13+11`（`D8` 需要 Java 17+） |
| Android SDK | 默认 `$HOME/android-sdk`，可用 `ANDROID_HOME` 覆盖 |
| Build Tools | 默认 `36.0.0`，可用 `BUILD_TOOLS` 覆盖；需含 `d8.jar`、`aapt2`、`zipalign`、`apksigner` |
| Android SDK Platform | 默认 `platforms/android-35/android.jar`，可用 `ANDROID_JAR` 覆盖 |
| Python 3 | 运行 `module/tools/gen_headscript.py` |
| Kotlin 2.4.20 编译器 | 从 Gradle 缓存查找（`~/.gradle/caches/modules-2/files-2.1`）；或通过 `KOTLIN_COMPILER_CP` 指定完整类路径 |
| 模块依赖 | `module/libs/` 已内置：`egm-0.7.0.aar`、`eglc` 的 `libeglc_jni.so`、`kotlin-stdlib-2.4.20.jar`、`kotlin-reflect-2.4.20.jar`、`libxposed-api-102.jar` |
| Rust（仅重编 EGLC JNI 时需要） | `cargo` + `cargo-ndk` + Android NDK 28.2.13676358；主机侧 `cargo ndk` 命令见 `eglc-jni/README.md` |

## 2. 目录约定

- 注入 JS 唯一源：`../js/eg_obsidian_inject.js`（默认路径，可用 `EG_JS_SRC` 覆盖）；
- 构建前会由 `module/tools/gen_headscript.py` 生成 `src/.../HeadScript.java`；
- 版本号在 `module/version.properties`（`versionName=0.3.8`、`versionCode=16`）；
- 输出：`../dist/eg-obsidian-module-<versionName>.apk`；
- 签名密钥：``${EGOBSIDIAN_SIGNING_DIR:-$HOME/.egobsidian-signing}/egobsidian.jks`（不存在时按同目录 `keystore.properties` 自动生成；`apksigner` 传 `--v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true`，实测 v2/v3 true、v1 false，minSdk 26 下 v2/v3 足够）。

## 3. 构建

```bash
cd EG-Obsidian/module
./build.sh
```

脚本流程：

1. 读取 `version.properties`，生成 `BuildInfo.java`；
2. 从 `../js/eg_obsidian_inject.js` 生成 `HeadScript.java`（编码为 Java 分块常量，规避 String 64KB 常量上限）；
3. 校验官方 `egm-0.7.0.aar` SHA-256 `3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07` 并解压（`classes.jar` + `libegm_jni.so`）；
4. `kotlinc` 编译 `.kt` 工具类 → `javac --release 8 -parameters` 编译 `.java` → `jar` 打包；JVM target 为 Java 8 字节码（`javac --release 8`）；
5. `D8 --release --min-api 26` 生成 `classes*.dex`；
6. `aapt2 compile/link` 生成资源与 manifest 基础 APK（`compileSdk/targetSdk 35`）；
7. 组装：`classes*.dex`、`META-INF/xposed/`、`META-INF/services/`、kotlin `.kotlin_builtins`、`lib/arm64-v8a/libegm_jni.so` 与 `lib/arm64-v8a/libeglc_jni.so`（两库均 STORED 不压缩）；
8. `zipalign -P 16 4` 做 16KB 页对齐；
9. `apksigner` 签名（v1/v2/v3 开关全部开启）并 `verify`；`aapt2 dump badging` 打印信息。

### 3.1 EGLC JNI 重编（仅修改 Rust 桥/升级 EGLC 时）

`eglc-jni/Cargo.toml` 通过 path 依赖内置的 `eglc-jni/vendor/eglc`（EGLC 0.17.0 SDK 源码副本）。离线构建命令：

```bash
export PATH="$HOME/.local/bin:$PATH" ANDROID_HOME="$HOME/android-sdk"
export NDK_HOME="$HOME/android-sdk/ndk/28.2.13676358" ANDROID_NDK_HOME="$NDK_HOME"
cd EG-Obsidian/eglc-jni
RUSTFLAGS="--remap-path-prefix=$HOME/eglc=eglc --remap-path-prefix=$HOME/Doubao/chats/38461071146616322/EG-Obsidian=EGObsidian --remap-path-prefix=$HOME/.cargo=cargo --remap-path-prefix=$HOME/.rustup=rustup -C link-arg=-Wl,-z,max-page-size=16384" cargo ndk -t arm64-v8a build --release --offline
cp target/aarch64-linux-android/release/libeglc_jni.so ../module/libs/libeglc_jni.so
```

主机冒烟与 schema 校验：

```bash
cd EG-Obsidian/eglc-jni
cargo build --example host_smoke --offline
cargo run --example host_smoke --offline -- /tmp/eglc_smoke.jsonl
python3 ../tools/eglc_validate.py /tmp/eglc_smoke.jsonl --schema eglc-jni/vendor/eglc/schema/eglc-log.schema.json
```

当前 `libeglc_jni.so`（v0.3.5 以内置 `vendor/eglc` 源码离线重建并做路径重映射）：594,912 B，SHA-256 `da298ab25b9aefd3681bdce124032a70dcf0e0d8ad9526c532e933fe974a86fc`，AArch64、LOAD 0x4000 对齐、8 个 JNI 导出符号。

### 3.2 修改注入 JS 后

`HeadScript.java` 是构建产物，修改 `js/eg_obsidian_inject.js` 后必须重新执行 `./build.sh`，否则 APK 内嵌的仍是旧脚本。

可使用以下命令做静态校验：

```bash
node --check js/eg_obsidian_inject.js
python3 module/tools/gen_headscript.py js/eg_obsidian_inject.js /tmp/HeadScript_check.java
diff -q /tmp/HeadScript_check.java module/src/io/github/elegantgeek/egobsidian/HeadScript.java
python3 tools/verify_v020.py
```

## 4. 构建产物校验

```bash
BT=${ANDROID_HOME:-$HOME/android-sdk}/build-tools/36.0.0
$BT/apksigner verify --verbose --print-certs dist/eg-obsidian-module-0.3.8.apk
$BT/aapt2 dump badging dist/eg-obsidian-module-0.3.8.apk
$BT/zipalign -c -P 16 4 dist/eg-obsidian-module-0.3.8.apk
unzip -v dist/eg-obsidian-module-0.3.8.apk | grep 'lib/'
readelf -h module/libs/libeglc_jni.so | grep Machine
readelf -lW module/libs/libeglc_jni.so | grep LOAD
nm -D module/libs/libeglc_jni.so | grep Java_
sha256sum dist/eg-obsidian-module-0.3.8.apk module/libs/libeglc_jni.so
python3 tools/verify_v020.py
```

当前 APK 预期：11,192,131，
SHA-256 `2ce1e662ab7d594343d5359ff9999f570ff5008e2e4c290f6c634aef4326c056`；
包名 `io.github.elegantgeek.egobsidian`，`0.3.8 (16)`，minSdk 26 / targetSdk 35，仅 `arm64-v8a`，权限仅 `INTERNET` / `ACCESS_NETWORK_STATE`，无组件；签名 v2/v3 true、v1 false。

## 4.1 LSPatch patch（可选，工具 jar 不入库）

`lspatch/patch.sh` 仅作为可选的免 root LSPatch 打包辅助脚本；所需 `lspatch.jar` 不入仓，默认读取 `${LSPATCH_JAR:-$HOME/.egobsidian-tools/lspatch.jar}`。若文件不存在，脚本会给出下载与放置说明并退出，不会自动下载。

## 5. 验证脚本（主机侧）

- `tools/mock_webdav_server.py`：Basic Auth `eg` / `egtest`，默认 `0.0.0.0:8099`，根目录 `/tmp/eg_obsidian_test/webdav`；支持 OPTIONS/PROPFIND/MKCOL/PUT/GET/HEAD/DELETE/MOVE、If-Match 412。
- `tools/mcp_client.py`：stdlib Streamable HTTP 客户端（支持 JSON/SSE 与 `Mcp-Session-Id`）。
- `tools/egm_probe.py`：EGM 0.7.0 MCP 协议探针（initialize → notifications/initialized → tools/list → 成功调用 → 失败调用；带 Content-Type/Accept/Bearer；支持 SSE）。
- `tools/eglc_validate.py`：逐行按 EGLC 官方 JSONL schema 校验导出文件。
- `tools/test_settings_migration.py`：v0.3.8 主机侧迁移回归测试（真实 `SettingsStore.java` + Android/EGM 0.7.0 stub（三参 EgmNetworkAddress，无 isLoopback） + `org.json`；覆盖默认 true、schema 0/2/3→6、schema 4→6 清理 keepalive、schema 5→6 loopback/selected/all 迁移与旧字段清理、官方三开关 false 保持、`bindAddresses` 校验、schema 6 仅选非回环不强制补回环、savePatch JSONArray 往返）。
- `tools/test_toggle_dom.js`：v0.3.8 通用开关控件（含锁定高亮） `ui.toggle` DOM 单测（`is-enabled`/`aria-checked` 初始与切换、点击单次回调、Space/Enter 与 repeat 防重、通用锁定态不可关闭（EGM 0.7.0 监听网卡 UI 已无固定锁定回环行））。
- `tools/test_ui_controls.js`：v0.3.8 交互控件与二级导航单测（chips 选中态/单次回调、stepper ±1/±100 与边界钳制、排除项预设/自定义规则保留、IPv4 校验、旧 UI 反模式扫描、多级滚动容器恢复、紧凑横向 CSS 静态断言、二级入口 DOM/键盘交互、一级无长列表与摘要检查、原生 SettingPage openPage/closePage/renderTab/保存保持 page 与滚动、v0.3.7 去重/stepper 无 mod-stepper/原生 titlebar 不被隐藏覆盖检查、v0.3.8 session nonce bridge guard 检查）。
- `tools/verify_v020.py`：v0.3.8 全量静态交付校验（源码/红线/JS/APK/ELF/版本/工具数/Python 语法/迁移回归/品牌名/开关控件回归/EGM 0.7.0 bindAddresses 与 UI 交互化/二级导航与滚动保持/无历史保活残留/`webview_url_whitelist` 安全加固 / `js_session_nonce` / `no_global_injection` / `egabout_check` / `references_consistency` 等）；`--json` 输出机器可读摘要。
- `tools/finalize_readme.py`：在 `README.md` 末尾幂等追加/替换「## 关于与致谢」与「## 许可证」区块（egabout 引用一致性依赖）；每次 `egr render --write` 重写 README 后必须执行。

## 6. 发布流程（egr）

1. 更新 `$HOME/.egr-work/EGObsidian/facts.json` 到目标版本与真机/测试事实；
2. `egr --json render --dir . --facts $HOME/.egr-work/EGObsidian/facts.json --write`（会自动重写 README.md，丢掉关于/许可证区块）；
3. **每次 render 后运行 `python3 tools/finalize_readme.py`**，再运行 `python3 tools/verify_v020.py`（含 `egabout check .` 与 `references_consistency`）和 `egr --json lint --dir .`，确保 README 关于区与引用清单一致；
4. 提交并推送 main，`egr --json check --dir . --repo ElegantGeek/EGObsidian` 必 0；
5. 用 `egr bundle` 生成 `versions/<v>/` 四件套（Artifact 须预先命名为 `<prefix>-Artifact-v<version>-Android-arm64-v8a.apk`）；打包后 `tar tzf` 自查 source tar 不含 `lspatch.jar`、`RELEASE.md`、keystore、本机路径等；
6. `egr github release ... --apply` 发布并复跑 `egr check` + `egr github audit`，公开面与 Release 资产均 0 命中。
- `tools/verify_mcp.py`：端到端 MCP vault 工具验证（临时文件读写/追加/搜索/frontmatter/tags/move/delete，结束后清理）：

```bash
# 真机 Obsidian 已在前台时，先做 adb 端口转发（仅真机安装后使用）
adb forward tcp:27125 tcp:27125
python3 tools/verify_mcp.py --token <token> --report /tmp/verify_mcp_report.json
python3 tools/egm_probe.py --url http://127.0.0.1:27125/mcp --token <token>
```