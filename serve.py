#!/usr/bin/env python3
"""Tiny local static server (stdlib only). Picks a free port, opens the browser."""
import http.server, socketserver, socket, threading, webbrowser, os, sys
os.chdir(os.path.dirname(os.path.abspath(__file__)))
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webp": "image/webp", ".js": "text/javascript", ".json": "application/json", ".mjs": "text/javascript"}
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()
    def log_message(self, *a): pass
def free_port(start=8080):
    for p in range(start, start + 50):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", p)) != 0:
                return p
    return 0
port = int(sys.argv[1]) if len(sys.argv) > 1 else free_port()
socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("127.0.0.1", port), H) as srv:
    url = f"http://localhost:{port}/"
    print("Greene St 360 viewer ->", url, "  (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try: srv.serve_forever()
    except KeyboardInterrupt: pass
