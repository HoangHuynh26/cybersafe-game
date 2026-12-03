$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "Da tao .env tu .env.example. Hay dien DATABASE_URL Neon va JWT_SECRET_KEY truoc khi chay." -ForegroundColor Yellow
    notepad.exe ".env"
    exit 0
}

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    if (Get-Command py -ErrorAction SilentlyContinue) {
        # Prefer Python 3.12 when it is registered with the Windows Python launcher.
        & py -3.12 --version *> $null
        if ($LASTEXITCODE -eq 0) {
            py -3.12 -m venv .venv
        } else {
            py -m venv .venv
        }
    } else {
        python -m venv .venv
    }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& ".venv\Scripts\python.exe" -m pip install --upgrade pip
& ".venv\Scripts\python.exe" -m pip install -r requirements.txt

Write-Host "CyberSafe Chibi dang chay tai http://127.0.0.1:8666" -ForegroundColor Green
& ".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8666 --reload
