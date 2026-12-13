# Runs the platform without Docker: SQLite + embedded worker.
#   powershell -ExecutionPolicy Bypass -File .\start-local.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path "$root\.env")) {
    Copy-Item "$root\.env.example" "$root\.env"
    Write-Host "Created .env from .env.example - add your SES SMTP credentials to it." -ForegroundColor Yellow
}

$venvPython = "$root\backend\.venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "Creating Python virtualenv..." -ForegroundColor Cyan
    python -m venv "$root\backend\.venv"
}
Write-Host "Installing backend dependencies..." -ForegroundColor Cyan
& $venvPython -m pip install -q -r "$root\backend\requirements.txt"

if (-not (Test-Path "$root\frontend\node_modules")) {
    Write-Host "Installing frontend dependencies..." -ForegroundColor Cyan
    Push-Location "$root\frontend"
    npm install
    Pop-Location
}

Write-Host "Starting backend on http://localhost:8000 ..." -ForegroundColor Green
$backend = Start-Process -PassThru -WorkingDirectory "$root\backend" -FilePath $venvPython `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"

Write-Host "Starting frontend on http://localhost:3000 ... (Ctrl+C stops both)" -ForegroundColor Green
try {
    Push-Location "$root\frontend"
    npm run dev
}
finally {
    Pop-Location
    if ($backend -and -not $backend.HasExited) { Stop-Process -Id $backend.Id -Force }
}
