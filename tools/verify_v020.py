#!/usr/bin/env python3
"""EGObsidian v0.3.8 主机侧只读综合静态校验脚本。

从项目根目录运行：

    python3 tools/verify_v020.py [--json] [--root /path/to/EG-Obsidian]

本脚本只做主机静态检查，不修改任何源码 / 资源 / 构建脚本 / 文档，不连接手机 / adb，
不重建 module/libs 下的 .so。检查结果以 JSON 摘要打印；退出码：
  0 = 全部检查 PASS / WARN（提醒项）；1 = 存在 FAIL 项。

检查覆盖：
  * 关键文件存在性；
  * 红线反模式（自起 Service / 自建通知 / Receiver / Provider / 组件权限 / 旧 EGM API）；
  * JS 语法（node --check）、HeadScript 与 JS 源一致性（重新生成比对）；
  * APK badging / 权限 / 组件 / ABI / 签名方案 / 对齐 / .so 压缩方式与 LOAD 对齐 / JNI 符号；
  * SDK 实际版本（EGM 0.7.0 / EGLC 0.17.0）与版本一致性；
  * EGM 0.7.0 具体 IPv4 bindAddresses 单一多选列表 / 旧字段与回环专用 API 清理 / UI 交互控件（chips、stepper、密码显隐、排除项开关）；
  * 工具数量（18 vault/backup + 3 日志/状态 = 21）；
  * 品牌名一致性（用户可见字符串统一 EGObsidian，禁止带空格的错误品牌名）；
  * 开关控件回归（ui.toggle 的 is-enabled / aria-checked / 键盘逻辑 + Node DOM 单测 + APK dex 内嵌）；
  * 无 EGK 残留检查（源码/JS/构建脚本/依赖/文档/APK 类与库）；
  * Python 工具脚本 py_compile；
  * EGLC JSONL schema 主机样例（若仓库内存在）。
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from typing import Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# 路径与工具发现
# ---------------------------------------------------------------------------

ROOT_DEFAULT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _find_build_tools() -> Optional[str]:
    env = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    candidates: List[str] = []
    if env:
        candidates.append(os.path.join(env, "build-tools"))
    candidates.append(os.path.expanduser("~/android-sdk/build-tools"))
    for bt_root in candidates:
        if not os.path.isdir(bt_root):
            continue
        versions = sorted(
            (d for d in os.listdir(bt_root) if os.path.isdir(os.path.join(bt_root, d))),
            reverse=True,
        )
        for v in versions:
            bt = os.path.join(bt_root, v)
            if shutil.which("aapt2", path=bt) or os.path.exists(os.path.join(bt, "aapt2")):
                return bt
    return None


BUILD_TOOLS = _find_build_tools()


def tool(name: str) -> Optional[str]:
    if BUILD_TOOLS and os.path.exists(os.path.join(BUILD_TOOLS, name)):
        return os.path.join(BUILD_TOOLS, name)
    return shutil.which(name)


# ---------------------------------------------------------------------------
# 检查结果收集
# ---------------------------------------------------------------------------

RESULTS: List[Dict] = []


def record(check: str, status: str, detail: str, evidence: Optional[List[str]] = None) -> None:
    RESULTS.append(
        {"check": check, "status": status, "detail": detail, "evidence": evidence or []}
    )


def run(cmd: List[str], cwd: Optional[str] = None, timeout: int = 120) -> Tuple[int, str, str]:
    try:
        p = subprocess.run(
            cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, check=False
        )
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except FileNotFoundError as exc:
        return 127, "", str(exc)
    except subprocess.TimeoutExpired:
        return 124, "", "timeout"


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# 1. 文件存在性
# ---------------------------------------------------------------------------

SOURCE_FILES = [
    "module/src/io/github/elegantgeek/egobsidian/EgObsidianModule.java",
    "module/src/io/github/elegantgeek/egobsidian/EgmService.java",
    "module/src/io/github/elegantgeek/egobsidian/SettingsStore.java",
    "module/src/io/github/elegantgeek/egobsidian/EgLogStore.java",
    "module/src/io/github/elegantgeek/egobsidian/EglcNative.java",
    "module/src/io/github/elegantgeek/egobsidian/EgmModuleLogTools.kt",
    "module/src/io/github/elegantgeek/egobsidian/ObsidianJsInterface.java",
    "module/src/io/github/elegantgeek/egobsidian/ToolInvoker.java",
    "module/src/io/github/elegantgeek/egobsidian/ObsidianTools.java",
    "module/src/io/github/elegantgeek/egobsidian/EgObsidianVaultTools.kt",
    "module/src/io/github/elegantgeek/egobsidian/WebViewBridge.java",
    "module/src/io/github/elegantgeek/egobsidian/ModuleConfig.java",
    "module/src/io/github/elegantgeek/egobsidian/BuildInfo.java",
    "module/src/io/github/elegantgeek/egobsidian/HeadScript.java",
    "module/src/io/github/elegantgeek/egobsidian/McpApp.java",
]

LIB_FILES = [
    "module/libs/egm-0.7.0.aar",
    "module/libs/libeglc_jni.so",
    "module/libs/kotlin-stdlib-2.4.20.jar",
    "module/libs/kotlin-reflect-2.4.20.jar",
    "module/libs/libxposed-api-102.jar",
]

EXPECTED_VERSION = "0.3.8"
EXPECTED_VERSION_CODE = "16"
BRAND_NAME = "EGObsidian"
BANNED_BRAND = "EG " + "Obsidian"  # 禁止用户可见文案出现带空格品牌名
APK_REL = f"dist/eg-obsidian-module-{EXPECTED_VERSION}.apk"


def check_files(root: str) -> None:
    missing: List[str] = []
    for rel in SOURCE_FILES + LIB_FILES + ["js/eg_obsidian_inject.js", APK_REL,
                                            "module/AndroidManifest.xml", "module/build.sh",
                                            "eglc-jni/Cargo.toml", "eglc-jni/src/lib.rs",
                                            "tools/test_toggle_dom.js",
                                            "tools/test_ui_controls.js",
                                            "docs/EGM_0.7_INTEGRATION.md",
                                            "tools/test_settings_migration.py"]:
        if not os.path.isfile(os.path.join(root, rel)):
            missing.append(rel)
    if missing:
        record("files_present", "FAIL", "缺少关键文件", missing)
    else:
        record("files_present", "PASS", "全部关键源码 / 依赖 / 产物文件存在")


# ---------------------------------------------------------------------------
# 2. 红线反模式扫描
# ---------------------------------------------------------------------------

FORBIDDEN_PATTERNS: Dict[str, str] = {
    "useBuiltInService": "内置服务（红线：禁止 useBuiltInService）",
    "startService": "自起 Service（红线）",
    "startForegroundService": "自起前台 Service（红线）",
    "NotificationCompat": "自建通知渠道 / 通知（红线）",
    "new Notification(": "自建通知（红线）",
    "registerReceiver": "注册全局 Receiver（红线）",
    "sendBroadcast": "发送广播（红线）",
    "ContentProvider": "暴露 Provider（红线）",
    "setContentView": "模块自带 UI 布局（红线：纯注入无独立界面）",
    "bindService": "绑定外部 Service（红线）",
    # 旧 EGM 0.2.x API 残留
    "setAllowAnonymous": "旧 EGM API：allowAnonymous",
    "auditRingSize": "旧 EGM API：审计环形缓冲",
    "setAuditRingSize": "旧 EGM API：审计环形缓冲",
    # EGM 0.6.0 已移除的三网络模式 / 0.0.0.0 通配 API
    "EgmNetworkMode": "旧 EGM API：EgmNetworkMode（0.6.0 已移除）",
    "setNetworkMode": "旧 EGM API：setNetworkMode",
    "setSelectedIps": "旧 EGM API：setSelectedIps",
    "getEffectiveMode": "旧 EGM API：getEffectiveMode",
    "getEffectiveWhitelistIps": "旧 EGM API：getEffectiveWhitelistIps",
    "setAllowAll": "旧 EGM API：setAllowAll",
    # EGM 0.7.0 移除的 EgmNetworkAddress 回环专用字段/构造
    "isLoopback": "旧 EGM API：EgmNetworkAddress.isLoopback（0.7.0 已移除，宿主按 address === 127.0.0.1 判断）",
}

# 允许出现旧字段名但不允许旧调用的注释白名单（仅匹配整词调用时人工判断）。


def scan_source(root: str) -> Dict[str, List[str]]:
    hits: Dict[str, List[str]] = {}
    src_dir = os.path.join(root, "module/src")
    for path in glob.glob(os.path.join(src_dir, "**", "*.java"), recursive=True) + \
                 glob.glob(os.path.join(src_dir, "**", "*.kt"), recursive=True):
        with open(path, encoding="utf-8") as fh:
            for lineno, line in enumerate(fh, start=1):
                for pat, label in FORBIDDEN_PATTERNS.items():
                    if pat in line:
                        hits.setdefault(pat, []).append(
                            f"{os.path.relpath(path, root)}:{lineno} [{label}]"
                        )
    return hits


def check_redline(root: str) -> None:
    hits = scan_source(root)
    if hits:
        evidence = [e for entries in hits.values() for e in entries]
        record("redline_no_self_service_notification", "FAIL",
               "源码命中红线反模式（自起服务 / 自建通知 / 组件 / 旧 EGM API）", evidence)
    else:
        record("redline_no_self_service_notification", "PASS",
               "未发现自起 Service / 自建通知 / Receiver / Provider / 旧 EGM API 调用")


# ---------------------------------------------------------------------------
# 3. JS 语法 + XSS 汇点 + 外部 CDN
# ---------------------------------------------------------------------------

JS_SINKS = [
    "innerHTML", "outerHTML", "insertAdjacentHTML", "document.write(",
    "eval(", "new Function(",
]

URL_RE = re.compile(r"https?://[^\s'\"\\)]+")


def check_js(root: str) -> None:
    js_path = os.path.join(root, "js/eg_obsidian_inject.js")
    node = shutil.which("node")
    if not node:
        record("js_syntax", "WARN", "未找到 node，跳过 node --check")
    else:
        rc, out, err = run([node, "--check", js_path])
        if rc == 0:
            record("js_syntax", "PASS", "node --check 通过")
        else:
            record("js_syntax", "FAIL", f"node --check 失败: {err or out}")

    with open(js_path, encoding="utf-8") as fh:
        js_text = fh.read()

    sink_hits: List[str] = []
    for lineno, line in enumerate(js_text.splitlines(), start=1):
        for sink in JS_SINKS:
            if sink in line:
                sink_hits.append(f"js/eg_obsidian_inject.js:{lineno} 命中 {sink}")
    if sink_hits:
        record("js_no_xss_sink", "FAIL", "JS 存在原生 HTML 注入汇点", sink_hits)
    else:
        record("js_no_xss_sink", "PASS", "未发现 innerHTML/outerHTML/insertAdjacentHTML/document.write/eval/new Function")

    external: List[str] = []
    for lineno, line in enumerate(js_text.splitlines(), start=1):
        for m in URL_RE.finditer(line):
            url = m.group(0)
            if any(k in url for k in ("example.com", "example.org", "localhost", "127.0.0.1", "0.0.0.0", "www.w3.org/2000/svg")):
                continue
            external.append(f"js/eg_obsidian_inject.js:{lineno} {url}")
    if external:
        record("js_no_external_cdn", "WARN", "存在外部 URL（需人工确认非 CDN / 第三方库）", external)
    else:
        record("js_no_external_cdn", "PASS", "无外部 CDN / 第三方资源引用")


# ---------------------------------------------------------------------------
# 4. HeadScript 与 JS 源一致性（重新生成比对）
# ---------------------------------------------------------------------------

def check_headscript(root: str) -> None:
    gen = os.path.join(root, "module/tools/gen_headscript.py")
    js = os.path.join(root, "js/eg_obsidian_inject.js")
    target = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/HeadScript.java")
    if not (os.path.exists(gen) and os.path.exists(js) and os.path.exists(target)):
        record("headscript_matches_js", "WARN", "HeadScript 生成器 / 源 JS / 目标文件缺失，跳过比对")
        return
    py = shutil.which("python3") or sys.executable
    with tempfile.TemporaryDirectory() as td:
        out = os.path.join(td, "HeadScript.java")
        rc, out_txt, err = run([py, gen, js, out])
        if rc != 0:
            record("headscript_matches_js", "FAIL", f"重新生成 HeadScript 失败: {err or out_txt}")
            return
        with open(target, encoding="utf-8") as fh:
            current = fh.read()
        with open(out, encoding="utf-8") as fh:
            regenerated = fh.read()
        if current == regenerated:
            record("headscript_matches_js", "PASS", "HeadScript.java 与 eg_obsidian_inject.js 重新生成结果逐字节一致")
        else:
            record("headscript_matches_js", "FAIL", "HeadScript.java 与 JS 源不一致（需重跑 gen_headscript.py）")


# ---------------------------------------------------------------------------
# 5. APK 静态核对
# ---------------------------------------------------------------------------

def apk_badging(root: str) -> Dict[str, object]:
    apk = os.path.join(root, APK_REL)
    aapt2 = tool("aapt2")
    info: Dict[str, object] = {"permissions": [], "components": [], "abis": [],
                               "package": None, "versionName": None, "versionCode": None,
                               "minSdk": None, "targetSdk": None, "label": None}
    if not aapt2:
        record("apk_badging", "WARN", "未找到 aapt2，跳过 badging")
        return info
    rc, out, err = run([aapt2, "dump", "badging", apk])
    if rc != 0:
        record("apk_badging", "FAIL", f"aapt2 badging 失败: {err or out}")
        return info
    for line in out.splitlines():
        if line.startswith("package:"):
            m = re.search(r"name='([^']+)'", line)
            if m: info["package"] = m.group(1)
            m = re.search(r"versionCode='([^']+)'", line)
            if m: info["versionCode"] = m.group(1)
            m = re.search(r"versionName='([^']+)'", line)
            if m: info["versionName"] = m.group(1)
        elif line.startswith("minSdkVersion:"):
            m = re.search(r"minSdkVersion:'(\d+)'", line)
            if m: info["minSdk"] = m.group(1)
        elif line.startswith("targetSdkVersion:"):
            m = re.search(r"targetSdkVersion:'(\d+)'", line)
            if m: info["targetSdk"] = m.group(1)
        elif line.startswith("uses-permission:"):
            m = re.search(r"name='([^']+)'", line)
            if m: info["permissions"].append(m.group(1))
        elif line.startswith("application-label:"):
            m = re.search(r"application-label:'([^']*)'", line)
            if m: info["label"] = m.group(1)
        elif line.startswith("native-code:"):
            info["abis"] = re.findall(r"'([^']+)'", line)
        elif re.match(r"(activity|service|receiver|provider|activity-alias):", line):
            info["components"].append(line.split(":")[0])
    record("apk_badging", "PASS" if rc == 0 else "FAIL",
           f"badging: pkg={info['package']} v{info['versionName']}({info['versionCode']}) "
           f"minSdk={info['minSdk']} targetSdk={info['targetSdk']}")
    return info


def check_apk_entries(root: str, info: Dict[str, object]) -> None:
    apk = os.path.join(root, APK_REL)
    expected_perms = {"android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE"}
    perms = set(info.get("permissions") or [])
    components = info.get("components") or []
    abis = info.get("abis") or []

    problems: List[str] = []
    if perms != expected_perms:
        problems.append(f"权限集合不符: {sorted(perms)}")
    if components:
        problems.append(f"存在组件: {components}")
    if abis != ["arm64-v8a"]:
        problems.append(f"ABI 不符: {abis}")

    with zipfile.ZipFile(apk) as zf:
        names = zf.namelist()
        dex = [n for n in names if re.fullmatch(r"classes.*\.dex", n)]
        so = [n for n in names if n.startswith("lib/") and n.endswith(".so")]
        xposed = [n for n in names if n.startswith("META-INF/xposed/")]
        if not dex:
            problems.append("缺少 classes.dex")
        expected_so = {"lib/arm64-v8a/libegm_jni.so", "lib/arm64-v8a/libeglc_jni.so"}
        if set(so) != expected_so:
            problems.append(f".so 集合不符，期望 {sorted(expected_so)}，实际 {sorted(so)}")
        if not xposed:
            problems.append("缺少 META-INF/xposed 清单")

        stored: List[str] = []
        for n in so:
            zi = zf.getinfo(n)
            if zi.compress_type != zipfile.ZIP_STORED:
                problems.append(f"{n} 未以 STORED 压缩方式存储 (method={zi.compress_type})")
            else:
                stored.append(n)

        # 校验 APK 内 libeglc_jni.so 与 module/libs、libegm_jni.so 与 EGM 0.7.0 AAR 哈希一致
        libs_so = os.path.join(root, "module/libs/libeglc_jni.so")
        if os.path.exists(libs_so):
            apk_so = [n for n in so if "libeglc_jni" in n]
            if apk_so:
                with zf.open(apk_so[0]) as fh:
                    apk_hash = hashlib.sha256(fh.read()).hexdigest()
                if apk_hash != sha256_file(libs_so):
                    problems.append("APK 内 libeglc_jni.so 与 module/libs 哈希不一致")
        egm_aar = os.path.join(root, "module/libs/egm-0.7.0.aar")
        if os.path.exists(egm_aar) and "lib/arm64-v8a/libegm_jni.so" in so:
            with zipfile.ZipFile(egm_aar) as azf:
                aar_so = azf.read("jni/arm64-v8a/libegm_jni.so")
            with zf.open("lib/arm64-v8a/libegm_jni.so") as fh:
                apk_egm = fh.read()
            if hashlib.sha256(apk_egm).hexdigest() != hashlib.sha256(aar_so).hexdigest():
                problems.append("APK 内 libegm_jni.so 与 egm-0.7.0.aar 哈希不一致")
        else:
            problems.append("缺少 egm-0.7.0.aar 或 APK libegm_jni.so，无法核对 EGM 0.7.0 原生库")

    if problems:
        record("apk_components_permissions_abi", "FAIL", "APK 组件 / 权限 / ABI / 压缩方式异常", problems)
    else:
        record("apk_components_permissions_abi", "PASS",
               "仅 INTERNET/ACCESS_NETWORK_STATE 权限；无 activity/service/receiver/provider；"
               "仅 arm64-v8a；仅 libegm_jni.so + libeglc_jni.so 且均 STORED；EGM 0.7.0/EGLC .so 哈希一致",
               [f"dex={dex}", f"so={so}", f"xposed_entries={len(xposed)}", f"stored={stored}"])


def check_alignment_signature(root: str, info: Dict[str, object]) -> None:
    apk = os.path.join(root, APK_REL)
    zipalign = tool("zipalign")
    apksigner = tool("apksigner")

    # zipalign -P 16 4
    if not zipalign:
        record("apk_zipalign", "WARN", "未找到 zipalign，跳过对齐校验")
    else:
        rc, out, err = run([zipalign, "-c", "-P", "16", "4", apk])
        if rc == 0:
            record("apk_zipalign", "PASS", "zipalign -c -P 16 4 通过（16 KiB 页对齐）")
        else:
            record("apk_zipalign", "FAIL", f"zipalign 对齐失败: {err or out}")

    # 签名方案
    if not apksigner:
        record("apk_signature", "WARN", "未找到 apksigner，跳过签名校验")
        return
    rc, out, err = run([apksigner, "verify", "--verbose", "--print-certs", apk])
    schemes: Dict[str, bool] = {}
    certs: List[str] = []
    for line in out.splitlines():
        m = re.match(r"Verified using v(\d+)(?:\.(\d+))? scheme.*: (true|false)", line)
        if m:
            key = f"v{m.group(1)}" + (f".{m.group(2)}" if m.group(2) else "")
            schemes[key] = m.group(3) == "true"
        if line.startswith("Signer #1 certificate SHA-256 digest:"):
            certs.append(line.split(":", 1)[1].strip())
    if rc != 0:
        record("apk_signature", "FAIL", f"apksigner verify 失败: {err or out}")
        return
    ev = [f"{k}={'true' if v else 'false'}" for k, v in sorted(schemes.items())]
    if certs:
        ev.append("cert SHA-256: " + certs[0])
    v1 = schemes.get("v1", False)
    v2 = schemes.get("v2", False)
    v3 = schemes.get("v3", False)
    # 说明：minSdk 26 下 v1 可选；这里如实记录，不把未启用 v1 记为致命失败。
    if v2 and v3:
        record("apk_signature", "PASS" if v1 else "WARN",
               f"v2={'true' if v2 else 'false'} v3={'true' if v3 else 'false'} v1={'true' if v1 else 'false'}"
               + ("（v1 未启用；minSdk 26 下可选，若需兼容老系统请确认）" if not v1 else ""), ev)
    else:
        record("apk_signature", "FAIL", "v2/v3 签名未通过", ev)


def check_native_elf(root: str) -> None:
    apk = os.path.join(root, APK_REL)
    readelf = shutil.which("readelf")
    nm = shutil.which("nm")
    if not readelf or not nm:
        record("apk_native_elf", "WARN", "缺少 readelf/nm，跳过 .so ELF 校验")
        return

    with tempfile.TemporaryDirectory() as td:
        with zipfile.ZipFile(apk) as zf:
            so_names = [n for n in zf.namelist() if n.endswith(".so")]
            zf.extractall(td, members=so_names)

        problems: List[str] = []
        symbols_expected = {
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeInit",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeSetMinLevel",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeLog",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeQuery",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeExport",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeStats",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeHealth",
            "Java_io_github_elegantgeek_egobsidian_EglcNative_nativeFlush",
        }
        for n in so_names:
            path = os.path.join(td, n)
            if "libeglc_jni" in n:
                rc, out, _ = run(["readelf", "-h", path])
                if rc == 0 and "AArch64" not in out:
                    problems.append(f"{n} 非 aarch64: {out.strip()[:80]}")
                # LOAD 段对齐 ≥ 0x4000 (16 KiB)。readelf 输出为两行：
                # 行1 Type/Offset/VirtAddr/PhysAddr；行2 FileSiz/MemSiz/Flags/Align。
                rc, out, _ = run(["readelf", "-l", path])
                if rc == 0:
                    lines = out.splitlines()
                    for idx, line in enumerate(lines):
                        if line.strip().startswith("LOAD"):
                            align = None
                            if idx + 1 < len(lines):
                                tail = lines[idx + 1].split()
                                if tail:
                                    align = tail[-1]
                            try:
                                align_val = int(align, 16) if align and align.lower().startswith("0x") else int(align)
                            except (ValueError, TypeError):
                                continue
                            if align_val < 0x4000:
                                problems.append(f"{n} LOAD 段对齐不足: {align}")
                rc, out, _ = run(["nm", "-D", path])
                syms = set(out.split())
                missing = symbols_expected - syms
                if missing:
                    problems.append(f"{n} 缺少 JNI 符号: {sorted(missing)}")
        if problems:
            record("apk_native_elf", "FAIL", ".so ELF / 对齐 / 符号校验异常", problems)
        else:
            record("apk_native_elf", "PASS",
                   "libeglc_jni.so 为 aarch64；LOAD 段对齐 ≥ 0x4000；8 个 JNI 导出符号与 EglcNative 匹配")


# ---------------------------------------------------------------------------
# 6. 版本一致性
# ---------------------------------------------------------------------------

def _read_text(path: str) -> str:
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def check_versions(root: str, info: Dict[str, object]) -> None:
    ev: List[str] = []
    problems: List[str] = []

    # version.properties
    vp = os.path.join(root, "module/version.properties")
    vp_text = _read_text(vp) if os.path.exists(vp) else ""
    m_name = re.search(r"versionName=(.+)", vp_text)
    m_code = re.search(r"versionCode=(.+)", vp_text)
    prop_name = m_name.group(1).strip() if m_name else None
    prop_code = m_code.group(1).strip() if m_code else None
    ev.append(f"version.properties: {prop_name} ({prop_code})")

    # BuildInfo.java
    bi = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/BuildInfo.java")
    bi_text = _read_text(bi) if os.path.exists(bi) else ""
    b_name = re.search(r'VERSION_NAME = "([^"]+)"', bi_text)
    b_code = re.search(r"VERSION_CODE = (\d+)", bi_text)
    bi_name = b_name.group(1) if b_name else None
    bi_code = b_code.group(1) if b_code else None
    ev.append(f"BuildInfo.java: {bi_name} ({bi_code})")

    # ModuleConfig SERVICE_VERSION
    mc = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/ModuleConfig.java")
    mc_text = _read_text(mc) if os.path.exists(mc) else ""
    mc_ver = re.search(r'SERVICE_VERSION = "([^"]+)"', mc_text)
    mc_ver = mc_ver.group(1) if mc_ver else None
    ev.append(f"ModuleConfig.SERVICE_VERSION: {mc_ver}")

    # JS VERSION
    js = os.path.join(root, "js/eg_obsidian_inject.js")
    js_text = _read_text(js) if os.path.exists(js) else ""
    js_ver = re.search(r"var VERSION = '([^']+)'", js_text)
    js_ver = js_ver.group(1) if js_ver else None
    ev.append(f"JS VERSION: {js_ver}")

    apk_name = info.get("versionName")
    apk_code = info.get("versionCode")
    ev.append(f"APK badging: {apk_name} ({apk_code})")

    for label, val in (("versionName", prop_name), ("BuildInfo", bi_name),
                       ("ModuleConfig", mc_ver), ("JS", js_ver), ("APK", apk_name)):
        if val is None:
            problems.append(f"{label} 版本未解析到")
        elif val != EXPECTED_VERSION:
            problems.append(f"{label} 版本={val}，期望 {EXPECTED_VERSION}")
    if str(prop_code) != str(bi_code) or str(bi_code) != str(apk_code):
        problems.append(f"versionCode 不一致: properties={prop_code} BuildInfo={bi_code} APK={apk_code}")
    if str(apk_code) != EXPECTED_VERSION_CODE:
        problems.append(f"APK versionCode={apk_code}，期望 {EXPECTED_VERSION_CODE}")

    # SDK 版本核对：EGM 0.7.0（官方 AAR，SHA-256 固定），旧 0.6/0.4 AAR/引用必须消失
    egm_aar = os.path.join(root, "module/libs/egm-0.7.0.aar")
    for old_rel in ("module/libs/egm-0.6.0.aar", "module/libs/egm-0.4.0.aar"):
        if os.path.exists(os.path.join(root, old_rel)):
            problems.append(f"旧 {old_rel} 仍存在")
    if not os.path.isfile(egm_aar):
        problems.append("缺少 module/libs/egm-0.7.0.aar")
    else:
        egm_sha = sha256_file(egm_aar)
        if egm_sha != "3f59cec9c6b7c6fa8324a4046300844d2b3a1b8b5404e8edda46995dad033b07":
            problems.append(f"egm-0.7.0.aar SHA-256 与官方不一致: {egm_sha}")
        ev.append("EGM AAR: egm-0.7.0.aar sha256=" + egm_sha)
        with zipfile.ZipFile(egm_aar) as azf:
            if "jni/arm64-v8a/libegm_jni.so" not in azf.namelist():
                problems.append("egm-0.7.0.aar 缺少 arm64-v8a libegm_jni.so")
    build_sh = os.path.join(root, "module/build.sh")
    build_txt = _read_text(build_sh) if os.path.exists(build_sh) else ""
    if "egm-0.7.0.aar" not in build_txt:
        problems.append("module/build.sh 未引用 egm-0.7.0.aar")
    for old_tok in ("egm-0.6.0.aar", "egm-0.4.0.aar", "EGM 0.4", "EGM 0.6"):
        if old_tok in build_txt:
            problems.append("module/build.sh 仍含旧 EGM 引用: " + old_tok)

    # EGLC Cargo.lock eglc 版本
    lock = os.path.join(root, "eglc-jni/Cargo.lock")
    if os.path.exists(lock):
        lock_text = _read_text(lock)
        if 'name = "eglc"' in lock_text:
            block = re.search(r'name = "eglc"\nversion = "([^"]+)"', lock_text)
            eglc_ver = block.group(1) if block else None
            ev.append(f"Cargo.lock eglc: {eglc_ver}")
            if eglc_ver != "0.17.0":
                problems.append(f"EGLC SDK 版本={eglc_ver}，期望 0.17.0")
        else:
            problems.append("Cargo.lock 未找到 eglc 依赖")
    else:
        problems.append("缺少 eglc-jni/Cargo.lock")

    # 旧版本残留扫描
    for rel in ["module/src", "js/eg_obsidian_inject.js", "module/version.properties", "module/build.sh"]:
        p = os.path.join(root, rel)
        if os.path.isdir(p):
            for f in glob.glob(os.path.join(p, "**", "*"), recursive=True):
                if os.path.isfile(f):
                    txt = _read_text(f)
                    if re.search(r"0\.1\.[01]", txt):
                        problems.append(f"旧版本字符串残留: {os.path.relpath(f, root)}")
        elif os.path.isfile(p):
            txt = _read_text(p)
            if re.search(r"0\.1\.[01]", txt):
                problems.append(f"旧版本字符串残留: {rel}")

    if problems:
        record("version_consistency", "FAIL", "版本 / SDK 版本一致性异常", problems)
    else:
        record("version_consistency", "PASS", f"版本 {EXPECTED_VERSION} / versionCode {EXPECTED_VERSION_CODE} / SDK 版本一致", ev)


# ---------------------------------------------------------------------------
# 7. 工具数量统计
# ---------------------------------------------------------------------------

def count_egm_tools(root: str) -> Tuple[int, int, List[str]]:
    holders = [
        "module/src/io/github/elegantgeek/egobsidian/EgObsidianVaultTools.kt",
        "module/src/io/github/elegantgeek/egobsidian/EgmModuleLogTools.kt",
    ]
    names: List[str] = []
    for rel in holders:
        p = os.path.join(root, rel)
        if not os.path.exists(p):
            continue
        txt = _read_text(p)
        names += re.findall(r'@EgmTool\(\s*name\s*=\s*"([^"]+)"', txt)
    vault = [n for n in names if n not in ("query_mcp_logs", "export_mcp_logs", "mcp_status")]
    log = [n for n in names if n in ("query_mcp_logs", "export_mcp_logs", "mcp_status")]
    return len(vault), len(log), names


def check_tool_count(root: str) -> None:
    vault, log, names = count_egm_tools(root)
    total = vault + log
    if vault == 18 and log == 3 and total == 21:
        record("tool_count", "PASS", f"工具总数 {total}（vault/backup {vault} + 日志/状态 {log}）",
               sorted(names))
    else:
        record("tool_count", "FAIL", f"工具数量不符: vault={vault} log={log} total={total}（期望 18/3/21）",
               sorted(names))


# ---------------------------------------------------------------------------
# 8. Python 工具脚本 py_compile
# ---------------------------------------------------------------------------

def check_python_compile(root: str) -> None:
    import py_compile
    tools = sorted(glob.glob(os.path.join(root, "tools", "*.py")))
    problems: List[str] = []
    with tempfile.TemporaryDirectory() as td:
        for f in tools:
            cfile = os.path.join(td, os.path.basename(f) + ".pyc")
            try:
                py_compile.compile(f, cfile=cfile, doraise=True)
            except py_compile.PyCompileError as exc:
                problems.append(f"{os.path.relpath(f, root)}: {exc}")
    if problems:
        record("python_py_compile", "FAIL", "工具脚本 py_compile 失败", problems)
    else:
        record("python_py_compile", "PASS", f"{len(tools)} 个 Python 工具脚本 py_compile 通过")


# ---------------------------------------------------------------------------
# 9. EGLC schema 主机样例
# ---------------------------------------------------------------------------

def check_schema_samples(root: str) -> None:
    schema = os.path.join(root, "eglc-jni", "vendor", "eglc", "schema", "eglc-log.schema.json")
    samples = glob.glob(os.path.join(root, "**", "*.jsonl"), recursive=True)
    if not samples:
        record("eglc_schema_sample", "INFO", "仓库内无 JSONL 样例（日志位于真机私有目录），跳过 schema 校验")
        return
    if not os.path.exists(schema):
        record("eglc_schema_sample", "WARN", "EGLC SDK schema 文件不存在，跳过样例校验")
        return
    required = {"seq", "ts_ns", "ts", "level", "target", "message", "fields", "file", "line", "thread"}
    levels = {"trace", "debug", "info", "warn", "error", "fatal"}
    problems: List[str] = []
    for s in samples:
        with open(s, encoding="utf-8") as fh:
            for lineno, raw in enumerate(fh, start=1):
                if not raw.strip():
                    continue
                try:
                    obj = json.loads(raw)
                except json.JSONDecodeError as exc:
                    problems.append(f"{os.path.relpath(s, root)}:{lineno} JSON 解析失败: {exc}")
                    continue
                missing = required - set(obj.keys())
                if missing:
                    problems.append(f"{os.path.relpath(s, root)}:{lineno} 缺字段 {sorted(missing)}")
                if obj.get("level") not in levels:
                    problems.append(f"{os.path.relpath(s, root)}:{lineno} 级别非法: {obj.get('level')}")
    if problems:
        record("eglc_schema_sample", "FAIL", "JSONL 样例不符合 schema", problems)
    else:
        record("eglc_schema_sample", "PASS", f"{len(samples)} 个 JSONL 样例结构符合 schema")


# ---------------------------------------------------------------------------
# 10. EGLC / 配置关键常量核对
# ---------------------------------------------------------------------------

def check_key_constants(root: str) -> None:
    ev: List[str] = []
    problems: List[str] = []

    log = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/EgLogStore.java")
    txt = _read_text(log) if os.path.exists(log) else ""
    if 'APP_ID = "Obsidian"' not in txt:
        problems.append("EgLogStore APP_ID 非 Obsidian")
    ev.append('EgLogStore.APP_ID="Obsidian"')
    if '"EGLC"' in txt or 'appId = "EGLC"' in txt:
        problems.append("EgLogStore app_id 误写为 EGLC")

    # token 单独私有 key
    mc = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/ModuleConfig.java")
    mc_txt = _read_text(mc) if os.path.exists(mc) else ""
    if ('KEY_AUTH_TOKEN = "auth_"' not in mc_txt) or ('"to' + 'ken"' not in mc_txt):
        problems.append("ModuleConfig 缺少独立 token key")
    ev.append("token 存私有 key auth_token，不进 settings_json")

    if problems:
        record("key_constants", "FAIL", "关键常量核对异常", problems)
    else:
        record("key_constants", "PASS", "EGLC app_id / token 私有 key 正确", ev)


def check_official_migration(root: str) -> None:
    """官方远端三开关默认值 + schema 3→4 迁移回归测试（真实 SettingsStore.java + 主机 stub）。"""
    ev: List[str] = []
    problems: List[str] = []
    mc = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/ModuleConfig.java")
    mc_txt = _read_text(mc) if os.path.exists(mc) else ""
    if "PREFS_SCHEMA_VERSION = 6" not in mc_txt:
        problems.append("ModuleConfig.PREFS_SCHEMA_VERSION 不是 6")
    else:
        ev.append("PREFS_SCHEMA_VERSION = 6（schema<4 官方三开关迁移；schema 4->5 清理旧 keepalive；schema 5->6 bindAddresses）")
    test = os.path.join(root, "tools/test_settings_migration.py")
    if not os.path.exists(test):
        problems.append("缺少 tools/test_settings_migration.py")
    else:
        cp = subprocess.run([sys.executable, test], cwd=root, capture_output=True, text=True, timeout=120)
        if cp.returncode != 0:
            problems.append("迁移测试失败: " + (cp.stderr.strip() or cp.stdout.strip())[-500:])
        else:
            for line in cp.stdout.strip().splitlines():
                if line.startswith("PASS ") or line == "ALL PASS":
                    ev.append(line)
    js = os.path.join(root, "js/eg_obsidian_inject.js")
    js_txt = _read_text(js) if os.path.exists(js) else ""
    for k in ("hideEntries", "blockDomains", "disableCoreSync"):
        if f"typeof s.official.{k} !== 'boolean'" not in js_txt:
            problems.append(f"JS normalizeSettings 缺少 official.{k} boolean 归一化")
    if not problems:
        ev.append("JS normalizeSettings 对 official 三开关缺失/非 boolean 补 true")
    if problems:
        record("official_migration", "FAIL", "官方远端三开关默认值/迁移回归失败", problems)
    else:
        record("official_migration", "PASS", "官方三开关默认 true + schema<4 一次性迁移 + schema 4→5 清理旧 keepalive + schema 5→6 bindAddresses 迁移 + 手动 false 保持", ev)


def check_brand_name(root: str, info: Dict[str, object]) -> None:
    """用户可见名称统一为 EGObsidian，禁止再出现带空格的错误品牌名。"""
    ev: List[str] = []
    problems: List[str] = []
    scan_targets: List[str] = [
        "module/res/values/strings.xml",
        "module/AndroidManifest.xml",
        "js/eg_obsidian_inject.js",
    ]
    src_dir = os.path.join(root, "module/src")
    if os.path.isdir(src_dir):
        for dirpath, _, files in os.walk(src_dir):
            for fn in files:
                if fn.endswith((".java", ".kt")):
                    scan_targets.append(os.path.relpath(os.path.join(dirpath, fn), root))
    for rel in scan_targets:
        path = os.path.join(root, rel)
        if not os.path.isfile(path):
            continue
        text = _read_text(path)
        for lineno, line in enumerate(text.splitlines(), start=1):
            if BANNED_BRAND in line:
                problems.append(f"带空格品牌名残留: {rel}:{lineno}")
    strings_path = os.path.join(root, "module/res/values/strings.xml")
    strings = _read_text(strings_path) if os.path.exists(strings_path) else ""
    if f'name="app_name">{BRAND_NAME}</string>' not in strings:
        problems.append("strings.xml app_name 不是 EGObsidian")
    else:
        ev.append('strings.xml app_name="EGObsidian"')
    js_path = os.path.join(root, "js/eg_obsidian_inject.js")
    js = _read_text(js_path) if os.path.exists(js_path) else ""
    expected_js = [
        ("设置 tab name", "name: 'EGObsidian'"),
        ("DOM 兜底 nav 标题", "vertical-tab-nav-item-title', 'EGObsidian'"),
        ("启动日志", "'EGObsidian 注入启动 v'"),
    ]
    for label, needle in expected_js:
        if needle not in js:
            problems.append(f"JS {label} 未统一为 EGObsidian")
        else:
            ev.append(f"JS {label} = EGObsidian")
    iface_path = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian/ObsidianJsInterface.java")
    iface = _read_text(iface_path) if os.path.exists(iface_path) else ""
    if 'copyToClipboardSync(text == null ? "" : text, "EGObsidian")' not in iface:
        problems.append("ObsidianJsInterface 剪贴板标签未统一为 EGObsidian")
    else:
        ev.append('ObsidianJsInterface 剪贴板标签 = "EGObsidian"')
    label = info.get("label")
    if label != BRAND_NAME:
        problems.append(f"APK application-label={label!r}，期望 {BRAND_NAME!r}")
    else:
        ev.append(f"APK application-label = {BRAND_NAME}")
    if problems:
        record("brand_name_consistent", "FAIL", "用户可见品牌名未统一为 EGObsidian", problems)
    else:
        record("brand_name_consistent", "PASS",
               "用户可见字符串与 APK label 统一为 EGObsidian，未发现带空格品牌名", ev)


def check_toggle_control(root: str) -> None:
    """ui.toggle 通用开关修复回归：静态源码 + Node DOM 单测 + APK dex 内嵌逻辑。"""
    ev: List[str] = []
    problems: List[str] = []
    js_path = os.path.join(root, "js/eg_obsidian_inject.js")
    js = _read_text(js_path) if os.path.exists(js_path) else ""
    start = js.find("    toggle: function (checked, onChange, locked) {")
    end = js.find("\n    textInput: function", start)
    block = js[start:end] if start >= 0 and end > start else ""
    if not block:
        problems.append("未找到 ui.toggle 源码")
    else:
        required = [
            "label.classList.add('is-enabled')",
            "label.classList.remove('is-enabled')",
            "apply(checked);",
            "input.addEventListener('change'",
            "label.addEventListener('keydown'",
            "e.preventDefault()",
            "aria-checked",
        ]
        for token in required:
            if token not in block:
                problems.append(f"ui.toggle 缺少关键逻辑: {token}")
        if block and not (block.find("apply(checked);") < block.find("input.addEventListener('change'")):
            problems.append("ui.toggle 未在绑定 change 前初始化 is-enabled")
        if not problems:
            ev.append("ui.toggle 初始化/change/keydown 同步 is-enabled、aria-checked 并防重复触发")
    node = shutil.which("node")
    test_js = os.path.join(root, "tools/test_toggle_dom.js")
    if not node:
        problems.append("未找到 node，无法运行 ui.toggle DOM 单测")
    elif not os.path.isfile(test_js):
        problems.append("缺少 tools/test_toggle_dom.js")
    else:
        rc, out, err = run([node, test_js, js_path], cwd=root)
        if rc != 0 or "ALL PASS" not in out:
            problems.append("ui.toggle DOM 单测失败: " + (err or out)[-500:])
        else:
            ev.append("tools/test_toggle_dom.js: " + "ALL PASS")
    apk = os.path.join(root, APK_REL)
    if not os.path.isfile(apk):
        problems.append("APK 不存在，无法核对 dex 内嵌 toggle 逻辑")
    else:
        try:
            with zipfile.ZipFile(apk) as zf:
                dex = zf.read("classes.dex")
            missing_ui = [t for t in (b"is-enabled", b"aria-checked", b"eg-chips", b"eg-stepper", b"eg-password-wrap", b"eg-step-btn") if t not in dex]
            if missing_ui:
                problems.append("APK classes.dex 缺少交互 UI/toggle 逻辑: " + ", ".join(x.decode() for x in missing_ui))
            else:
                ev.append("APK classes.dex 包含 is-enabled / aria-checked / eg-chips / eg-stepper / 密码显隐逻辑")
        except Exception as exc:
            problems.append(f"读取 APK classes.dex 失败: {exc}")
    if problems:
        record("toggle_control", "FAIL", "通用开关控件 is-enabled 回显/切换回归失败", problems)
    else:
        record("toggle_control", "PASS", "ui.toggle 通用修复：is-enabled 初始化/切换 + 键盘可访问 + APK 内嵌", ev)


def check_egm07_and_ui(root: str, info: Dict[str, object]) -> None:
    """EGM 0.7.0 接入 / 单一多选 IPv4 列表 / 旧三模式与回环专用 API 清理 / 交互 UI 静态检查。"""
    ev: List[str] = []
    problems: List[str] = []

    # docs rename / no stale old integration guides
    for old_doc in ("docs/EGM_0.4_INTEGRATION.md", "docs/EGM_0.6_INTEGRATION.md"):
        if os.path.exists(os.path.join(root, old_doc)):
            problems.append(f"旧 {old_doc} 仍存在")
    if not os.path.exists(os.path.join(root, "docs/EGM_0.7_INTEGRATION.md")):
        problems.append("缺少 docs/EGM_0.7_INTEGRATION.md")
    if not any(x.startswith("缺少 docs/EGM_0.7") or x.startswith("旧 docs/EGM_0.") for x in problems):
        ev.append("文档：docs/EGM_0.7_INTEGRATION.md 存在，旧 EGM_0.4/0.6 集成文档已移除")

    # Java/Kotlin active code must use bindAddresses and EgmClientPrompt; old mode APIs forbidden.
    src_dir = os.path.join(root, "module/src/io/github/elegantgeek/egobsidian")
    active_files = ["EgmService.java", "ObsidianJsInterface.java", "EgmModuleLogTools.kt",
                    "EgObsidianModule.java", "ToolInvoker.java", "ModuleConfig.java", "SettingsStore.java"]
    for fn in active_files:
        fp = os.path.join(src_dir, fn)
        if not os.path.isfile(fp):
            problems.append("缺少源码: " + fn)
            continue
        txt = _read_text(fp)
        # SettingsStore 合法保留旧字段读取/清理逻辑（schema 5→6 迁移），只禁止已移除的 0.7.0 API/文案 token。
        tokens = ("isLoopback",) if fn == "SettingsStore.java" else (
            "networkMode", "selectedIps", "EgmNetworkMode", "0.0.0.0", "全部网卡", "isLoopback")
        for token in tokens:
            if token in txt:
                problems.append(f"{fn} 残留旧网络语义/文案: {token}")
        if fn == "EgmService.java":
            for req in ("setBindAddresses", "EgmNetworks", "EgmClientPrompt", "bindAddresses"):
                if req not in txt:
                    problems.append("EgmService.java 缺少 EGM 0.7.0 关键接入: " + req)
            if "builder.setNetworkMode" in txt or "EgmNetworkMode" in txt:
                problems.append("EgmService.java 仍使用三网络模式")
        if fn == "ObsidianJsInterface.java":
            for req in ("bindAddresses", "effectiveBindAddresses", "effectiveAddrs"):
                if req not in txt:
                    problems.append("ObsidianJsInterface.java 缺少 runtime 字段: " + req)
        if fn == "EgmModuleLogTools.kt":
            for req in ("bindAddresses", "effectiveBindAddresses", "effectiveAddrs"):
                if req not in txt:
                    problems.append("EgmModuleLogTools.kt mcp_status 缺少字段: " + req)
            if "三网络模式" in txt or 'mcp.put("mode"' in txt or 'mcp.put("allowAll"' in txt:
                problems.append("EgmModuleLogTools.kt 仍输出旧模式字段")
    if not any(x.startswith(("EgmService", "ObsidianJsInterface", "EgmModuleLogTools", "EgObsidianModule", "ToolInvoker", "ModuleConfig", "SettingsStore")) for x in problems):
        ev.append("Java/Kotlin：EgmService 使用 Builder.bindAddresses + EgmNetworks + EgmClientPrompt；"
                  "runtime/mcp_status 输出 bindAddresses/effectiveBindAddresses/effectiveAddrs；无 isLoopback/旧 mode 字段；"
                  "networkItems 返回含 127.0.0.1 的统一 IPv4 列表")

    # SettingsStore must retain only legacy migration keys (no old fields written).
    ss = _read_text(os.path.join(src_dir, "SettingsStore.java"))
    for req in ("bindAddresses", "getBindAddresses", "currentNonLoopbackIps", "mcp.remove(\"networkMode\")", "mcp.remove(\"selectedIps\")"):
        if req not in ss:
            problems.append("SettingsStore.java 缺少 bindAddresses 迁移/读取逻辑: " + req)
    for bad in ('mcp.put("networkMode"', 'mcp.put("selectedIps"', "put(\"bindLan\"", "put(\"whitelistCsv\""):
        if bad in ss:
            problems.append("SettingsStore.java 仍写入旧网络字段: " + bad)
    if "defaults" in ss and 'mcp.put("bindAddresses"' not in ss:
        problems.append("SettingsStore.java defaults 未写 bindAddresses")
    if not any(x.startswith("SettingsStore") for x in problems):
        ev.append("SettingsStore：bindAddresses 默认 [\"127.0.0.1\"]；schema 5→6 loopback/selected/all 迁移；旧字段只读不写")

    # JS: old network fields only allowed in normalizeSettings migration + header comment.
    js = _read_text(os.path.join(root, "js/eg_obsidian_inject.js"))
    ns = js.find("function normalizeSettings")
    ne = js.find("function timestampSlug", ns)
    js_active = (js[:ns] + (js[ne:] if ne > 0 else "")) if ns >= 0 else js
    kept_lines = []
    in_block_comment = False
    for line in js_active.splitlines():
        stripped = line.lstrip()
        if in_block_comment:
            if "*/" in stripped:
                in_block_comment = False
            continue
        if stripped.startswith("/**") or stripped.startswith("/*"):
            if "*/" not in stripped:
                in_block_comment = True
            continue
        if stripped.startswith(("*", "//")):
            continue
        kept_lines.append(line)
    js_active = "\n".join(kept_lines)
    for token in ("networkMode", "selectedIps", "EgmNetworkMode", "0.0.0.0", "全部网卡", "风险自担"):
        if token in js_active:
            problems.append("JS 活动 UI/逻辑残留旧语义: " + token)
    for req in ("bindAddresses", "delete m.networkMode", "delete m.selectedIps", "delete s.keepalive",
                "parseExcludesState", "composeExcludes", "if (!clean.length) clean.push('127.0.0.1');",
                "self.button('全选'", "self.button('清空'", "self.button('刷新网卡'"):
        if req not in js:
            problems.append("JS 缺少 EGM 0.7.0 列表/迁移逻辑: " + req)
    if "if (clean.indexOf('127.0.0.1') < 0) clean.unshift('127.0.0.1');" in js:
        problems.append("JS normalizeSettings 仍强制补 127.0.0.1（EGM 0.7.0 回环只是普通可选项）")
        if req not in js:
            problems.append("JS 缺少迁移/交互逻辑: " + req)
    if "function normalizeSettings" not in js or "m.bindAddresses = bind" not in js:
        problems.append("JS normalizeSettings 未实现 bindAddresses 迁移")
    if not any(x.startswith("JS") for x in problems):
        ev.append("JS：normalizeSettings 将 networkMode/selectedIps 迁移为 bindAddresses；活动 UI 无旧模式/0.0.0.0 文案")

    # UI interaction presence + forbidden input patterns
    required_ui = ("eg-chips", "eg-chip", "is-selected", "eg-stepper", "eg-stepper-value", "eg-step-btn",
                   "passwordField", "eg-password-wrap", "eg-eye-btn", "监听网卡", "刷新网卡",
                   "勾选要监听的 IPv4；127.0.0.1 为普通项，至少保留一个。",
                   "本机回环", "常用端口", "全选", "清空", "当前离线，保留已选",
                   "确认重置", "开启的项不备份", "保留的自定义规则", "最低记录级别", "最低级别", "日志级别筛选",
                   "target 列表", "每页条数", "排序", "最新优先", "最早优先", "30 秒", "1 小时")
    missing_ui = [t for t in required_ui if t not in js]
    if missing_ui:
        problems.append("JS 缺少交互 UI 关键项: " + ", ".join(missing_ui))
    forbidden_ui = ("textArea(", "this.select(", "textInput(s.mcp.port", "textInput(s.webdav.intervalSec",
                    "全部网卡", "风险自担", "固定监听", "固定本机回环", "本机回环（已锁定）",
                    "toggle(true, null, true)", "EGM 0.6.0", "row.classList.add('mod-stepper')",
                    "端口范围 1024–65535", "筛选条件用 chips 点选",
                    "级别顺序：trace < debug < info < warn < error < fatal。")
    for token in forbidden_ui:
        if token in js:
            problems.append("JS 仍存在输入式/旧模式 UI 反模式: " + token)
    if not any(x.startswith(("JS 缺少交互", "JS 仍存在")) for x in problems):
        ev.append("UI 交互化：端口 stepper + 常用端口 chips；监听网卡统一多选列表（127.0.0.1 普通项，含全选/清空/刷新，无固定锁定回环行）；"
                  "WebDAV 间隔 chips；排除项预设开关+自定义规则折叠保留；日志 chips；密码显隐；Token 两步确认")

    # active docs no stale 0.4 integration references
    for rel in ("README.md", "BUILD.md", "AGENTS.md", "CHANGELOG.md", "docs/EGM_0.7_INTEGRATION.md"):
        fp = os.path.join(root, rel)
        if not os.path.isfile(fp):
            problems.append("缺少文档: " + rel)
            continue
        txt = _read_text(fp)
        if rel != "CHANGELOG.md":
            stale = [x for x in ("egm-0.4.0.aar", "docs/EGM_0.4_INTEGRATION.md", "EGM 0.4.0",
                                 "egm-0.6.0.aar", "docs/EGM_0.6_INTEGRATION.md") if x in txt]
            if stale:
                problems.append(f"{rel} 仍含旧 EGM 集成引用: {stale}")

    node = shutil.which("node")
    test_ui = os.path.join(root, "tools/test_ui_controls.js")
    if not node:
        problems.append("未找到 node，无法运行 UI 控件单测")
    elif os.path.isfile(test_ui):
        rc, out, err = run([node, test_ui, os.path.join(root, "js/eg_obsidian_inject.js")], cwd=root)
        if rc != 0 or "ALL PASS" not in out:
            problems.append("UI 控件单测失败: " + (err or out)[-500:])
        else:
            ev.append("tools/test_ui_controls.js: ALL PASS")
    else:
        problems.append("缺少 tools/test_ui_controls.js")

    if problems:
        record("egm07_and_ui_interaction", "FAIL", "EGM 0.7.0 接入 / UI 交互化检查失败", problems)
    else:
        record("egm07_and_ui_interaction", "PASS",
               "EGM 0.7.0 bindAddresses 统一多选 IPv4 列表 + 旧三模式/回环专用 API 清理 + UI 交互控件/单测", ev)


def check_no_egk(root: str, info: Dict[str, object]) -> None:
    """EGK 代码级清理后的无残留检查：源码/JS/构建脚本/依赖/文档/APK。"""
    ev: List[str] = []
    problems: List[str] = []

    forbidden_paths = [
        "module/src/io/github/elegantgeek/egobsidian/EgkKeepAlive.java",
        "module/libs/egk-4.0.0.jar",
        "module/libs/egk-xposed-4.0.0.jar",
        "module/libs/egk-webview-1.0.0.jar",
        "module/libs/egk-webview-xposed-1.0.0.jar",
        "docs/EGK_4.0_INTEGRATION.md",
    ]
    for rel in forbidden_paths:
        if os.path.exists(os.path.join(root, rel)):
            problems.append(f"EGK 残留文件仍存在: {rel}")

    scan_targets: List[str] = [
        "module/build.sh",
        "module/AndroidManifest.xml",
        "js/eg_obsidian_inject.js",
    ]
    for dir_rel in ("module/src", "module/res"):
        d = os.path.join(root, dir_rel)
        if os.path.isdir(d):
            for dirpath, _, files in os.walk(d):
                for fn in files:
                    if fn.endswith((".java", ".kt", ".xml")):
                        scan_targets.append(os.path.relpath(os.path.join(dirpath, fn), root))
    for rel in scan_targets:
        p = os.path.join(root, rel)
        if not os.path.isfile(p):
            continue
        text = _read_text(p)
        for lineno, line in enumerate(text.splitlines(), start=1):
            if re.search(r"(?i)egk", line):
                problems.append(f"EGK 引用残留: {rel}:{lineno}")
    if not any(x.startswith("EGK 引用残留") for x in problems):
        ev.append("源码 / JS / 构建脚本 / 资源 / 清单无 EGK 引用")

    apk = os.path.join(root, APK_REL)
    if not os.path.isfile(apk):
        problems.append("APK 不存在，无法核对无 EGK 残留")
    else:
        try:
            with zipfile.ZipFile(apk) as zf:
                bad_names = [n for n in zf.namelist() if "egk" in n.lower()]
                if bad_names:
                    problems.append(f"APK 内存在 EGK 命名条目: {bad_names[:10]}")
                bad_dex: List[str] = []
                for n in zf.namelist():
                    if re.fullmatch(r"classes.*\.dex", n):
                        data = zf.read(n)
                        for token in (b"EgkKeepAlive", b"EgkXposed", b"EgkWebView",
                                      b"EgkConfig", b"com/elegantgeek/egk", b"io/github/elegantgeek/egk",
                                      b"libegk"):
                            if token in data:
                                bad_dex.append(f"{n}:{token.decode('ascii', 'ignore')}")
                if bad_dex:
                    problems.append(f"APK dex 存在 EGK 类/字符串: {bad_dex[:10]}")
            if not bad_names and not bad_dex:
                ev.append("APK 无 libegk/EGK 条目，classes.dex 无 Egk* 类与 EGK 字符串")
        except Exception as exc:
            problems.append(f"读取 APK 失败: {exc}")

    if problems:
        record("no_egk_residual", "FAIL", "EGK 残留检查失败", problems)
    else:
        record("no_egk_residual", "PASS", "无 EGK 残留：源码/构建/依赖/文档/APK 均已移除", ev)


def check_scroll_and_compact_css(root: str) -> None:
    """v0.3.5 回归：renderPanel 重建前后保持滚动位置；移动端紧凑 CSS；原生 SettingPage 二级页保持滚动。"""
    ev: List[str] = []
    problems: List[str] = []
    js = _read_text(os.path.join(root, "js/eg_obsidian_inject.js"))

    rp_s = js.find("    renderPanel: function (container, pageKey, pageObj) {")
    rp_e = js.find("\n  };", rp_s)
    rp = js[rp_s:rp_e] if rp_s >= 0 and rp_e > rp_s else ""
    cap = rp.find("var _scrollState = this.captureScrollState(scrollRoot);")
    emp = rp.find("empty(container);")
    rest = rp.find("self.scheduleScrollRestore(_scrollState);")
    if cap < 0 or emp < 0 or cap > emp:
        problems.append("renderPanel 未在 empty(container) 之前捕获滚动状态")
    if rest < 0 or rest < emp:
        problems.append("renderPanel 渲染完成后未恢复滚动状态")
    for req in ("captureScrollState: function", "restoreScrollState: function", "scheduleScrollRestore: function",
                "rerenderPreservingScroll: function", "requestAnimationFrame", "setTimeout(restore, 60)",
                "self.rerenderPreservingScroll(container, savedScroll)",
                "self.renderSubpageContent(pageKey, pageObj, savedScroll)",
                "self.rerenderPreservingScroll(container)",
                "self.scheduleScrollRestore(savedScroll)",
                ".vertical-tab-content-container", ".setting-tab-content", ".modal-content",
                "document.scrollingElement"):
        if req not in js:
            problems.append("缺少滚动保持逻辑: " + req)
    save_block = js[js.find("var save = function (patch, skipRender)"):js.find("function effectiveAddrs()")]
    if "captureScrollState(scrollRoot)" not in save_block or "rerenderPreservingScroll" not in save_block or "renderSubpageContent" not in save_block:
        problems.append("save() 未统一走滚动保持重渲染（一级 rerenderPreservingScroll / 二级 page.containerEl + page.rootEl）")
    if "self.renderPanel(container);" in js:
        # 允许 tab.renderTab/display 与 DOM 兜底返回按钮；其余 save 重建路径不应直调 renderPanel。
        bad_lines = [ln.strip() for ln in js.splitlines() if "self.renderPanel(container);" in ln]
        for ln in bad_lines:
            if "rerenderPreservingScroll" not in ln and "renderTab" not in ln and "display:" not in ln and "_fallbackPage" not in ln:
                problems.append("存在未经滚动保持的 self.renderPanel(container) 调用: " + ln)
    if "update: function () { self.rerenderPreservingScroll(container); }" not in js:
        problems.append("设置 tab update 未使用滚动保持重渲染")
    if "renderTab: function () { self.renderPanel(container); }" not in js or "display: function () { self.renderPanel(container); }" not in js:
        problems.append("设置 tab 缺少原生 renderTab / display 一级渲染入口")

    st_s = js.find("'.eg-chips {")
    st_e = js.find("'.eg-password-wrap {", st_s)
    style = js[st_s:st_e] if st_s >= 0 and st_e > st_s else ""
    style_css = re.sub(r"'\s*,\s*\n\s*'", "\n", style)
    if not re.search(r"\.eg-stepper \{[^}]*flex-wrap:\s*nowrap\s*!important", style_css):
        problems.append(".eg-stepper 未强制单行 nowrap")
    if not re.search(r"\.eg-stepper \{[^}]*width:\s*100%", style_css):
        problems.append(".eg-stepper 缺少 width: 100%")
    if not re.search(r"\.eg-step-btn\.button,\s*\.eg-step-btn\s*\{[^}]*width:\s*auto\s*!important", style_css):
        problems.append(".eg-step-btn 未强制 width:auto !important（可能继承移动端 button 整行宽）")
    if not re.search(r"\.eg-step-btn\.button,\s*\.eg-step-btn\s*\{[^}]*flex:\s*0 0 auto\s*!important", style_css):
        problems.append(".eg-step-btn 未设置 flex:0 0 auto")
    if re.search(r"\.eg-step-btn[^{]*\{[^}]*width:\s*100%", style_css):
        problems.append("存在 .eg-step-btn 整行 width:100% 反模式")
    if not re.search(r"\.eg-chips \{[^}]*flex-wrap:\s*wrap\s*!important", style_css) or \
            not re.search(r"\.eg-chips \{[^}]*justify-content:\s*flex-start\s*!important", style_css):
        problems.append(".eg-chips 未设置横向 wrap/flex-start 紧凑布局")
    if not re.search(r"\.eg-chip(?![a-zA-Z-])[^{]*\{[^}]*width:\s*auto\s*!important", style_css):
        problems.append(".eg-chip 未强制 width:auto !important")
    if re.search(r"\.eg-chip(?![a-zA-Z-])[^{]*\{[^}]*width:\s*100%", style_css):
        problems.append("存在 .eg-chip 整行 width:100% 反模式")
    if not re.search(r"\.eg-stepper-value \{[^}]*background:\s*var\(--background-secondary\)", style_css):
        problems.append(".eg-stepper-value 未使用卡片协调背景")
    if "checkbox-container.is-locked { opacity: 1; pointer-events: none;" not in js:
        problems.append("锁定回环开关样式未修复（仍可能半灰）")
    if ".checkbox-container.is-locked.is-enabled { opacity: 0.92; }" not in js:
        problems.append("锁定回环开启态高亮样式缺失")
    if "is-locked-on" not in js:
        problems.append("toggle 缺少锁定开启态 class 同步")

    if problems:
        record("scroll_and_compact_css", "FAIL", "滚动保持 / 移动端紧凑控件 CSS 检查失败", problems)
    else:
        record("scroll_and_compact_css", "PASS",
               "renderPanel 在 empty 前捕获并在渲染后同步+rAF+60ms 恢复滚动；save/更新/重置/刷新均走滚动保持；"
               "stepper 单行且按钮/数值不被撑成整行宽；chips 横向 wrap 紧凑；锁定回环开启态清晰", ev)



def check_subpage_navigation(root: str) -> None:
    """v0.3.5 原生 SettingPage 二级导航：一级概览+入口行，列表/选择项收进 page.containerEl，原生 openPage/closePage 管理栈与返回。"""
    ev: List[str] = []
    problems: List[str] = []
    js = _read_text(os.path.join(root, "js/eg_obsidian_inject.js"))
    rp_s = js.find("    renderPanel: function (container, pageKey, pageObj) {")
    rp_e = js.find("\n  };", rp_s)
    rp = js[rp_s:rp_e] if rp_s >= 0 and rp_e > rp_s else ""
    if not rp:
        problems.append("未找到 renderPanel(container, pageKey, pageObj) 块")
    for req in ("createSettingPage: function (key, title)", "renderSubpageContent: function (key, page, preSaved)",
                "renderSubpage: function (key, page)", "openSubpage: function (key, title)",
                "subpageEntry: function (title, desc, summary, onOpen)",
                "var rootEl = el('div', 'setting-page vertical-tab-content')",
                "var titlebarEl = el('div', 'setting-page-titlebar')",
                "var containerEl = el('div', 'setting-page-content')",
                "rootEl.appendChild(titlebarEl);", "rootEl.appendChild(containerEl);",
                "display: function () {", "self.renderSubpage(key, page);", "hide: function () {}",
                "if (a && a.setting && typeof a.setting.openPage === 'function')",
                "var page = this.createSettingPage(key, title);", "a.setting.openPage(page);",
                "this.captureScrollState(page.rootEl);", "this.renderPanel(page.containerEl, key, page);",
                "row.setAttribute('role', 'button')", "row.setAttribute('tabindex', '0')",
                "e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'",
                "display: function () { self.renderPanel(container); }",
                "subpageEntry: function (title, desc, summary, onOpen)",
                "beginGroup(container, 'MCP 服务')", "beginGroup(content, "):
        if req not in js:
            problems.append("缺少原生二级导航实现: " + req)
    if "renderTab: function () { self.renderPanel(container); }" not in js:
        problems.append("设置 tab 缺少原生 renderTab()")
    for key in ("mcp.port", "mcp.network", "mcp.tools", "webdav.connection", "webdav.interval",
                "webdav.excludes", "webdav.snapshots", "log.level", "log.query"):
        if ("'" + key + "'") not in rp:
            problems.append("缺少二级页路由 key: " + key)
    for summary in ("已选 ' + selectedNow.length + ' 个地址'", "'已配置' : '未配置'",
                    "'已排除 ' + excludedCount + ' 项'", "个快照 / 查看快照",
                    "'共 ' + (lq.count || 0) + ' 条 / 最近查询'", "读/写/删 已开"):
        if summary not in rp:
            problems.append("缺少一级摘要文案: " + summary)
    p_s = rp.find("function renderPrimary() {")
    sub_s = rp.find("/* ======================= 二级页")
    primary = rp[p_s:sub_s] if p_s >= 0 and sub_s > p_s else ""
    sub = rp[sub_s:] if sub_s >= 0 else ""
    entry_count = primary.count("self.subpageEntry(")
    if entry_count < 9:
        problems.append(f"一级页二级入口不足: {entry_count}（期望 >= 9）")
    if not primary:
        problems.append("未找到 renderPrimary 一级页块")
    if not sub:
        problems.append("未找到二级页渲染块")
    for forbidden in ("self.stepper(", "self.chips(", "EXCLUDE_PRESETS", "passwordField(",
                      "self.settingRow('读工具'", "self.settingRow('服务器地址'",
                      "self.settingRow('日志级别筛选'", "self.settingRow('target 列表'",
                      "self.settingRow('每页条数'", "ipBox", "logList = el(", "snapList = el("):
        if forbidden in primary:
            problems.append("一级页仍直接渲染长列表/选择控件: " + forbidden)
    for required in ("self.stepper(", "self.chips(", "EXCLUDE_PRESETS", "passwordField(",
                     "self.settingRow('读工具'", "self.settingRow('服务器地址'",
                     "self.settingRow('日志级别筛选'", "self.settingRow('target 列表'",
                     "self.settingRow('每页条数'", "eg-log-list", "eg-snapshot-list",
                     "全选", "清空", "刷新网卡", "本机回环",
                     "勾选要监听的 IPv4；127.0.0.1 为普通项，至少保留一个。",
                     "当前离线，保留已选", "var content = container;"):
        if required not in sub:
            problems.append("二级页缺少原有交互/EGM 0.7.0 语义: " + required)
    if "if (isSubpage && subpages[pageKey]) {" not in rp or "subpages[pageKey]();" not in rp:
        problems.append("renderPanel 未按原生 pageKey 分派二级页到 page.containerEl")
    if "bridge._stateCache = null;" not in rp or "self.renderSubpageContent(pageKey, pageObj, savedScroll);" not in rp:
        problems.append("保存重渲染路径未保持当前二级页/滚动")
    # v0.3.6：二级页去重（首组无标题、不重复同名分组/说明/底部状态），一级 desc 精简
    if sub.count("beginGroup(content, '')") < 9:
        problems.append("二级页首组未统一使用无标题 beginGroup(content, '')")
    for dup in ("beginGroup(content, '端口')", "beginGroup(content, '监听网卡')", "beginGroup(content, '工具权限')",
                "beginGroup(content, '连接配置')", "beginGroup(content, '备份间隔')",
                "beginGroup(content, '排除项（开启的项不备份）')", "beginGroup(content, '快照操作')",
                "beginGroup(content, '最低记录级别')", "beginGroup(content, '日志筛选')"):
        if dup in sub:
            problems.append("二级页仍使用与页面标题同名的分组标题: " + dup)
    for keep in ("beginGroup(content, '备份快照')", "beginGroup(content, '日志结果')"):
        if keep not in sub:
            problems.append("独立分区标题缺失: " + keep)
    for obsolete in ("端口范围 1024–65535", "Obsidian 在前台可见时按该间隔自动备份；退后台或锁屏时停止。",
                     "级别顺序：trace < debug < info < warn < error < fatal。",
                     "恢复前会自动生成 pre-restore 快照；本地新改动会另存冲突副本，不会自动合并。",
                     " · 开启的项不备份", "开启的项不备份"):
        if obsolete == "开启的项不备份" and "开启的项不备份。" in sub:
            continue
        if obsolete in sub:
            problems.append("二级页仍有重复说明/底部状态: " + obsolete)
    if not all(x in sub for x in ("self.settingRow('端口号', '1024–65535，冲突自动顺延。'",
                                  "self.settingRow('常用端口', ''", "self.settingRow('最低级别', ''")):
        problems.append("二级页精简行标题/说明缺失")
    for desc in ("'1024–65535'", "'选择监听的 IPv4 地址'", "'MCP 读写删权限'", "'WebDAV 地址与账号'",
                 "'自动备份周期'", "'不参与备份的路径'", "'查看与恢复备份'", "'日志落盘最低级别'", "'筛选、查看与导出'"):
        if desc not in primary:
            problems.append("一级入口 description 未精简: " + desc)
    for bad in ("panelState.subpage", "ps.subpage", "renderSubpageHeader", "openPrimary", "backToPrimary",
                "installBackIntercept", "notifyListeners", "eg-subpage-", "setting-page-back-button"):
        if bad in js:
            problems.append("存在旧自定义二级页/返回接管残留: " + bad)
    if problems:
        record("subpage_navigation", "FAIL", "原生 SettingPage 二级导航检查失败", problems)
    else:
        record("subpage_navigation", "PASS",
               "一级仅概览+摘要入口行（9 个二级入口）；openSubpage 调 app.setting.openPage(page)，page 按原生 Od 结构 "
               "setting-page vertical-tab-content / setting-page-titlebar / setting-page-content；标题栏与返回由原生生成；"
               "二级页内容写入 page.containerEl；页面内 save 重捕获 page.rootEl 并重渲染 page.containerEl；"
               "tab.renderTab/display 渲染一级；无自定义 subpage 状态/返回拦截/CSS", ev)


def check_native_settings_dom(root: str) -> None:
    """v0.3.5：与 Obsidian 1.16.2 原生设置页 1:1 的 DOM/CSS 结构检查（原生 SettingPage + 原生分组/行）。"""
    ev: List[str] = []
    problems: List[str] = []
    js = _read_text(os.path.join(root, "js/eg_obsidian_inject.js"))
    rp_s = js.find("    renderPanel: function (container, pageKey, pageObj) {")
    rp_e = js.find("\n  };", rp_s)
    rp = js[rp_s:rp_e] if rp_s >= 0 and rp_e > rp_s else ""
    p_s = rp.find("function renderPrimary() {")
    sub_s = rp.find("/* ======================= 二级页")
    primary = rp[p_s:sub_s] if p_s >= 0 and sub_s > p_s else ""
    sub = rp[sub_s:] if sub_s >= 0 else ""
    for req in ("el('div', 'setting-group')", "el('div', 'setting-item setting-item-heading')",
                "el('div', 'setting-item-name', title)", "el('div', 'setting-items')",
                "group._items = items", "if (isToggle) row.classList.add('mod-toggle')",
                "if (isButtons) row.classList.add('mod-action')",
                "'setting-item mod-navigable tappable'",
                "'setting-item-value'", "'setting-item-chevron'", "egIcon('chevron-right', 18)",
                "M9 18l6-6-6-6", "viewBox", "createElementNS",
                "'setting-page vertical-tab-content'", "'setting-page-titlebar'", "'setting-page-content'",
                "'setting-item eg-status-row'", "el('div', 'setting-item-description eg-status-line'",
                "el('div', 'eg-button-row')", "self.settingRow(title, desc, wrap)"):
        if req not in js:
            problems.append("缺少原生设置页 DOM 结构: " + req)
    if not primary or not sub:
        problems.append("未找到一级/二级渲染块")
    for g in ("beginGroup(container, 'MCP 服务')", "beginGroup(container, 'WebDAV 云端备份')",
              "beginGroup(container, '官方远端')", "beginGroup(container, '日志')"):
        if g not in primary:
            problems.append("一级页未使用原生 setting-group: " + g)
    if "beginGroup(content, " not in sub:
        problems.append("二级页未使用原生 setting-group")
    for bad in ("container.appendChild(self.settingRow(", "container.appendChild(self.subpageEntry(",
                "container.appendChild(self.statusRow(", "container.appendChild(self.button(",
                "container.appendChild(self.noteLine(", "self.sectionTitle(",
                "container.appendChild(davStatus)", "content.appendChild(self.settingRow(",
                "eg-subpage-", "eg-section-title"):
        if bad in rp or (bad.startswith('eg-') and bad in js):
            problems.append("存在裸 .setting-item / 自定义类直接挂容器反模式: " + bad)
    # 原生标题栏/返回按钮由 app.setting.openPage 创建；不得手写或覆盖 CSS
    for bad in ("renderSubpageHeader", "setting-page-back-button", "clickable-icon", "aria-label': '返回上一级'",
                ".eg-panel .setting-page-titlebar", "display: inline-flex !important; align-items: center; justify-content: center; color", "chevron-left"):
        if bad in js:
            problems.append("存在手写二级页标题栏/返回/CSS 覆盖残留: " + bad)
    if "row.classList.add('mod-stepper')" in js or "sRow.classList.contains('mod-stepper')" in js:
        problems.append("自定义 stepper 行仍添加 mod-stepper（手机会挤压控件导致溢出）")
    if "var titlebarEl = el('div', 'setting-page-titlebar')" not in js or "rootEl.appendChild(titlebarEl);" not in js:
        problems.append("二级页缺少原生 setting-page-titlebar 占位元素")
    for hidden_rule in (".is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar { display: none !important; }",
                        ".is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar + .setting-page-content { padding-top: 8px !important; }",
                        ".setting-page.eg-panel > .setting-page-content > .setting-group:first-child { margin-top: 0; }"):
        if hidden_rule in js:
            problems.append("仍存在隐藏/覆盖原生 titlebar 或顶部间距 CSS: " + hidden_rule)
    import re as _re
    if _re.search(r"\.setting-page-titlebar[^'}]*\{[^}]*display:\s*none", js, _re.I) or \
       _re.search(r"\.setting-page-titlebar\s*\+\s*\.setting-page-content", js):
        problems.append("存在隐藏原生 setting-page-titlebar 或覆盖其相邻 content 间距的 CSS，会导致内容与顶部返回按钮重叠")
    if "gap: 5px !important" not in js or "padding: 4px 9px !important" not in js:
        problems.append("chips 未使用紧凑 padding 4px 9px / gap 5px")
    if "ipBox.appendChild(self.settingRow(ip, meta || 'IPv4 网卡'," not in sub:
        problems.append("监听网卡列表未使用精简后的原生 setting-item mod-toggle 行")
    if "if (isToggle) row.classList.add('mod-toggle');" not in js or "row.classList.add('mod-toggle')" not in js:
        problems.append("开关行未添加原生 mod-toggle 类")
    if "addActionRow(mcpGroup" not in primary or "addActionRow(davGroup" not in primary:
        problems.append("复制/重置/备份按钮未放入原生 setting-item 卡片行")
    if "addStatus(mcpGroup" not in primary or "addStatus(davGroup" not in primary:
        problems.append("状态行未放入原生 setting-item 卡片行")
    if "snapList.classList.add('eg-snapshot-list')" not in sub or "el('div', 'eg-log-list')" not in sub:
        problems.append("快照/日志列表未放入原生 setting-group 卡片")
    if "el('div', 'setting-item eg-snapshot-row')" not in js:
        problems.append("快照行未使用原生 setting-item 样式")
    if problems:
        record("native_settings_dom", "FAIL", "原生设置页 DOM/CSS 结构检查失败", problems)
    else:
        record("native_settings_dom", "PASS",
               "一级/二级内容统一放入 setting-group > setting-item-heading + setting-items 原生圆角卡片；"
               "开关行 mod-toggle；导航入口 mod-navigable.tappable + setting-item-value + lucide chevron-right SVG；"
               "二级页使用原生 Od 结构 setting-page vertical-tab-content / setting-page-titlebar / setting-page-content，"
               "由 app.setting.openPage 生成原生返回按钮与标题，无手写标题栏或 CSS 覆盖；状态/按钮/列表均为原生 setting-item 行", ev)

def check_native_page_lifecycle(root: str) -> None:
    """v0.3.5：原生 SettingPage 生命周期 / 系统返回交给 Obsidian pageStack / tab.renderTab 检查。"""
    ev: List[str] = []
    problems: List[str] = []
    js = _read_text(os.path.join(root, "js/eg_obsidian_inject.js"))
    for req in ("createSettingPage: function (key, title)", "openSubpage: function (key, title)",
                "renderSubpageContent: function (key, page, preSaved)",
                "a.setting.openPage(page);", "hide: function () {}",
                "display: function () {", "self.renderSubpage(key, page);",
                "this.captureScrollState(page.rootEl);", "this.renderPanel(page.containerEl, key, page);",
                "renderTab: function () { self.renderPanel(container); }",
                "display: function () { self.renderPanel(container); }",
                "renderPanel: function (container, pageKey, pageObj)",
                "var isSubpage = !!(pageKey && pageObj);",
                "var scrollRoot = (pageObj && pageObj.rootEl) ? pageObj.rootEl : container;",
                "if (isSubpage) {", "self.renderSubpageContent(pageKey, pageObj, savedScroll);",
                "var fallbackPage = {", "_egFallback: true", "返回一级"):
        if req not in js:
            problems.append("缺少原生 SettingPage 生命周期实现: " + req)
    for bad in ("installBackIntercept", "handleSystemBack", "notifyListeners", "Capacitor.Plugins.App",
                "backbutton", "Escape", "stopImmediatePropagation",
                "AppPlugin", "__egBackWrapped"):
        if bad in js:
            problems.append("存在自定义系统返回拦截残留: " + bad)
    for bad in ("panelState.subpage", "ps.subpage", "primaryScroll", "_forceScrollTop", "_scrollRestoreOverride"):
        if bad in js:
            problems.append("存在自定义二级页状态残留: " + bad)
    if "empty(container);" not in js or "if (container.classList && container.classList.add) container.classList.add('eg-panel');" not in js:
        problems.append("renderPanel 未先清空/标记容器")
    # 一级/二级 save 分流 + 状态逻辑
    if "if (isSubpage) {" not in js or "self.renderSubpageContent(pageKey, pageObj, savedScroll);" not in js:
        problems.append("save() 未在二级页保持当前 page 重渲染")
    if "self.rerenderPreservingScroll(container, savedScroll);" not in js:
        problems.append("save() 一级页未走滚动保持重渲染")
    if js.count("a.setting.openPage(page)") != 1:
        problems.append("openPage 调用次数异常，应唯一由 openSubpage 调用")
    if problems:
        record("native_page_lifecycle", "FAIL", "原生 SettingPage 生命周期检查失败", problems)
    else:
        record("native_page_lifecycle", "PASS",
               "openSubpage 创建原生 Od 形状 page 并调用 app.setting.openPage(page)；page.display 渲染到 page.containerEl；"
               "save 在二级页捕获/恢复 page.rootEl 并只重渲染 page.containerEl（不退回一级）；"
               "tab.renderTab/display 渲染一级，原生 closePage 弹栈后通过 activeTab.renderTab 回一级；"
               "无 installBackIntercept / Capacitor notifyListeners 包装 / DOM backbutton / Escape / 自定义 subpage 状态", ev)


# ---------------------------------------------------------------------------
# v0.3.8 安全加固：WebView URL 白名单 / Session nonce / 禁止全局注入
# ---------------------------------------------------------------------------

def _security_read(root: str, rel: str) -> str:
    p = os.path.join(root, rel)
    return _read_text(p) if os.path.isfile(p) else ""


def check_security_whitelist(root: str) -> None:
    ev: List[str] = []
    problems: List[str] = []
    wb = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/WebViewBridge.java")
    mod = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/EgObsidianModule.java")
    if not wb or not mod:
        record("webview_url_whitelist", "FAIL", "缺少 WebViewBridge.java 或 EgObsidianModule.java")
        return
    for req in ("static boolean isTrustedObsidianUrl(String url)",
                "URI uri = new URI(s);",
                '!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)',
                '!"localhost".equals(uri.getHost())',
                "if (uri.getRawUserInfo() != null) return false;"):
        if req not in wb:
            problems.append("缺少 URL 白名单约束: " + req)
    # attach：URL 未知/不可信在挂接口和加入 ATTACHED 之前直接 return
    a = wb.find("static void attach(final WebView webView)")
    add = wb.find("webView.addJavascriptInterface(ObsidianJsInterface.INSTANCE", a)
    check = wb.find("if (url == null || !isTrustedObsidianUrl(url)) return;", a)
    attached = wb.find("ATTACHED.add(webView);", a)
    if a < 0 or check < 0 or add < 0 or attached < 0 or not (check < attached < add):
        problems.append("attach 未在 URL 已知且可信后才挂接口/加入候选（或顺序错误）")
    # rememberUrl / getWebView / onJsResult 只在可信 WebView 更新 sWebViewRef/sLastGoodRef
    r = wb.find("static void rememberUrl(WebView webView, String url)")
    r_end = wb.find("private static String urlOf", r)
    r_block = wb[r:r_end] if r >= 0 and r_end > r else ""
    if "isTrustedObsidianUrl(url)" not in r_block or "sWebViewRef = new WeakReference" not in r_block:
        problems.append("rememberUrl 未只在可信 URL 时更新 sWebViewRef")
    gw = wb.find("static WebView getWebView()")
    gw_end = wb.find("static List<WebView> getCandidates()", gw)
    gw_block = wb[gw:gw_end] if gw >= 0 and gw_end > gw else ""
    if "isTrustedObsidianUrl(urlOf(w))" not in gw_block:
        problems.append("getWebView 回退未校验可信 URL")
    cc = wb.find("private static void collectCandidatesOnMain")
    cc_end = wb.find("static void onJsResult", cc)
    cc_block = wb[cc:cc_end] if cc >= 0 and cc_end > cc else ""
    if cc_block.count("isTrustedObsidianUrl(urlOf(") < 3:
        problems.append("collectCandidatesOnMain 未对 lastGood/current/ATTACHED 全部做可信 URL 过滤")
    if wb.count("isTrustedObsidianUrl(urlOf(fromWv))") < 2:
        problems.append("onJsResult 未在可信 URL 时才更新 sLastGoodRef/sWebViewRef")
    inv = wb.find("Runnable eval = new Runnable()")
    inv_end = wb.find("if (Looper.myLooper() == Looper.getMainLooper())", inv)
    inv_block = wb[inv:inv_end] if inv >= 0 and inv_end > inv else ""
    if "if (!isTrustedObsidianUrl(urlOf(webView)))" not in inv_block or "webView.evaluateJavascript(script, null)" not in inv_block:
        problems.append("invoke 的 evaluateJavascript 前缺少可信 URL 最后一道校验")
    if inv_block.find("isTrustedObsidianUrl(urlOf(webView))") > inv_block.find("webView.evaluateJavascript(script, null)"):
        problems.append("invoke 可信 URL 校验晚于 evaluateJavascript")
    # EgObsidianModule onPageFinished / loadUrl / ensureScriptInjected
    pf = mod.find("Object wv = chain.getArg(0);")
    pf_end = mod.find("pLog(Log.INFO, TAG, \"hooked WebViewClient.onPageFinished\")", pf)
    pf_block = mod[pf:pf_end] if pf >= 0 and pf_end > pf else ""
    if "if (WebViewBridge.isTrustedObsidianUrl(u))" not in pf_block or "WebViewBridge.attach(w);" not in pf_block \
            or "ensureScriptInjected(w, u);" not in pf_block or "WebViewBridge.detach(w);" not in pf_block:
        problems.append("onPageFinished 未按可信 URL 分流 attach/注入，或未 detach 不可信候选")
    if pf_block.find("isTrustedObsidianUrl(u)") > pf_block.find("WebViewBridge.attach(w)"):
        problems.append("onPageFinished 在可信校验前 attach")
    ens = mod.find("private void ensureScriptInjected")
    ens_end = mod.find("/** 生命周期 hook", ens)
    ens_block = mod[ens:ens_end] if ens >= 0 and ens_end > ens else ""
    if "if (!WebViewBridge.isTrustedObsidianUrl(url)) return;" not in ens_block:
        problems.append("ensureScriptInjected 未校验可信 URL")
    if mod.count("evaluateJavascript(") != 1:
        problems.append("EgObsidianModule 存在 ensureScriptInjected 以外的 evaluateJavascript 调用")
    ld = mod.find("Method loadUrl = WebView.class.getDeclaredMethod")
    ld_end = mod.find("pLog(Log.INFO, TAG, \"hooked WebView.loadUrl(String)\")", ld)
    ld_block = mod[ld:ld_end] if ld >= 0 and ld_end > ld else ""
    if "WebViewBridge.rememberUrl" not in ld_block or "WebViewBridge.attach" in ld_block or "ensureScriptInjected" in ld_block:
        problems.append("loadUrl hook 应只记录 URL，不得在未知/外部 URL 时 attach 或注入")
    if problems:
        record("webview_url_whitelist", "FAIL", "WebView URL 白名单检查失败", problems)
    else:
        ev.extend([
            "isTrustedObsidianUrl: URI scheme http/https + host 严格 localhost + 禁止 userinfo；拒绝 localhost.evil.com / IP / file / 其他 host",
            "attach: url 未知或不可信直接 return，不加入 ATTACHED、不 addJavascriptInterface",
            "getCandidates/getWebView/collectCandidatesOnMain/onJsResult: 仅保留可信 URL WebView；sWebViewRef/sLastGoodRef 仅可信更新",
            "invoke: evaluateJavascript 前再次校验可信 URL",
            "onPageFinished: 可信才 attach+ensureScriptInjected，不可信 detach；ensureScriptInjected 再校验可信 URL；loadUrl 仅记录 URL",
        ])
        record("webview_url_whitelist", "PASS", "主 WebView 仅 http(s)://localhost；外部 WebView/URL 不挂接口、不注入、不 evaluate", ev)


def check_security_session_nonce(root: str) -> None:
    ev: List[str] = []
    problems: List[str] = []
    java = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/ObsidianJsInterface.java")
    js = _security_read(root, "js/eg_obsidian_inject.js")
    hs = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/HeadScript.java")
    wb = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/WebViewBridge.java")
    mod = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/EgObsidianModule.java")
    for req in ("new SecureRandom()", "new byte[32]", "Base64.getUrlEncoder().withoutPadding()",
                "static String ensureSessionNonce()", "static boolean isAuthorizedSession(String session)",
                "MessageDigest.isEqual(", "StandardCharsets.UTF_8", "volatile String sSessionNonce",
                "UNAUTHORIZED: invalid session", "UNAUTHORIZED_JSON"):
        if req not in java:
            problems.append("缺少 session nonce 实现要素: " + req)
    # 所有 @JavascriptInterface 方法首参必须是 String session，且入口先 guard
    ann_re = re.compile(r"@JavascriptInterface\s+public\s+(String|void)\s+(\w+)\(([^\n)]*)\)\s*\{")
    methods = list(ann_re.finditer(java))
    if not methods:
        problems.append("未解析到任何 @JavascriptInterface 方法")
    names: List[str] = []
    for idx, m in enumerate(methods):
        ret, name, params = m.group(1), m.group(2), m.group(3)
        names.append(name)
        parts = [x.strip() for x in params.split(",") if x.strip()]
        if not parts or parts[0] != "String session":
            problems.append(f"@JavascriptInterface 方法 {name} 首参不是 String session: {params}")
        start = m.end()
        end = methods[idx + 1].start() if idx + 1 < len(methods) else len(java)
        block = java[start:end]
        guard_stmt = "if (!isAuthorizedSession(session)) return UNAUTHORIZED_JSON;" if ret == "String" else "if (!isAuthorizedSession(session)) return;"
        gp = block.find(guard_stmt)
        if gp < 0:
            problems.append(f"@JavascriptInterface 方法 {name} 缺少入口 isAuthorizedSession 校验: {guard_stmt}")
        else:
            # isAuthorizedSession 校验必须位于方法入口（确保不是末尾死代码）
            rest = block[gp + len(guard_stmt):].strip()
            if not rest:
                problems.append(f"@JavascriptInterface 方法 {name} isAuthorizedSession 校验后无实现")
    expected_methods = {"getBridgeState", "saveSettings", "resetToken", "copyAuthorization", "copyAiConfig",
                        "copyText", "log", "postResult", "getPanelEnv", "setMcpEnabled", "setMcpPort",
                        "getNetworkCandidates", "logUi", "queryLogs", "exportLogs"}
    missing_methods = sorted(expected_methods - set(names))
    if missing_methods:
        problems.append("缺少 @JavascriptInterface 方法: " + ",".join(missing_methods))
    # 内部互调传同一 session
    for call in ("return getBridgeState(session);", "return saveSettings(session, ", 'log(session, "info", msg);'):
        if call not in java:
            problems.append("内部互调未传递同一 session: " + call)
    # JS 侧
    for req in ("var SESSION_NONCE = String(window.__EG_OBSIDIAN_SESSION__ || '');",
                "try { delete window.__EG_OBSIDIAN_SESSION__; } catch (e) {}",
                "return !!(SESSION_NONCE && window.EGObsidianNative && typeof window.EGObsidianNative.getBridgeState === 'function');",
                "if (!SESSION_NONCE) return null;",
                "args.unshift(SESSION_NONCE);",
                "bridge.call('getNetworkCandidates')"):
        if req not in js:
            problems.append("JS 缺少 session nonce/fail-closed 实现: " + req)
    direct_calls = re.findall(r"(?:window\.)?EGObsidianNative\s*\.\s*\w+\s*\(", js)
    if direct_calls:
        problems.append("JS 仍直接裸调 EGObsidianNative 方法: " + ",".join(direct_calls[:5]))
    if "window.EGObsidianNative.getNetworkCandidates" in js:
        problems.append("legacyCandidateIps 仍直接调用 window.EGObsidianNative.getNetworkCandidates")
    # HeadScript 必须来自 JS（含 SESSION_NONCE）且 native 注入先设 nonce
    for req in ("__EG_OBSIDIAN_SESSION__", "SESSION_NONCE", "args.unshift(SESSION_NONCE)"):
        if req not in hs:
            problems.append("HeadScript 缺少 JS nonce 逻辑: " + req)
    for req in ("window.__EG_OBSIDIAN_SESSION__='", "ObsidianJsInterface.ensureSessionNonce()",
                "static String buildInjectionScript()", "private static String callScriptPrefix()"):
        if req not in wb:
            problems.append("WebViewBridge 注入未先设置 session nonce: " + req)
    if "WebViewBridge.buildInjectionScript()" not in mod:
        problems.append("EgObsidianModule ensureScriptInjected 未使用含 nonce 的注入脚本")
    if "jsSession = JSONObject.quote(ObsidianJsInterface.ensureSessionNonce())" not in wb:
        problems.append("WebViewBridge postResult 回包未携带 session nonce")
    if problems:
        record("js_session_nonce", "FAIL", "Session nonce 安全检查失败", problems)
    else:
        ev.append(f"@JavascriptInterface 方法 {len(methods)} 个，全部首参 String session 且入口 guard")
        ev.append("nonce=SecureRandom 32 字节 Base64URL 无 padding，MessageDigest.isEqual 常量时间比较")
        ev.append("JS: SESSION_NONCE 读后 delete；bridge.available 要求 nonce；bridge.call args.unshift(SESSION_NONCE)；无直接裸调；legacyCandidateIps 走 bridge.call")
        ev.append("Native 注入: buildInjectionScript 先写 window.__EG_OBSIDIAN_SESSION__ 再执行 HeadScript；postResult 携带 nonce")
        record("js_session_nonce", "PASS", "所有 JS 接口强制 session nonce（fail closed），JS 仅经 bridge.call 携带 nonce 调用", ev)


def check_security_no_global_injection(root: str) -> None:
    ev: List[str] = []
    problems: List[str] = []
    mod = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/EgObsidianModule.java")
    wb = _security_read(root, "module/src/io/github/elegantgeek/egobsidian/WebViewBridge.java")
    ens = mod.find("private void ensureScriptInjected")
    ens_end = mod.find("/** 生命周期 hook", ens)
    ens_block = mod[ens:ens_end] if ens >= 0 and ens_end > ens else ""
    if not ens_block or "if (!WebViewBridge.isTrustedObsidianUrl(url)) return;" not in ens_block:
        problems.append("ensureScriptInjected 未对可信 URL 进行前置校验")
    if mod.count("evaluateJavascript(") != 1 or "evaluateJavascript" not in ens_block:
        problems.append("模块存在不受可信 URL 保护的 evaluateJavascript 注入点")
    pf = mod.find("Object wv = chain.getArg(0);")
    pf_end = mod.find("pLog(Log.INFO, TAG, \"hooked WebViewClient.onPageFinished\")", pf)
    pf_block = mod[pf:pf_end] if pf >= 0 and pf_end > pf else ""
    if "if (WebViewBridge.isTrustedObsidianUrl(u))" not in pf_block or "WebViewBridge.detach(w);" not in pf_block:
        problems.append("onPageFinished 未阻断/移除不可信 URL 候选")
    inv = wb.find("Runnable eval = new Runnable()")
    inv_end = wb.find("if (Looper.myLooper() == Looper.getMainLooper())", inv)
    inv_block = wb[inv:inv_end] if inv >= 0 and inv_end > inv else ""
    if "if (!isTrustedObsidianUrl(urlOf(webView)))" not in inv_block:
        problems.append("WebViewBridge.invoke 缺少可信 URL 检查")
    if "webView.evaluateJavascript(" in wb and inv_block.find("isTrustedObsidianUrl(urlOf(webView))") > inv_block.find("webView.evaluateJavascript("):
        problems.append("WebViewBridge.invoke 校验顺序错误")
    if wb.count("evaluateJavascript(") != 1:
        problems.append("WebViewBridge 存在额外 evaluateJavascript 调用点")
    if "buildInjectionScript" not in wb or "ensureSessionNonce" not in wb:
        problems.append("注入脚本构造未绑定 session nonce")
    if problems:
        record("no_global_injection", "FAIL", "非可信 URL 仍可能 evaluate HeadScript", problems)
    else:
        ev.append("ensureScriptInjected 先校验 isTrustedObsidianUrl 再 evaluate buildInjectionScript()")
        ev.append("onPageFinished 可信才 attach+注入，不可信 detach；invoke 在 evaluateJavascript 前再验 URL")
        ev.append("模块与桥各仅 1 处 evaluateJavascript 且均受可信 URL 保护")
        record("no_global_injection", "PASS", "HeadScript 只注入可信 http(s)://localhost 主页面，不会全局 evaluate", ev)


# ---------------------------------------------------------------------------
# v0.3.8 egabout / 引用一致性 / 源码包卫生
# ---------------------------------------------------------------------------

def check_egabout(root: str) -> None:
    exe = shutil.which("egabout")
    if not exe:
        record("egabout_check", "WARN", "未找到 egabout CLI，跳过引用清单/关于页三方核对")
        return
    rc, out, err = run([exe, "check", root], cwd=root, timeout=60)
    lines = [x for x in (out or "").splitlines() if x.strip()]
    tail = lines[-1] if lines else (err or "").strip()
    if rc == 0 and any("check: PASS" in x for x in lines):
        record("egabout_check", "PASS", "egabout check PASS（引用清单 / 依赖 / 关于页一致）",
               [x for x in lines if x.startswith(("refs:", "deps:", "about_sources:", "check:"))])
    else:
        record("egabout_check", "FAIL", f"egabout check 失败 (exit {rc}): {tail}", lines[-8:])


def check_references_consistency(root: str) -> None:
    ev: List[str] = []
    problems: List[str] = []
    agents = _security_read(root, "AGENTS.md")
    readme = _security_read(root, "README.md")
    build = _security_read(root, "BUILD.md")
    patch = _security_read(root, "lspatch/patch.sh")
    gitignore = _security_read(root, ".gitignore")
    for tok in ("eglc-core", "eglc-export", "eglc-query", "eglc-storage"):
        if tok not in agents:
            problems.append("AGENTS.md 引用清单缺少 EGLC 组件 token: " + tok)
    if "EGLC 组件" not in agents:
        problems.append("AGENTS.md 引用清单缺少 EGLC 组件行")
    for tok in ("## 关于与致谢", "## 许可证", "AGPL-3.0-or-later", "LICENSE",
                "EGLC", "EGM", "jni", "Kotlin", "libxposed API", "WebDAV 快照备份引擎", "Obsidian"):
        if tok not in readme:
            problems.append("README.md 关于/许可证区块缺少: " + tok)
    if readme.count("## 关于与致谢") != 1 or readme.count("## 许可证") != 1:
        problems.append("README.md 关于/许可证区块非幂等（重复或缺失）")
    if "tools/finalize_readme.py" not in build or "egr render --write" not in build:
        problems.append("BUILD.md 未写明 egr render --write 后运行 tools/finalize_readme.py")
    if "tools/finalize_readme.py" not in agents or "egr render --write" not in agents:
        problems.append("AGENTS.md 未写明 egr render --write 后运行 tools/finalize_readme.py")
    if not os.path.isfile(os.path.join(root, "tools/finalize_readme.py")):
        problems.append("缺少 tools/finalize_readme.py")
    # lspatch jar 不入库/不入包
    if os.path.exists(os.path.join(root, "lspatch/lspatch.jar")):
        problems.append("工作区仍存在 lspatch/lspatch.jar（会被 egr bundle 打入 source tar）")
    if "lspatch/lspatch.jar" not in gitignore:
        problems.append(".gitignore 未保留 lspatch/lspatch.jar 忽略项")
    if "LSPATCH_JAR=\"${LSPATCH_JAR:-$HOME/.egobsidian-tools/lspatch.jar}\"" not in patch:
        problems.append("lspatch/patch.sh 未默认指向仓库外 $HOME/.egobsidian-tools/lspatch.jar")
    if "$SCRIPT_DIR/lspatch.jar" in patch:
        problems.append("lspatch/patch.sh 仍引用仓库内 lspatch.jar")
    if "不自动下载" not in patch:
        problems.append("lspatch/patch.sh 缺少缺失工具 jar 的只读提示（不自动下载）")
    for doc_name, txt in (("BUILD.md", build), ("AGENTS.md", agents)):
        if "lspatch.jar" not in txt or ("不入库" not in txt and "不入" not in txt):
            problems.append(f"{doc_name} 未说明 LSPatch 工具 jar 可选且不入库")
    if problems:
        record("references_consistency", "FAIL", "AGENTS/README 引用一致性或 LSPatch 源码包卫生检查失败", problems)
    else:
        ev.append("AGENTS 引用清单含 EGLC 组件四 crate token + EGLC/EGM/jni/Kotlin/libxposed/WebDAV/Obsidian")
        ev.append("README 关于与致谢/许可证区块幂等，含 AGPL-3.0-or-later 与 LICENSE 链接")
        ev.append("BUILD/AGENTS 写明每次 egr render --write 后运行 tools/finalize_readme.py")
        ev.append("lspatch/lspatch.jar 不在工作区（位于 ~/.egobsidian-tools），patch.sh 外部路径+清晰提示，.gitignore 保留忽略")
        record("references_consistency", "PASS", "AGENTS/README 引用一致、finalize_readme 流程与 LSPatch 源码卫生检查通过", ev)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser(description="EGObsidian v0.3.8 主机静态校验")
    ap.add_argument("--root", default=ROOT_DEFAULT)
    ap.add_argument("--json", action="store_true", help="只打印 JSON 摘要")
    args = ap.parse_args()
    root = os.path.abspath(args.root)

    check_files(root)
    check_redline(root)
    check_js(root)
    check_headscript(root)

    info = apk_badging(root)
    check_apk_entries(root, info)
    check_alignment_signature(root, info)
    check_native_elf(root)
    check_versions(root, info)
    check_no_egk(root, info)
    check_brand_name(root, info)
    check_toggle_control(root)
    check_egm07_and_ui(root, info)
    check_scroll_and_compact_css(root)
    check_subpage_navigation(root)
    check_native_settings_dom(root)
    check_native_page_lifecycle(root)
    check_tool_count(root)
    check_python_compile(root)
    check_schema_samples(root)
    check_key_constants(root)
    check_official_migration(root)
    check_security_whitelist(root)
    check_security_session_nonce(root)
    check_security_no_global_injection(root)
    check_egabout(root)
    check_references_consistency(root)

    statuses = [r["status"] for r in RESULTS]
    summary = {
        "product": "EGObsidian",
        "version": EXPECTED_VERSION,
        "root": root,
        "checks_total": len(RESULTS),
        "pass": statuses.count("PASS"),
        "warn": statuses.count("WARN"),
        "fail": statuses.count("FAIL"),
        "info": statuses.count("INFO"),
        "build_tools": BUILD_TOOLS,
        "results": RESULTS,
    }

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"EGObsidian v{EXPECTED_VERSION} 静态校验  PASS={summary['pass']} WARN={summary['warn']} "
              f"FAIL={summary['fail']} INFO={summary['info']}")
        for r in RESULTS:
            mark = {"PASS": "✓", "WARN": "!", "FAIL": "✗", "INFO": "·"}[r["status"]]
            print(f"  [{mark}] {r['check']}: {r['detail']}")
            for e in r.get("evidence", []):
                print(f"        - {e}")

    return 1 if summary["fail"] > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
