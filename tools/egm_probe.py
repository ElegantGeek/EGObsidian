#!/usr/bin/env python3
"""EGM 0.7.0 Streamable HTTP 探针（stdlib only，不依赖 mcp_client.py / verify_mcp.py）。

链路：initialize → notifications/initialized → tools/list → 成功调用（mcp_status）→ 失败调用
（未知工具，期望 isError=true）。全程携带：

  - ``Content-Type: application/json``
  - ``Accept: application/json, text/event-stream``
  - ``Authorization: Bearer <token>``
  - initialize 响应头 ``Mcp-Session-Id`` 保存并在后续请求携带（可选落盘到 ``--session-file``）

兼容 Streamable HTTP 的两种响应：纯 JSON 响应体与 ``text/event-stream`` SSE 事件流（按 JSON-RPC id 关联）。

输出：末尾打印一行 / 一段 PASS/FAIL JSON 摘要；全部步骤通过退出码 0，否则 1。

用法：
    python3 egm_probe.py --url http://127.0.0.1:27125/mcp --token egm_xxxx
    python3 egm_probe.py --url ... --token ... --session-file /tmp/egm_session.txt --json
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

PROTOCOL_VERSION = "2025-11-25"
CLIENT_INFO = {"name": "egm-probe", "version": "0.1.0"}


class ProbeError(Exception):
    pass


class ProbeClient:
    def __init__(self, url, token, timeout=30, session_file=None):
        self.url = url
        self.token = token
        self.timeout = timeout
        self.session_file = session_file
        self.session_id = self._load_session()
        self.protocol_version = None
        self.next_id = 1

    # ------------------------------------------------------------------ session
    def _load_session(self):
        if not self.session_file:
            return None
        try:
            if os.path.exists(self.session_file):
                with open(self.session_file, "r", encoding="utf-8") as f:
                    sid = f.read().strip()
                return sid or None
        except OSError:
            pass
        return None

    def _save_session(self):
        if not self.session_file or not self.session_id:
            return
        try:
            with open(self.session_file, "w", encoding="utf-8") as f:
                f.write(self.session_id)
        except OSError:
            pass

    # ------------------------------------------------------------------ headers
    def _headers(self):
        h = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": "Bearer " + self.token,
        }
        if self.session_id:
            h["Mcp-Session-Id"] = self.session_id
        if self.protocol_version:
            h["MCP-Protocol-Version"] = self.protocol_version
        return h

    # ------------------------------------------------------------------ body parse
    @staticmethod
    def _parse_body(ctype, raw):
        text = raw.decode("utf-8", "replace").strip()
        if not text:
            return []
        if "text/event-stream" in (ctype or ""):
            msgs = []
            cur = []
            for line in text.splitlines():
                if line.startswith("data:"):
                    cur.append(line[5:].lstrip())
                elif not line.strip():
                    if cur:
                        msgs.append("\n".join(cur))
                        cur = []
            if cur:
                msgs.append("\n".join(cur))
            out = []
            for m in msgs:
                try:
                    out.append(json.loads(m))
                except Exception:
                    pass
            return out
        try:
            obj = json.loads(text)
            if isinstance(obj, list):
                return obj
            return [obj]
        except Exception as e:
            raise ProbeError("bad json response: %s :: %s" % (e, text[:300]))

    # ------------------------------------------------------------------ request
    def post(self, payload, expect_response=True):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url, data=data, headers=self._headers(), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                sid = resp.headers.get("Mcp-Session-Id")
                if sid:
                    self.session_id = sid
                    self._save_session()
                ctype = resp.headers.get("Content-Type", "")
                raw = resp.read()
                status = resp.status
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            raise ProbeError("HTTP %s: %s" % (e.code, body[:500]))
        except Exception as e:
            raise ProbeError("request failed: %s" % e)

        if not expect_response:
            return status, None

        messages = self._parse_body(ctype, raw)
        rid = payload.get("id")
        for m in messages:
            if isinstance(m, dict) and m.get("id") == rid:
                if "error" in m:
                    raise ProbeError("JSON-RPC error: %s" % json.dumps(m["error"], ensure_ascii=False))
                return m.get("result", {})
        if messages and isinstance(messages[0], dict) and ("result" in messages[0] or "error" in messages[0]):
            m = messages[0]
            if "error" in m:
                raise ProbeError("JSON-RPC error: %s" % json.dumps(m["error"], ensure_ascii=False))
            return m.get("result", {})
        raise ProbeError("no JSON-RPC response (status=%s ctype=%s body=%r)" % (status, ctype, raw[:300]))

    def request(self, method, params=None):
        rid = self.next_id
        self.next_id += 1
        payload = {"jsonrpc": "2.0", "id": rid, "method": method}
        if params is not None:
            payload["params"] = params
        return self.post(payload)

    def notify(self, method, params=None):
        payload = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        try:
            self.post(payload, expect_response=False)
        except ProbeError as e:
            # 202 Accepted / 空响应属于正常；其余错误向上抛。
            if "HTTP 2" not in str(e):
                raise

    # ------------------------------------------------------------------ steps
    def initialize(self):
        res = self.request("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": CLIENT_INFO,
        })
        self.protocol_version = res.get("protocolVersion") or PROTOCOL_VERSION
        self.notify("notifications/initialized")
        return res

    def list_tools(self):
        res = self.request("tools/list")
        return [t.get("name") for t in (res.get("tools") or [])]

    def call_tool(self, name, arguments=None):
        return self.request("tools/call", {"name": name, "arguments": arguments or {}})


def tool_text(result):
    parts = []
    for c in (result or {}).get("content", []) or []:
        if isinstance(c, dict) and c.get("type") == "text":
            parts.append(c.get("text", ""))
        elif isinstance(c, dict) and "text" in c:
            parts.append(str(c.get("text")))
    return "\n".join(parts)


def main():
    ap = argparse.ArgumentParser(description="EGM 0.7.0 Streamable HTTP probe")
    ap.add_argument("--url", default="http://127.0.0.1:27125/mcp", help="MCP 端点 URL")
    ap.add_argument("--token", required=True, help="Bearer token（egm_...）")
    ap.add_argument("--session-file", default="", help="可选：Mcp-Session-Id 落盘文件")
    ap.add_argument("--timeout", type=float, default=30.0)
    ap.add_argument("--success-tool", default="mcp_status", help="成功调用的工具名（默认 mcp_status）")
    ap.add_argument("--fail-tool", default="__probe_nonexistent_tool__", help="失败调用的工具名（默认不存在）")
    ap.add_argument("--json", action="store_true", help="只打印最终 JSON 摘要")
    args = ap.parse_args()

    report = {
        "url": args.url,
        "ok": False,
        "steps": [],
        "failures": [],
        "sessionId": None,
        "tools": [],
    }

    def step(name, ok, detail=""):
        report["steps"].append({"name": name, "ok": bool(ok), "detail": str(detail)[:600]})
        if not ok:
            report["failures"].append(name + ": " + str(detail)[:300])
        if not args.json:
            print("[%s] %s %s" % ("PASS" if ok else "FAIL", name, detail))

    client = ProbeClient(args.url, args.token, timeout=args.timeout,
                         session_file=args.session_file or None)

    # 1) initialize
    try:
        init = client.initialize()
        report["initialize"] = {
            "serverInfo": init.get("serverInfo"),
            "protocolVersion": init.get("protocolVersion"),
        }
        report["sessionId"] = client.session_id
        step("initialize", bool(init.get("serverInfo")),
             json.dumps(init.get("serverInfo"), ensure_ascii=False))
    except Exception as e:
        step("initialize", False, repr(e))
        finish(report, args.json)
        return 1

    # 2) tools/list
    try:
        tools = client.list_tools()
        report["tools"] = tools
        step("tools/list", len(tools) > 0, "count=%d tools=%s" % (len(tools), tools[:20]))
    except Exception as e:
        step("tools/list", False, repr(e))
        finish(report, args.json)
        return 1

    # 3) 成功调用
    try:
        res = client.call_tool(args.success_tool, {})
        is_err = bool(res.get("isError"))
        text = tool_text(res)
        report["successResult"] = {"tool": args.success_tool, "isError": is_err, "text": text[:500]}
        step("success_call:%s" % args.success_tool, not is_err, text[:300])
    except Exception as e:
        report["successResult"] = {"tool": args.success_tool, "error": repr(e)}
        step("success_call:%s" % args.success_tool, False, repr(e))

    # 4) 失败调用：未知工具，SDK 应返回 isError=true（tool_not_found: <name>）
    try:
        res = client.call_tool(args.fail_tool, {})
        is_err = bool(res.get("isError"))
        text = tool_text(res)
        report["failureResult"] = {"tool": args.fail_tool, "isError": is_err, "text": text[:300]}
        step("failure_call:%s" % args.fail_tool, is_err, text[:300])
    except ProbeError as e:
        # 未知工具被 JSON-RPC 层包成 error 也算可接受的失败路径，记为 PASS（拒绝了不存在的工具）。
        report["failureResult"] = {"tool": args.fail_tool, "rpcError": str(e)[:300]}
        step("failure_call:%s" % args.fail_tool, True, "rejected via RPC error: %s" % str(e)[:200])
    except Exception as e:
        report["failureResult"] = {"tool": args.fail_tool, "error": repr(e)}
        step("failure_call:%s" % args.fail_tool, False, repr(e))

    report["ok"] = len(report["failures"]) == 0
    finish(report, args.json)
    return 0 if report["ok"] else 1


def finish(report, as_json):
    if as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print("\n==== PROBE SUMMARY ====")
        print(json.dumps({
            "ok": report["ok"],
            "failures": report["failures"],
            "steps": len(report["steps"]),
            "sessionId": report["sessionId"],
            "tools": len(report["tools"]),
        }, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
