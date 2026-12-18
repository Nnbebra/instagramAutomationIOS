"""Offline checks for the iPad WDA MJPEG transport."""

import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wda_mjpeg_frame_streamer as streamer  # noqa: E402


def portrait_jpeg():
    image = Image.new('RGB', (768, 1024), (35, 45, 55))
    image.paste((240, 25, 25), (0, 0, 160, 160))
    image.paste((25, 230, 25), (0, 864, 160, 1024))
    output = io.BytesIO()
    image.save(output, 'JPEG', quality=92)
    return output.getvalue()


def multipart(jpeg, content_type=b'image/jpeg', declared_length=None):
    size = len(jpeg) if declared_length is None else declared_length
    return (b'--BoundaryString\r\nContent-Type: ' + content_type
            + b'\r\nContent-Length: ' + str(size).encode()
            + b'\r\n\r\n' + jpeg + b'\r\n')


class MjpegFrameTests(unittest.TestCase):
    def test_reads_exact_length_jpeg_part(self):
        jpeg = portrait_jpeg()
        self.assertGreater(len(jpeg), 1000)
        self.assertEqual(streamer.read_part(io.BytesIO(multipart(jpeg))), jpeg)

    def test_reads_frame_when_socket_returns_short_body_chunks(self):
        jpeg = portrait_jpeg()

        class ShortReadStream(io.BytesIO):
            def read(self, size=-1):
                # Simulate TCP packetization: read(n) is allowed to return a
                # smaller chunk while the complete Content-Length is present.
                return super().read(min(size, 37))

        self.assertEqual(streamer.read_part(ShortReadStream(multipart(jpeg))), jpeg)

    def test_short_read_eof_is_reported_as_truncated_body(self):
        jpeg = portrait_jpeg()
        raw = multipart(jpeg[:-37], declared_length=len(jpeg))
        with self.assertRaisesRegex(EOFError, 'Truncated WDA MJPEG frame body'):
            streamer.read_part(io.BytesIO(raw))

    def test_rejects_wrong_type_and_truncated_frame(self):
        jpeg = portrait_jpeg()
        with self.assertRaisesRegex(ValueError, 'headers'):
            streamer.read_part(io.BytesIO(multipart(jpeg, b'image/png')))
        with self.assertRaisesRegex(EOFError, 'Truncated'):
            streamer.read_part(io.BytesIO(multipart(jpeg[:-20], declared_length=len(jpeg))))

    def test_landscape_capture_rotates_native_portrait_pixels(self):
        jpeg = portrait_jpeg()
        status_url = 'http://192.0.2.21:8100/status'
        mjpeg_url = 'http://192.0.2.21:9100/'

        class StopAfterFrame:
            running = True
            png = None
            jpeg = None

            def update_frame(self, raw_jpeg, fps, raw_png):
                self.jpeg = raw_jpeg
                self.png = raw_png
                self.running = False

            def set_error(self, message):
                raise AssertionError(message)

        state = StopAfterFrame()
        status = {'value': {'ready': True, 'device': 'ipad', 'ios': {'ip': '192.0.2.21'}}}

        def open_url(url, timeout):
            if url == status_url:
                return io.BytesIO(json.dumps(status).encode())
            if url == mjpeg_url:
                return io.BytesIO(multipart(jpeg))
            raise AssertionError(url)

        with patch.object(streamer, 'urlopen', side_effect=open_url):
            streamer.capture(state, mjpeg_url, status_url, landscape=True)

        self.assertEqual(state.jpeg, jpeg)
        with Image.open(io.BytesIO(state.png)) as image:
            self.assertEqual(image.size, (1024, 768))
            red = image.getpixel((940, 80))
            green = image.getpixel((80, 80))
            self.assertGreater(red[0], red[1] * 3)
            self.assertGreater(green[1], green[0] * 3)


if __name__ == '__main__':
    unittest.main()
