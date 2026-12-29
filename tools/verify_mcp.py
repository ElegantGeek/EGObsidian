#!/usr/bin/env python3
"""End-to-end MCP verification for EGObsidian v0.1.0.

Creates a temporary markdown file in the current vault, exercises
write/read/append/search/frontmatter/tags/move/delete, and leaves no live temp file.
"""
import argparse
import json
import sys
import time

from mcp_client import McpClient, McpError, tool_text


def parse_tool(res):
    """Return (ok, payload, text). payload is parsed JSON when possible."""
    text = tool_text(res)
    data = None
    try:
        data = json.loads(text)
    except Exception:
        data = None
    is_err = bool(res.get("isError"))
    ok = not is_err
    if isinstance(data, dict) and data.get("ok") is False:
        ok = False
    return ok, data, text


def result_of(data):
    if isinstance(data, dict):
        if "result" in data:
            return data["result"]
        if "data" in data:
            return data["data"]
        return data
    return {}


def call(cli, name, args=None, timeout=60):
    res = cli.call_tool(name, args or {}, timeout=timeout)
    ok, data, text = parse_tool(res)
    return ok, data, text, res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:27125/mcp")
    ap.add_argument("--token", required=True)
    ap.add_argument("--report", default="")
    args = ap.parse_args()

    report = {"url": args.url, "steps": [], "ok": False, "failures": []}

    def step(name, ok, detail=""):
        report["steps"].append({"name": name, "ok": bool(ok), "detail": detail})
        print("[%s] %s %s" % ("PASS" if ok else "FAIL", name, detail))
        if not ok:
            report["failures"].append(name + ": " + detail)

    cli = McpClient(args.url, args.token, timeout=60)
    try:
        init = cli.initialize()
        report["initialize"] = init
        step("initialize", bool(init.get("serverInfo")), json.dumps(init.get("serverInfo"), ensure_ascii=False))
    except Exception as e:
        step("initialize", False, str(e))
        finish(report, args.report)
        return 1

    try:
        tl = cli.request("tools/list")
        tools = [t.get("name") for t in tl.get("tools", [])]
        report["tools"] = tools
        expected = ["vault_info", "vault_list", "vault_read", "vault_search", "vault_tags", "vault_write",
                    "vault_append", "vault_move", "vault_delete", "vault_frontmatter_get",
                    "vault_frontmatter_set", "query_mcp_logs", "mcp_status"]
        missing = [n for n in expected if n not in tools]
        step("tools/list", not missing, "count=%d missing=%s" % (len(tools), missing))
    except Exception as e:
        step("tools/list", False, str(e))
        finish(report, args.report)
        return 1

    try:
        ok, data, text, _ = call(cli, "mcp_status", {})
        report["mcp_status"] = data if data is not None else text
        step("mcp_status", ok, text[:500])
        ok, data, text, _ = call(cli, "vault_info", {})
        report["vault_info"] = data if data is not None else text
        step("vault_info", ok, text[:300])
        ok, data, text, _ = call(cli, "vault_list", {"folder": "", "recursive": False})
        step("vault_list", ok, text[:300])
    except Exception as e:
        step("vault_info", False, str(e))
        finish(report, args.report)
        return 1

    ts = str(int(time.time() * 1000))
    base = "EG-Obsidian-Verify-%s.md" % ts
    moved = "EG-Obsidian-Verify-%s-moved.md" % ts
    content = "---\ntags:\n  - egverify\nstatus: draft\n---\n# EG Verify\nhello-eg-1\n"
    try:
        ok, data, text, _ = call(cli, "vault_write", {"path": base, "content": content})
        step("vault_write", ok, text[:300])

        ok, data, text, _ = call(cli, "vault_read", {"path": base})
        out = result_of(data).get("content", "")
        step("vault_read", ok and out == content, "len=%d" % len(out))

        ok, data, text, _ = call(cli, "vault_append", {"path": base, "content": "hello-eg-2\n"})
        step("vault_append", ok, text[:300])
        ok, data, text, _ = call(cli, "vault_read", {"path": base})
        out = result_of(data).get("content", "")
        step("vault_read_after_append", ok and "hello-eg-2" in out, "len=%d" % len(out))

        ok, data, text, _ = call(cli, "vault_search", {"query": "hello-eg-2", "limit": 20})
        results = result_of(data).get("results", [])
        found = any(isinstance(m, dict) and m.get("path") == base for m in results)
        step("vault_search", ok and found, text[:400])

        ok, data, text, _ = call(cli, "vault_frontmatter_get", {"path": base})
        fm = result_of(data).get("frontmatter", {})
        step("vault_frontmatter_get", ok and fm.get("status") == "draft", text[:300])

        ok, data, text, _ = call(cli, "vault_frontmatter_set", {"path": base, "frontmatter": {"status": "done", "priority": 2}, "merge": True})
        step("vault_frontmatter_set", ok, text[:300])
        ok, data, text, _ = call(cli, "vault_frontmatter_get", {"path": base})
        fm = result_of(data).get("frontmatter", {})
        step("frontmatter_merged", ok and fm.get("status") == "done" and str(fm.get("priority")) == "2", json.dumps(fm, ensure_ascii=False)[:300])

        ok, data, text, _ = call(cli, "vault_tags", {})
        tags = result_of(data).get("tags", [])
        step("vault_tags", ok, "count=%d sample=%s" % (len(tags), tags[:8]))

        ok, data, text, _ = call(cli, "vault_move", {"from": base, "to": moved})
        step("vault_move", ok, text[:300])
        ok, data, text, _ = call(cli, "vault_read", {"path": moved})
        step("vault_read_moved", ok, text[:200])

        ok, data, text, _ = call(cli, "vault_delete", {"path": moved})
        step("vault_delete", ok, text[:300])
        ok, data, text, _ = call(cli, "vault_read", {"path": moved})
        step("vault_read_after_delete_rejected", (not ok), text[:200])

        ok, data, text, _ = call(cli, "query_mcp_logs", {"limit": 30})
        step("query_mcp_logs", ok, text[:400])
        ok, data, text, _ = call(cli, "mcp_status", {})
        report["mcp_status_after"] = data if data is not None else text
        step("mcp_status_after", ok, text[:300])
    except Exception as e:
        step("suite_exception", False, repr(e))
    finally:
        for p in (base, moved):
            try:
                call(cli, "vault_delete", {"path": p})
            except Exception:
                pass

    report["ok"] = len(report["failures"]) == 0
    finish(report, args.report)
    return 0 if report["ok"] else 1


def finish(report, path):
    print("\n==== SUMMARY ====")
    print(json.dumps({"ok": report["ok"], "failures": report["failures"], "steps": len(report["steps"])}, ensure_ascii=False))
    if path:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    sys.exit(main())