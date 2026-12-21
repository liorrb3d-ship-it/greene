"""Static server for the viewer: http.server on 0.0.0.0, port 8080 or the next free one."""
import http.server
import socket
import sys
import webbrowser
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ("/index.html", "/css/", "/js/", "/assets/")   # nothing else is reachable from the LAN


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".webp": "image/webp", ".json": "application/json"}

    def send_head(self):
        path = Path(self.translate_path(self.path))
        rel = "/" + path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else None
        if rel == "/.":
            rel = "/index.html"
        if rel is None or not rel.startswith(PUBLIC):
            self.send_error(404)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")   # always revalidate, so rebuilt files show up
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)

    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = False      # on Windows reuse would silently share a busy port


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))   # no packet is sent
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def port_busy(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def main():
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    for port in range(first, first + 20):
        if port_busy(port):
            continue
        try:
            server = Server(("0.0.0.0", port), partial(Handler, directory=str(ROOT)))
        except OSError:
            continue
        break
    else:
        raise SystemExit(f"no free port in {first}-{first + 19}")
    ip = lan_ip()
    print("\n  Greene St 360 viewer")
    print(f"  This PC:        http://localhost:{port}/")
    print(f"  Phone (Wi-Fi):  http://{ip}:{port}/" if ip else "  Phone: no LAN address detected")
    print("  Ctrl+C to stop\n", flush=True)
    webbrowser.open(f"http://localhost:{port}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
