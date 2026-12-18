import time
import random
import logging
from core.device import DeviceManager
from core.warmer import AccountWarmer
from config import (
    ACCOUNT_SWITCH_DELAY_MIN,
    ACCOUNT_SWITCH_DELAY_MAX,
    MAX_ACCOUNTS_PER_SESSION,
    TIKTOK_BUNDLE_ID,
)

logger = logging.getLogger(__name__)


class AccountManager:
    """Manages multiple TikTok accounts on a single device."""

    def __init__(self, device: DeviceManager):
        self.device = device
        self.warmer = AccountWarmer(device)
        self.current_account_index = 0
        self.accounts_processed = 0

    def switch_account(self) -> bool:
        """Switch to the next TikTok account on the device."""
        logger.info(f"Switching to next account (current index: {self.current_account_index})")

        # Open TikTok settings to switch account
        screen_w, screen_h = self.device.get_screen_size()

        # Tap profile icon (bottom right)
        profile_x = screen_w - 40
        profile_y = screen_h - 40
        self.device.tap(profile_x, profile_y)
        time.sleep(random.uniform(1.5, 3.0))

        # Tap menu/hamburger icon (top right)
        menu_x = screen_w - 30
        menu_y = 50
        self.device.tap(menu_x, menu_y)
        time.sleep(random.uniform(1.0, 2.0))

        # Tap "Settings and privacy"
        settings_x = screen_w * 0.5
        settings_y = screen_h * 0.3
        self.device.tap(settings_x, settings_y)
        time.sleep(random.uniform(1.0, 2.0))

        # Scroll down to find "Switch account"
        self.device.swipe(
            screen_w / 2, screen_h * 0.7,
            screen_w / 2, screen_h * 0.3,
            0.5
        )
        time.sleep(random.uniform(0.5, 1.0))

        # Tap "Switch account" (approximate position after scroll)
        switch_x = screen_w * 0.5
        switch_y = screen_h * 0.6
        self.device.tap(switch_x, switch_y)
        time.sleep(random.uniform(1.5, 3.0))

        # Tap on the next account in the list
        # Account positions are roughly evenly spaced
        account_y_offset = 150 + (self.current_account_index % 3) * 80
        account_x = screen_w * 0.5
        self.device.tap(account_x, account_y_offset)
        time.sleep(random.uniform(3.0, 5.0))

        self.current_account_index += 1
        self.accounts_processed += 1
        logger.info(f"Switched to account #{self.current_account_index}")

        return True

    def run_multi_account_session(self, num_accounts: int = None) -> list:
        """Run warmup sessions across multiple accounts."""
        if num_accounts is None:
            num_accounts = MAX_ACCOUNTS_PER_SESSION

        results = []

        for i in range(num_accounts):
            if not self.device.is_connected():
                logger.error("Device disconnected, stopping multi-account session")
                break

            logger.info(f"=== Starting warmup for account {i + 1}/{num_accounts} ===")

            # Run warmup for current account
            result = self.warmer.start_warmup_session()
            results.append(result)

            # If not the last account, switch
            if i < num_accounts - 1:
                switch_delay = random.uniform(ACCOUNT_SWITCH_DELAY_MIN, ACCOUNT_SWITCH_DELAY_MAX)
                logger.info(f"Waiting {switch_delay:.1f}s before switching account")
                time.sleep(switch_delay)

                if not self.switch_account():
                    logger.error("Failed to switch account, stopping session")
                    break

        logger.info(f"Multi-account session complete. Processed {len(results)} accounts")
        return results

    def reset(self):
        """Reset account manager state."""
        self.current_account_index = 0
        self.accounts_processed = 0
