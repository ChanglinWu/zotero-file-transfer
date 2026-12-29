#!/usr/bin/env python3
"""Run JavaScript in a test Zotero: ev.py PORT 'code' [json-args]  (code may be @file)"""
import json, sys, urllib.request
def ev(port, code, args=None, timeout=300):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/ft-test/eval", json.dumps({"code": code, "args": args}).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read().decode())
    if not d["ok"]: raise RuntimeError(d["error"] + "\n" + d.get("stack", ""))
    return d["result"]
if __name__ == "__main__":
    c = sys.argv[2]; c = open(c[1:]).read() if c.startswith("@") else c
    print(json.dumps(ev(int(sys.argv[1]), c, json.loads(sys.argv[3]) if len(sys.argv) > 3 else None), ensure_ascii=False, indent=1))
