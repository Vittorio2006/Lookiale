#!/usr/bin/env python3
"""
Lookiale v4.0.0 — Server HTTP/HTTPS locale zero-dipendenze (Python 3)
Supporta MIME type ES6 (.js/.mjs), manifest PWA, Service Worker,
Permissions-Policy camera/microfono, IP LAN per test mobile e HTTPS (--https).
"""

import argparse
import functools
import http.server
import os
import socket
import ssl
import subprocess
import sys


class LookialeHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".ico": "image/x-icon",
        ".webp": "image/webp",
        ".woff2": "font/woff2",
        ".wasm": "application/wasm",
    }

    def guess_type(self, path):
        if os.path.basename(path).lower() == "manifest.json":
            return "application/manifest+json; charset=utf-8"
        return super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Permissions-Policy", "camera=(self), microphone=(self)")
        if self.path.split("?", 1)[0].endswith("/sw.js") or self.path.split("?", 1)[0] == "/sw.js":
            self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


def ensure_self_signed_cert(cert_file="cert.pem", key_file="key.pem"):
    if os.path.exists(cert_file) and os.path.exists(key_file):
        return True
    try:
        subprocess.run(
            [
                "openssl", "req", "-x509", "-newkey", "rsa:2048",
                "-keyout", key_file, "-out", cert_file,
                "-days", "30", "-nodes",
                "-subj", "/CN=lookiale.local",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return True
    except (FileNotFoundError, subprocess.CalledProcessError):
        return False


def main():
    parser = argparse.ArgumentParser(description="Lookiale v4.0.0 local server")
    parser.add_argument("--port", type=int, default=8080, help="Porta locale (default 8080)")
    parser.add_argument("--https", action="store_true", help="Abilita HTTPS con certificato self-signed")
    args = parser.parse_args()

    base_dir = os.path.dirname(os.path.abspath(__file__))
    cert_file = os.path.join(base_dir, "cert.pem")
    key_file = os.path.join(base_dir, "key.pem")
    handler = functools.partial(LookialeHandler, directory=base_dir)
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", args.port), handler)

    scheme = "http"
    if args.https:
        if ensure_self_signed_cert(cert_file, key_file):
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(certfile=cert_file, keyfile=key_file)
            httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
            scheme = "https"
        else:
            print("[AVVISO] OpenSSL non trovato: avvio in HTTP (usa localhost o tunnel HTTPS su smartphone).")

    lan_ip = get_lan_ip()
    print("Lookiale v4.0.0 avviato (zero-UI autonomo):")
    print(f"  Desktop : {scheme}://localhost:{args.port}")
    print(f"  Demo    : {scheme}://localhost:{args.port}/?demo=1")
    print(f"  Mobile  : {scheme}://{lan_ip}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nArresto server Lookiale.")
        sys.exit(0)


if __name__ == "__main__":
    main()
