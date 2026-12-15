"""Glow AR - desktop face-mesh viewer.

A Tkinter window that runs the same MediaPipe face_landmark model on the PC
and draws the 468-point mesh over a photo, so the algorithm can be checked
visually without a phone. Open any image or use the bundled sample.

Usage: python ar_viewer.py [image.jpg]
"""

import os
import sys
import threading
import time
import traceback
import base64
import io
import json
import urllib.request

import tkinter as tk
from tkinter import filedialog, messagebox

from PIL import Image, ImageDraw, ImageTk

import ar_detect
import ar_visualize

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SAMPLE_PATH = os.path.join(BASE_DIR, "local-artifacts", "face.jpg")
SERVER_BASE = os.environ.get("GLOW_SERVER", "http://127.0.0.1:8720").rstrip("/")

BG = "#141414"
BAR_BG = "#1e1e1e"
CANVAS_BG = "#0b0b0b"
ACCENT = "#2d6cdf"
OK = "#6fdc8c"
WARN = "#e6c15a"
ERR = "#ef6b6b"

LEGEND = (
    ("Face oval", "#ffffff"),
    ("Lips", "#ff285a"),
    ("Eyes", "#aa5aff"),
    ("Brows", "#5abeff"),
    ("Nose", "#00dcff"),
    ("Blush", "#ff96be"),
    ("Mesh", "#00ff96"),
)


class Viewer:
    def __init__(self, root, auto_phone=False):
        self.root = root
        root.title("Glow AR - Face Mesh Viewer")

        screen_w = root.winfo_screenwidth()
        screen_h = root.winfo_screenheight()
        win_w = min(1060, screen_w - 80)
        win_h = min(840, screen_h - 120)
        pos_x = max(0, (screen_w - win_w) // 2)
        pos_y = max(0, (screen_h - win_h) // 2 - 20)
        root.geometry(f"{win_w}x{win_h}+{pos_x}+{pos_y}")
        root.minsize(760, 520)
        root.configure(bg=BG)

        self.data = None
        self.result = None
        self.base_image = None
        self.photo = None
        self.ms = None
        self.busy = False
        self._draw_job = None
        self.cam = None
        self.cam_job = None
        self.cam_busy = False
        self.cam_running = False
        self.phone_job = None
        self.phone_running = False
        self.phone_busy = False
        self.phone_serial = -1
        self.phone_frames = 0
        self.phone_started = 0.0
        self.phone_stale = False

        self.mesh_var = tk.BooleanVar(value=True)
        self.points_var = tk.BooleanVar(value=True)
        self.outline_var = tk.BooleanVar(value=True)
        self.pixels_only_var = tk.BooleanVar(value=True)
        self.path_var = tk.StringVar(value="")
        self.status_var = tk.StringVar(value="Loading sample...")

        self._build_ui()

        root.bind("<Control-o>", lambda _e: self.open_image())
        root.bind("<Control-s>", lambda _e: self.save_image())
        root.protocol("WM_DELETE_WINDOW", self._close)
        root.after(150, self.load_sample)
        if auto_phone:
            root.after(2000, self.start_phone_camera)

    # ---------------------------------------------------------------- UI

    def _build_ui(self):
        bar = tk.Frame(self.root, bg=BAR_BG, padx=10, pady=8)
        bar.pack(side="top", fill="x")

        def button(text, command):
            return tk.Button(
                bar, text=text, command=command, bg=ACCENT, fg="white",
                activebackground="#3d7cef", activeforeground="white",
                relief="flat", padx=14, pady=6, cursor="hand2",
                font=("Segoe UI", 10, "bold"),
            )

        button("Sample", self.load_sample).pack(side="left", padx=(0, 6))
        self.cam_btn = button("Camera", self.toggle_camera)
        self.cam_btn.pack(side="left", padx=6)
        self.phone_btn = button("Phone cam", self.toggle_phone_camera)
        self.phone_btn.pack(side="left", padx=6)
        button("Open image...", self.open_image).pack(side="left", padx=6)
        button("Save drawing", self.save_image).pack(side="left", padx=6)

        for text, var in (
            ("Mesh", self.mesh_var),
            ("Points", self.points_var),
            ("Outline", self.outline_var),
            ("Face pixels only", self.pixels_only_var),
        ):
            tk.Checkbutton(
                bar, text=text, variable=var, command=self.rerender,
                bg=BAR_BG, fg="#dddddd", selectcolor="#333333",
                activebackground=BAR_BG, activeforeground="#ffffff",
                font=("Segoe UI", 9),
            ).pack(side="left", padx=4)

        tk.Label(
            bar, textvariable=self.path_var, bg=BAR_BG, fg="#888888",
            font=("Segoe UI", 9),
        ).pack(side="right")

        self.canvas = tk.Canvas(
            self.root, bg=CANVAS_BG, highlightthickness=0, bd=0,
        )
        self.canvas.pack(fill="both", expand=True, padx=10, pady=(10, 0))
        self.canvas.bind("<Configure>", lambda _e: self.draw())

        bottom = tk.Frame(self.root, bg=BG)
        bottom.pack(side="bottom", fill="x", padx=12, pady=8)

        legend = tk.Frame(bottom, bg=BG)
        legend.pack(side="bottom", fill="x", pady=(6, 0))
        for text, color in LEGEND:
            item = tk.Frame(legend, bg=BG)
            item.pack(side="left", padx=(0, 14))
            tk.Frame(item, bg=color, width=10, height=10).pack(side="left", padx=(0, 5))
            tk.Label(
                item, text=text, bg=BG, fg="#999999",
                font=("Segoe UI", 8),
            ).pack(side="left")

        self.status = tk.Label(
            bottom, textvariable=self.status_var, bg=BG, fg=OK,
            anchor="w", justify="left", font=("Consolas", 10),
        )
        self.status.pack(side="top", fill="x")

    # ------------------------------------------------------------ loading

    def toggle_camera(self):
        if self.cam_running:
            self.stop_camera()
        else:
            self.start_camera()

    def start_camera(self):
        import cv2
        if self.cam_running:
            return
        if self.phone_running:
            self.stop_phone_camera()
        self.cam = cv2.VideoCapture(0)
        if not self.cam.isOpened():
            self.cam = None
            self.status_var.set("تعذر فتح الكاميرا")
            return
        self.cam_running = True
        try:
            self.cam_btn.config(text="Stop camera")
        except Exception:
            pass
        self.status_var.set("الكاميرا تعمل... جارٍ الكشف على الفيديو")
        self._camera_tick()

    def stop_camera(self):
        self.cam_running = False
        if self.cam_job is not None:
            try:
                self.root.after_cancel(self.cam_job)
            except Exception:
                pass
            self.cam_job = None
        if self.cam is not None:
            try:
                self.cam.release()
            except Exception:
                pass
            self.cam = None
        self.cam_busy = False
        try:
            self.cam_btn.config(text="Camera")
        except Exception:
            pass
        self.status_var.set("تم إيقاف الكاميرا")

    def _camera_tick(self):
        if not self.cam_running or self.cam is None:
            return
        import cv2
        ok, frame = self.cam.read()
        if not ok:
            self.cam_job = self.root.after(30, self._camera_tick)
            return
        # show frame immediately
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        im = Image.fromarray(rgb)
        self.base_image = im
        self.draw()
        # detect async (throttled)
        if not self.cam_busy:
            self.cam_busy = True
            ok2, buf = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), 75])
            if ok2:
                data = buf.tobytes()
                def worker(d=data, image=im):
                    try:
                        result = ar_detect.detect_jpeg(d)
                        self.root.after(0, lambda: self._on_camera_result(image, result, None))
                    except Exception as e:
                        self.root.after(0, lambda: self._on_camera_result(image, None, str(e)))
                threading.Thread(target=worker, daemon=True).start()
            else:
                self.cam_busy = False
        self.cam_job = self.root.after(30, self._camera_tick)

    def _face_pixels_only(self, image, result):
        """Keep only face-oval pixels; flatten the rest to a dark backdrop."""
        if not self.pixels_only_var.get():
            return image
        landmarks = (result or {}).get("landmarks") or []
        if not landmarks:
            return image
        w, h = image.size
        oval = [
            (landmarks[i][0] * w, landmarks[i][1] * h)
            for i in ar_detect.FACE_OVAL if i < len(landmarks)
        ]
        if len(oval) < 3:
            return image
        mask = Image.new("L", (w, h), 0)
        ImageDraw.Draw(mask).polygon(oval, fill=255)
        bg = Image.new("RGB", (w, h), (11, 11, 11))
        out = Image.composite(image.convert("RGB"), bg, mask)
        xs = [p[0] for p in oval]
        ys = [p[1] for p in oval]
        mx = (max(xs) - min(xs)) * 0.08
        my = (max(ys) - min(ys)) * 0.08
        box = (
            max(0, int(min(xs) - mx)),
            max(0, int(min(ys) - my)),
            min(w, int(max(xs) + mx)),
            min(h, int(max(ys) + my)),
        )
        return out.crop(box)

    def _on_camera_result(self, image, result, error):
        self.cam_busy = False
        if not self.cam_running:
            return
        if error:
            self.status_var.set(f"كاميرا: خطأ كشف ({error})")
            return
        self.data = result
        self.result = result
        self.base_image = self._face_pixels_only(image, result)
        pts = len(result.get("landmarks") or []) if result and result.get("face") else 0
        src = result.get("sources", {}) if result else {}
        t1 = src.get("t1", {})
        t3 = src.get("t3", {})
        shape = (result or {}).get("shape3dmm") or {}
        self.status_var.set(
            f"VIDEO {'FACE' if result.get('face') else 'NO FACE'} | T1 {'ok' if t1.get('face') else '-'} {t1.get('ms','-')}ms"
            f" | T3 {'ok' if t3.get('face') else '-'} {t3.get('ms','-')}ms"
            f" | pts {pts} | dev {shape.get('deviation','-')}"
        )
        self.draw()

    # ------------------------------------------------------- phone stream

    def toggle_phone_camera(self):
        if self.phone_running:
            self.stop_phone_camera()
        else:
            self.start_phone_camera()

    def start_phone_camera(self):
        if self.phone_running:
            return
        if self.cam_running:
            self.stop_camera()
        self.phone_running = True
        self.phone_busy = False
        self.phone_serial = -1
        self.phone_frames = 0
        self.phone_started = time.time()
        self.phone_stale = False
        try:
            self.phone_btn.config(text="Stop phone cam")
        except Exception:
            pass
        self.status.configure(fg=WARN)
        self.status_var.set(
            f"بانتظار بث الموبايل من {SERVER_BASE} — افتح تبويب بث الكاميرا في تطبيق Glow"
        )
        self._phone_tick()

    def stop_phone_camera(self):
        self.phone_running = False
        if self.phone_job is not None:
            try:
                self.root.after_cancel(self.phone_job)
            except Exception:
                pass
            self.phone_job = None
        self.phone_busy = False
        try:
            self.phone_btn.config(text="Phone cam")
        except Exception:
            pass
        self.status.configure(fg=OK)
        self.status_var.set("تم إيقاف بث الموبايل")

    def _phone_tick(self):
        if not self.phone_running:
            return
        if not self.phone_busy:
            self.phone_busy = True
            threading.Thread(
                target=self._phone_worker, args=(self.phone_serial,), daemon=True,
            ).start()
        self.phone_job = self.root.after(250, self._phone_tick)

    def _phone_worker(self, since):
        try:
            url = f"{SERVER_BASE}/api/camera/latest?since={since}"
            with urllib.request.urlopen(url, timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8", "replace"))
        except Exception as exc:
            self.root.after(0, self._on_phone_error, str(exc))
            return
        if not payload.get("ok") or payload.get("unchanged"):
            self.root.after(0, self._on_phone_meta, payload)
            return
        try:
            data = base64.b64decode(payload.get("image") or "")
            image = Image.open(io.BytesIO(data))
            image.load()
            image = image.convert("RGB")
        except Exception as exc:
            self.root.after(0, self._on_phone_error, "frame decode: " + str(exc))
            return
        self.root.after(0, self._on_phone_frame, data, image, payload)

    def _on_phone_meta(self, payload):
        self.phone_busy = False
        if not self.phone_running:
            return
        if not payload.get("ok"):
            self.status.configure(fg=WARN)
            self.status_var.set(
                f"بانتظار بث الموبايل من {SERVER_BASE} — افتح تبويب بث الكاميرا في تطبيق Glow"
            )
            return
        age = payload.get("age_ms")
        if age is not None and age > 4000:
            if not self.phone_stale:
                self.phone_stale = True
                self.status.configure(fg=WARN)
                self.status_var.set(
                    f"انقطع البث منذ {age // 1000} ثانية — تأكد أن شاشة AR تعمل على الموبايل"
                )
        elif self.phone_stale and age is not None:
            self.phone_stale = False
            self.status.configure(fg=OK)

    def _on_phone_error(self, error):
        self.phone_busy = False
        if not self.phone_running:
            return
        if not self.phone_stale:
            self.phone_stale = True
            self.status.configure(fg=ERR)
            self.status_var.set(
                f"تعذر الوصول للسيرفر {SERVER_BASE} — شغّل dev_server.py ({error})"
            )

    def _on_phone_frame(self, data, image, payload):
        self.phone_busy = False
        if not self.phone_running:
            return
        result = payload.get("result") or {}
        serial = payload.get("serial")
        age = payload.get("age_ms")
        if isinstance(serial, int):
            self.phone_serial = serial
        self.phone_frames += 1
        self.phone_stale = False
        self.data = data
        self.result = result
        self.ms = result.get("ms")
        try:
            self.render()
        except Exception:
            self.base_image = image
            self.draw()
        if not self.phone_running:
            return
        fps = self.phone_frames / max(0.001, time.time() - self.phone_started)
        t1 = (result.get("sources") or {}).get("t1") or {}
        t3 = (result.get("sources") or {}).get("t3") or {}
        face = bool(result.get("face"))
        self.status.configure(fg=OK if face else ERR)
        self.status_var.set(
            f"PHONE {'FACE' if face else 'NO FACE'} | ser {serial} | {fps:.1f} fps"
            f" | age {age}ms | {payload.get('width')}x{payload.get('height')}"
            f" | hit {result.get('ms', '-')}ms"
            f" | T1 {'ok' if t1.get('face') else '-'} {t1.get('ms', '-')}ms"
            f" | T3 {'ok' if t3.get('face') else '-'} {t3.get('ms', '-')}ms"
        )

    def load_sample(self):
        self.load(SAMPLE_PATH)

    def open_image(self):
        path = filedialog.askopenfilename(
            title="Choose a face photo",
            filetypes=[
                ("Images", "*.jpg *.jpeg *.png *.webp *.bmp"),
                ("All files", "*.*"),
            ],
        )
        if path:
            self.load(path)

    def load(self, path):
        if self.busy:
            return
        if self.phone_running:
            self.stop_phone_camera()
        if self.cam_running:
            self.stop_camera()
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError as exc:
            messagebox.showerror("Cannot read image", str(exc))
            return

        self.busy = True
        self.path_var.set(os.path.basename(path))
        self.status_var.set(f"Detecting ... {os.path.basename(path)}")
        self.status.configure(fg=WARN)

        threading.Thread(
            target=self._detect_worker, args=(path, data), daemon=True,
        ).start()

    def _detect_worker(self, path, data):
        try:
            t0 = time.time()
            result = ar_detect.detect_jpeg(data)
            ms = int((time.time() - t0) * 1000)
            self.root.after(0, self._on_result, data, result, ms, None)
        except Exception:
            self.root.after(0, self._on_result, data, None, 0, traceback.format_exc())

    def _on_result(self, data, result, ms, error):
        self.busy = False
        if error:
            self.status.configure(fg=ERR)
            self.status_var.set("Detection failed: " + error.strip().splitlines()[-1])
            messagebox.showerror("Detection failed", error)
            return

        self.data = data
        self.result = result
        self.ms = ms
        self.render()

    # ----------------------------------------------------------- rendering

    def rerender(self):
        if self.data and self.result:
            self.render()

    def render(self):
        try:
            self.base_image = ar_visualize.render(
                self.data, self.result,
                mesh=self.mesh_var.get(),
                points=self.points_var.get(),
                outline=self.outline_var.get(),
                pixels_only=self.pixels_only_var.get(),
            )
        except Exception:
            self.status.configure(fg=ERR)
            self.status_var.set("Render failed: " + traceback.format_exc().strip().splitlines()[-1])
            return

        r = self.result
        w, h = r["size"]
        if r.get("face"):
            text = (f"FACE âœ“   presence {r['presence']}   runs {r['runs']}   "
                    f"side {r.get('side')}   {w}x{h}   468 pts   {self.ms} ms")
            self.status.configure(fg=OK)
        else:
            text = (f"NO FACE   presence {r['presence']}   runs {r['runs']}   "
                    f"{w}x{h}   {self.ms} ms")
            self.status.configure(fg=ERR)
        self.status_var.set(text)
        self.draw()

    def draw(self):
        if self._draw_job is not None:
            self.root.after_cancel(self._draw_job)
        self._draw_job = self.root.after(60, self._draw_now)

    def _draw_now(self):
        self._draw_job = None
        if self.base_image is None:
            return

        cw = max(80, self.canvas.winfo_width())
        ch = max(80, self.canvas.winfo_height())
        iw, ih = self.base_image.size
        scale = min(cw / iw, ch / ih)
        nw = max(1, int(iw * scale))
        nh = max(1, int(ih * scale))

        resample = getattr(Image, "Resampling", Image).LANCZOS
        disp = self.base_image.resize((nw, nh), resample)
        self.photo = ImageTk.PhotoImage(disp)

        self.canvas.delete("all")
        self.canvas.create_image(cw // 2, ch // 2, image=self.photo, anchor="center")

    # ---------------------------------------------------------------- save

    def save_image(self):
        if self.base_image is None:
            return
        path = filedialog.asksaveasfilename(
            title="Save drawing",
            defaultextension=".png",
            initialfile="face_landmarks.png",
            filetypes=[("PNG image", "*.png"), ("JPEG image", "*.jpg")],
        )
        if not path:
            return
        try:
            image = self.base_image
            if path.lower().endswith((".jpg", ".jpeg")):
                image.convert("RGB").save(path, quality=92)
            else:
                image.save(path)
            self.status_var.set(f"Saved â†’ {path}")
            self.status.configure(fg=OK)
        except Exception as exc:
            messagebox.showerror("Cannot save", str(exc))

    # --------------------------------------------------------------- close

    def _close(self):
        try:
            self.stop_camera()
        except Exception:
            pass
        try:
            self.stop_phone_camera()
        except Exception:
            pass
        if self._draw_job is not None:
            self.root.after_cancel(self._draw_job)
        self.root.destroy()


def main():
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass

    root = tk.Tk()
    Viewer(root, auto_phone="--phone" in sys.argv[1:])
    root.mainloop()


if __name__ == "__main__":
    main()

