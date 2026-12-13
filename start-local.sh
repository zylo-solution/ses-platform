#!/usr/bin/env bash
# Runs the platform without Docker: SQLite + embedded worker.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -f "$ROOT/.env" ]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  echo "Created .env from .env.example - add your SES SMTP credentials to it."
fi

PY="${PYTHON:-python3}"
if [ ! -d "$ROOT/backend/.venv" ]; then
  echo "Creating Python virtualenv..."
  "$PY" -m venv "$ROOT/backend/.venv"
fi
if [ -x "$ROOT/backend/.venv/bin/python" ]; then
  VPY="$ROOT/backend/.venv/bin/python"
else
  VPY="$ROOT/backend/.venv/Scripts/python.exe"   # Git Bash on Windows
fi
echo "Installing backend dependencies..."
"$VPY" -m pip install -q -r "$ROOT/backend/requirements.txt"

if [ ! -d "$ROOT/frontend/node_modules" ]; then
  echo "Installing frontend dependencies..."
  (cd "$ROOT/frontend" && npm install)
fi

echo "Starting backend on http://localhost:8000 ..."
(cd "$ROOT/backend" && exec "$VPY" -m uvicorn app.main:app --host 127.0.0.1 --port 8000) &
BACKEND_PID=$!
trap 'kill $BACKEND_PID 2>/dev/null || true' EXIT INT TERM

echo "Starting frontend on http://localhost:3000 ... (Ctrl+C stops both)"
cd "$ROOT/frontend" && npm run dev
