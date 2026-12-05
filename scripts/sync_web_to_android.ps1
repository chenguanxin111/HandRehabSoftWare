#Requires -Version 5.1
<#
.SYNOPSIS
    Build web-twin and sync the production bundle into the Android app's offline assets.

.DESCRIPTION
    1. Run `npm run build` in handrehab2027/web-twin (skip with -SkipBuild).
    2. Clear android-app/app/src/main/assets/web-twin.
    3. Copy web-twin/dist/* there, so Gradle / Android Studio packages it directly.
       The WebView loads it through WebViewAssetLoader with zero network access.

.EXAMPLE
    .\handrehab2027\scripts\sync_web_to_android.ps1
#>
[CmdletBinding()]
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $repoRoot "web-twin"
$distDir = Join-Path $webDir "dist"
$targetDir = Join-Path $repoRoot "android-app\app\src\main\assets\web-twin"

if (-not (Test-Path $webDir)) {
    throw "web-twin directory not found: $webDir"
}

if ($SkipBuild) {
    Write-Host "[1/3] Skipping web-twin build (-SkipBuild)"
} else {
    Write-Host "[1/3] Building web-twin ..." -ForegroundColor Cyan
    Push-Location $webDir
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "npm run build failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $distDir "index.html"))) {
    throw "web-twin/dist/index.html not found. Run the build first."
}

Write-Host "[2/3] Clearing $targetDir" -ForegroundColor Cyan
if (Test-Path $targetDir) {
    Remove-Item -Path $targetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $targetDir -Force | Out-Null

Write-Host "[3/3] Copying dist/* -> assets/web-twin/" -ForegroundColor Cyan
Copy-Item -Path (Join-Path $distDir "*") -Destination $targetDir -Recurse -Force

$fileCount = (Get-ChildItem -Path $targetDir -Recurse -File).Count
$sizeMb = [math]::Round(((Get-ChildItem -Path $targetDir -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 2)
Write-Host "Done: $fileCount files ($sizeMb MB) synced to android-app assets." -ForegroundColor Green
