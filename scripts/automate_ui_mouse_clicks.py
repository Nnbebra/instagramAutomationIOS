import os
import sys
import time
import ctypes
import subprocess

user32 = ctypes.windll.user32

class RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long)
    ]

def list_all_windows():
    windows = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_size_t, ctypes.c_size_t)
    
    def enum_windows_callback(hwnd, lparam):
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buffer = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buffer, length + 1)
            visible = bool(user32.IsWindowVisible(hwnd))
            windows.append((hwnd, buffer.value, visible))
        return True

    user32.EnumWindows(WNDENUMPROC(enum_windows_callback), 0)
    return windows

def capture_screen(name):
    output_dir = os.path.join(os.getcwd(), "test-results", "verification-screenshots")
    os.makedirs(output_dir, exist_ok=True)
    filepath = os.path.join(output_dir, f"{name}.png")
    
    ps_script = f"""
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
    $bitmap.Save('{filepath}', [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
    """
    cmd = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script]
    subprocess.run(cmd, capture_output=True, text=True)
    print(f"[UI Automator] Captured desktop screenshot: {filepath}")
    return filepath

if __name__ == "__main__":
    print("[UI Automator] Enumerating ALL windows:")
    for hwnd, title, vis in list_all_windows():
        if vis:
            print(f"  VISIBLE [HWND {hwnd}]: '{title}'")
        else:
            print(f"  HIDDEN  [HWND {hwnd}]: '{title}'")
    capture_screen("00_desktop_all_windows")
