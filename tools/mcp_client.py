#!/usr/bin/env python3
"""Tiny MCP Streamable HTTP client (stdlib only) for verifying EGObsidian."""
import json
import sys
import urllib.error
import urllib.request


class McpError(Exception):
    pass


class McpClient:
    def __init__(self, url, token, timeout=60):
        self.url = url
        self.token = token
        self.timeout = timeout
        self.session_id = None
        self.protocol_version = None
        self.next_id = 1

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

    def _parse_body(self, ctype, raw):
        text = raw.decode("utf-8", "replace").strip()
        if "text/event-stream" in (ctype or ""):
            msgs = []
            cur = []
            for line in text.splitlines():
                if line.startswith("data:"):
                    cur.append(line[5:].lstrip())
                elif not line.strip() and cur:
                    msgs.append("\n".join(cur))
                    cur = []
            if cur:
                msgs.append("\n".join(cur))
            for m in msgs:
                try:
                    yield json.loads(m)
                except Exception:
                    pass
        elif text:
            try:
                obj = json.loads(text)
                if isinstance(obj, list):
                    for o in obj:
                        yield o
                else:
                    yield obj
            except Exception as e:
                raise McpError("bad json response: %s :: %s" % (e, text[:300]))

    def post(self, payload, parse=True):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url, data=data, headers=self._headers(), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                sid = resp.headers.get("Mcp-Session-Id")
                if sid:
                    self.session_id = sid
                ctype = resp.headers.get("Content-Type", "")
                raw = resp.read()
                status = resp.status
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            raise McpError("HTTP %s: %s" % (e.code, body[:500]))
        except Exception as e:
            raise McpError("request failed: %s" % e)
        if not parse:
            return status, None
        out = []
        for msg in self._parse_body(ctype, raw):
            out.append(msg)
        # pick response matching id if any
        rid = payload.get("id")
        for m in out:
            if isinstance(m, dict) and m.get("id") == rid:
                if "error" in m:
                    raise McpError("JSON-RPC error: %s" % json.dumps(m["error"], ensure_ascii=False))
                return m.get("result", {})
        if out and isinstance(out[0], dict) and ("result" in out[0] or "error" in out[0]):
            m = out[0]
            if "error" in m:
                raise McpError("JSON-RPC error: %s" % json.dumps(m["error"], ensure_ascii=False))
            return m.get("result", {})
        raise McpError("no JSON-RPC response (status=%s ctype=%s body=%r)" % (status, ctype, raw[:300]))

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
            self.post(payload, parse=False)
        except McpError as e:
            # 202 Accepted with empty body is normal
            if "HTTP 2" not in str(e):
                raise

    def initialize(self):
        res = self.request("initialize", {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "eg-obsidian-verify", "version": "0.1.0"},
        })
        self.protocol_version = res.get("protocolVersion") or "2025-03-26"
        self.notify("notifications/initialized")
        return res

    def call_tool(self, name, arguments=None, timeout=None):
        if timeout is not None:
            self.timeout = timeout
        return self.request("tools/call", {"name": name, "arguments": arguments or {}})


def tool_text(result):
    """Extract concatenated text from MCP tools/call result."""
    parts = []
    for c in (result or {}).get("content", []) or []:
        if isinstance(c, dict) and c.get("type") == "text":
            parts.append(c.get("text", ""))
        elif isinstance(c, dict) and "text" in c:
            parts.append(str(c.get("text")))
    return "\n".join(parts)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("usage: mcp_client.py URL TOKEN [tool [jsonArgs]]", file=sys.stderr)
        sys.exit(2)
    cli = McpClient(sys.argv[1], sys.argv[2])
    print(json.dumps(cli.initialize(), ensure_ascii=False, indent=2))
    print(json.dumps(cli.request("tools/list"), ensure_ascii=False, indent=2))
    if len(sys.argv) >= 4:
        args = json.loads(sys.argv[4]) if len(sys.argv) >= 5 else {}
        print(json.dumps(cli.call_tool(sys.argv[3], args), ensure_ascii=False, indent=2))