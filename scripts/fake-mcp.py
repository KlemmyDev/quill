#!/usr/bin/env python3
"""A stand-in MCP server over streamable HTTP, for testing connectors.

Tools: list_guests (read only) and shutdown_guest (changes something).
Needs the header Authorization: Bearer test-mcp-key. Answers initialize as
plain JSON and everything else as an SSE stream, to exercise both paths.
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOOLS = [
    {"name": "list_guests", "description": "All VMs and containers", "inputSchema": {"type": "object", "properties": {}},
     "annotations": {"readOnlyHint": True}},
    {"name": "shutdown_guest", "description": "Shut one down cleanly",
     "inputSchema": {"type": "object", "properties": {"vmid": {"type": "integer"}}, "required": ["vmid"]}},
]
CALLS = []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_DELETE(self):
        self.send_response(405)
        self.end_headers()

    def do_POST(self):
        if self.headers.get("authorization") != "Bearer test-mcp-key":
            self.send_response(401)
            self.end_headers()
            return
        m = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        if "id" not in m:
            self.send_response(202)
            self.end_headers()
            return
        meth = m["method"]
        if meth == "initialize":
            r = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake-pve"}}
        elif meth == "tools/list":
            r = {"tools": TOOLS}
        elif meth == "tools/call":
            p = m["params"]
            CALLS.append(p["name"])
            print("call", p["name"], p.get("arguments"), flush=True)
            if p["name"] == "list_guests":
                text = "112 win11-test VM cpu 7.6/8 · 104 plex LXC cpu 1.9"
            else:
                text = f"Shutting down {p['arguments'].get('vmid')}"
            r = {"content": [{"type": "text", "text": text}]}
        else:
            r = {}
        body = json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r})
        self.send_response(200)
        if meth == "initialize":
            self.send_header("content-type", "application/json")
            self.send_header("mcp-session-id", "s1")
            data = body.encode()
        else:
            self.send_header("content-type", "text/event-stream")
            data = f"event: message\ndata: {body}\n\n".encode()
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8095)
    a = ap.parse_args()
    print(f"fake MCP server on http://127.0.0.1:{a.port}/mcp", flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
