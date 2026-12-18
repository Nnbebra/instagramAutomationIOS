#!/usr/bin/env python3
"""
iOS screen streamer using the local WDA connection.
Provides MJPEG video streaming (/stream.mjpeg), single frame (/frame.jpg), and JSON status (/status).
"""

import argparse
import base64
import urllib.request
import io
import json
import logging
import os
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Optional, Tuple
from urllib.parse import urlparse

from PIL import Image, ImageDraw

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] [ScreenStreamer] %(message)s',
    datefmt='%H:%M:%S',
)
logger = logging.getLogger('ScreenStreamer')

DEFAULT_UDID = '00008030-001C042222A2802E'
DEFAULT_PORT = 8199
TARGET_WIDTH = 375
TARGET_HEIGHT = 812


class StreamState:
    def __init__(self, udid: str, port: int, target_size: Tuple[int, int], quality: int = 75):
        self.udid = udid
        self.port = port
        self.target_size = target_size
        self.quality = quality

        self.lock = threading.Lock()
        self.frame_condition = threading.Condition(self.lock)
        self.current_frame: Optional[bytes] = None
        self.current_png: Optional[bytes] = None
        self.frame_number: int = 0
        self.last_frame_time: float = 0.0

        self.connected: bool = False
        self.running: bool = True
        self.device_name: str = 'iPhone'
        self.error: Optional[str] = None
        self.fps: float = 0.0

        # Create an initial placeholder frame
        self._set_placeholder_frame('Подключение к iPhone...', 'Пожалуйста, подождите')

    def _create_placeholder_image(self, title: str, subtitle: str) -> bytes:
        img = Image.new('RGB', self.target_size, color=(12, 18, 27))
        draw = ImageDraw.Draw(img)
        w, h = self.target_size

        # Decorative phone outline / grid
        draw.rounded_rectangle([(16, 16), (w - 16, h - 16)], radius=18, outline=(36, 46, 62), width=2)
        draw.line([(w // 2 - 30, 32), (w // 2 + 30, 32)], fill=(45, 56, 75), width=3)  # speaker slit
        draw.ellipse([(w // 2 - 12, h - 45), (w // 2 + 12, h - 21)], outline=(45, 56, 75), width=2)  # home button

        # Center notification box
        box_y = h // 2 - 50
        draw.rounded_rectangle([(32, box_y), (w - 32, box_y + 100)], radius=12, fill=(18, 25, 36), outline=(42, 54, 72))
        draw.text((w // 2, box_y + 30), title, fill=(220, 230, 245), anchor='mm')
        draw.text((w // 2, box_y + 65), subtitle, fill=(130, 145, 168), anchor='mm')

        buf = io.BytesIO()
        img.save(buf, format='JPEG', quality=85)
        return buf.getvalue()

    def _set_placeholder_frame(self, title: str, subtitle: str):
        frame = self._create_placeholder_image(title, subtitle)
        with self.frame_condition:
            self.current_frame = frame
            self.frame_number += 1
            self.last_frame_time = time.time()
            self.frame_condition.notify_all()

    def update_frame(self, frame_bytes: bytes, fps: float, raw_png: bytes):
        with self.frame_condition:
            self.current_frame = frame_bytes
            self.current_png = raw_png
            self.frame_number += 1
            self.last_frame_time = time.time()
            self.connected = True
            self.error = None
            self.fps = fps
            self.frame_condition.notify_all()

    def set_error(self, err_msg: str):
        with self.frame_condition:
            self.connected = False
            self.error = err_msg
            self.fps = 0.0
        self._set_placeholder_frame('iPhone не подключён', err_msg[:50])

    def get_status_dict(self) -> dict:
        with self.lock:
            return {
                'ownerToken': os.environ.get('LOCAL_STREAM_OWNER_TOKEN', ''),
                'running': self.running,
                'connected': self.connected,
                'port': self.port,
                'fps': round(self.fps, 1),
                'udid': self.udid,
                'deviceName': self.device_name,
                'frameNumber': self.frame_number,
                'lastFrameTime': self.last_frame_time,
                'error': self.error,
                'streamUrl': f'http://127.0.0.1:{self.port}/stream.mjpeg',
                'frameUrl': f'http://127.0.0.1:{self.port}/frame.jpg',
            }


class StreamRequestHandler(BaseHTTPRequestHandler):
    state: StreamState = None  # type: ignore

    def log_message(self, format, *args):
        # Suppress spammy per-frame HTTP access logs
        pass

    def _set_cors_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def do_OPTIONS(self):
        self.send_response(HTTPStatus.OK)
        self._set_cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == '/status':
            self.send_response(HTTPStatus.OK)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self._set_cors_headers()
            self.end_headers()
            status_json = json.dumps(self.state.get_status_dict()).encode('utf-8')
            self.wfile.write(status_json)
            return

        if path in ('/frame.png', '/frame-small.png'):
            with self.state.lock:
                frame = self.state.current_png
                frame_number = self.state.frame_number
                frame_time = self.state.last_frame_time
                connected = self.state.connected
            if not connected or frame is None:
                self.send_response(HTTPStatus.SERVICE_UNAVAILABLE)
                self.end_headers()
                return
            if path == '/frame-small.png':
                image = Image.open(io.BytesIO(frame))
                image = image.resize((image.width // 2, image.height // 2), Image.Resampling.BILINEAR)
                output = io.BytesIO()
                image.save(output, format='PNG', compress_level=1)
                frame = output.getvalue()
            self.send_response(HTTPStatus.OK)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Content-Length', str(len(frame)))
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_header('X-Frame-Number', str(frame_number))
            self.send_header('X-Frame-Time', str(frame_time))
            self.send_header('X-Device-Udid', self.state.udid)
            self.end_headers()
            self.wfile.write(frame)
            return

        if path in ('/frame.jpg', '/screenshot'):
            with self.state.lock:
                frame = self.state.current_frame

            if frame is None:
                self.send_response(HTTPStatus.SERVICE_UNAVAILABLE)
                self.end_headers()
                return

            try:
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'image/jpeg')
                self.send_header('Content-Length', str(len(frame)))
                self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
                self._set_cors_headers()
                self.end_headers()
                self.wfile.write(frame)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, OSError):
                pass
            return

        if path in ('/stream.mjpeg', '/live', '/'):
            self.send_response(HTTPStatus.OK)
            self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_header('Connection', 'close')
            self.send_header('Pragma', 'no-cache')
            self._set_cors_headers()
            self.end_headers()

            # Immediately send initial frame if available
            with self.state.lock:
                frame = self.state.current_frame
                last_sent_frame_num = self.state.frame_number

            try:
                if frame:
                    header = (
                        b'--frame\r\n'
                        b'Content-Type: image/jpeg\r\n'
                        b'Content-Length: ' + str(len(frame)).encode('ascii') + b'\r\n\r\n'
                    )
                    self.wfile.write(header)
                    self.wfile.write(frame)
                    self.wfile.write(b'\r\n')
                    self.wfile.flush()

                while self.state.running:
                    with self.state.frame_condition:
                        while (
                            self.state.running
                            and self.state.frame_number == last_sent_frame_num
                        ):
                            self.state.frame_condition.wait(timeout=1.0)

                        if not self.state.running:
                            break

                        frame = self.state.current_frame
                        last_sent_frame_num = self.state.frame_number

                    if frame:
                        header = (
                            b'--frame\r\n'
                            b'Content-Type: image/jpeg\r\n'
                            b'Content-Length: ' + str(len(frame)).encode('ascii') + b'\r\n\r\n'
                        )
                        self.wfile.write(header)
                        self.wfile.write(frame)
                        self.wfile.write(b'\r\n')
                        self.wfile.flush()
            except (ConnectionResetError, BrokenPipeError):
                pass
            return

        self.send_response(HTTPStatus.NOT_FOUND)
        self.end_headers()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == '/tap':
            try:
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(length)
                payload = json.loads(body.decode('utf-8'))
                x = int(float(payload.get('x', 0)))
                y = int(float(payload.get('y', 0)))

                import urllib.request
                # 1. Probe WDA status for active session
                status_req = urllib.request.Request('http://127.0.0.1:8100/status')
                sid = None
                try:
                    with urllib.request.urlopen(status_req, timeout=2) as resp:
                        s_data = json.loads(resp.read().decode('utf-8'))
                        sid = s_data.get('sessionId')
                except Exception:
                    pass

                # 2. If no active session, create one
                if not sid:
                    init_req = urllib.request.Request(
                        'http://127.0.0.1:8100/session',
                        data=json.dumps({'capabilities': {'alwaysMatch': {}}}).encode('utf-8'),
                        headers={'Content-Type': 'application/json'},
                        method='POST',
                    )
                    with urllib.request.urlopen(init_req, timeout=3) as resp:
                        sess_data = json.loads(resp.read().decode('utf-8'))
                        sid = sess_data.get('sessionId') or sess_data.get('value', {}).get('sessionId')

                req_data = json.dumps({
                    'actions': [{
                        'type': 'pointer',
                        'id': 'ui_tap',
                        'parameters': {'pointerType': 'touch'},
                        'actions': [
                            {'type': 'pointerMove', 'duration': 0, 'x': x, 'y': y},
                            {'type': 'pointerDown', 'button': 0},
                            {'type': 'pause', 'duration': 80},
                            {'type': 'pointerUp', 'button': 0},
                        ],
                    }]
                }).encode('utf-8')

                req = urllib.request.Request(
                    f'http://127.0.0.1:8100/session/{sid}/actions',
                    data=req_data,
                    headers={'Content-Type': 'application/json'},
                    method='POST',
                )
                with urllib.request.urlopen(req, timeout=4) as resp:
                    success = resp.status in (200, 204)

                # Release actions
                try:
                    del_req = urllib.request.Request(
                        f'http://127.0.0.1:8100/session/{sid}/actions',
                        method='DELETE',
                    )
                    with urllib.request.urlopen(del_req, timeout=2):
                        pass
                except Exception:
                    pass

                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'application/json')
                self._set_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({'success': success, 'x': x, 'y': y}).encode('utf-8'))
                return
            except Exception as e:
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'application/json')
                self._set_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({'success': False, 'message': str(e)}).encode('utf-8'))
                return

        if parsed.path == '/home':
            try:
                import urllib.request
                req = urllib.request.Request('http://127.0.0.1:8100/wda/homescreen', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
                with urllib.request.urlopen(req, timeout=3) as resp:
                    success = resp.status in (200, 204)
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'application/json')
                self._set_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({'success': success}).encode('utf-8'))
                return
            except Exception as e:
                self.send_response(HTTPStatus.OK)
                self.send_header('Content-Type', 'application/json')
                self._set_cors_headers()
                self.end_headers()
                self.wfile.write(json.dumps({'success': False, 'message': str(e)}).encode('utf-8'))
                return

        self.send_response(HTTPStatus.NOT_FOUND)
        self.end_headers()


def capture_wda_screenshot():
    with urllib.request.urlopen('http://127.0.0.1:8100/screenshot', timeout=8) as response:
        result = json.load(response)
    value = result.get('value')
    if not isinstance(value, str) or not value:
        raise RuntimeError('WDA did not return a screenshot')
    return base64.b64decode(value, validate=True)


def run_capture_loop(state: StreamState):
    """Capture frames through the already running, USB-bound WDA."""
    previous = None
    while state.running:
        started = time.monotonic()
        try:
            raw_png = capture_wda_screenshot()
            with Image.open(io.BytesIO(raw_png)) as image:
                frame = image.convert('RGB')
                frame.thumbnail(state.target_size, Image.Resampling.BILINEAR)
                output = io.BytesIO()
                frame.save(output, format='JPEG', quality=state.quality)
            now = time.monotonic()
            fps = 1.0 / (now - previous) if previous is not None and now > previous else 0.0
            previous = now
            state.device_name = 'iPhone 11 Pro Max'
            state.update_frame(output.getvalue(), fps, raw_png)
        except Exception as exc:
            logger.warning('WDA frame unavailable: %s', exc)
            state.set_error('WDA недоступен')
            previous = None
            time.sleep(2)
            continue
        time.sleep(max(0.0, 0.8 - (time.monotonic() - started)))


def main():
    parser = argparse.ArgumentParser(description='iOS Realtime Screen Streamer')
    parser.add_argument('--udid', default=DEFAULT_UDID, help='iPhone device UDID')
    parser.add_argument('--port', type=int, default=DEFAULT_PORT, help='HTTP port for MJPEG stream')
    parser.add_argument('--width', type=int, default=TARGET_WIDTH, help='Output frame width')
    parser.add_argument('--height', type=int, default=TARGET_HEIGHT, help='Output frame height')
    parser.add_argument('--quality', type=int, default=75, help='JPEG quality (1-100)')
    parser.add_argument('--test-frame', action='store_true', help='Capture a single frame to stdout/file and exit')
    args = parser.parse_args()

    state = StreamState(
        udid=args.udid,
        port=args.port,
        target_size=(args.width, args.height),
        quality=args.quality,
    )

    if args.test_frame:
        frame = capture_wda_screenshot()
        print(f'SUCCESS: captured {len(frame)} PNG bytes from WDA')
        return

    StreamRequestHandler.state = state

    # Start background capture thread
    capture_thread = threading.Thread(target=run_capture_loop, args=(state,), daemon=True)
    capture_thread.start()

    server = ThreadingHTTPServer(('127.0.0.1', args.port), StreamRequestHandler)
    logger.info('Screen stream server listening at http://127.0.0.1:%d/stream.mjpeg', args.port)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logger.info('Stopping server...')
    finally:
        state.running = False
        server.server_close()


if __name__ == '__main__':
    main()
