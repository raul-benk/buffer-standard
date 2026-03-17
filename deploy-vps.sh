#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/buffer-zoi"
APP_NAME="buffer-zoi-webhook"

cd "$APP_DIR"

echo "[1/4] Atualizando codigo"
git pull --ff-only

echo "[2/4] Instalando dependencias"
npm ci --omit=dev

echo "[3/4] Reiniciando processo PM2"
pm2 restart "$APP_NAME" || pm2 start ecosystem.config.cjs --only "$APP_NAME"

echo "[4/4] Health check"
curl -fsS http://127.0.0.1:8080/health

echo "Deploy finalizado com sucesso."
