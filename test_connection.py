"""
Diagnostic script to test WDA connection and basic device interactions.
Run this BEFORE running the main warmer to verify everything works.

Usage:
    python test_connection.py
"""
import sys
import time
import os

# Add project root to path
sys.path.insert(0, os.path.dirname(__file__))

from core.device import DeviceManager
from config import WDA_URL, TIKTOK_BUNDLE_ID


def print_step(step_num: int, description: str):
    print(f"\n{'='*50}")
    print(f"  STEP {step_num}: {description}")
    print(f"{'='*50}")


def print_result(success: bool, message: str):
    status = "[PASS]" if success else "[FAIL]"
    print(f"  {status} - {message}")


def main():
    print("\n[*] TikTok Warmer - Connection Diagnostic Tool")
    print(f"   WDA URL: {WDA_URL}")
    print(f"   TikTok Bundle: {TIKTOK_BUNDLE_ID}")

    device = DeviceManager()
    passed = 0
    failed = 0

    # Step 1: WDA Connection
    print_step(1, "WDA Connection")
    try:
        connected = device.connect()
        print_result(connected, "WDA connection established")
        if connected:
            passed += 1
        else:
            failed += 1
            print("\n[!] Cannot proceed without WDA connection.")
            print("   Since the connection was reset (WinError 10054/10053), iproxy is running,")
            print("   but the iOS device is dropping the connection. Please check:")
            print("   1. WebDriverAgent is ACTUALLY RUNNING on the iPhone (screen shows ServerURL).")
            print("   2. The iPhone screen is UNLOCKED and does not auto-lock.")
            print("   3. Restart iproxy in your terminal (Ctrl+C, then 'iproxy 8100 8100').")
            print("   4. Reconnect the USB cable or try a different USB port.")
            sys.exit(1)
    except Exception as e:
        print_result(False, f"Connection error: {e}")
        failed += 1
        sys.exit(1)

    # Step 2: Screen size
    print_step(2, "Screen Size Detection")
    try:
        width, height = device.get_screen_size()
        valid = width > 0 and height > 0
        print_result(valid, f"Screen size: {width}x{height}")
        if valid:
            passed += 1
        else:
            failed += 1
    except Exception as e:
        print_result(False, f"Screen size error: {e}")
        failed += 1

    # Step 3: Screenshot
    print_step(3, "Screenshot Capture")
    try:
        screenshot = device.take_screenshot()
        success = screenshot is not None
        print_result(success, f"Screenshot captured (type: {type(screenshot).__name__})")
        if success:
            # Save screenshot for visual verification
            screenshot_path = os.path.join(os.path.dirname(__file__), "test_screenshot.png")
            screenshot.save(screenshot_path)
            print(f"  [~] Saved to: {screenshot_path}")
            passed += 1
        else:
            failed += 1
    except Exception as e:
        print_result(False, f"Screenshot error: {e}")
        failed += 1

    # Step 4: Launch TikTok
    print_step(4, "Launch TikTok")
    try:
        launched = device.launch_tiktok()
        print_result(launched, "TikTok app launched")
        if launched:
            passed += 1
        else:
            failed += 1
            print("  [!] Make sure TikTok is installed on the device")
    except Exception as e:
        print_result(False, f"Launch error: {e}")
        failed += 1

    # Step 5: Basic tap (center of screen)
    print_step(5, "Basic Tap Gesture")
    try:
        width, height = device.get_screen_size()
        device.tap(width / 2, height / 2)
        print_result(True, "Tap gesture executed")
        passed += 1
    except Exception as e:
        print_result(False, f"Tap error: {e}")
        failed += 1

    # Step 6: Basic swipe (scroll feed)
    print_step(6, "Swipe Gesture (scroll)")
    try:
        width, height = device.get_screen_size()
        device.swipe(width / 2, height * 0.7, width / 2, height * 0.3, 0.5)
        print_result(True, "Swipe gesture executed")
        passed += 1
    except Exception as e:
        print_result(False, f"Swipe error: {e}")
        failed += 1

    # Step 7: Home button
    print_step(7, "Home Button")
    try:
        device.press_home()
        print_result(True, "Home button pressed")
        passed += 1
    except Exception as e:
        print_result(False, f"Home button error: {e}")
        failed += 1

    # Step 8: Kill TikTok
    print_step(8, "Terminate TikTok")
    try:
        killed = device.kill_tiktok()
        print_result(killed, "TikTok terminated")
        if killed:
            passed += 1
        else:
            failed += 1
    except Exception as e:
        print_result(False, f"Terminate error: {e}")
        failed += 1

    # Step 9: WDA Session (for send_keys)
    print_step(9, "WDA Session (text input)")
    try:
        has_session = device.session is not None
        print_result(has_session, f"WDA session exists: {has_session}")
        if has_session:
            passed += 1
        else:
            failed += 1
    except Exception as e:
        print_result(False, f"Session check error: {e}")
        failed += 1

    # Summary
    print(f"\n{'='*50}")
    print(f"  RESULTS: {passed} passed, {failed} failed")
    print(f"{'='*50}")

    if failed == 0:
        print("\n[*] All tests passed! You can run the main warmer:")
        print("   python main.py --mode single --username test_account")
    else:
        print(f"\n[!] {failed} test(s) failed. Fix the issues above before running the warmer.")

    return failed == 0


if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)
