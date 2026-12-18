import os
import sys
import time
import subprocess
from playwright.sync_api import sync_playwright

ARTIFACTS_DIR = r"C:\Users\hi Maxim\.gemini\antigravity-ide\brain\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\.tempmediaStorage"
os.makedirs(ARTIFACTS_DIR, exist_ok=True)

def capture_phone_screen(step_name):
    out_path = os.path.join(ARTIFACTS_DIR, f"phone_{step_name}.png")
    cmd = f'py -m tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c screenshot "{out_path}"'
    res = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    if os.path.exists(out_path):
        print(f"[Phone Screen] Saved: {out_path}")
        return out_path
    return None

def run_interactive_ui_test(duration_seconds=90):
    print("=== STARTING LIVE UI & DEVICE INTERACTIVE TEST ===")
    
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        page.goto("http://localhost:5173/")
        page.wait_for_load_state("networkidle")
        time.sleep(1.5)
        
        # 1. Capture initial UI
        ui_step0 = os.path.join(ARTIFACTS_DIR, "ui_step0_initial.png")
        page.screenshot(path=ui_step0, full_page=True)
        capture_phone_screen("step0_initial")
        print(f"[Step 0] Initial UI screenshot saved: {ui_step0}")
        
        # 2. Click "Получить аккаунты с iPhone" if present
        sync_btn = page.query_selector("button:has-text('Получить аккаунты с iPhone')")
        if sync_btn:
            print("[UI Action] Clicking 'Получить аккаунты с iPhone' button...")
            sync_btn.click()
            time.sleep(2)
            page.screenshot(path=os.path.join(ARTIFACTS_DIR, "ui_step1_after_sync.png"), full_page=True)
        
        # 3. Select Mode: "Прогрев + Публикация"
        mode_select = page.query_selector("label:has-text('РЕЖИМ') select, select:has-text('прогрев')")
        if mode_select:
            print("[UI Action] Selecting 'warmup-publish' mode in UI dropdown...")
            mode_select.select_option(value="warmup-publish")
            time.sleep(1)
        
        # 4. Select Contour: "Ротация всех аккаунтов"
        contour_select = page.query_selector("label:has-text('КОНТУР') select, select:has-text('профиль')")
        if contour_select:
            print("[UI Action] Selecting 'rotate-all' contour in UI dropdown...")
            try:
                contour_select.select_option(value="rotate-all")
            except Exception:
                contour_select.select_option(index=1)
            time.sleep(1)
        
        ui_step2 = os.path.join(ARTIFACTS_DIR, "ui_step2_configured.png")
        page.screenshot(path=ui_step2, full_page=True)
        print(f"[Step 2] Configured UI screenshot saved: {ui_step2}")
        
        # 5. Click "СТАРТ" button in UI
        start_btn = page.query_selector("button:has-text('СТАРТ'), button.primary-start")
        if start_btn:
            print("[UI Action] CLICKING 'СТАРТ' BUTTON IN ELECTRON UI!")
            start_btn.click()
            time.sleep(3)
        else:
            print("[UI Warning] Start button not found by text query")
        
        # 6. Live monitoring loop for duration_seconds
        started_at = time.time()
        step_idx = 3
        
        while time.time() - started_at < duration_seconds:
            elapsed = int(time.time() - started_at)
            
            # Capture UI
            ui_path = os.path.join(ARTIFACTS_DIR, f"ui_step{step_idx}_{elapsed}s.png")
            page.screenshot(path=ui_path, full_page=True)
            
            # Capture Phone
            capture_phone_screen(f"step{step_idx}_{elapsed}s")
            
            # Read current action & telemetry from UI
            action_elem = page.query_selector(".action-banner, .current-action, .hero-metric")
            action_text = action_elem.inner_text().strip() if action_elem else "N/A"
            
            # Read log entries
            log_entries = [el.inner_text().strip() for el in page.query_selector_all(".log-list > div, .log-entry")[-5:]]
            
            print(f"[{elapsed}s] UI Status: {action_text}")
            if log_entries:
                print(f"[{elapsed}s] Latest Logs:")
                for l in log_entries:
                    # Clean out non-ascii if printing to terminal
                    clean_l = l.encode('ascii', errors='replace').decode('ascii')
                    print(f"   -> {clean_l}")
            
            step_idx += 1
            time.sleep(8)
        
        # Final screenshot
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, "ui_final.png"), full_page=True)
        capture_phone_screen("final")
        browser.close()
        print("=== INTERACTIVE UI & DEVICE TEST COMPLETE ===")

if __name__ == "__main__":
    dur = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    run_interactive_ui_test(dur)
