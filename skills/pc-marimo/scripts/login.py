"""Authenticate over loopback and hand a signed session cookie to one browser."""

import secrets
import threading
import time
import webbrowser
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlencode


def authenticate(port, token):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        conn = HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            conn.request(
                "POST",
                "/auth/login",
                urlencode({"password": token}),
                {"Content-Type": "application/x-www-form-urlencoded"},
            )
            response = conn.getresponse()
            cookie = response.getheader("Set-Cookie")
            if response.status != 302 or not cookie:
                raise RuntimeError(
                    "Marimo authentication failed. Check marimo version and session."
                )
            response.read()
            conn.request("GET", "/", headers={"Cookie": cookie.split(";", 1)[0]})
            if conn.getresponse().status == 200:
                return cookie
        except (HTTPException, OSError):
            pass
        finally:
            conn.close()
        time.sleep(0.25)
    raise RuntimeError("Timed out waiting for authenticated marimo")


def open_browser(port, token):
    cookie = authenticate(port, token)
    ticket = "/" + secrets.token_urlsafe(32)
    destination = f"http://127.0.0.1:{port}/"
    claimed = False

    class Handoff(BaseHTTPRequestHandler):
        timeout = 2

        def log_message(self, *args):
            pass

        def do_GET(self):
            nonlocal claimed
            if self.path != ticket or self.headers.get("Host") != host or claimed:
                self.send_error(404)
                return
            self.send_response(303)
            self.send_header("Set-Cookie", cookie)
            self.send_header("Location", destination)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            claimed = True

    with HTTPServer(("127.0.0.1", 0), Handoff) as server:
        host = f"127.0.0.1:{server.server_port}"
        threading.Thread(
            target=webbrowser.open, args=(f"http://{host}{ticket}",), daemon=True
        ).start()
        deadline = time.monotonic() + 30
        server.timeout = 1
        while not claimed:
            if time.monotonic() >= deadline:
                raise RuntimeError("Browser did not collect the one-time login")
            server.handle_request()
    print(f"Opened {destination}", flush=True)
