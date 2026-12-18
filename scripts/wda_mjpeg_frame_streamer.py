#!/usr/bin/env python3
"""Serve fresh, lossless frames from an exact iPad WDA MJPEG endpoint on loopback.

The MJPEG transport is used only for screenshots. Appium/WDA remains the source
of account, player and post identity checks in the publication adapter.
"""

import argparse
import io
import json
import logging
import threading
import time
from urllib.parse import urlparse
from urllib.request import urlopen

from PIL import Image

from device_screen_streamer import StreamRequestHandler, StreamState

MAX_FRAME_BYTES = 12_000_000
MAX_HEADER_LINE_BYTES = 8_192
MAX_HEADER_LINES = 32
MAX_BOUNDARY_SCAN_LINES = 128


def _readline_bounded(stream, limit=MAX_HEADER_LINE_BYTES):
    """Read one multipart line without allowing an unbounded malformed header."""
    line = stream.readline(limit + 1)
    if len(line) > limit and not line.endswith(b'\n'):
        raise ValueError('Oversized WDA MJPEG multipart line')
    return line


def _read_exact(stream, length):
    """Read a Content-Length body despite legal short reads from the socket."""
    if length < 0 or length > MAX_FRAME_BYTES:
        raise ValueError('Invalid WDA MJPEG frame length')
    chunks = []
    remaining = length
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            raise EOFError('Truncated WDA MJPEG frame body')
        if len(chunk) > remaining:
            raise ValueError('WDA MJPEG stream exceeded frame Content-Length')
        chunks.append(chunk)
        remaining -= len(chunk)
    return b''.join(chunks)


def read_part(stream):
    for _ in range(MAX_BOUNDARY_SCAN_LINES):
        line = _readline_bounded(stream)
        if not line:
            raise EOFError('MJPEG stream ended')
        if line.strip() == b'--BoundaryString':
            break
    else:
        raise ValueError('WDA MJPEG boundary was not found within scan limit')
    headers = {}
    for _ in range(MAX_HEADER_LINES):
        line = _readline_bounded(stream)
        if not line:
            raise EOFError('MJPEG header ended')
        line = line.strip()
        if not line:
            break
        if b':' in line:
            key, value = line.split(b':', 1)
            headers[key.strip().lower()] = value.strip()
    else:
        raise ValueError('Too many WDA MJPEG part headers')
    length = int(headers.get(b'content-length', b'0'))
    if length < 1_000 or length > MAX_FRAME_BYTES or not headers.get(b'content-type', b'').lower().startswith(b'image/jpeg'):
        raise ValueError('Invalid WDA MJPEG frame headers')
    frame = _read_exact(stream, length)
    if not frame.startswith(b'\xff\xd8') or not frame.endswith(b'\xff\xd9'):
        raise ValueError('Truncated WDA MJPEG frame')
    return frame


def capture(state, mjpeg_url, status_url, landscape):
    last_frame_at = 0.0
    while state.running:
        try:
            with urlopen(status_url, timeout=5) as response:
                status = json.load(response)
            value = status.get('value', {})
            host = urlparse(mjpeg_url).hostname
            if not value.get('ready') or value.get('device') != 'ipad' or value.get('ios', {}).get('ip') != host:
                raise RuntimeError('MJPEG host is not the ready, expected iPad WDA endpoint')
            with urlopen(mjpeg_url, timeout=10) as stream:
                while state.running:
                    jpeg = read_part(stream)
                    now = time.monotonic()
                    if now - last_frame_at < 0.35:
                        continue
                    image = Image.open(io.BytesIO(jpeg))
                    if image.width < 700 or image.height < 700:
                        raise ValueError('Unexpected WDA MJPEG frame geometry')
                    # WDA's MJPEG socket can publish native portrait pixels
                    # while XCTest reports a landscape iPad viewport. Rotate
                    # only when the caller verified that landscape viewport.
                    if landscape and image.height > image.width:
                        image = image.transpose(Image.Transpose.ROTATE_270)
                    output = io.BytesIO()
                    image.save(output, format='PNG', compress_level=1)
                    elapsed = now - last_frame_at if last_frame_at else 0.4
                    state.update_frame(jpeg, 1.0 / max(elapsed, 0.001), output.getvalue())
                    last_frame_at = now
        except Exception as error:
            logging.warning('iPad WDA MJPEG frame source unavailable: %s', error)
            state.set_error(str(error))
            time.sleep(1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--udid', required=True)
    parser.add_argument('--port', type=int, default=14819)
    parser.add_argument('--mjpeg-url', required=True)
    parser.add_argument('--wda-status-url', required=True)
    parser.add_argument('--landscape', action='store_true')
    args = parser.parse_args()
    if args.port == 8199 or args.port < 1024 or args.port > 65535:
        raise ValueError('Frame proxy requires an isolated port')
    if len(args.udid) != 40 or any(c not in '0123456789abcdefABCDEF' for c in args.udid):
        raise ValueError('Frame proxy requires exact UDID')
    if urlparse(args.mjpeg_url).scheme != 'http' or urlparse(args.wda_status_url).scheme != 'http':
        raise ValueError('Frame proxy requires local WDA HTTP endpoints')
    if urlparse(args.mjpeg_url).hostname != urlparse(args.wda_status_url).hostname:
        raise ValueError('MJPEG and WDA status endpoints must use the same iPad host')
    from http.server import ThreadingHTTPServer
    state = StreamState(args.udid, args.port, (375, 667))
    state.device_name = 'iPad WDA'
    StreamRequestHandler.state = state
    worker = threading.Thread(target=capture, args=(state, args.mjpeg_url, args.wda_status_url, args.landscape), daemon=True)
    worker.start()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), StreamRequestHandler)
    try:
        server.serve_forever()
    finally:
        state.running = False
        server.server_close()


if __name__ == '__main__':
    main()
