#!/usr/bin/env bash
set -e

# ==============================================================================
# 🚀 Автоматический установщик iOS Traffic Automation Stand на Ubuntu Server
# ==============================================================================
echo "======================================================================"
echo "🔧 НАСТРОЙКА И ПОДГОТОВКА UBUNTU СЕРВЕРА ДЛЯ АВТОМАТИЗАЦИИ IOS"
echo "======================================================================"

USER_NAME=$(whoami)
APP_DIR=$(pwd)

echo "• Пользователь: $USER_NAME"
echo "• Директория софта: $APP_DIR"

# 1. Обновление пакетов и базовые утилиты
echo "\n[1/6] Установка системных библиотек и usbmuxd..."
sudo apt update
sudo apt install -y curl wget git build-essential \
  usbmuxd libimobiledevice6 libimobiledevice-utils \
  python3 python3-pip python3-venv ffmpeg

# Включаем службу usbmuxd для постоянного распознавания iPhone по кабелю
sudo systemctl enable usbmuxd
sudo systemctl restart usbmuxd

# 2. Установка Node.js LTS (v20)
echo "\n[2/6] Проверка и установка Node.js v20 LTS..."
if ! command -v node >/dev/null 2>&1 || [[ $(node -v | cut -d'.' -f1 | tr -d 'v') -lt 20 ]]; then
  echo "• Установка Node.js 20 через NodeSource..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt install -y nodejs
fi
echo "• Версия Node: $(node -v)"
echo "• Версия NPM:  $(npm -v)"

# 3. Установка глобального Appium и XCUITest драйвера
echo "\n[3/6] Настройка Appium 3.6 и XCUITest..."
sudo npm install -g appium@3.6.0
if ! appium driver list --installed | grep -q xcuitest; then
  echo "• Установка appium-xcuitest-driver..."
  appium driver install xcuitest || true
fi

# 4. Установка Python зависимостей и tidevice
echo "\n[4/6] Установка tidevice и нейросетевых библиотек..."
pip3 install --break-system-packages --upgrade pip tidevice || pip3 install --upgrade pip tidevice
# Библиотеки для зрения (YOLOv8 + OCR)
pip3 install --break-system-packages ultralytics pillow requests || pip3 install ultralytics pillow requests

# 5. Установка зависимостей проекта и сборка
echo "\n[5/6] Установка зависимостей проекта (npm install)..."
npm install --include=dev

# 6. Создание службы systemd для автозапуска 24/7
echo "\n[6/6] Создание системной службы systemd (instagram-automation.service)..."
SERVICE_FILE="/etc/systemd/system/instagram-automation.service"

sudo bash -c "cat <<EOF > $SERVICE_FILE
[Unit]
Description=iOS Traffic Automation Server
After=network.target usbmuxd.service
Wants=usbmuxd.service

[Service]
Type=simple
User=$USER_NAME
WorkingDirectory=$APP_DIR
ExecStart=$(which npm) run server
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=SERVER_PORT=8180

# Лимиты для стабильной работы
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF"

sudo systemctl daemon-reload
sudo systemctl enable instagram-automation.service

echo "\n======================================================================"
echo "✅ НАСТРОЙКА УСПЕШНО ЗАВЕРШЕНА!"
echo "======================================================================"
echo "Команды управления службой:"
echo "• Запуск:      sudo systemctl start instagram-automation"
echo "• Остановка:   sudo systemctl stop instagram-automation"
echo "• Статус:      sudo systemctl status instagram-automation"
echo "• Живые логи:  journalctl -u instagram-automation -f"
echo "• Web Dashboard: http://localhost:8180 (или http://192.168.1.41:8180)"
echo "======================================================================"
