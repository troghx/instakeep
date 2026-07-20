param([switch]$Quiet, [switch]$SkipSchedule)

$ErrorActionPreference = "Stop"
$BaseUrl = if ($env:INSTAKEEP_BASE_URL) { $env:INSTAKEEP_BASE_URL.TrimEnd("/") } else { "https://instakeep-troghx.netlify.app/extension" }
$InstakeepRoot = if ($env:INSTAKEEP_ROOT) { $env:INSTAKEEP_ROOT } else { Join-Path $env:LOCALAPPDATA "Instakeep" }
$ExtensionRoot = Join-Path $InstakeepRoot "Extension"
$UpdaterRoot = Join-Path $InstakeepRoot "Updater"
$UpdaterScript = Join-Path $UpdaterRoot "install-windows.ps1"
$TaskName = "Instakeep Extension Update"

function Write-Step([string]$Message) {
  if (-not $Quiet) { Write-Host "[Instakeep] $Message" -ForegroundColor Cyan }
}

function Install-Updater {
  New-Item -ItemType Directory -Force -Path $UpdaterRoot | Out-Null
  Invoke-WebRequest "$BaseUrl/install-windows.ps1?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" -UseBasicParsing -OutFile "$UpdaterScript.next"
  Move-Item -Force "$UpdaterScript.next" $UpdaterScript

  if (-not $SkipSchedule) {
    $TaskCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$UpdaterScript`" -Quiet"
    & schtasks.exe /Create /F /SC MINUTE /MO 15 /TN $TaskName /TR $TaskCommand | Out-Null
  }
}

function Read-InstalledVersion {
  $ReleasePath = Join-Path $ExtensionRoot "release.json"
  if (-not (Test-Path $ReleasePath)) { return "" }
  try { return (Get-Content $ReleasePath -Raw | ConvertFrom-Json).version }
  catch { return "" }
}

function Update-Extension {
  $TempRoot = Join-Path ([IO.Path]::GetTempPath()) "instakeep-$([Guid]::NewGuid())"
  $LatestPath = Join-Path $TempRoot "latest.json"
  $ZipPath = Join-Path $TempRoot "extension.zip"
  $StageRoot = Join-Path $TempRoot "stage"
  New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null

  try {
    Invoke-WebRequest "$BaseUrl/latest.json?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" -UseBasicParsing -OutFile $LatestPath
    $Latest = Get-Content $LatestPath -Raw | ConvertFrom-Json
    $InstalledVersion = Read-InstalledVersion
    if ($InstalledVersion -eq $Latest.version) {
      Write-Step "La extension ya esta en v$InstalledVersion."
      return $false
    }

    Write-Step "Descargando v$($Latest.version)..."
    Invoke-WebRequest "$BaseUrl/instakeep-extension.zip?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" -UseBasicParsing -OutFile $ZipPath
    $ActualHash = (Get-FileHash $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualHash -ne ([string]$Latest.sha256).ToLowerInvariant()) {
      throw "El hash SHA-256 del paquete no coincide."
    }

    Expand-Archive -Path $ZipPath -DestinationPath $StageRoot -Force
    $Manifest = Get-Content (Join-Path $StageRoot "manifest.json") -Raw | ConvertFrom-Json
    if ($Manifest.version -ne $Latest.version) {
      throw "El ZIP contiene v$($Manifest.version), pero latest.json anuncia v$($Latest.version)."
    }

    New-Item -ItemType Directory -Force -Path $InstakeepRoot | Out-Null
    $BackupRoot = "$ExtensionRoot.backup"
    if (Test-Path $BackupRoot) { Remove-Item -Recurse -Force $BackupRoot }
    if (Test-Path $ExtensionRoot) { Move-Item $ExtensionRoot $BackupRoot }
    try {
      Move-Item $StageRoot $ExtensionRoot
      if (Test-Path $BackupRoot) { Remove-Item -Recurse -Force $BackupRoot }
    } catch {
      if (Test-Path $BackupRoot) { Move-Item $BackupRoot $ExtensionRoot }
      throw
    }

    Write-Step "Actualizada a v$($Latest.version). Brave la recargara automaticamente."
    return $true
  } finally {
    if (Test-Path $TempRoot) { Remove-Item -Recurse -Force $TempRoot }
  }
}

Install-Updater
$Changed = Update-Extension

if (-not $Quiet) {
  Set-Clipboard -Value $ExtensionRoot
  Write-Host ""
  Write-Host "Carpeta copiada al portapapeles:" -ForegroundColor Green
  Write-Host $ExtensionRoot
  Write-Host "Abre brave://extensions, activa Developer mode y usa Load unpacked una sola vez." -ForegroundColor Yellow
  if (Test-Path (Join-Path $ExtensionRoot "manifest.json")) {
    Start-Process explorer.exe -ArgumentList "/select,`"$(Join-Path $ExtensionRoot 'manifest.json')`""
  }
  Read-Host "Presiona Enter para cerrar"
}
