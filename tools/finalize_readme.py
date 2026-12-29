#!/usr/bin/env python3
"""在 README.md 末尾幂等追加/替换「关于与致谢」与「许可证」区块。

egr render --write 会根据 facts.json 重写 README.md，因此每次 render 之后、
运行 verify_v020.py / egr check 之前必须执行本脚本，避免关于页/引用核对丢失。
"""
import sys
from pathlib import Path

ABOUT_HEADING = "## 关于与致谢"
LICENSE_HEADING = "## 许可证"

ABOUT_BLOCK = """## 关于与致谢

EGObsidian 基于以下组件与开源项目构建：

- **EGLC**：纯 Rust 日志 SDK 与 Android JNI 桥；`eglc-core`、`eglc-export`、`eglc-query`、`eglc-storage` 以 vendor 源码内置，JNI 绑定使用 `jni` crate。
- **EGM**：本地 Streamable HTTP MCP 服务端 SDK。
- **Kotlin Stdlib / kotlin-reflect**：Kotlin 运行时与反射库。
- **libxposed API**：LSPosed 模块 API（仅编译期依赖）。
- **WebDAV 快照备份引擎**：模块内纯 JavaScript 实现的 WebDAV 内容寻址快照备份/恢复引擎。
- **Obsidian**：被注入的宿主 Android 应用（不随模块分发）。

## 许可证

本项目采用 **AGPL-3.0-or-later** 许可证，详见 [LICENSE](LICENSE)。

"""


def main() -> int:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "README.md")
    if not path.is_file():
        print(f"finalize_readme: README not found: {path}", file=sys.stderr)
        return 1
    text = path.read_text()
    start = text.find("\n" + ABOUT_HEADING)
    if start < 0 and text.startswith(ABOUT_HEADING):
        start = 0
    if start >= 0:
        text = text[:start]
    text = text.rstrip() + "\n\n" + ABOUT_BLOCK.rstrip() + "\n"
    path.write_text(text)
    print(f"finalize_readme: updated {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
