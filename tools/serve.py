"""Local test server for Paper Reader (development only).

Like `python3 -m http.server`, but tells the browser never to keep old copies of the files,
so a normal reload always shows the newest version. Only reachable from this Mac.

    python3 tools/serve.py            # http://localhost:8642
    python3 tools/serve.py 8650       # another port
"""
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8642
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    handler = lambda *a, **kw: NoCacheHandler(*a, directory=root, **kw)
    with http.server.ThreadingHTTPServer(('127.0.0.1', port), handler) as srv:
        print(f'Paper Reader test server: http://localhost:{port}')
        srv.serve_forever()
