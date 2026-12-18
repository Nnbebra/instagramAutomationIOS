import os
import subprocess

def capture_desktop():
    output_dir = os.path.join(os.getcwd(), "test-results", "verification-screenshots")
    os.makedirs(output_dir, exist_ok=True)
    filepath = os.path.join(output_dir, "ui_desktop_verification.png")
    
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
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0:
        print(f"[Python QA] Desktop screenshot captured via PowerShell: {filepath}")
    else:
        print(f"[Python QA] Screen capture error: {res.stderr}")
    return filepath

if __name__ == "__main__":
    print("[Python QA] Starting automated UI Desktop Verification...")
    path = capture_desktop()
    print(f"[Python QA] Verification script finished. File: {path}")
