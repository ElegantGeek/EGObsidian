#!/usr/bin/env python3
"""Minimal WebDAV test server for verifying EGObsidian's backup engine.

Supports OPTIONS / PROPFIND / MKCOL / PUT / GET / HEAD / DELETE / MOVE with Basic auth.
Run: python3 mock_webdav_server.py [--port 8099] [--root /tmp/eg_obsidian_test/webdav] [--user eg] [--pass egtest]
"""
import argparse
import base64
import hashlib
import os
import shutil
import sys
import urllib.parse
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = "/tmp/eg_obsidian_test/webdav"
USER = "eg"
PASS = "egtest"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("[webdav] %s - %s\n" % (self.address_string(), fmt % args))

    def _auth_ok(self):
        hdr = self.headers.get("Authorization", "")
        if not hdr.startswith("Basic "):
            return False
        try:
            raw = base64.b64decode(hdr[6:]).decode("utf-8")
        except Exception:
            return False
        return raw == "%s:%s" % (USER, PASS)

    def _send(self, code, body=b"", ctype="text/plain; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("DAV", "1, 2")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def _need_auth(self):
        if not self._auth_ok():
            self._send(401, b"auth required", extra={"WWW-Authenticate": 'Basic realm="eg-webdav"'})
            return False
        return True

    def _real_path(self):
        parsed = urllib.parse.urlparse(self.path)
        rel = urllib.parse.unquote(parsed.path.lstrip("/"))
        norm = os.path.normpath(os.path.join(ROOT, rel)) if rel else ROOT
        if not (norm == ROOT or norm.startswith(ROOT + os.sep)):
            return None
        return norm

    def do_OPTIONS(self):
        if not self._need_auth():
            return
        self._send(200, b"", extra={"Allow": "OPTIONS, PROPFIND, MKCOL, PUT, GET, HEAD, DELETE, MOVE"})

    def do_PROPFIND(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None or not os.path.exists(real):
            self._send(404, b"not found")
            return
        depth = self.headers.get("Depth", "1")
        entries = [real]
        if os.path.isdir(real) and depth != "0":
            try:
                for name in sorted(os.listdir(real)):
                    entries.append(os.path.join(real, name))
            except OSError:
                pass
        parts = ['<?xml version="1.0" encoding="utf-8"?>', '<D:multistatus xmlns:D="DAV:">']
        for p in entries:
            rel = os.path.relpath(p, ROOT)
            href = "/" if rel == "." else "/" + urllib.parse.quote(rel.replace(os.sep, "/"))
            isdir = os.path.isdir(p)
            try:
                st = os.stat(p)
                size = 0 if isdir else st.st_size
                mtime = formatdate(st.st_mtime, usegmt=True)
            except OSError:
                size = 0
                mtime = formatdate(usegmt=True)
            parts.append("<D:response><D:href>%s</D:href><D:propstat><D:prop>" % href)
            if isdir:
                parts.append("<D:resourcetype><D:collection/></D:resourcetype>")
            else:
                parts.append("<D:resourcetype/>")
            parts.append("<D:getcontentlength>%d</D:getcontentlength><D:getlastmodified>%s</D:getlastmodified>" % (size, mtime))
            parts.append("</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>")
        parts.append("</D:multistatus>")
        self._send(207, "".join(parts).encode("utf-8"), ctype="application/xml; charset=utf-8")

    def do_MKCOL(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None:
            self._send(403)
            return
        if os.path.exists(real):
            self._send(405, b"already exists")
            return
        parent = os.path.dirname(real)
        if not os.path.isdir(parent):
            self._send(409, b"conflict: parent missing")
            return
        try:
            os.mkdir(real)
        except OSError as e:
            self._send(500, str(e).encode())
            return
        self._send(201)

    def _read_body(self):
        n = int(self.headers.get("Content-Length", "0") or "0")
        return self.rfile.read(n) if n > 0 else b""

    def do_PUT(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None:
            self._send(403)
            return
        body = self._read_body()
        if_match = self.headers.get("If-Match")
        if if_match and os.path.exists(real):
            cur = hashlib.md5(open(real, "rb").read()).hexdigest()
            if if_match.strip('"') != cur:
                self._send(412, b"precondition failed")
                return
        parent = os.path.dirname(real)
        if not os.path.isdir(parent):
            self._send(409, b"conflict: parent missing")
            return
        existed = os.path.exists(real)
        tmp = real + ".uploading"
        with open(tmp, "wb") as f:
            f.write(body)
        os.replace(tmp, real)
        etag = '"%s"' % hashlib.md5(body).hexdigest()
        self._send(204 if existed else 201, b"", extra={"ETag": etag})

    def do_GET(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None or not os.path.isfile(real):
            self._send(404, b"not found")
            return
        with open(real, "rb") as f:
            data = f.read()
        etag = '"%s"' % hashlib.md5(data).hexdigest()
        self._send(200, data, ctype="application/octet-stream", extra={"ETag": etag})

    def do_HEAD(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None or not os.path.exists(real):
            self._send(404, b"not found")
            return
        if os.path.isdir(real):
            self._send(200, b"", ctype="httpd/unix-directory")
            return
        data = open(real, "rb").read()
        self._send(200, b"", ctype="application/octet-stream", extra={"ETag": '"%s"' % hashlib.md5(data).hexdigest()})

    def do_DELETE(self):
        if not self._need_auth():
            return
        real = self._real_path()
        if real is None or real == ROOT:
            self._send(403)
            return
        if not os.path.exists(real):
            self._send(404)
            return
        if os.path.isdir(real):
            shutil.rmtree(real)
        else:
            os.remove(real)
        self._send(204)

    def do_MOVE(self):
        if not self._need_auth():
            return
        real = self._real_path()
        dest_hdr = self.headers.get("Destination", "")
        if not dest_hdr:
            self._send(400)
            return
        parsed = urllib.parse.urlparse(dest_hdr)
        rel = urllib.parse.unquote(parsed.path.lstrip("/"))
        dest = os.path.normpath(os.path.join(ROOT, rel))
        if real is None or dest is None or not (dest == ROOT or dest.startswith(ROOT + os.sep)):
            self._send(403)
            return
        if not os.path.exists(real):
            self._send(404)
            return
        if not os.path.isdir(os.path.dirname(dest)):
            self._send(409)
            return
        if os.path.exists(dest):
            if self.headers.get("Overwrite", "T").upper() == "F":
                self._send(412)
                return
            if os.path.isdir(dest):
                shutil.rmtree(dest)
            else:
                os.remove(dest)
        os.replace(real, dest) if not os.path.isdir(real) else shutil.move(real, dest)
        self._send(204 if os.path.exists(dest) else 201)


def main():
    global ROOT, USER, PASS
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8099)
    ap.add_argument("--root", default=ROOT)
    ap.add_argument("--user", default=USER)
    ap.add_argument("--pass", dest="pass_arg", default=PASS)
    args = ap.parse_args()
    ROOT = os.path.abspath(args.root)
    USER = args.user
    PASS = args.pass_arg
    if os.path.exists(ROOT):
        shutil.rmtree(ROOT)
    os.makedirs(ROOT, exist_ok=True)
    sys.stderr.write("[webdav] root=%s listen=0.0.0.0:%d user=%s\n" % (ROOT, args.port, USER))
    ThreadingHTTPServer(("0.0.0.0", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()