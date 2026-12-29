# eglc-jni

EGLC 0.17.0（纯 Rust SDK）到 EGObsidian LSPosed 模块的 JNI 桥。

## 结构

| 路径 | 说明 |
| --- | --- |
| `src/lib.rs` | 唯一 Core（`OnceLock<Mutex<Option<Core>>>`），8 个 JNI 导出方法 |
| `examples/host_smoke.rs` | 主机侧冒烟：六级别写入、级别/前缀/关键字/时间过滤、`to_jsonl` 与导出逐字节一致、轮转裁剪 |
| `Cargo.toml` | `eglc = { path = "vendor/eglc" }`（内置 EGLC 0.17.0 SDK 源码），`jni 0.21.1`（默认特性关闭） |
| `.cargo/config.toml` | Android target 链接参数 `-Wl,-z,max-page-size=16384`（16 KiB 页对齐） |

## JNI 导出符号

包名 `io.github.elegantgeek.egobsidian`，类 `EglcNative`，方法名与 Rust 导出严格对应：

```
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeInit
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeSetMinLevel
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeLog
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeQuery
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeExport
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeStats
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeHealth
Java_io_github_elegantgeek_egobsidian_EglcNative_nativeFlush
```

所有入口：`catch_unwind` 包裹，panic 转为错误 JSON；返回 Java `String` JSON；字符串经 `jni` UTF-8 转换（中文/长度安全）。

## 构建（arm64-v8a release）

前置：`cargo` 在 `~/.local/bin`，`cargo-ndk` 3.5.1，NDK 28.2.13676358（或 27.2.12479018），
`jni 0.21.1` crate 已在主机离线缓存。

```bash
export PATH="$HOME/.local/bin:$PATH"
export ANDROID_HOME="$HOME/android-sdk"
export NDK_HOME="$HOME/android-sdk/ndk/28.2.13676358"
export ANDROID_NDK_HOME=$NDK_HOME

cd EG-Obsidian/eglc-jni
cargo ndk -t arm64-v8a build --release --offline

# 产物：target/aarch64-linux-android/release/libeglc_jni.so
# 复制到模块打包目录：
cp target/aarch64-linux-android/release/libeglc_jni.so ../module/libs/libeglc_jni.so
```

## 主机侧冒烟（开发机，不依赖 Android）

```bash
cargo run --offline --example host_smoke -- --out /tmp/eglc_smoke.jsonl
python3 ../tools/eglc_validate.py /tmp/eglc_smoke.jsonl \
  --schema vendor/eglc/schema/eglc-log.schema.json
```

## 产物校验

```bash
NDK_BIN="$HOME/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin"
RE="$NDK_BIN/llvm-readelf"
NM="$NDK_BIN/llvm-nm"

$RE -lW ../module/libs/libeglc_jni.so | grep LOAD   # align 0x4000 = 16 KiB
$NM -D --defined-only ../module/libs/libeglc_jni.so | grep EglcNative
sha256sum ../module/libs/libeglc_jni.so
```

## 边界

- 桥不做字段脱敏：敏感值由 Java 侧 `EgLogStore` 写入前处理。
- 队列容量 `queue_capacity = 0`（同步写）；保留策略 `max_files=8`、
  `max_total_bytes=64 MiB`、`max_age_days=7`，不可关闭。
- `app_id` 固定为 `Obsidian`（宿主项目名），不写 SDK 名。
- 不修改内置 `vendor/eglc` SDK 源码；版本号从 SDK `Cargo.toml` 由 `build.rs` 注入。
