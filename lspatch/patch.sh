#!/usr/bin/env bash
#
# EGObsidian v0.1.0 — LSPatch 免 root 打包流水线
#
# 把 LSPosed 模块 APK 嵌入官方 Obsidian APK，输出可直接侧载的 LSPatch 修补版 APK。
# 维护分支：https://github.com/JingMatrix/LSPatch （上游 LSPosed/LSPatch 已停更）
#   工具 jar 不入库，默认放 $HOME/.egobsidian-tools/lspatch.jar（稳定通道 v1.2-487 release，class 文件版本 65，必须用 JDK 21 运行）；
#   API_CODE 102，现代 libxposed 模块与 legacy de.robv 模块均可加载。
#   更新的 CI canary 见 https://github.com/JingMatrix/LSPatch/releases（canary-492，core 2.2）。
#
# 用法：
#   ./patch.sh [模块APK] [输出APK]
#
# 默认值（可用环境变量覆盖）：
#   BASE_APK    原始 Obsidian 安装包（只读，绝不改写）
#               ../../../obsidian_research/obsidian_installed.apk
#   MODULE_APK  模块 APK（默认 $ROOT/dist/eg-obsidian-module-0.1.0.apk）
#   OUT_APK     输出 APK（默认 $ROOT/dist/eg-obsidian-lspatch-0.1.0.apk）
#   LSPATCH_JAR LSPatch CLI 工具 jar（默认 $HOME/.egobsidian-tools/lspatch.jar；工具不入库，不自动下载）
#
# 示例：
#   ./patch.sh
#   ./patch.sh ../dist/eg-obsidian-module-0.1.0.apk ../dist/eg-obsidian-lspatch-0.1.0.apk
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# ---- 默认路径 -------------------------------------------------------------
DEFAULT_BASE="${OBSIDIAN_BASE_APK:-$ROOT_DIR/../obsidian_research/obsidian_installed.apk}"
DEFAULT_MODULE="$ROOT_DIR/dist/eg-obsidian-module-0.1.0.apk"
DEFAULT_OUT="$ROOT_DIR/dist/eg-obsidian-lspatch-0.1.0.apk"

BASE_APK="${BASE_APK:-$DEFAULT_BASE}"
MODULE_APK="${MODULE_APK:-${1:-$DEFAULT_MODULE}}"
OUT_APK="${OUT_APK:-${2:-$DEFAULT_OUT}}"

LSPATCH_JAR="${LSPATCH_JAR:-$HOME/.egobsidian-tools/lspatch.jar}"

# ---- 工具定位 -------------------------------------------------------------
pick_java() {
  local candidates=(
    "$HOME/rh/jdk/jdk-21.0.13+9/bin/java"
    "$HOME/tools/jdk-21.0.13.1+2/bin/java"
    "$HOME/egui-build/jdk21/bin/java"
    java
  )
  for c in "${candidates[@]}"; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then
      local ver
      ver="$("$c" -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+)(\.[0-9]+)?.*/\1/')"
      if [ "${ver:-0}" -ge 21 ] 2>/dev/null; then echo "$c"; return 0; fi
    fi
  done
  echo "ERROR: 需要 JDK 21 运行 LSPatch v1.2-487（class 65），当前未找到。" >&2
  exit 1
}

BUILD_TOOLS_CANDIDATES=(
  "$HOME/android-sdk/build-tools/37.0.0"
  "$HOME/android-sdk/build-tools/36.0.0"
  "$HOME/android-sdk/build-tools/35.0.0"
)
for bt in "${BUILD_TOOLS_CANDIDATES[@]}"; do
  if [ -x "$bt/apksigner" ]; then BT_DIR="$bt"; break; fi
done
BT_DIR="${BT_DIR:-$HOME/android-sdk/build-tools/37.0.0}"
APKSIGNER="$BT_DIR/apksigner"
AAPT="$BT_DIR/aapt"

JAVA_BIN="$(pick_java)"

echo "==> LSPatch 打包参数"
echo "    基底 APK : $BASE_APK"
echo "    模块 APK : $MODULE_APK"
echo "    输出 APK : $OUT_APK"
echo "    Java     : $JAVA_BIN"
echo "    工具链   : $BT_DIR"

# ---- 前置校验 -------------------------------------------------------------
if [ ! -f "$LSPATCH_JAR" ]; then
  echo "ERROR: 缺少 LSPatch 工具 jar: $LSPATCH_JAR" >&2
  echo "       请手动从 https://github.com/JingMatrix/LSPatch/releases 下载 v1.2-487 的 lspatch.jar 放到 $HOME/.egobsidian-tools/（或设置 LSPATCH_JAR=/path/to/lspatch.jar）；本脚本不自动下载。" >&2
  exit 1
fi
[ -f "$BASE_APK" ]   || { echo "ERROR: 基底 APK 不存在: $BASE_APK" >&2; exit 1; }
[ -f "$MODULE_APK" ] || { echo "ERROR: 模块 APK 不存在: $MODULE_APK（等待并行产物）" >&2; exit 1; }
[ -x "$APKSIGNER" ]  || { echo "ERROR: 缺少 apksigner: $APKSIGNER" >&2; exit 1; }

mkdir -p "$(dirname "$OUT_APK")"

WORK_DIR="$(mktemp -d -t lspatch-egobsidian-XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

# ---- 1. 调 LSPatch CLI 嵌入模块 ------------------------------------------
echo "==> 运行 LSPatch CLI …"
"$JAVA_BIN" -jar "$LSPATCH_JAR" -v -f \
  -m "$MODULE_APK" \
  -o "$WORK_DIR" \
  "$BASE_APK"

# CLI 输出文件名形如 <基底名>-<版本号>-lspatched.apk（487 / 492 …）
PATCHED="$(ls -1 "$WORK_DIR"/*-lspatched.apk 2>/dev/null | head -1 || true)"
[ -n "$PATCHED" ] || { echo "ERROR: LSPatch 未产出 APK（$WORK_DIR 下无 *-lspatched.apk）" >&2; exit 1; }

cp "$PATCHED" "$OUT_APK"
echo "==> 产物已复制: $OUT_APK"

# ---- 2. 校验产物 ----------------------------------------------------------
echo "==> 校验签名 / badging / 嵌入模块 …"

echo "-- apksigner verify --"
"$APKSIGNER" verify -v "$OUT_APK"

echo "-- badging --"
"$AAPT" dump badging "$OUT_APK" 2>/dev/null | grep -E "^package:|sdkVersion:|targetSdkVersion:|native-code:" || true

echo "-- 包内 lspatch 资产 --"
unzip -l "$OUT_APK" | grep -E "assets/lspatch/(loader.dex|origin.apk|modules/|so/)" || true

EMBEDDED_MODULE="$(unzip -l "$OUT_APK" | awk '/assets\/lspatch\/modules\// {print $4}' | head -1 || true)"
[ -n "$EMBEDDED_MODULE" ] || { echo "ERROR: 产物中未发现嵌入模块 assets/lspatch/modules/*.apk" >&2; exit 1; }

echo "-- 嵌入模块完整性（SHA-256 与源模块比对）--"
EMBEDDED_SHA="$(unzip -p "$OUT_APK" "$EMBEDDED_MODULE" | sha256sum | awk '{print $1}')"
SOURCE_SHA="$(sha256sum "$MODULE_APK" | awk '{print $1}')"
echo "    源模块  : $SOURCE_SHA"
echo "    嵌入模块: $EMBEDDED_SHA"
[ "$EMBEDDED_SHA" = "$SOURCE_SHA" ] || { echo "ERROR: 嵌入模块与源模块不一致" >&2; exit 1; }

echo "-- 产物摘要 --"
OUT_SIZE="$(stat -c '%s' "$OUT_APK")"
OUT_SHA="$(sha256sum "$OUT_APK" | awk '{print $1}')"
echo "    文件: $OUT_APK"
echo "    大小: $OUT_SIZE 字节"
echo "    SHA-256: $OUT_SHA"

echo "==> 打包完成。安装前请阅读 EG-Obsidian/LSPATCH_NOTES.md（签名冲突需先卸载官方 Obsidian）。"
