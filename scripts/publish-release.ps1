param(
  [Parameter(Mandatory = $true)]
  [string]$Repo, # e.g. "your-username/pulseflow-updates"
  [string]$Notes = "PulseFlow release update"
)

$ErrorActionPreference = "Stop"
$Root = "D:\PulseFlow"
Set-Location $Root

$Pkg = Get-Content "$Root\package.json" | ConvertFrom-Json
$Version = $Pkg.version
$Tag = "v$Version"
$VersionDir = "$Root\installer\$Tag"
New-Item -ItemType Directory -Path $VersionDir -Force | Out-Null
$Installer = "$VersionDir\PulseFlow-Setup-$Tag.exe"
$Manifest = "$VersionDir\version.json"
$RootManifest = "$Root\installer\version.json"

Write-Host "==> Building PulseFlow $Tag into $VersionDir..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "Web build failed" }

npx electron-builder --win nsis --config.compression=normal --config.directories.output="installer\$Tag" --config.nsis.artifactName="PulseFlow-Setup-$Tag.exe"
if ($LASTEXITCODE -ne 0) { throw "Installer build failed" }

$DownloadUrl = "https://github.com/$Repo/releases/download/$Tag/PulseFlow-Setup-$Tag.exe"
$Json = @{
  version       = $Version
  notes         = $Notes
  downloadUrl   = $DownloadUrl
  installerPath = $Installer
  publishedAt   = (Get-Date).ToString("o")
} | ConvertTo-Json
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($Manifest, $Json, $utf8NoBom)
[System.IO.File]::WriteAllText($RootManifest, $Json, $utf8NoBom)

Write-Host "==> Publishing $Tag to github.com/$Repo..." -ForegroundColor Cyan
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  Write-Host "GitHub CLI (gh) is not installed yet." -ForegroundColor Yellow
  Write-Host "Run: winget install GitHub.cli && gh auth login" -ForegroundColor Yellow
  Write-Host "Then re-run this script, OR upload these 2 files manually to a GitHub Release tagged $Tag :"
  Write-Host "  1. $Installer"
  Write-Host "  2. $Manifest"
  exit 0
}

gh release create $Tag $Installer $Manifest --repo $Repo --title "PulseFlow $Tag" --notes $Notes
Write-Host "==> Done! Feed URL for all devices:" -ForegroundColor Green
Write-Host "    https://github.com/$Repo/releases/latest/download/version.json" -ForegroundColor Green
