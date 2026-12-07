# ---------------------------------------------------------------------------
# install-memurai.ps1 -- pasang Memurai (Redis untuk Windows) + konfigurasi
# ---------------------------------------------------------------------------
# Memurai dipasang sebagai Windows Service, jadi WAJIB Administrator.
# Jalankan dari PowerShell yang di-elevate:
#
#     powershell -ExecutionPolicy Bypass -File backend\scripts\install-memurai.ps1
#
# Skrip ini:
#   1. memasang Memurai Developer lewat winget
#   2. menulis memurai.conf (password dari .env, noeviction untuk BullMQ)
#   3. me-restart service dan memverifikasi PING/PONG
#
# RAM yang dipakai Memurai saat idle: ~10-20 MB (bandingkan Docker Desktop
# yang memakan 1.5-2 GB untuk VM WSL2-nya).

[CmdletBinding()]
param(
    [string]$RedisPassword,
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

# memurai-cli.exe selalu mencetak
#   "Warning: Using a password with '-a' or '-u' option on the command line
#    interface may not be safe."
# ke stderr. Karena $ErrorActionPreference = 'Stop', PowerShell mengubah baris
# stderr itu menjadi terminating NativeCommandError -- padahal PING-nya sukses.
# Semua pemanggilan CLI karena itu lewat helper di bawah, yang melonggarkan
# preferensi error secara lokal dan menilai keberhasilan dari $LASTEXITCODE.
function Invoke-MemuraiCli {
    param(
        [Parameter(Mandatory)][string]$Cli,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & $Cli @Arguments 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }

    $lines = foreach ($item in $raw) {
        $text = "$item"
        if ($text -match '^\s*Warning: Using a password') { continue }
        if ($text -match '^\s*Using a password with') { continue }
        $text.TrimEnd()
    }
    return [pscustomobject]@{
        ExitCode = $code
        Lines    = @($lines)
        Text     = (@($lines) -join "`n")
    }
}

function Assert-Administrator {
    $principal = New-Object Security.Principal.WindowsPrincipal(
        [Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Skrip ini harus dijalankan sebagai Administrator (UAC). Buka PowerShell "Run as administrator" lalu ulangi.'
    }
}

Assert-Administrator

$backendDir = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $backendDir '.env'
$confPath = 'C:\Program Files\Memurai\memurai.conf'
$memuraiCli = 'C:\Program Files\Memurai\memurai-cli.exe'

# ---------------------------------------------------------------- password
if (-not $RedisPassword) {
    if (Test-Path $envFile) {
        $line = Get-Content $envFile | Where-Object { $_ -match '^\s*REDIS_PASSWORD=' } | Select-Object -First 1
        if ($line) { $RedisPassword = ($line -split '=', 2)[1].Trim().Trim('"') }
    }
}
if (-not $RedisPassword) {
    throw 'Password Redis tidak ditemukan. Set REDIS_PASSWORD di backend\.env atau kirim via -RedisPassword.'
}
Write-Host "Password Redis diambil dari .env (panjang $($RedisPassword.Length) karakter)." -ForegroundColor Cyan

# ---------------------------------------------------------------- install
Write-Host "`n[1/5] Memasang Memurai Developer..." -ForegroundColor Cyan
$installed = Test-Path $memuraiCli
if ($installed) {
    Write-Host '  Memurai sudah terpasang, melewati instalasi.' -ForegroundColor Yellow
} elseif ($SkipInstall) {
    throw "Memurai belum terpasang di $memuraiCli tapi -SkipInstall dipakai."
} else {
    winget install --id Memurai.MemuraiDeveloper -e `
        --accept-source-agreements --accept-package-agreements --silent
    if ($LASTEXITCODE -ne 0) { throw "Instalasi Memurai gagal (winget exit $LASTEXITCODE)." }
}

# ---------------------------------------------------------------- config
Write-Host "`n[2/5] Menulis $confPath ..." -ForegroundColor Cyan
if (-not (Test-Path (Split-Path $confPath))) {
    throw "Folder '$(Split-Path $confPath)' tidak ditemukan -- Memurai tampaknya belum terpasang."
}

$templatePath = Join-Path $backendDir 'docs\memurai.conf.template'
if (-not (Test-Path $templatePath)) { throw "Template tidak ditemukan: $templatePath" }

$conf = Get-Content $templatePath -Raw
# The password is 32 alphanumeric characters by design (see docs/memurai.conf
# template), so it needs no escaping inside memurai.conf.
$conf = $conf.Replace('REPLACE_WITH_REDIS_PASSWORD', $RedisPassword)
Set-Content -Path $confPath -Value $conf -Encoding ASCII
Write-Host '  memurai.conf ditulis (bind 127.0.0.1, maxmemory 64mb, policy noeviction).' -ForegroundColor Green

# ---------------------------------------------------------------- restart
Write-Host "`n[3/5] Restart service Memurai..." -ForegroundColor Cyan
$svc = Get-Service -Name 'Memurai' -ErrorAction SilentlyContinue
if (-not $svc) {
    $svc = Get-Service | Where-Object { $_.Name -like 'Memurai*' } | Select-Object -First 1
}
if (-not $svc) { throw 'Windows Service Memurai tidak ditemukan setelah instalasi.' }

if ($svc.Status -eq 'Running') { Restart-Service -Name $svc.Name -Force }
else { Start-Service -Name $svc.Name }
Start-Sleep -Seconds 3
Write-Host "  Service '$($svc.Name)' -> $((Get-Service -Name $svc.Name).Status)" -ForegroundColor Green

# ---------------------------------------------------------------- verify
Write-Host "`n[4/5] Verifikasi koneksi..." -ForegroundColor Cyan

$ping = Invoke-MemuraiCli -Cli $memuraiCli -Arguments @('-a', $RedisPassword, 'ping')
if ($ping.Text -match 'PONG') {
    Write-Host '  PING -> PONG  (Memurai sehat)' -ForegroundColor Green
} else {
    throw "PING gagal (exit $($ping.ExitCode)). Output: $($ping.Text)"
}

# BullMQ menyimpan job di Redis list. Dengan policy selain noeviction, job yang
# belum diproses akan dihapus saat memori penuh -- pelanggan tercatat di web
# tapi PPPoE secret-nya tidak pernah dibuat. Jadi policy ikut diverifikasi.
$policy = Invoke-MemuraiCli -Cli $memuraiCli -Arguments @('-a', $RedisPassword, 'config', 'get', 'maxmemory-policy')
$policyValue = ($policy.Lines | Where-Object { $_ -and $_ -notmatch '^maxmemory-policy$' } | Select-Object -Last 1)
if ($policy.Text -match 'noeviction') {
    Write-Host '  maxmemory-policy -> noeviction  (aman untuk BullMQ)' -ForegroundColor Green
} else {
    throw "maxmemory-policy bukan noeviction (dapat '$policyValue'). Periksa $confPath lalu ulangi skrip ini."
}

$info = Invoke-MemuraiCli -Cli $memuraiCli -Arguments @('-a', $RedisPassword, 'info', 'server')
$info.Lines | Where-Object { $_ -match 'memurai_version|redis_version' } | ForEach-Object {
    Write-Host "  $($_.Trim())"
}

$rss = [math]::Round((Get-Process -Name 'memurai' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum / 1MB, 1)
Write-Host "  RAM Memurai: $rss MB" -ForegroundColor Green

# ---------------------------------------------------------------- env check
Write-Host "`n[5/5] Memeriksa $envFile ..." -ForegroundColor Cyan
if (-not (Test-Path $envFile)) {
    Write-Host '  .env tidak ditemukan; lewati pemeriksaan.' -ForegroundColor Yellow
} else {
    $envLine = Get-Content $envFile | Where-Object { $_ -match '^\s*REDIS_PASSWORD=' } | Select-Object -First 1
    $filePassword = if ($envLine) { ($envLine -split '=', 2)[1].Trim().Trim('"') } else { '' }
    if ($filePassword -eq $RedisPassword) {
        Write-Host '  REDIS_PASSWORD di .env sama dengan password di memurai.conf.' -ForegroundColor Green
    } elseif (-not $filePassword) {
        Write-Host '  REDIS_PASSWORD kosong di .env padahal Memurai memakai requirepass.' -ForegroundColor Yellow
        Write-Host '  API akan gagal dengan NOAUTH sampai .env diisi password yang sama.' -ForegroundColor Yellow
    } else {
        Write-Host '  REDIS_PASSWORD di .env BERBEDA dengan memurai.conf.' -ForegroundColor Yellow
        Write-Host '  API akan gagal dengan NOAUTH sampai keduanya disamakan.' -ForegroundColor Yellow
    }
}

Write-Host @"

Selesai. Memurai siap dipakai.
Langkah berikutnya (bila belum):
  1. pastikan MIKROTIK_QUEUE_FALLBACK=queue di backend\.env
  2. cd backend
  3. npm run deploy:build
  4. npm run pm2:restart
"@ -ForegroundColor Cyan
