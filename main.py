import sys
import argparse
from core.device import DeviceManager
from core.warmer import AccountWarmer
from core.account import AccountManager
from db.database import Database
from utils.logger import setup_logger

logger = setup_logger()


def main():
    parser = argparse.ArgumentParser(description="TikTok Account Warmer")
    parser.add_argument(
        "--mode",
        choices=["single", "multi"],
        default="single",
        help="Warmup mode: 'single' for one account, 'multi' for multiple accounts"
    )
    parser.add_argument(
        "--accounts",
        type=int,
        default=1,
        help="Number of accounts to warm up (multi mode only)"
    )
    parser.add_argument(
        "--username",
        type=str,
        default="default",
        help="Account username for tracking"
    )
    args = parser.parse_args()

    logger.info("=" * 50)
    logger.info("TikTok Account Warmer - Starting")
    logger.info(f"Mode: {args.mode}")
    logger.info("=" * 50)

    # Initialize device connection
    device = DeviceManager()
    if not device.connect():
        logger.error("Cannot connect to device. Make sure:")
        logger.error("1. iPhone is connected via USB")
        logger.error("2. WebDriverAgent is running on the device")
        logger.error("3. WDA is accessible at the configured URL")
        sys.exit(1)

    logger.info("Device connected successfully!")

    # Initialize database
    db = Database()

    if args.mode == "single":
        # Single account warmup
        warmer = AccountWarmer(device)
        result = warmer.start_warmup_session()
        db.save_session(args.username, result)

    elif args.mode == "multi":
        # Multi-account warmup
        account_manager = AccountManager(device)
        results = account_manager.run_multi_account_session(args.accounts)

        for i, result in enumerate(results):
            username = f"{args.username}_{i + 1}"
            db.save_session(username, result)

    logger.info("Warmup complete!")
    logger.info("Check logs/ directory for detailed session logs")
    logger.info("Check data/ directory for database file")


if __name__ == "__main__":
    main()
