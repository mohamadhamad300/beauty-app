import http.server
import socketserver
import socket
import os
import sys
import json
import base64
import threading
import subprocess
import time
import signal
import shutil
import urllib.request
from pathlib import Path
from urllib.parse import urlparse, parse_qs

PORT = 8720
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
RELEASE_APK = os.path.join(BASE_DIR, "android", "app", "build", "outputs", "apk", "release", "app-release.apk")
DEBUG_APK = os.path.join(BASE_DIR, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk")
GIT_EXE = shutil.which("git") or r"C:\Program Files\Git\cmd\git.exe"
GITHUB_REPO = "mohamadhamad300/beauty-app"
OTA_MANIFEST_URL = f"https://github.com/{GITHUB_REPO}/releases/download/ota-latest/manifest.json"

metro_process = None
metro_port = 8081
building = False
build_log = []
build_type = "none"
_github_cache = {"ts": 0, "data": None}

# Latest camera frame received from the phone (app AR loop or /phone-camera page).
_phone_stream = {
    "jpeg": None,
    "result": None,
    "ts": 0.0,
    "serial": 0,
    "from": "",
    "width": 0,
    "height": 0,
}
_phone_lock = threading.Lock()

def get_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    finally:
        s.close()

def log(msg):
    build_log.append(f"[{time.strftime('%H:%M:%S')}] {msg}")
    if len(build_log) > 200:
        build_log[:] = build_log[-100:]

def apk_size(path):
    return os.path.getsize(path) if os.path.exists(path) else 0

def _is_local_client(addr):
    return addr in ("127.0.0.1", "::1", get_ip())

def store_phone_frame(jpeg, result=None, source="", width=0, height=0):
    """Keep the newest JPEG frame coming from the phone camera."""
    if not jpeg or len(jpeg) < 128 or not jpeg.startswith(b"\xff\xd8"):
        return None
    if not (width and height):
        try:
            import io
            from PIL import Image
            with Image.open(io.BytesIO(jpeg)) as im:
                width, height = im.size
        except Exception:
            width = height = 0
    with _phone_lock:
        _phone_stream["jpeg"] = jpeg
        _phone_stream["result"] = result
        _phone_stream["ts"] = time.time()
        _phone_stream["serial"] += 1
        _phone_stream["from"] = source
        _phone_stream["width"] = int(width or 0)
        _phone_stream["height"] = int(height or 0)
        return _phone_stream["serial"]

def phone_stream_meta():
    with _phone_lock:
        has = _phone_stream["jpeg"] is not None
        age = int((time.time() - _phone_stream["ts"]) * 1000) if has else None
        return {
            "ok": has,
            "serial": _phone_stream["serial"],
            "age_ms": age,
            "from": _phone_stream["from"],
            "width": _phone_stream["width"],
            "height": _phone_stream["height"],
            "bytes": len(_phone_stream["jpeg"]) if has else 0,
        }

def fetch_json(url, timeout=6):
    req = urllib.request.Request(url, headers={"User-Agent": "beauty-dev-server", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))

def github_status():
    now = time.time()
    if _github_cache["data"] is not None and now - _github_cache["ts"] < 15:
        return _github_cache["data"]
    try:
        data = fetch_json(f"https://api.github.com/repos/{GITHUB_REPO}/actions/runs?per_page=1")
        run = (data.get("workflow_runs") or [None])[0]
        result = None
        if run:
            result = {
                "run_number": run.get("run_number"),
                "status": run.get("status"),
                "conclusion": run.get("conclusion"),
                "html_url": run.get("html_url"),
                "head_sha": (run.get("head_sha") or "")[:7],
            }
    except Exception:
        result = None
    _github_cache["ts"] = now
    if result is not None:
        _github_cache["data"] = result
    return _github_cache["data"]

def ota_manifest():
    try:
        return fetch_json(OTA_MANIFEST_URL)
    except Exception:
        return None

def git_recent_log(n=3):
    try:
        out = subprocess.run([GIT_EXE, "log", f"-{n}", "--format=%h %s"], cwd=BASE_DIR, capture_output=True, text=True, timeout=10)
        return [l.strip() for l in out.stdout.splitlines() if l.strip()]
    except Exception:
        return []

def ar_connections():
    """MediaPipe face-mesh edge lists as JSON-friendly dict for the /ar page."""
    path = os.path.join(
        BASE_DIR, "ml_backend", "ml_venv", "Lib", "site-packages",
        "mediapipe", "python", "solutions", "face_mesh_connections.py",
    )
    try:
        class _Set(list):
            def union(self, *others):
                out = _Set(self)
                for other in others:
                    out.extend(other)
                return out

        ns = {"frozenset": _Set}
        with open(path, encoding="utf-8") as f:
            exec(compile(f.read(), path, "exec"), ns)
        keys = [
            "FACEMESH_TESSELATION", "FACEMESH_FACE_OVAL", "FACEMESH_LIPS",
            "FACEMESH_LEFT_EYE", "FACEMESH_RIGHT_EYE",
            "FACEMESH_LEFT_EYEBROW", "FACEMESH_RIGHT_EYEBROW",
        ]
        return {k: [list(p) for p in ns.get(k, [])] for k in keys}
    except Exception:
        return {}

class DevHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        params = parse_qs(parsed.query)

        if path == "/":
            self.send_html(self.dashboard_html())
        elif path == "/ar":
            self.send_html(self.ar_page_html())
        elif path == "/phone-camera":
            self.send_html(self.phone_camera_html())
        elif path == "/api/camera/frame":
            with _phone_lock:
                jpeg = _phone_stream["jpeg"]
                serial = _phone_stream["serial"]
                age = int((time.time() - _phone_stream["ts"]) * 1000) if jpeg else None
            if not jpeg:
                self.send_response(204)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("X-Frame-Serial", str(serial))
            self.send_header("X-Frame-Age-Ms", str(age or 0))
            self.send_header("Content-Length", str(len(jpeg)))
            self.end_headers()
            self.wfile.write(jpeg)
        elif path == "/api/camera/latest":
            try:
                since = int((params.get("since") or ["-1"])[0])
            except ValueError:
                since = -1
            with _phone_lock:
                jpeg = _phone_stream["jpeg"]
                result = _phone_stream["result"]
                serial = _phone_stream["serial"]
                ts = _phone_stream["ts"]
                source = _phone_stream["from"]
                width = _phone_stream["width"]
                height = _phone_stream["height"]
            if not jpeg:
                self.send_json({"ok": False, "error": "no phone frames yet"})
            elif serial <= since:
                age = int((time.time() - ts) * 1000)
                self.send_json({
                    "ok": True, "unchanged": True, "serial": serial,
                    "age_ms": age, "from": source, "width": width, "height": height,
                })
            else:
                age = int((time.time() - ts) * 1000)
                self.send_json({
                    "ok": True,
                    "unchanged": False,
                    "serial": serial,
                    "age_ms": age,
                    "from": source,
                    "width": width,
                    "height": height,
                    "bytes": len(jpeg),
                    "image": base64.b64encode(jpeg).decode(),
                    "result": result,
                })
        elif path == "/api/camera/state":
            self.send_json(phone_stream_meta())
        elif path == "/api/ar/sample":
            sample = os.path.join(BASE_DIR, "local-artifacts", "face.jpg")
            if os.path.exists(sample):
                with open(sample, "rb") as f:
                    self.send_json({"ok": True, "image": base64.b64encode(f.read()).decode()})
            else:
                self.send_json({"ok": False, "error": "sample image not found"})
        elif path == "/api/ar/face-crop":
            crop = os.path.join(BASE_DIR, "local-artifacts", "face_crop.jpg")
            if os.path.exists(crop):
                with open(crop, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            else:
                self.send_error(404, "face crop not found")
        elif path == "/api/status":
            self.send_json({
                "metro": metro_process is not None and metro_process.poll() is None,
                "building": building,
                "build_type": build_type,
                "release_size": apk_size(RELEASE_APK),
                "debug_size": apk_size(DEBUG_APK),
                "metro_port": metro_port,
                "ip": get_ip(),
                "github": github_status(),
                "ota": ota_manifest(),
                "git_log": git_recent_log(3),
            })
        elif path == "/api/logs":
            self.send_json({"logs": build_log[-50:]})
        elif path == "/api/download":
            kind = params.get("type", ["release"])[0]
            if kind == "release":
                # Fresh CI-built APK from the public rolling GitHub release
                # (no GitHub login needed on the phone). The locally built
                # file may be stale, so always prefer the published asset.
                self.send_response(302)
                self.send_header("Location", f"https://github.com/{GITHUB_REPO}/releases/download/ota-latest/app-release.apk")
                self.end_headers()
                return
            apk = DEBUG_APK
            if os.path.exists(apk):
                size = os.path.getsize(apk)
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.android.package-archive")
                self.send_header("Content-Disposition", f"attachment; filename=app-{kind}.apk")
                self.send_header("Content-Length", str(size))
                self.send_header("Connection", "close")
                self.end_headers()
                with open(apk, "rb") as f:
                    shutil.copyfileobj(f, self.wfile)
            else:
                self.send_error(404, f"{kind} APK not found")
        else:
            self.send_error(404)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        params = parse_qs(parsed.query)
        content_len = int(self.headers.get("Content-Length", 0))
        raw_body = self.rfile.read(content_len) if content_len else b""
        try:
            data = json.loads(raw_body.decode("utf-8", "replace"))
        except Exception:
            data = {}
        if not isinstance(data, dict):
            data = {}

        if path == "/api/camera/frame":
            source = (params.get("source") or [self.client_address[0]])[0]
            jpeg = raw_body
            if jpeg[:1] in (b"{", b"["):
                img_b64 = str(data.get("image") or "")
                if img_b64.startswith("data:"):
                    img_b64 = img_b64.split(",", 1)[-1]
                try:
                    jpeg = base64.b64decode(img_b64)
                except Exception:
                    jpeg = b""
            serial = store_phone_frame(jpeg, result=None, source=source)
            if serial is None:
                self.send_json({"ok": False, "error": "not a JPEG frame"})
            else:
                self.send_json({"ok": True, "serial": serial, "bytes": len(jpeg)})
        elif path == "/api/ar/detect":
            self._ar_detect(data)
        elif path == "/api/metro/start":
            threading.Thread(target=self._start_metro, daemon=True).start()
            self.send_json({"status": "starting"})
        elif path == "/api/metro/stop":
            self._stop_metro()
            self.send_json({"status": "stopped"})
        elif path == "/api/metro/reload":
            self._reload_metro()
            self.send_json({"status": "reloading"})
        elif path == "/api/build/release":
            threading.Thread(target=self._run_build, args=("release",), daemon=True).start()
            self.send_json({"status": "building"})
        elif path == "/api/build/debug":
            threading.Thread(target=self._run_build, args=("debug",), daemon=True).start()
            self.send_json({"status": "building"})
        elif path == "/api/push":
            threading.Thread(target=self._run_push, daemon=True).start()
            self.send_json({"status": "pushing"})
        else:
            self.send_error(404)

    def _ar_detect(self, data):
        try:
            img_b64 = data.get("image") or ""
            if img_b64.startswith("data:"):
                img_b64 = img_b64.split(",", 1)[-1]
            raw = base64.b64decode(img_b64)
            if not raw:
                self.send_json({"ok": False, "error": "empty image"})
                return
            t0 = time.time()
            import ar_detect
            mode = str(data.get("mode") or "all").lower()
            if mode not in ("all", "t1", "t3"):
                mode = "all"
            result = ar_detect.detect_jpeg(raw, mode=mode)
            result["ok"] = True
            result["ms"] = int((time.time() - t0) * 1000)

            # Mirror the exact frame the phone just analysed, so the desktop
            # viewer can show the phone camera without any extra app build.
            ua = (self.headers.get("User-Agent") or "").lower()
            if "okhttp" in ua or not _is_local_client(self.client_address[0]):
                store_phone_frame(
                    raw, result=result, source=self.client_address[0],
                )

            fusion = result.get("fusion") or {}
            log(
                f"AR detect[{mode}]: face={result['face']} presence={result['presence']} "
                f"runs={result['runs']} fusion={fusion.get('method')} "
                f"d={fusion.get('distance')} {result['ms']}ms"
            )
            self.send_json(result)
        except Exception as e:
            log(f"AR detect error: {e}")
            self.send_json({"ok": False, "error": str(e)})

    def ar_page_html(self):
        try:
            with open(os.path.join(BASE_DIR, "ar_page.html"), encoding="utf-8") as f:
                page = f.read()
        except Exception as e:
            return f"<html><body>ar_page.html missing: {e}</body></html>"
        return page.replace("/*__CONNS__*/{}", json.dumps(ar_connections()))

    def phone_camera_html(self):
        try:
            with open(os.path.join(BASE_DIR, "phone_camera.html"), encoding="utf-8") as f:
                return f.read()
        except Exception as e:
            return f"<html><body>phone_camera.html missing: {e}</body></html>"

    def _start_metro(self):
        global metro_process
        try:
            if metro_process and metro_process.poll() is None:
                log("Metro already running")
                return
            log("Starting Metro bundler...")
            env = os.environ.copy()
            candidates = [r"H:\Node\npx.cmd", shutil.which("npx.cmd"), shutil.which("npx")]
            npx_path = next((c for c in candidates if c and os.path.exists(c)), None)
            if not npx_path:
                log("npx not found (looked in H:\\Node and PATH)")
                return
            metro_process = subprocess.Popen(
                [npx_path, "react-native", "start",
                 "--host", "0.0.0.0", "--port", str(metro_port)],
                cwd=BASE_DIR, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                text=True, bufsize=1, encoding="utf-8", errors="replace"
            )
            log(f"Metro PID: {metro_process.pid}")
            threading.Thread(target=self._pipe_metro_logs, daemon=True).start()
        except Exception as e:
            log(f"Metro start error: {e}")

    def _pipe_metro_logs(self):
        global metro_process
        if not metro_process or not metro_process.stdout:
            return
        for line in metro_process.stdout:
            line = line.rstrip()
            if line:
                log(f"[Metro] {line}")
        log("Metro stopped")

    def _stop_metro(self):
        global metro_process
        if metro_process:
            if metro_process.poll() is None:
                if os.name == "nt":
                    subprocess.run(["taskkill", "/F", "/T", "/PID", str(metro_process.pid)], capture_output=True)
                else:
                    metro_process.send_signal(signal.SIGTERM)
                log("Metro stopped")
            metro_process = None

    def _reload_metro(self):
        try:
            url = f"http://localhost:{metro_port}/reload"
            log(f"Reloading Metro clients via {url}")
            urllib.request.urlopen(url, timeout=5)
            log("Metro reload triggered")
        except Exception as e:
            log(f"Metro reload error: {e}")

    def _run_build(self, kind):
        global building, build_type
        if building:
            log(f"Build already in progress ({build_type})")
            return
        building = True
        build_type = kind
        log(f"Starting {kind} build...")
        try:
            env = os.environ.copy()
            if os.path.isdir(r"G:\javawin10\java17"):
                env["JAVA_HOME"] = r"G:\javawin10\java17"
            if os.path.isdir(r"G:\androidsdk"):
                env["ANDROID_HOME"] = r"G:\androidsdk"
                env["ANDROID_SDK_ROOT"] = r"G:\androidsdk"
            result = subprocess.run(
                ["cmd", "/c", f"cd /d {BASE_DIR}\\android && .\\gradlew assemble{kind.capitalize()} --console=plain"],
                capture_output=True, text=True, timeout=3600, env=env,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            for line in (result.stdout or "").split("\n"):
                line = line.strip()
                if line and ("BUILD" in line or "ERROR" in line or "Task :app:" in line):
                    log(f"[Gradle] {line}")
            if result.returncode == 0:
                size = apk_size(RELEASE_APK if kind == "release" else DEBUG_APK) // (1024*1024)
                log(f"BUILD SUCCESS — {kind} APK: {size}MB")
            else:
                for line in (result.stderr or "").split("\n")[-10:]:
                    if line.strip():
                        log(f"[ERROR] {line.strip()}")
                log(f"BUILD FAILED (code {result.returncode})")
        except subprocess.TimeoutExpired:
            log("BUILD TIMEOUT (60 min)")
        except Exception as e:
            log(f"BUILD ERROR: {e}")
        building = False
        build_type = "none"

    def _run_push(self):
        def run(cmd):
            log("$ " + " ".join(cmd))
            r = subprocess.run(cmd, cwd=BASE_DIR, capture_output=True, text=True, timeout=900)
            for line in ((r.stdout or "") + (r.stderr or "")).splitlines():
                if line.strip():
                    log(line.strip())
            return r.returncode
        try:
            log("Pushing to GitHub...")
            run([GIT_EXE, "add", "-A"])
            code = run([GIT_EXE, "commit", "-m", f"update {time.strftime('%Y-%m-%d %H:%M:%S')}"])
            if code != 0:
                log("Nothing new to commit (or commit skipped).")
            code = run([GIT_EXE, "push", "origin", "master"])
            log("PUSH SUCCESS - GitHub Actions build started" if code == 0 else f"PUSH FAILED (code {code})")
        except Exception as e:
            log(f"PUSH ERROR: {e}")

    def dashboard_html(self):
        ip = get_ip()
        return f"""<!DOCTYPE html>
<html dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Beauty App Dev Server</title>
<style>
*{{margin:0;padding:0;box-sizing:border-box}}
body{{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#111;color:#eee;padding:16px;max-width:1200px;margin:auto}}
h1{{font-size:20px;margin-bottom:4px;color:#fff}}
.sub{{color:#888;font-size:13px;margin-bottom:20px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:20px}}
.card{{background:#1e1e1e;border-radius:12px;padding:16px}}
.card h3{{font-size:13px;color:#888;margin-bottom:8px;text-transform:uppercase;letter-spacing:0.5px}}
.card .val{{font-size:24px;font-weight:700;color:#fff}}
.card .val.green{{color:#4CAF50}}
.card .val.red{{color:#F44336}}
.card .val.orange{{color:#FF9800}}
.card .val.blue{{color:#2196F3}}
.btn{{display:inline-flex;align-items:center;gap:6px;padding:10px 20px;border-radius:8px;border:none;font-size:14px;font-weight:600;cursor:pointer;text-decoration:none;transition:opacity .2s;margin:4px}}
.btn:hover{{opacity:.8}}
.btn:disabled{{opacity:.4;cursor:not-allowed}}
.btn-green{{background:#4CAF50;color:#fff}}
.btn-red{{background:#F44336;color:#fff}}
.btn-blue{{background:#2196F3;color:#fff}}
.btn-gray{{background:#333;color:#eee}}
.btn-group{{margin-top:12px;display:flex;flex-wrap:wrap;gap:4px}}
.log-box{{background:#0a0a0a;border-radius:8px;padding:12px;font-family:monospace;font-size:12px;height:300px;overflow-y:auto;white-space:pre-wrap;line-height:1.5;margin-bottom:16px;border:1px solid #222}}
.log-box .info{{color:#888}}
.log-box .metro{{color:#64B5F6}}
.log-box .success{{color:#4CAF50}}
.log-box .error{{color:#F44336}}
.actions{{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:20px}}
.qr{{background:#fff;padding:12px;border-radius:8px;display:inline-block}}
@media(max-width:600px){{.grid{{grid-template-columns:1fr 1fr}}}}
</style>
</head>
<body>
<h1>Beauty App Dev Server</h1>
<p class="sub">http://{ip}:{PORT} — AI Skin Diagnosis &amp; AR Makeup (bare React Native, no Expo)</p>

<div class="grid" id="status-grid">
<div class="card"><h3>Metro Bundler</h3><div class="val orange" id="metro-status">checking...</div></div>
<div class="card"><h3>Release APK (local)</h3><div class="val blue" id="release-size">-</div></div>
<div class="card"><h3>Debug APK (local)</h3><div class="val blue" id="debug-size">-</div></div>
<div class="card"><h3>Build Status</h3><div class="val" id="build-status">idle</div></div>
<div class="card"><h3>GitHub Build</h3><div class="val orange" id="gh-status">checking...</div></div>
<div class="card"><h3>OTA Update</h3><div class="val blue" id="ota-status">-</div></div>
<div class="card"><h3>Latest Commit</h3><div class="val" style="font-size:13px;line-height:1.5" id="git-head">-</div></div>
</div>

<div class="actions" id="actions">
<button class="btn btn-green" id="btn-metro" onclick="toggleMetro()">Start Metro</button>
<button class="btn btn-blue" onclick="buildApp('release')">Build Release (local)</button>
<button class="btn btn-blue" onclick="buildApp('debug')">Build Debug (local)</button>
<button class="btn btn-gray" id="dl-release" onclick="downloadApk('release')">Download Release APK</button>
<button class="btn btn-gray" id="dl-debug" onclick="downloadApk('debug')">Download Debug APK</button>
<a class="btn btn-blue" href="/ar" target="_blank" rel="noopener">Face Mesh Preview</a>
<a class="btn btn-green" href="/phone-camera" target="_blank" rel="noopener">Phone Camera Stream</a>
<a class="btn btn-gray" href="https://github.com/mohamadhamad300/beauty-app/actions" target="_blank" rel="noopener">GitHub Actions</a>
<a class="btn btn-green" id="dl-ota" style="display:none" href="https://github.com/mohamadhamad300/beauty-app/releases/download/ota-latest/update.zip">Download OTA Update (zip)</a>
<button class="btn btn-red" onclick="pushGitHub()">Push to GitHub</button>
<button class="btn btn-gray" id="btn-reload" onclick="reloadMetro()">Reload Metro</button>
</div>

<p class="sub">Phone test: install the Debug APK, start Metro here, then scan/open http://{ip}:{metro_port} in the app (same Wi-Fi), or connect the phone by USB and run: adb reverse tcp:{metro_port} tcp:{metro_port}</p>

<div class="log-box" id="log-box">Waiting for logs...</div>

<script>
function addLog(msg, cls) {{
var el=document.getElementById('log-box');
if(el.innerHTML=='Waiting for logs...')el.innerHTML='';
var d=document.createElement('div');
d.className=cls||'info';
d.textContent=msg;
el.appendChild(d);
el.scrollTop=el.scrollHeight;
}}
function $(id){{return document.getElementById(id)}}

function poll() {{
fetch('/api/status').then(r=>r.json()).then(d=>{{
$('metro-status').textContent=d.metro?'Running on :'+d.metro_port:'Stopped';
$('metro-status').className='val '+(d.metro?'green':'red');
$('release-size').textContent=(d.release_size/1e6).toFixed(1)+' MB';
$('debug-size').textContent=(d.debug_size/1e6).toFixed(1)+' MB';
$('build-status').textContent=d.building?'Building '+d.build_type+'...':'Idle';
$('build-status').className='val '+(d.building?'orange':'');
$('btn-metro').textContent=d.metro?'Stop Metro':'Start Metro';
$('btn-metro').className='btn '+(d.metro?'btn-red':'btn-green');
$('dl-release').style.display=d.release_size?'inline-flex':'none';
$('dl-debug').style.display=d.debug_size?'inline-flex':'none';
$('gh-status').textContent=d.github?('#'+d.github.run_number+' '+(d.github.conclusion||d.github.status)):'n/a';
$('gh-status').className='val '+(d.github&&d.github.conclusion==='success'?'green':(d.github&&d.github.conclusion==='failure'?'red':'orange'));
$('ota-status').textContent=d.ota?d.ota.version:'not published yet';
$('git-head').textContent=d.git_log&&d.git_log.length?d.git_log[0]:'-';
$('dl-ota').style.display=d.ota?'inline-flex':'none';
}});
fetch('/api/logs').then(r=>r.json()).then(d=>{{
var el=$('log-box');
if(d.logs.length){{
el.innerHTML='';
d.logs.forEach(function(l){{
var cls='info';
if(l.includes('BUILD SUCCESS')||l.includes('SUCCESS'))cls='success';
else if(l.includes('ERROR')||l.includes('FAILED'))cls='error';
else if(l.includes('[Metro]'))cls='metro';
var row=document.createElement('div');row.className=cls;row.textContent=l;el.appendChild(row);
}});
el.scrollTop=el.scrollHeight;
}}
}});
}}

function reloadMetro() {{
addLog('Reloading Metro...','metro');
fetch('/api/metro/reload',{{method:'POST'}}).then(function(){{setTimeout(poll,2000)}});
}}

function toggleMetro() {{
fetch('/api/status').then(r=>r.json()).then(d=>{{
var url=d.metro?'/api/metro/stop':'/api/metro/start';
fetch(url,{{method:'POST'}}).then(function(){{setTimeout(poll,2000)}});
}});
}}

function buildApp(kind) {{
addLog('Starting '+kind+' build...','info');
fetch('/api/build/'+kind,{{method:'POST'}});
setTimeout(poll,1000);
}}

function pushGitHub() {{
addLog('Pushing to GitHub...','metro');
fetch('/api/push',{{method:'POST'}}).then(function(){{setTimeout(poll,1500)}});
}}

function downloadApk(kind) {{
window.location.href='/api/download?type='+kind;
}}

setInterval(poll,2000);
poll();
</script>
</body></html>"""

    def send_html(self, html):
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_error(self, code, msg=""):
        self.send_response(code)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(msg.encode())

    def log_message(self, fmt, *args):
        pass

if __name__ == "__main__":
    ip = get_ip()
    print("=" * 50)
    print("  Beauty App Dev Server")
    print("=" * 50)
    print(f"  Dashboard: http://localhost:{PORT}  (also http://{ip}:{PORT})")
    print(f"  Metro:     http://{ip}:{metro_port}")
    print()
    print("  Controls:")
    print("    · Start/Stop Metro bundler")
    print("    · Build Release / Debug APK (local, JDK17)")
    print("    · Download APK")
    print("    · Push to GitHub + follow Actions build & OTA")
    print("=" * 50)

    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("0.0.0.0", PORT), DevHandler) as httpd:
        httpd.serve_forever()
