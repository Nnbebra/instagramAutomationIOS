import collections
import collections.abc

# Patch for Python 3.10+ compatibility with older libraries like attrdict
for _name in ('Mapping', 'MutableMapping', 'Sequence', 'MutableSequence', 'Set', 'MutableSet', 'Iterable', 'Iterator', 'Callable'):
    if not hasattr(collections, _name):
        setattr(collections, _name, getattr(collections.abc, _name))

import wda
import time
import logging
from config import WDA_URL, TIKTOK_BUNDLE_ID

logger = logging.getLogger(__name__)


class DeviceManager:
    """Manages iOS device connection through WebDriverAgent."""

    def __init__(self):
        self.client = None
        self.session = None
        self._connected = False

    def connect(self) -> bool:
        """Establish connection with the iOS device via WDA."""
        max_retries = 3
        for attempt in range(max_retries):
            try:
                self.client = wda.Client(WDA_URL)
                status = self.client.status()
                # Create a WDA session for text input and other session-level operations
                self.session = self.client.session()
                logger.info(f"Connected to device. WDA status: {status.get('state', 'unknown')}")
                self._connected = True
                return True
            except Exception as e:
                logger.warning(f"Connection attempt {attempt + 1}/{max_retries} failed: {e}")
                self._connected = False
                if attempt < max_retries - 1:
                    time.sleep(2)
                    
        logger.error("Failed to connect to device after multiple attempts.")
        return False

    def is_connected(self) -> bool:
        """Check if device is still connected."""
        if not self._connected or self.client is None:
            return False
        try:
            self.client.status()
            return True
        except Exception:
            self._connected = False
            return False

    def launch_tiktok(self) -> bool:
        """Launch TikTok application."""
        try:
            self.client.app_launch(TIKTOK_BUNDLE_ID)
            time.sleep(3)
            logger.info("TikTok launched successfully")
            return True
        except Exception as e:
            logger.error(f"Failed to launch TikTok: {e}")
            return False

    def kill_tiktok(self) -> bool:
        """Force close TikTok application."""
        try:
            self.client.app_terminate(TIKTOK_BUNDLE_ID)
            time.sleep(2)
            logger.info("TikTok terminated")
            return True
        except Exception as e:
            logger.error(f"Failed to terminate TikTok: {e}")
            return False

    def get_screen_size(self) -> tuple:
        """Get device screen dimensions."""
        try:
            window_size = self.client.window_size()
            return window_size.width, window_size.height
        except Exception as e:
            logger.error(f"Failed to get screen size: {e}")
            return 375, 667  # iPhone 7 default

    def swipe(self, start_x: float, start_y: float, end_x: float, end_y: float, duration: float = 0.5):
        """Perform a swipe gesture on screen."""
        try:
            self.client.swipe(start_x, start_y, end_x, end_y, duration)
        except Exception as e:
            logger.error(f"Swipe failed: {e}")

    def tap(self, x: float, y: float):
        """Perform a tap gesture on screen."""
        try:
            self.client.tap(x, y)
        except Exception as e:
            logger.error(f"Tap failed: {e}")

    def double_tap(self, x: float, y: float):
        """Perform a double tap (used for liking videos)."""
        try:
            self.client.double_tap(x, y)
        except Exception as e:
            logger.error(f"Double tap failed: {e}")

    def take_screenshot(self):
        """Take a screenshot of the current screen."""
        try:
            return self.client.screenshot()
        except Exception as e:
            logger.error(f"Screenshot failed: {e}")
            return None

    def press_home(self):
        """Press the home button."""
        try:
            self.client.home()
            time.sleep(1)
        except Exception as e:
            logger.error(f"Home button press failed: {e}")

    def get_current_app(self) -> str:
        """Get the bundle ID of the currently active app."""
        try:
            session_info = self.client.session()
            return session_info.get("sessionId", "")
        except Exception:
            return ""

    def send_keys(self, text: str):
        """Send text input to the active text field."""
        try:
            if self.session:
                self.session.send_keys(text)
            else:
                logger.error("No WDA session available for send_keys")
        except Exception as e:
            logger.error(f"Send keys failed: {e}")
