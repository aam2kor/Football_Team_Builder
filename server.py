#!/usr/bin/env python3
"""
Football Team Builder - High-Performance Dev Server with Threading & API Proxies
Serves frontend static assets and provides CORS-free proxies for:
1. Third Half United League API (/api/matches)
2. Local Ollama LLM API (/api/ollama/* -> http://localhost:11434/*)
"""

import http.server
import urllib.request
import json
import os
import sys
import time
import threading

PORT = 8000
LEAGUE_TARGET_API = "https://thirdhalfutdleague.lovable.app/api/public/matches"
OLLAMA_TARGET_BASE = "http://localhost:11434"
CACHE_TTL_SECONDS = 60

# In-memory cache for league matches
_league_cache = {
    "data": None,
    "timestamp": 0,
    "lock": threading.Lock()
}

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
PLAYERS_FILE = os.path.join(DATA_DIR, "players.json")
SECTOR_WEIGHTS_FILE = os.path.join(DATA_DIR, "sector_weights.json")
MATCHES_CACHE_FILE = os.path.join(DATA_DIR, "league_matches_cache.json")
LEGACY_MATCHES_DUMP_FILE = os.path.join(DATA_DIR, "league_matches_dump.json")

def read_json_file(filepath, default_val=None):
    try:
        if os.path.exists(filepath):
            with open(filepath, "r", encoding="utf-8") as f:
                return json.load(f)
    except Exception as e:
        print(f"[Storage Error] Failed reading {filepath}: {e}", file=sys.stderr)
    return default_val

def write_json_file(filepath, data):
    try:
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        temp_path = filepath + ".tmp"
        with open(temp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(temp_path, filepath)
        return True
    except Exception as e:
        print(f"[Storage Error] Failed writing {filepath}: {e}", file=sys.stderr)
        return False

def load_disk_matches_cache():
    """Loads persisted league matches from disk if available."""
    for candidate in (MATCHES_CACHE_FILE, LEGACY_MATCHES_DUMP_FILE):
        parsed = read_json_file(candidate)
        if isinstance(parsed, dict) and parsed.get("matches"):
            return json.dumps(parsed).encode("utf-8")
    return None

def fetch_upstream_matches():
    """Fetches latest matches from the live Lovable API with browser headers."""
    req = urllib.request.Request(
        LEAGUE_TARGET_API,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "application/json"
        }
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        content = resp.read()
        parsed = json.loads(content.decode("utf-8"))
        if not isinstance(parsed, dict) or not parsed.get("matches"):
            raise ValueError("Upstream API returned no matches")
        with _league_cache["lock"]:
            _league_cache["data"] = content
            _league_cache["timestamp"] = time.time()
        write_json_file(MATCHES_CACHE_FILE, parsed)
        return content

class FastProxyHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        web_dir = os.path.dirname(os.path.abspath(__file__))
        super().__init__(*args, directory=web_dir, **kwargs)

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS, PUT, DELETE")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(200)
        self._send_cors_headers()
        self.end_headers()

    def _send_json_response(self, status_code, payload_bytes, cache_status=None):
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        if cache_status:
            self.send_header("X-Cache", cache_status)
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(payload_bytes)

    def do_GET(self):
        # 1. League API Proxy
        if self.path.startswith("/api/matches") or self.path.startswith("/api/public/matches"):
            now = time.time()
            is_force = "force=true" in self.path or "refresh=true" in self.path
            with _league_cache["lock"]:
                cached_data = _league_cache["data"]
                cache_age = now - _league_cache["timestamp"]

            if not is_force and cached_data and cache_age < CACHE_TTL_SECONDS:
                self._send_json_response(200, cached_data, cache_status="HIT")
                return

            try:
                data = fetch_upstream_matches()
                self._send_json_response(200, data, cache_status="MISS")
                return
            except Exception as e:
                print(f"[Proxy] Live fetch error: {e}", file=sys.stderr)
                fallback_data = cached_data or load_disk_matches_cache()
                if fallback_data:
                    self._send_json_response(200, fallback_data, cache_status="STALE")
                    return

                self._send_json_response(502, json.dumps({"error": str(e)}).encode("utf-8"))
                return

        # 2. Ollama Proxy (GET, e.g. /api/ollama/api/tags)
        if self.path.startswith("/api/ollama"):
            subpath = self.path[len("/api/ollama"):]
            if not subpath.startswith("/"): subpath = "/" + subpath
            target_url = f"{OLLAMA_TARGET_BASE}{subpath}"
            return self._proxy_ollama_request(target_url, method="GET")

        # 3. Gemini Proxy (GET)
        if self.path.startswith("/api/gemini"):
            return self._proxy_gemini_request(method="GET")

        # 4. File-Backed Players API (GET /api/players)
        if self.path.startswith("/api/players"):
            players = read_json_file(PLAYERS_FILE, [])
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(json.dumps({"players": players, "count": len(players)}).encode("utf-8"))
            return

        # 5. File-Backed Sector Weights API (GET /api/sector-weights)
        if self.path.startswith("/api/sector-weights"):
            weights = read_json_file(SECTOR_WEIGHTS_FILE, None)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(json.dumps({"sectorWeights": weights}).encode("utf-8"))
            return

        return super().do_GET()

    def do_POST(self):
        # 1. File-Backed Players API (POST /api/players)
        if self.path.startswith("/api/players"):
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                body = self.rfile.read(content_length)
                parsed = json.loads(body.decode("utf-8"))
                players = parsed.get("players") if isinstance(parsed, dict) and "players" in parsed else parsed
                if not isinstance(players, list):
                    raise ValueError("Payload must contain a list of players")

                success = write_json_file(PLAYERS_FILE, players)
                if success:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self._send_cors_headers()
                    self.end_headers()
                    self.wfile.write(json.dumps({"success": True, "count": len(players)}).encode("utf-8"))
                else:
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self._send_cors_headers()
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": "Failed to write players to disk"}).encode("utf-8"))
            except Exception as e:
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
            return

        # 2. File-Backed Sector Weights API (POST /api/sector-weights)
        if self.path.startswith("/api/sector-weights"):
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                body = self.rfile.read(content_length)
                parsed = json.loads(body.decode("utf-8"))
                weights = parsed.get("sectorWeights") if isinstance(parsed, dict) and "sectorWeights" in parsed else parsed
                if not isinstance(weights, dict):
                    raise ValueError("Payload must contain sectorWeights object")

                success = write_json_file(SECTOR_WEIGHTS_FILE, weights)
                if success:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self._send_cors_headers()
                    self.end_headers()
                    self.wfile.write(json.dumps({"success": True}).encode("utf-8"))
                else:
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self._send_cors_headers()
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": "Failed to write sector weights to disk"}).encode("utf-8"))
            except Exception as e:
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
            return

        # 3. Ollama Proxy (POST, e.g. /api/ollama/api/chat)
        if self.path.startswith("/api/ollama"):
            subpath = self.path[len("/api/ollama"):]
            if not subpath.startswith("/"): subpath = "/" + subpath
            target_url = f"{OLLAMA_TARGET_BASE}{subpath}"
            return self._proxy_ollama_request(target_url, method="POST")

        # 4. Gemini Proxy (POST, e.g. /api/gemini/gemini-2.5-flash:generateContent)
        if self.path.startswith("/api/gemini"):
            return self._proxy_gemini_request(method="POST")

        self.send_response(404)
        self._send_cors_headers()
        self.end_headers()

    def _proxy_ollama_request(self, target_url, method="GET"):
        try:
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else None

            req = urllib.request.Request(
                target_url,
                data=body,
                headers={
                    "Content-Type": self.headers.get("Content-Type", "application/json"),
                    "Accept": "application/json"
                },
                method=method
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                resp_data = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(resp_data)
        except urllib.error.HTTPError as he:
            self.send_response(he.code)
            self.send_header("Content-Type", "application/json")
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(he.read())
        except Exception as e:
            print(f"[Ollama Proxy Error] {e}", file=sys.stderr)
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(json.dumps({"error": f"Failed to connect to Ollama at {OLLAMA_TARGET_BASE}: {e}"}).encode("utf-8"))

    def _proxy_gemini_request(self, method="POST"):
        try:
            subpath = self.path[len("/api/gemini"):]
            if subpath and not subpath.startswith("/") and not subpath.startswith("?"):
                subpath = "/" + subpath
            
            # Extract query param or environment variable for API key
            env_key = os.environ.get("GEMINI_API_KEY", "").strip()
            has_key_param = "key=" in subpath

            if not has_key_param and env_key:
                sep = "&" if "?" in subpath else "?"
                subpath = f"{subpath}{sep}key={env_key}"

            target_url = f"https://generativelanguage.googleapis.com/v1beta/models{subpath}"
            
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else None

            headers = {
                "Content-Type": self.headers.get("Content-Type", "application/json"),
                "Accept": "application/json"
            }
            # Forward x-goog-api-key header if sent by client or from env
            header_key = (self.headers.get("x-goog-api-key") or env_key).strip()
            if header_key:
                headers["x-goog-api-key"] = header_key

            req = urllib.request.Request(
                target_url,
                data=body,
                headers=headers,
                method=method
            )
            with urllib.request.urlopen(req, timeout=35) as resp:
                resp_data = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self.send_header("Cache-Control", "no-store")
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(resp_data)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except urllib.error.HTTPError as he:
            try:
                self.send_response(he.code)
                self.send_header("Content-Type", "application/json")
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(he.read())
            except (BrokenPipeError, ConnectionResetError):
                pass
        except Exception as e:
            print(f"[Gemini Proxy Error] {e}", file=sys.stderr)
            try:
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self._send_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({"error": f"Failed to connect to Google Gemini API: {e}"}).encode("utf-8"))
            except (BrokenPipeError, ConnectionResetError):
                pass

def prefetch_upstream_matches():
    """Pre-fetches matches on startup without crashing the background thread if offline."""
    try:
        fetch_upstream_matches()
    except Exception as e:
        print(f"[Proxy] Startup prefetch skipped: {e}", file=sys.stderr)

if __name__ == "__main__":
    web_dir = os.path.dirname(os.path.abspath(__file__))
    os.chdir(web_dir)

    # Pre-fetch matches in background immediately on startup
    threading.Thread(target=prefetch_upstream_matches, daemon=True).start()

    # Use ThreadingHTTPServer for concurrent non-blocking static + API requests
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer(("", PORT), FastProxyHTTPRequestHandler) as httpd:
        print(f"🚀 Football Team Builder running at: http://localhost:{PORT}")
        print(f"⚡ League API Proxy active at: http://localhost:{PORT}/api/matches")
        print(f"🤖 Ollama AI Proxy active at: http://localhost:{PORT}/api/ollama/* -> {OLLAMA_TARGET_BASE}/*")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down server.")
