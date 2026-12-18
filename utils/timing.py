import random
import time
import logging

logger = logging.getLogger(__name__)


def human_delay(min_seconds: float, max_seconds: float, label: str = "action"):
    """Sleep for a randomized duration to simulate human behavior."""
    delay = random.uniform(min_seconds, max_seconds)
    logger.debug(f"Human delay for {label}: {delay:.2f}s")
    time.sleep(delay)


def micro_pause():
    """Very short pause between rapid actions (50-200ms)."""
    time.sleep(random.uniform(0.05, 0.2))


def short_pause():
    """Short pause (0.5-2s)."""
    time.sleep(random.uniform(0.5, 2.0))


def medium_pause():
    """Medium pause (2-5s)."""
    time.sleep(random.uniform(2.0, 5.0))


def long_pause():
    """Long pause (5-15s)."""
    time.sleep(random.uniform(5.0, 15.0))


def random_interval(base: float, variance: float = 0.3) -> float:
    """Generate a random interval around a base value."""
    return base * (1 + random.uniform(-variance, variance))
