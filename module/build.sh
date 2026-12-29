#!/usr/bin/env bash
# EGObsidian v0.3.6 模块壳构建：EGM 0.7.0 SDK + EGLC 0.17.0 + libxposed API 102 + D8 多 dex + v1/v2/v3 签名
# 无 Gradle：javac + kotlinc（embeddable）+ d8 + aapt2 + zipalign + apksigner。
set -euo pipefail
export TZ=UTC

ROOT=$(cd "$(dirname "$0")" && pwd)
SDK=${ANDROID_HOME:-$HOME/android-sdk}
BT=${BUILD_TOOLS:-$SDK/build-tools/36.0.0}
ANDROID_JAR=${ANDROID_JAR:-$SDK/platforms/android-35/android.jar}
OUT=$(cd "$ROOT/../dist" && pwd)
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-1704067200}

fail() { echo "FAIL: $*" >&2; exit 1; }

pick_jdk17() {
  local c v
  for c in "${JAVA_HOME:-}" "$HOME/jdk-17.0.13+11"; do
    [[ -n "$c" && -x "$c/bin/javac" && -x "$c/bin/java" ]] || continue
    v=$("$c/bin/java" -version 2>&1 | awk -F'"' '/version/ {print $2}' | cut -d. -f1 || true)
    if [[ "$v" =~ ^[0-9]+$ ]] && (( v >= 17 )); then
      printf '%s\n' "$c"
      return 0
    fi
  done
  return 1
}
JDK=$(pick_jdk17) || fail "D8 需要 Java 17；请设置 JAVA_HOME 或安装 JDK 17"

ver() { sed -n "s/^$1=//p" "$ROOT/version.properties" | tr -d '\r'; }
VERSION_CODE=$(ver versionCode)
VERSION_NAME=$(ver versionName)
[[ "$VERSION_CODE" =~ ^[0-9]+$ ]] || fail "version.properties: versionCode 非数字"
[[ -n "$VERSION_NAME" ]] || fail "version.properties: versionName 为空"
APK=$OUT/eg-obsidian-module-$VERSION_NAME.apk

# ---- 依赖清单（参与打包 / 编译的外部 jar、AAR）----
EGM_AAR=$ROOT/libs/egm-0.7.0.aar
KOTLIN_STDLIB=$ROOT/libs/kotlin-stdlib-2.4.20.jar
KOTLIN_REFLECT=$ROOT/libs/kotlin-reflect-2.4.20.jar
EGLC_SO=$ROOT/libs/libeglc_jni.so
LIBXPOSED_API=$ROOT/libs/libxposed-api-102.jar

for f in "$EGM_AAR" "$KOTLIN_STDLIB" "$KOTLIN_REFLECT" "$EGLC_SO" "$LIBXPOSED_API"; do
  [[ -f "$f" ]] || fail "缺少依赖: $f"
done

rm -rf "$ROOT/build"
rm -f "$APK"
mkdir -p "$ROOT/build/classes" "$ROOT/build/r8" "$ROOT/build/stage" "$ROOT/build/egm" "$OUT"

# ---- 解压 EGM AAR（校验官方发布集 SHA-256）----
EGM_EXPECTED_SHA256=3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07
EGM_ACTUAL_SHA256=$(sha256sum "$EGM_AAR" | awk '{print $1}')
[[ "$EGM_ACTUAL_SHA256" == "$EGM_EXPECTED_SHA256" ]] || fail "EGM AAR SHA-256 与官方 0.7.0 不一致: $EGM_ACTUAL_SHA256"
echo "[build] 解压 EGM AAR: $EGM_AAR (sha256 verified)"
unzip -q -o "$EGM_AAR" -d "$ROOT/build/egm"
EGM_CLASSES=$ROOT/build/egm/classes.jar
EGM_SO=$ROOT/build/egm/jni/arm64-v8a/libegm_jni.so
[[ -f "$EGM_CLASSES" ]] || fail "EGM AAR 内缺少 classes.jar"
[[ -f "$EGM_SO" ]] || fail "EGM AAR 内缺少 jni/arm64-v8a/libegm_jni.so"

echo "[build] 参与构建的依赖:"
echo "        EGM AAR   : $EGM_AAR (classes.jar + libegm_jni.so)"
echo "        Kotlin std: $KOTLIN_STDLIB"
echo "        Kotlin refl: $KOTLIN_REFLECT"
echo "        EGLC JNI  : $EGLC_SO"
echo "        libxposed : $LIBXPOSED_API (仅编译依赖，不打入 APK)"

# 构建时注入版本：BuildInfo 由 version.properties 生成
cat > "$ROOT/src/io/github/elegantgeek/egobsidian/BuildInfo.java" <<EOF
package io.github.elegantgeek.egobsidian;

/** 构建时由 build.sh 从 version.properties 生成，请勿手改。 */
final class BuildInfo {
    static final String VERSION_NAME = "$VERSION_NAME";
    static final int VERSION_CODE = $VERSION_CODE;

    private BuildInfo() {
    }
}
EOF

# 由 JS 源生成桥注入脚本 HeadScript.java（注入源默认顶层 ../js/，可用 EG_JS_SRC 覆盖）
EG_JS_SRC=${EG_JS_SRC:-$ROOT/../js/eg_obsidian_inject.js}
[[ -f "$EG_JS_SRC" ]] || fail "缺少注入 JS: $EG_JS_SRC"
python3 "$ROOT/tools/gen_headscript.py" \
  "$EG_JS_SRC" \
  "$ROOT/src/io/github/elegantgeek/egobsidian/HeadScript.java"

# Kotlin 编译器依赖（优先 KOTLIN_COMPILER_CP，否则从 Gradle 缓存查找）
GRADLE_MODULES=${GRADLE_MODULES:-$HOME/.gradle/caches/modules-2/files-2.1}
find_jar() {
  local rel=$1 p
  p=$(find "$GRADLE_MODULES/$rel" -name '*.jar' 2>/dev/null | head -1 || true)
  [[ -n "$p" ]] || fail "缺少 Kotlin 编译器依赖: $rel（可通过 KOTLIN_COMPILER_CP 指定）"
  printf '%s\n' "$p"
}
if [[ -n "${KOTLIN_COMPILER_CP:-}" ]]; then
  KT_COMPILER_CP=$KOTLIN_COMPILER_CP
else
  KT_COMPILER=${KOTLIN_COMPILER_JAR:-$(find_jar org.jetbrains.kotlin/kotlin-compiler-embeddable/2.4.20)}
  KT_SCRIPT_RUNTIME=$(find_jar org.jetbrains.kotlin/kotlin-script-runtime/2.4.20)
  KT_TROVE4J=$(find_jar org.jetbrains.intellij.deps/trove4j)
  KT_COROUTINES=$(find_jar org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.11.0)
  KT_ANNOTATIONS=$(find_jar org.jetbrains/annotations/23.0.0)
  KT_COMPILER_CP="$KT_COMPILER:$KOTLIN_STDLIB:$KOTLIN_REFLECT:$KT_SCRIPT_RUNTIME:$KT_TROVE4J:$KT_COROUTINES:$KT_ANNOTATIONS"
fi

echo "[build] Kotlin 工具持有类编译"
"$JDK/bin/java" -cp "$KT_COMPILER_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 1.8 \
  -Xjava-source-roots="$ROOT/src" \
  -classpath "$ANDROID_JAR:$EGM_CLASSES:$KOTLIN_STDLIB:$LIBXPOSED_API" \
  -d "$ROOT/build/classes" \
  "$ROOT"/src/io/github/elegantgeek/egobsidian/*.kt

find "$ROOT/src" -name '*.java' | sort > "$ROOT/build/sources.txt"

echo "[build] javac 编译"
"$JDK/bin/javac" -encoding UTF-8 --release 8 -parameters \
  -classpath "$ROOT/build/classes:$ANDROID_JAR:$LIBXPOSED_API:$EGM_CLASSES:$KOTLIN_STDLIB:$KOTLIN_REFLECT" \
  -d "$ROOT/build/classes" \
  @"$ROOT/build/sources.txt"

( cd "$ROOT/build/classes" && "$JDK/bin/jar" cf "$ROOT/build/program.jar" io )

# D8 转 dex（不做 R8 全量压缩）；min-api 26 原生支持 multidex。
"$JDK/bin/java" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --release --min-api 26 \
  --output "$ROOT/build/r8" \
  "$ROOT/build/program.jar" \
  "$EGM_CLASSES" \
  "$KOTLIN_STDLIB" \
  "$KOTLIN_REFLECT"

ls "$ROOT/build/r8"/classes*.dex > "$ROOT/build/dex.list" || fail "D8 没有产出 classes*.dex"
[[ -f "$ROOT/build/r8/classes.dex" ]] || fail "D8 没有产出主 classes.dex"
echo "[build] D8 dex 产物: $(tr '\n' ' ' < "$ROOT/build/dex.list")"

"$BT/aapt2" compile --dir "$ROOT/res" -o "$ROOT/build/res.zip"
"$BT/aapt2" link -o "$ROOT/build/base.apk" \
  --manifest "$ROOT/AndroidManifest.xml" \
  -I "$ANDROID_JAR" \
  --min-sdk-version 26 \
  --target-sdk-version 35 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  "$ROOT/build/res.zip"

cp "$ROOT/build/base.apk" "$ROOT/build/unsigned.apk"

# stage：全部 classes*.dex 放入 APK 根目录；EGM native 库放入 lib/arm64-v8a/。
cp "$ROOT/build/r8"/classes*.dex "$ROOT/build/stage/"
mkdir -p "$ROOT/build/stage/lib/arm64-v8a"
cp "$EGM_SO" "$ROOT/build/stage/lib/arm64-v8a/libegm_jni.so"
cp "$EGLC_SO" "$ROOT/build/stage/lib/arm64-v8a/libeglc_jni.so"
mkdir -p "$ROOT/build/stage/META-INF/xposed"
cp -R "$ROOT/resources/META-INF/xposed/." "$ROOT/build/stage/META-INF/xposed/"
# kotlin-reflect 的 ServiceLoader 清单必须原样放进 APK
mkdir -p "$ROOT/build/stage/META-INF/services"
unzip -q -j -o "$KOTLIN_REFLECT" 'META-INF/services/*' -d "$ROOT/build/stage/META-INF/services"
# kotlin-stdlib 的 *.kotlin_builtins 元数据（只保留元数据，不复制 class）
while IFS= read -r entry; do
  mkdir -p "$ROOT/build/stage/$(dirname "$entry")"
  unzip -p "$KOTLIN_STDLIB" "$entry" > "$ROOT/build/stage/$entry"
done < <(unzip -Z1 "$KOTLIN_STDLIB" | grep '\.kotlin_builtins$')

find "$ROOT/build/stage" -exec touch -d "@$SOURCE_DATE_EPOCH" {} +
( cd "$ROOT/build/stage" && zip -q -9 -D -X -r "$ROOT/build/unsigned.apk" classes*.dex META-INF/xposed META-INF/services kotlin )
# .so 以 STORED（不压缩）写入 APK 并页对齐，供 LSPosed LspModuleClassLoader dlopen。
( cd "$ROOT/build/stage" && zip -q -0 -D -X "$ROOT/build/unsigned.apk" lib/arm64-v8a/libegm_jni.so lib/arm64-v8a/libeglc_jni.so )

"$BT/zipalign" -f -P 16 4 "$ROOT/build/unsigned.apk" "$ROOT/build/aligned.apk"

# ---- Keystore（缺失则生成 JKS；签名材料位于仓库外的 $SIGN_DIR，不入库）----
SIGN_DIR="${EGOBSIDIAN_SIGNING_DIR:-$HOME/.egobsidian-signing}"
KS="$SIGN_DIR/egobsidian.jks"
mkdir -p "$SIGN_DIR"
chmod 700 "$SIGN_DIR" 2>/dev/null || true
if [[ -f "$SIGN_DIR/keystore.properties" ]]; then
  # shellcheck disable=SC1091
  source "$SIGN_DIR/keystore.properties"
fi
[[ -n "${KEY_STORE_PASSWORD:-}" ]] || fail "缺少签名配置: $SIGN_DIR/keystore.properties（或设置 EGOBSIDIAN_SIGNING_DIR）"
if [[ ! -f "$KS" ]]; then
  echo "[build] 生成签名密钥库: $KS"
  "$JDK/bin/keytool" -genkeypair -v -keyalg RSA -keysize 2048 -validity 10950 \
    -keystore "$KS" -storepass "${KEY_STORE_PASSWORD:-}" -keypass "${KEY_KEY_PASSWORD:-}" \
    -alias "${KEY_ALIAS:-egobsidian}" -dname "CN=EG Obsidian, O=ElegantGeek, L=CQ, C=CN"  # 历史证书 DN 保留旧名，保证签名与覆盖安装兼容，不重新生成证书
fi

"$BT/apksigner" sign \
  --ks "$KS" \
  --ks-key-alias "${KEY_ALIAS:-egobsidian}" \
  --ks-pass "pass:${KEY_STORE_PASSWORD:-}" \
  --key-pass "pass:${KEY_KEY_PASSWORD:-}" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --v4-signing-enabled false \
  --out "$APK" \
  "$ROOT/build/aligned.apk"

"$BT/apksigner" verify --verbose "$APK" >/dev/null || fail "APK 签名校验失败"
"$BT/aapt2" dump badging "$APK" | head -5
ls -l "$APK"
echo "built: $APK"
