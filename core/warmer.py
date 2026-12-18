import time
import random
import logging
from datetime import datetime
from core.device import DeviceManager
from core.tiktok import TikTokActions
from config import (
    WARMUP_SESSION_DURATION_MIN,
    WARMUP_SESSION_DURATION_MAX,
    TARGET_HASHTAGS,
)

logger = logging.getLogger(__name__)

# CS2-related comments pool
CS2_COMMENTS = [
    "nice shot! 🔥",
    "gg",
    "insane play",
    "cs2 is getting better",
    "love this clip",
    "what rank is this?",
    "clean aim 💪",
    "this is so satisfying",
    "cs2 > csgo",
    "headshot machine 🎯",
    "bro is cracked",
    "that spray control tho",
    "ace incoming?",
    "valve please fix servers",
    "new update when?",
]


class AccountWarmer:
    """Orchestrates the warmup process for a TikTok account."""

    def __init__(self, device: DeviceManager):
        self.device = device
        self.tiktok = TikTokActions(device)
        self.session_active = False
        self.session_start_time = None

    def start_warmup_session(self) -> dict:
        """Run a complete warmup session."""
        session_duration = random.uniform(
            WARMUP_SESSION_DURATION_MIN * 60,
            WARMUP_SESSION_DURATION_MAX * 60,
        )
        self.session_start_time = datetime.now()
        self.session_active = True

        logger.info(f"Starting warmup session (target duration: {session_duration / 60:.1f} min)")

        # Launch TikTok
        if not self.device.launch_tiktok():
            logger.error("Failed to launch TikTok, aborting session")
            return self._end_session(success=False)

        time.sleep(random.uniform(3, 6))

        # Navigate to search/hashtag feed for CS2 content
        self._navigate_to_target_content()

        # Main warmup loop
        while self.session_active and self._session_time_elapsed() < session_duration:
            try:
                self._process_single_video()
            except KeyboardInterrupt:
                logger.info("Session interrupted by user")
                self.session_active = False
                break
            except Exception as e:
                logger.error(f"Error during warmup: {e}")
                time.sleep(5)
                # Check if TikTok is still running
                if not self.device.is_connected():
                    logger.error("Device disconnected, ending session")
                    break

        return self._end_session(success=True)

    def _navigate_to_target_content(self):
        """Navigate to CS2-related content via hashtags."""
        hashtag = random.choice(TARGET_HASHTAGS)
        logger.info(f"Navigating to target content via #{hashtag}")

        # Tap search icon (bottom navigation, approximate position)
        screen_w, screen_h = self.device.get_screen_size()
        search_x = screen_w * 0.5
        search_y = screen_h - 40
        self.device.tap(search_x, search_y)
        time.sleep(random.uniform(1.5, 3.0))

        # Tap search input field
        input_x = screen_w * 0.5
        input_y = 60
        self.device.tap(input_x, input_y)
        time.sleep(random.uniform(1.0, 2.0))

        # Type hashtag
        try:
            self.device.session.send_keys(f"#{hashtag}")
            time.sleep(random.uniform(1.0, 2.0))

            # Tap search/enter
            search_btn_x = screen_w - 40
            search_btn_y = 60
            self.device.tap(search_btn_x, search_btn_y)
            time.sleep(random.uniform(2.0, 4.0))

            # Tap on "Videos" tab to filter by videos
            videos_tab_x = screen_w * 0.75
            videos_tab_y = 100
            self.device.tap(videos_tab_x, videos_tab_y)
            time.sleep(random.uniform(1.0, 2.0))

            # Tap on first video
            first_video_x = screen_w * 0.25
            first_video_y = screen_h * 0.4
            self.device.tap(first_video_x, first_video_y)
            time.sleep(random.uniform(1.0, 2.0))

        except Exception as e:
            logger.warning(f"Navigation to hashtag failed: {e}, continuing with For You feed")

    def _process_single_video(self):
        """Process a single video: watch, optionally interact."""
        # Watch the video
        self.tiktok.watch_video()

        # Decide on interactions
        if self.tiktok.should_like():
            # Randomly choose between double-tap and button like
            if random.random() < 0.7:
                self.tiktok.like_video()  # double tap
            else:
                self.tiktok.like_video_button()

        if self.tiktok.should_comment():
            comment = random.choice(CS2_COMMENTS)
            self.tiktok.write_comment(comment)

        if self.tiktok.should_share():
            self.tiktok.share_video()

        # Check if rest is needed
        if self.tiktok.should_rest():
            self.tiktok.take_rest()

        # Scroll to next video
        self.tiktok.scroll_feed()

        # Small random pause between actions
        time.sleep(random.uniform(0.3, 1.0))

    def _session_time_elapsed(self) -> float:
        """Get elapsed time in seconds since session start."""
        if self.session_start_time is None:
            return 0
        return (datetime.now() - self.session_start_time).total_seconds()

    def _end_session(self, success: bool = True) -> dict:
        """End the warmup session and return stats."""
        self.session_active = False
        elapsed = self._session_time_elapsed()
        stats = self.tiktok.get_stats()

        logger.info(f"Session ended. Duration: {elapsed / 60:.1f} min")
        logger.info(f"Stats: {stats}")

        self.tiktok.reset_stats()

        return {
            "success": success,
            "duration_seconds": elapsed,
            "stats": stats,
            "timestamp": datetime.now().isoformat(),
        }

    def stop(self):
        """Stop the current warmup session."""
        self.session_active = False
        logger.info("Warmup session stop requested")
