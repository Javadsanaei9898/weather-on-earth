"""Local development server with a polite, cached reverse-geocoding proxy."""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen
import json
import os
import threading
import time


ROOT = os.path.dirname(os.path.abspath(__file__))
HOST = "127.0.0.1"
PORT = 8000
cache = {}
cache_lock = threading.Lock()
request_lock = threading.Lock()
last_geocode_at = 0.0


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        if urlparse(self.path).path != "/api/reverse-geocode":
            return super().do_GET()

        query = parse_qs(urlparse(self.path).query)
        try:
            lat = round(float(query["lat"][0]), 2)
            lon = round(float(query["lon"][0]), 2)
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("coordinates out of range")
        except (KeyError, IndexError, ValueError):
            return self.respond(400, {"error": "Valid lat and lon are required."})

        key = (lat, lon)
        with cache_lock:
            cached = cache.get(key)
        if cached:
            return self.respond(200, cached)

        try:
            global last_geocode_at
            with request_lock:
                # The public OpenGeocoder endpoint permits about 30 requests/minute.
                delay = 3.1 - (time.monotonic() - last_geocode_at)
                if delay > 0:
                    time.sleep(delay)
                last_geocode_at = time.monotonic()

                url = f"https://opengeocoder.net/api/v1/reverse?lat={lat}&lon={lon}&zoom=10&lang=fa"
                req = Request(
                    url,
                    headers={
                        "User-Agent": "WeatherOnEarth/1.0 (+http://localhost:8000/)",
                        "Accept": "application/json",
                    },
                )
                with urlopen(req, timeout=10) as upstream:
                    data = json.loads(upstream.read().decode("utf-8"))

            result = data.get("result") or {}
            address = result.get("address", {})
            name = (
                address.get("city")
                or address.get("town")
                or address.get("municipality")
                or address.get("village")
                or address.get("hamlet")
                or address.get("county")
                or address.get("state")
                or result.get("name")
                or (result.get("display_name") or "").split(",")[0]
            )
            result = {"name": name or None}
            with cache_lock:
                cache[key] = result
            return self.respond(200, result)
        except Exception as error:
            self.log_error("Reverse geocoding failed: %s", error)
            return self.respond(502, {"error": "Place name service is temporarily unavailable."})

    def respond(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    print(f"Weather-on-Earth is running at http://{HOST}:{PORT}/", flush=True)
    ThreadingHTTPServer((HOST, PORT), AppHandler).serve_forever()
