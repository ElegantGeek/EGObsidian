#!/usr/bin/env python3
"""Generate HeadScript.java from one or more JS files (deterministic, MUTF-8 safe chunking).

95KB 级 JS 超过单个 Java 字符串字面量 64KB 上限：按字节安全切块，每块 < 16KB（14KB 余量），
不在 UTF-8 字符 / 代理对内部切断；生成 ``static final String[] CHUNKS`` +
``static final String JS = String.join("", CHUNKS)``（运行时拼接，避免编译期常量折叠超限）。

Usage:
  python3 tools/gen_headscript.py js/eg_obsidian_inject.js src/.../HeadScript.java
"""
import os
import sys

# 单块转义后 ASCII 长度上限（留余量，避免触及 javac 单字符串常量上限）。
MAX_CHUNK = 14 * 1024


def jlit_char(ch):
    o = ord(ch)
    if ch == '\\':
        return '\\\\'
    if ch == '"':
        return '\\"'
    if ch == '\n':
        return '\\n'
    if ch == '\r':
        return '\\r'
    if ch == '\t':
        return '\\t'
    if o < 32 or o > 126:
        if o <= 0xFFFF:
            return '\\u%04x' % o
        o -= 0x10000
        return '\\u%04x\\u%04x' % (0xD800 + (o >> 10), 0xDC00 + (o & 0x3FF))
    return ch


def split_chunks(js):
    """按码点切块；补充平面字符的双代理转义作为整体原子加入，不切断代理对。"""
    out = []
    cur = ''
    for ch in js:
        seg = jlit_char(ch)
        if cur and len(cur) + len(seg) > MAX_CHUNK:
            out.append(cur)
            cur = seg
        else:
            cur += seg
    if cur:
        out.append(cur)
    return out


def derive_package(out_java):
    norm = out_java.replace(os.sep, '/')
    marker = '/src/'
    idx = norm.find(marker)
    if idx < 0:
        return 'io.github.elegantgeek.egobsidian'
    tail = norm[idx + len(marker):]
    dirs = tail.split('/')[:-1]
    return '.'.join(dirs) if dirs else 'io.github.elegantgeek.egobsidian'


def main():
    if len(sys.argv) < 3:
        print('usage: gen_headscript.py in1.js [in2.js ...] out.java', file=sys.stderr)
        return 2
    inputs = sys.argv[1:-1]
    out_java = sys.argv[-1]
    parts = []
    for path in inputs:
        with open(path, 'r', encoding='utf-8') as f:
            parts.append(f.read())
    js = '\n;\n'.join(parts)
    names = ' + '.join(os.path.basename(p) for p in inputs)
    pkg = derive_package(out_java)
    chunks = split_chunks(js)

    lines = [
        'package ' + pkg + ';',
        '',
        '/** 由 tools/gen_headscript.py 从 ' + names + ' 生成，请勿手改。 */',
        'final class HeadScript {',
        '    static final String[] CHUNKS = new String[] {',
    ]
    for i, chunk in enumerate(chunks):
        comma = ',' if i < len(chunks) - 1 else ''
        lines.append('        "' + chunk + '"' + comma)
    lines += [
        '    };',
        '    static final String JS = String.join("", CHUNKS);',
        '}',
        '',
    ]
    with open(out_java, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
