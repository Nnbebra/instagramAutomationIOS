import os

# WDA Configuration
WDA_URL = "http://localhost:8100"

# TikTok Bundle ID
TIKTOK_BUNDLE_ID = "com.zhiliaoapp.musically"

# Warmup Settings
WARMUP_SESSION_DURATION_MIN = 15  # minutes
WARMUP_SESSION_DURATION_MAX = 45  # minutes

SCROLL_DELAY_MIN = 3.0   # seconds between scrolls
SCROLL_DELAY_MAX = 12.0  # seconds between scrolls

LIKE_PROBABILITY = 0.3       # 30% chance to like a video
COMMENT_PROBABILITY = 0.05   # 5% chance to comment
SHARE_PROBABILITY = 0.02     # 2% chance to share
FOLLOW_PROBABILITY = 0.01    # 1% chance to follow

# CS2 Hashtags for targeting
TARGET_HASHTAGS = [
    "cs2",
    "csgo",
    "counterstrike",
    "counterstrike2",
    "cs2clips",
    "cs2highlights",
    "cs2gameplay",
    "valve",
    "cs2update",
    "cs2skin",
]

# Swipe parameters
SWIPE_DURATION_MIN = 0.3  # seconds
SWIPE_DURATION_MAX = 0.8  # seconds

# Rest periods (to simulate human behavior)
REST_AFTER_VIDEOS_COUNT = 10  # rest after watching N videos
REST_DURATION_MIN = 30        # seconds
REST_DURATION_MAX = 120       # seconds

# Database
DB_PATH = os.path.join(os.path.dirname(__file__), "data", "warmer.db")

# Logging
LOG_LEVEL = "INFO"
LOG_FILE = os.path.join(os.path.dirname(__file__), "logs", "warmer.log")

# Account switching
ACCOUNT_SWITCH_DELAY_MIN = 5  # seconds
ACCOUNT_SWITCH_DELAY_MAX = 15  # seconds
MAX_ACCOUNTS_PER_SESSION = 5
