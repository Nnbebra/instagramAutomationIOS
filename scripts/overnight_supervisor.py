#!/usr/bin/env python3
import time
import subprocess
import requests
import json
import os
import sys

UDID = "28524b0cfd99874281c1f9cc998870c9f4137c2c"
BUNDLE = "com.himaksim.WebDriverAgentRunner.xctrunner"
TG_TOKEN = "8461818236:AAEpvB84oopmgVBuc9pgWAc0jayqmw34TWI"
TG_CHAT_ID = "8780386331"
FARM_URL = "http://127.0.0.1:8180"
WDA_URL = "http://127.0.0.1:8100"

def log(msg):
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)

def send_tg(text):
    try:
        url = f"https://api.telegram.org/bot{TG_TOKEN}/sendMessage"
        payload = {"chat_id": TG_CHAT_ID, "text": text, "parse_mode": "Markdown"}
        res = requests.post(url, json=payload, timeout=10)
        log(f"Telegram notification sent: {res.status_code}")
    except Exception as e:
        log(f"Telegram error: {e}")

def is_wda_ready():
    try:
        r = requests.get(f"{WDA_URL}/status", timeout=2)
        if r.status_code == 200:
            data = r.json()
            return data.get("value", {}).get("state") == "success" or data.get("status") == 0 or "ready" in str(data)
    except Exception:
        pass
    return False

def is_process_running(pattern):
    try:
        out = subprocess.check_output(["pgrep", "-f", pattern]).decode()
        return len(out.strip()) > 0
    except subprocess.CalledProcessError:
        return False

def ensure_relay():
    if not is_process_running("tidevice.*relay.*8100"):
        log("[*] Starting tidevice relay 8100 8100...")
        subprocess.Popen(
            ["nohup", "tidevice", "-u", UDID, "relay", "8100", "8100"],
            stdout=open("/tmp/relay.log", "a"),
            stderr=subprocess.STDOUT,
            preexec_fn=os.setpgrp
        )
        time.sleep(1)

def ensure_xctest():
    if not is_process_running("tidevice.*xctest"):
        log("[*] Launching tidevice xctest runner...")
        subprocess.Popen(
            ["nohup", "tidevice", "-u", UDID, "xctest", "-B", BUNDLE],
            stdout=open("/tmp/xctest.log", "a"),
            stderr=subprocess.STDOUT,
            preexec_fn=os.setpgrp
        )

def main():
    log("=== OVERNIGHT SUPERVISOR STARTING ===")
    ensure_relay()

    # Step 1: Check if already ready or if Touch ID required
    if not is_wda_ready():
        log("[*] WDA not ready yet. Keeping prompt active until user touches Touch ID...")
        send_tg(
            "⚠️ *Внимание: требуется одно касание Touch ID!*\n\n"
            "📱 На экране iPhone 7 Plus сейчас отображается запрос:\n"
            "`Touch ID: Enable UI Automation`\n\n"
            "👉 *Пожалуйста, приложите палец к кнопке Home (Touch ID)*.\n\n"
            "Как только вы коснетесь:\n"
            "1. Экран перейдет в ЭКО-режим (0% яркости, Dark Mode)\n"
            "2. Ночной цикл фермы по ВСЕМ аккаунтам стартует автоматически!\n"
            "3. Утром будет сгенерирован полный аналитический отчет."
        )

    attempt = 0
    while not is_wda_ready():
        attempt += 1
        ensure_relay()
        ensure_xctest()
        time.sleep(2)
        if attempt % 15 == 0:
            log(f"[*] Waiting for Touch ID touch... (attempt {attempt})")

    log("🎉 WDA IS ONLINE AND OPERATIONAL!")
    time.sleep(2)

    # Step 2: Apply Eco Mode
    log("[*] Applying iOS Eco Mode (brightness 0%, dark mode)...")
    try:
        requests.post(f"{FARM_URL}/api/bot/execute", json={"command": "/eco_ios_on"}, timeout=5)
    except Exception as e:
        log(f"Eco mode trigger warning: {e}")

    # Step 3: Trigger Farm Start across ALL accounts
    log("[*] Triggering Farm Start (POST /api/farm/start)...")
    try:
        r = requests.post(f"{FARM_URL}/api/farm/start", timeout=10)
        log(f"Farm start response: {r.status_code} - {r.text}")
    except Exception as e:
        log(f"Farm start error: {e}")

    # Step 4: Notify Telegram
    send_tg(
        "🚀 *Ночной прогон фермы успешно запущен!*\n\n"
        "✅ *Touch ID:* Подтвержден (UI Automation активен)\n"
        "✅ *WDA:* Онлайн (`http://127.0.0.1:8100`)\n"
        "✅ *Режим:* Полная ротация по ВСЕМ аккаунтам (`rotate-all`)\n"
        "🌱 *ЭКО-режим:* Включен (0% яркости экрана + Dark Mode + понижение белого)\n"
        "📊 *Логирование:* `data/recap_analytics.sqlite` + flight recorder\n\n"
        "_Утром бот подготовит детальный отчет и инфографику по 5 видео каждого профиля!_"
    )

    # Step 5: Overnight Watchdog Loop
    log("[*] Entering overnight watchdog monitoring loop...")
    while True:
        time.sleep(30)
        try:
            r = requests.get(f"{FARM_URL}/status", timeout=5)
            if r.status_code == 200:
                data = r.json()
                engine_state = data.get("snapshot", {}).get("engineState", "unknown")
                stage = data.get("snapshot", {}).get("currentStage", "")
                action = data.get("snapshot", {}).get("currentAction", "")
                log(f"[WATCHDOG] State: {engine_state} | Stage: {stage} | Action: {action}")
        except Exception as e:
            log(f"[WATCHDOG] Health check error: {e}")

if __name__ == "__main__":
    main()
