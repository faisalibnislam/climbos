#!/usr/bin/env python3
"""Talks to a development build of climbOS that uses a server on this Mac.
  drive.py js 'return document.title'     runs a script in the page
  drive.py picture out.png                saves what the page shows
  drive.py menu findings                  does what that menu item does
  drive.py signed-in                      presses Done in the website sign-in window
  drive.py tool start_test '{"url":"…"}'  calls a chat tool, as ChatGPT or Claude Desktop would
"""
import json, os, socket, sys
what, given = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else ""
tool, args = {"js": ("debug.js", {"code": given}), "picture": ("debug.picture", {"path": os.path.abspath(given)}), "menu": ("debug.menu", {"name": given}),
              "signed-in": ("debug.signInDone", {}), "tool": (given, json.loads(sys.argv[3]) if len(sys.argv) > 3 else {})}[what]
s = socket.socket(socket.AF_UNIX)
s.connect(os.path.expanduser("~/Library/Application Support/climbOS/mcp.sock"))
s.sendall(json.dumps({"app": "ChatGPT", "tool": tool, "arguments": args}).encode() + b"\n")
reply = b""
while not reply.endswith(b"\n") and (part := s.recv(1 << 20)): reply += part
reply = json.loads(reply)
for c in reply.get("content", []) if isinstance(reply, dict) else []:
    if c["type"] == "image": c["data"] = f"{len(c['data'])} characters"
print(json.dumps(reply, ensure_ascii=False, indent=1) if not (isinstance(reply, dict) and "value" in reply) else json.dumps(reply["value"], ensure_ascii=False))
