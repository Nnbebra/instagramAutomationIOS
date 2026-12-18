import os
import sys
import time
import subprocess
import pyautogui
from PIL import ImageGrab

try:
    import win32gui
    import win32con
except ImportError:
    win32gui = None

ARTIFACTS_DIR = r"C:\Users\hi Maxim\.gemini\antigravity-ide\brain\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\.tempmediaStorage"
os.makedirs(ARTIFACTS_DIR, exist_ok=True)

def find_electron_window():
    if not win32gui:
        return None
    found_hwnds = []
    def enum_cb(hwnd, extra):
        if win32gui.IsWindowVisible(hwnd):
            title = win32gui.GetWindowText(hwnd)
            if any(k in title.lower() for k in ["traffic", "rpa", "ios", "automation", "electron"]):
                found_hwnds.append((hwnd, title))
    win32gui.EnumWindows(enum_cb, None)
    return found_hwnds

def capture_pc_screen(filename="pc_screen.png"):
    out_path = os.path.join(ARTIFACTS_DIR, filename)
    img = ImageGrab.grab()
    img.save(out_path)
    print(f"[PC Screen] Captured: {out_path} ({img.size[0]}x{img.size[1]})")
    return out_path

def capture_phone_screen(filename="phone_screen.png"):
    out_path = os.path.join(ARTIFACTS_DIR, filename)
    cmd = f'py -m tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c screenshot "{out_path}"'
    res = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    if res.returncode == 0 and os.path.exists(out_path):
        print(f"[Phone Screen] Captured: {out_path}")
        return out_path
    else:
        print(f"[Phone Screen] Error: {res.stderr}")
        return None

def focus_window(hwnd):
    if win32gui:
        try:
            win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(hwnd)
            time.sleep(0.5)
            return True
        except Exception as e:
            print(f"Error focusing window: {e}")
    return False

if __name__ == "__main__":
    action = sys.argv[1] if len(sys.argv) > 1 else "capture"
    if action == "capture":
        capture_pc_screen()
        capture_phone_screen()
    elif action == "find_windows":
        windows = find_electron_window()
        print("Windows found:", windows)
    elif action == "click":
        x = int(sys.argv[2])
        y = int(sys.argv[3])
        pyautogui.click(x, y)
        print(f"Clicked ({x}, {y})")
        time.sleep(0.5)
        capture_pc_screen("pc_screen_after_click.png")
