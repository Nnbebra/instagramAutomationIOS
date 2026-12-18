import os
import time
import subprocess
from playwright.sync_api import sync_playwright
import mss

ARTIFACTS_DIR = r"C:\Users\hi Maxim\.gemini\antigravity-ide\brain\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\.tempmediaStorage"
os.makedirs(ARTIFACTS_DIR, exist_ok=True)

def capture_pc_screen(name="pc_desktop.png"):
    out_path = os.path.join(ARTIFACTS_DIR, name)
    with mss.mss() as sct:
        sct.shot(output=out_path)
    print(f"[PC Desktop] Saved: {out_path}")
    return out_path

def capture_phone_screen(name="phone_screen.png"):
    out_path = os.path.join(ARTIFACTS_DIR, name)
    cmd = f'py -m tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c screenshot "{out_path}"'
    subprocess.run(cmd, shell=True, capture_output=True, text=True)
    if os.path.exists(out_path):
        print(f"[Phone] Saved: {out_path}")
        return out_path
    return None

def inspect_electron_ui():
    capture_pc_screen("pc_desktop_init.png")
    capture_phone_screen("phone_init.png")
    
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        page.goto("http://localhost:5173/")
        page.wait_for_load_state("networkidle")
        time.sleep(2)
        
        ui_path = os.path.join(ARTIFACTS_DIR, "ui_rendered_view.png")
        page.screenshot(path=ui_path, full_page=True)
        print(f"[Web UI] Rendered view saved: {ui_path}")
        
        # Read text content of main sections
        title = page.title()
        buttons = [b.inner_text() for b in page.query_selector_all("button")]
        selects = [s.inner_text() for s in page.query_selector_all("select")]
        logs = page.query_selector(".logs-panel, .log-container, pre, code")
        log_text = logs.inner_text() if logs else "No log container found"
        
        print(f"Title: {title}")
        print(f"Buttons found: {buttons}")
        print(f"Selects found: {selects}")
        print(f"Logs preview:\n{log_text[:500]}")
        
        browser.close()

if __name__ == "__main__":
    inspect_electron_ui()
