"""The test site the AI flow maker is graded on: plain pages, a sign-in that sets a cookie, a shop behind it, a search
that answers late, and forms whose posts are written to a log, so a grader can see what a flow really sent.

    python3 site.py PORT POSTS_LOG

Only for ai-eval (see README.md); listens on 127.0.0.1.
"""
from __future__ import annotations

import html
import json
import sys
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "site"
PRODUCTS = [("Blue Kettle", "$34.99"), ("Steel Pan", "$22.50"), ("Oak Board", "$18.00"), ("Glass Jar", "$6.75"),
            ("Tea Towel", "$4.20"), ("Bread Knife", "$27.90"), ("Salt Mill", "$12.30")]
PER_PAGE = 3
SEARCH = {"kettle": ["Kettle Pro 2000", "Travel Kettle Mini", "Gooseneck Kettle"], "pan": ["Steel Pan 28cm", "Crepe Pan"]}

PAGE = """<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{title}</title>
<style>body{{font-family:sans-serif;max-width:680px;margin:40px auto}}.item{{border:1px solid #ccc;padding:8px;margin:8px 0}}</style>
</head><body>{body}</body></html>"""


class Handler(SimpleHTTPRequestHandler):
    posts: Path

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def log_message(self, *_a) -> None:
        pass

    def send_page(self, title: str, body: str, code: int = 200, headers: dict | None = None) -> None:
        data = PAGE.format(title=html.escape(title), body=body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, to: str, headers: dict | None = None) -> None:
        self.send_response(303)
        self.send_header("Location", to)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def signed_in(self) -> bool:
        return "session=ok" in (self.headers.get("Cookie") or "")

    def form(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode() if n else ""
        return {k: v[0] if len(v) == 1 else v for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}

    def do_GET(self) -> None:
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        if url.path == "/shop/products":
            if not self.signed_in():
                return self.redirect("/login.html")
            page = max(1, int((q.get("page") or ["1"])[0] or 1))
            last = (len(PRODUCTS) + PER_PAGE - 1) // PER_PAGE
            rows = "".join(f'<div class="item"><span class="name">{n}</span> - <span class="price">{p}</span></div>'
                           for n, p in PRODUCTS[(page - 1) * PER_PAGE: page * PER_PAGE])
            nav = f"<p>Page {page} of {last} " + (f'<a href="/shop/products?page={page - 1}">Previous</a> ' if page > 1 else "") + \
                (f'<a id="next" href="/shop/products?page={page + 1}">Next</a>' if page < last else "") + "</p>"
            return self.send_page(f"Tiny Shop - Products (page {page})", f"<h1>Products</h1><p>Signed in as demo</p>{rows}{nav}")
        if url.path == "/api/search":
            time.sleep(1.2)
            found = SEARCH.get(((q.get("q") or [""])[0]).strip().lower(), [])
            data = json.dumps(found).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        return super().do_GET()

    def do_POST(self) -> None:
        url = urllib.parse.urlparse(self.path)
        fields = self.form()
        if url.path == "/login":
            if fields.get("user") == "demo" and fields.get("pass") == "demo123":
                return self.redirect("/shop/products?page=1", {"Set-Cookie": "session=ok; Path=/"})
            return self.send_page("Tiny Shop - Sign in", '<h1>Tiny Shop</h1><p style="color:red">Wrong user name or password.</p><p><a href="/login.html">Try again</a></p>', 401)
        if url.path.startswith("/submit/"):
            name = url.path.removeprefix("/submit/")
            with self.posts.open("a") as f:
                f.write(json.dumps({"form": name, "fields": fields}) + "\n")
            who = html.escape(str(fields.get("name") or fields.get("email") or "there"))
            return self.send_page("Thank you", f"<h1>Thank you, {who}!</h1><p>We got your message.</p>")
        self.send_error(404)


def main() -> None:
    port, log = int(sys.argv[1]), Path(sys.argv[2])
    log.write_text("")
    Handler.posts = log
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
