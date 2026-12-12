# LMU Pitwall - Windows release build
#
# The Windows counterpart of release.sh: builds everything natively, no Wine.
#
#   1. bump the patch version          (scripts\bump-version.py; skip with -NoBump)
#   2. build the React dashboard       (npm run build -> dashboard\dist)
#   3. build the bridge, dashboard embedded, statically linked
#                                      (cargo build --release, +crt-static)
#   4. copy the exe to dist\
#   5. build the installer             (Inno Setup 7, or 6; skip with -NoInstaller)
#
# Result: dist\lmu-pitwall.exe and dist\installer\LMU-Pitwall-Setup-<version>.exe
#
# Usage (from anywhere):
#   scripts\release.cmd                 - runs this script even where PowerShell
#                                         scripts are blocked
#   scripts\release.cmd -NoBump         - rebuild the current version
#   scripts\release.cmd -NoInstaller    - exe only
#   scripts\release.cmd -Minor          - bump 1.2.4 -> 1.3.0 instead of 1.2.5
#   scripts\release.cmd -Iscc "D:\Tools\Inno Setup 7\ISCC.exe"
#
# Needs: Node.js, Rust (x86_64-pc-windows-msvc), Python 3 (for the bump),
# Inno Setup 7 (https://jrsoftware.org/isdl.php) for the installer.
#
# Written for Windows PowerShell 5.1: ASCII only, no && / ?? operators.

[CmdletBinding()]
param(
    [switch]$NoBump,
    [switch]$NoInstaller,
    [switch]$Minor,
    [switch]$Major,
    [string]$Iscc = ''
)

$ErrorActionPreference = 'Stop'

$RepoDir      = Split-Path -Parent $PSScriptRoot
$BridgeDir    = Join-Path $RepoDir 'bridge'
$DashboardDir = Join-Path $RepoDir 'dashboard'
$DistDir      = Join-Path $RepoDir 'dist'

function Write-Step([string]$text) {
    Write-Host ''
    Write-Host "=== $text ===" -ForegroundColor Yellow
}

function Stop-Release([string]$text) {
    Write-Host ''
    Write-Host "ERROR: $text" -ForegroundColor Red
    exit 1
}

# Run a native program and stop the release if it fails.
function Invoke-Native([string]$what, [scriptblock]$command) {
    & $command
    if ($LASTEXITCODE -ne 0) { Stop-Release "$what failed (exit code $LASTEXITCODE)." }
}

# First existing path, or $null.
function Find-First([string[]]$candidates) {
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Find-Npm {
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    # Installed but not on PATH (a fresh install before the shell was reopened).
    return Find-First @("$env:ProgramFiles\nodejs\npm.cmd")
}

function Find-Iscc([string]$override) {
    if ($override) {
        if (Test-Path -LiteralPath $override) { return $override }
        Stop-Release "ISCC.exe not found at $override"
    }
    # Inno Setup 7 is 64-bit (Program Files); 6 is 32-bit (Program Files (x86)).
    $found = Find-First @(
        "$env:ProgramFiles\Inno Setup 7\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 7\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )
    if ($found) { return $found }
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

# -- Pre-flight: find every tool before changing anything ---------------------
$Npm = Find-Npm
if (-not $Npm) { Stop-Release 'npm not found. Install Node.js from https://nodejs.org' }
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Stop-Release 'cargo not found. Install Rust from https://rustup.rs'
}
$Python = $null
if (-not $NoBump) {
    $py = Get-Command python -ErrorAction SilentlyContinue
    if (-not $py) { $py = Get-Command py -ErrorAction SilentlyContinue }
    if (-not $py) { Stop-Release 'Python not found (needed for the version bump). Install it, or pass -NoBump.' }
    $Python = $py.Source
}
$IsccExe = $null
if (-not $NoInstaller) {
    $IsccExe = Find-Iscc $Iscc
    if (-not $IsccExe) {
        Stop-Release 'Inno Setup not found. Install Inno Setup 7 from https://jrsoftware.org/isdl.php, or pass -NoInstaller.'
    }
}

Set-Location $RepoDir

# -- 1. Bump version -----------------------------------------------------------
if (-not $NoBump) {
    Write-Step 'Bumping version'
    $part = @()
    if ($Major) { $part = @('--major') } elseif ($Minor) { $part = @('--minor') }
    Invoke-Native 'Version bump' { & $Python (Join-Path $RepoDir 'scripts\bump-version.py') @part }
}
$Version = (Get-Content (Join-Path $RepoDir 'VERSION') -Raw).Trim()
Write-Host "Version: $Version"

# -- 2. Dashboard (must come first: the exe embeds dashboard\dist) -------------
Write-Step 'Building React dashboard'
Push-Location $DashboardDir
try {
    if (-not (Test-Path 'node_modules')) {
        Invoke-Native 'npm install' { & $Npm install }
    }
    Invoke-Native 'Dashboard build' { & $Npm run build }
} finally {
    Pop-Location
}

# -- 3. Bridge -----------------------------------------------------------------
Write-Step 'Building Rust bridge (release)'
# crt-static: no Visual C++ runtime needed on the PC it is installed on.
$oldRustFlags = $env:RUSTFLAGS
$env:RUSTFLAGS = '-C target-feature=+crt-static'
try {
    Invoke-Native 'Bridge build' { cargo build --release --manifest-path (Join-Path $BridgeDir 'Cargo.toml') }
} finally {
    $env:RUSTFLAGS = $oldRustFlags
}
$BuiltExe = Join-Path $BridgeDir 'target\release\lmu-pitwall.exe'
if (-not (Test-Path -LiteralPath $BuiltExe)) { Stop-Release "Build produced no $BuiltExe" }

# -- 4. Assemble dist\ ---------------------------------------------------------
Write-Step 'Assembling dist\'
$InstallerDir = Join-Path $DistDir 'installer'
New-Item -ItemType Directory -Force -Path $InstallerDir | Out-Null
Copy-Item -LiteralPath $BuiltExe -Destination (Join-Path $DistDir 'lmu-pitwall.exe') -Force
Copy-Item -LiteralPath $BuiltExe -Destination (Join-Path $InstallerDir 'lmu-pitwall.exe') -Force
Copy-Item -LiteralPath (Join-Path $RepoDir 'installer\lmu-pitwall-installer.iss') -Destination $InstallerDir -Force

# -- 5. Installer --------------------------------------------------------------
$SetupExe = $null
if (-not $NoInstaller) {
    Write-Step "Building installer ($IsccExe)"
    $iss = Join-Path $InstallerDir 'lmu-pitwall-installer.iss'
    Invoke-Native 'Installer build' { & $IsccExe /Q $iss }
    $SetupExe = Join-Path $InstallerDir "LMU-Pitwall-Setup-$Version.exe"
    if (-not (Test-Path -LiteralPath $SetupExe)) { Stop-Release "Installer build produced no $SetupExe" }
}

# -- Summary -------------------------------------------------------------------
function Format-Size([string]$path) {
    '{0:N1} MB' -f ((Get-Item -LiteralPath $path).Length / 1MB)
}
Write-Host ''
Write-Host '============================================' -ForegroundColor Green
Write-Host "  LMU Pitwall $Version - dist\ ready"
Write-Host ''
Write-Host ("  dist\lmu-pitwall.exe   {0}  (standalone)" -f (Format-Size (Join-Path $DistDir 'lmu-pitwall.exe')))
if ($SetupExe) {
    Write-Host ("  dist\installer\LMU-Pitwall-Setup-$Version.exe   {0}  (installer)" -f (Format-Size $SetupExe))
}
Write-Host '============================================' -ForegroundColor Green
if (-not $NoBump) {
    Write-Host ''
    Write-Host "The version bump to $Version is not committed yet." -ForegroundColor Yellow
}
