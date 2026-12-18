import time
import random
import logging
from core.device import DeviceManager
from config import (
    SWIPE_DURATION_MIN,
    SWIPE_DURATION_MAX,
    SCROLL_DELAY_MIN,
    SCROLL_DELAY_MAX,
    LIKE_PROBABILITY,
    COMMENT_PROBABILITY,
    SHARE_PROBABILITY,
    FOLLOW_PROBABILITY,
    REST_AFTER_VIDEOS_COUNT,
    REST_DURATION_MIN,
    REST_DURATION_MAX,
)

logger = logging.getLogger(__name__)


class TikTokActions:
    """Handles all TikTok-specific interactions."""

    def __init__(self, device: DeviceManager):
        self.device = device
        self.screen_width, self.screen_height = device.get_screen_size()
        self.videos_watched = 0
        self.videos_liked = 0
        self.comments_made = 0
        self.shares_made = 0

        # Pre-calculate common tap/swipe positions
        self.center_x = self.screen_width / 2
        self.center_y = self.screen_height / 2

        # Like button approximate position (right side of screen)
        self.like_btn_x = self.screen_width - 40
        self.like_btn_y = self.screen_height * 0.55

        # Comment button approximate position
        self.comment_btn_x = self.screen_width - 40
        self.comment_btn_y = self.screen_height * 0.65

        # Share button approximate position
        self.share_btn_x = self.screen_width - 40
        self.share_btn_y = self.screen_height * 0.75

        # Comment input field approximate position
        self.comment_input_x = self.screen_width / 2
        self.comment_input_y = self.screen_height - 60

    def scroll_feed(self):
        """Scroll to the next video in the feed (swipe up)."""
        duration = random.uniform(SWIPE_DURATION_MIN, SWIPE_DURATION_MAX)

        # Add slight randomness to swipe start/end positions
        start_x = self.center_x + random.uniform(-20, 20)
        start_y = self.screen_height * 0.75 + random.uniform(-10, 10)
        end_x = self.center_x + random.uniform(-20, 20)
        end_y = self.screen_height * 0.25 + random.uniform(-10, 10)

        self.device.swipe(start_x, start_y, end_x, end_y, duration)
        self.videos_watched += 1
        logger.debug(f"Scrolled to next video (total watched: {self.videos_watched})")

    def watch_video(self):
        """Simulate watching a video with random duration."""
        watch_time = random.uniform(SCROLL_DELAY_MIN, SCROLL_DELAY_MAX)
        logger.debug(f"Watching video for {watch_time:.1f}s")
        time.sleep(watch_time)

    def like_video(self):
        """Like the current video using double tap (most natural method)."""
        # Double tap in the center of the screen (natural like gesture)
        tap_x = self.center_x + random.uniform(-30, 30)
        tap_y = self.center_y + random.uniform(-30, 30)
        self.device.double_tap(tap_x, tap_y)
        self.videos_liked += 1
        logger.info(f"Liked video (total likes: {self.videos_liked})")
        time.sleep(random.uniform(0.5, 1.5))

    def like_video_button(self):
        """Like the current video using the like button."""
        tap_x = self.like_btn_x + random.uniform(-5, 5)
        tap_y = self.like_btn_y + random.uniform(-5, 5)
        self.device.tap(tap_x, tap_y)
        self.videos_liked += 1
        logger.info(f"Liked video via button (total likes: {self.videos_liked})")
        time.sleep(random.uniform(0.5, 1.5))

    def open_comments(self):
        """Open the comments section."""
        tap_x = self.comment_btn_x + random.uniform(-5, 5)
        tap_y = self.comment_btn_y + random.uniform(-5, 5)
        self.device.tap(tap_x, tap_y)
        time.sleep(random.uniform(1.0, 2.0))

    def close_comments(self):
        """Close the comments section by swiping down."""
        start_x = self.center_x
        start_y = self.screen_height * 0.6
        end_x = self.center_x
        end_y = self.screen_height * 0.9
        self.device.swipe(start_x, start_y, end_x, end_y, 0.3)
        time.sleep(random.uniform(0.5, 1.0))

    def write_comment(self, text: str):
        """Write a comment on the current video."""
        self.open_comments()
        time.sleep(random.uniform(0.5, 1.0))

        # Tap on comment input field
        self.device.tap(self.comment_input_x, self.comment_input_y)
        time.sleep(random.uniform(1.0, 2.0))

        # Note: WDA doesn't support direct text input easily on all apps
        # This would need send_keys which may require additional setup
        try:
            self.device.session.send_keys(text)
            time.sleep(random.uniform(0.5, 1.5))

            # Tap send button (approximate position)
            send_x = self.screen_width - 40
            send_y = self.screen_height - 60
            self.device.tap(send_x, send_y)
            self.comments_made += 1
            logger.info(f"Commented: '{text}' (total comments: {self.comments_made})")
        except Exception as e:
            logger.warning(f"Failed to send comment: {e}")

        time.sleep(random.uniform(0.5, 1.0))
        self.close_comments()

    def share_video(self):
        """Share the current video (copy link)."""
        tap_x = self.share_btn_x + random.uniform(-5, 5)
        tap_y = self.share_btn_y + random.uniform(-5, 5)
        self.device.tap(tap_x, tap_y)
        time.sleep(random.uniform(1.0, 2.0))

        # Tap "Copy link" option (approximate position in share sheet)
        copy_link_x = self.screen_width * 0.25
        copy_link_y = self.screen_height * 0.65
        self.device.tap(copy_link_x, copy_link_y)
        self.shares_made += 1
        logger.info(f"Shared video (total shares: {self.shares_made})")
        time.sleep(random.uniform(0.5, 1.0))

        # Close share sheet
        self.device.press_home()
        time.sleep(0.5)

    def should_like(self) -> bool:
        """Determine if current video should be liked based on probability."""
        return random.random() < LIKE_PROBABILITY

    def should_comment(self) -> bool:
        """Determine if should comment on current video."""
        return random.random() < COMMENT_PROBABILITY

    def should_share(self) -> bool:
        """Determine if should share current video."""
        return random.random() < SHARE_PROBABILITY

    def should_follow(self) -> bool:
        """Determine if should follow the video author."""
        return random.random() < FOLLOW_PROBABILITY

    def should_rest(self) -> bool:
        """Determine if it's time for a rest period."""
        return self.videos_watched > 0 and self.videos_watched % REST_AFTER_VIDEOS_COUNT == 0

    def take_rest(self):
        """Simulate a rest period (putting phone down briefly)."""
        rest_duration = random.uniform(REST_DURATION_MIN, REST_DURATION_MAX)
        logger.info(f"Taking a rest for {rest_duration:.0f}s (watched {self.videos_watched} videos)")
        time.sleep(rest_duration)

    def get_stats(self) -> dict:
        """Get current session statistics."""
        return {
            "videos_watched": self.videos_watched,
            "videos_liked": self.videos_liked,
            "comments_made": self.comments_made,
            "shares_made": self.shares_made,
        }

    def reset_stats(self):
        """Reset session statistics."""
        self.videos_watched = 0
        self.videos_liked = 0
        self.comments_made = 0
        self.shares_made = 0
