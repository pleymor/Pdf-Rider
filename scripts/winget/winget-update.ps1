# Opens the pull request that adds a new version of Pleymor.PDFRider to
# microsoft/winget-pkgs, with Microsoft's wingetcreate. The manifest of the previous
# version (already in winget-pkgs) is the template: only the version, the installer URL,
# its SHA256 and the release metadata change.
#
# WINGET_TOKEN: a GitHub token (classic, public_repo scope) of the account whose fork of
# microsoft/winget-pkgs carries the branch; wingetcreate creates the fork if needed.
# Without it the step says so and does nothing, so the release is never blocked.
#
#   pwsh scripts/winget/winget-update.ps1 -Version 1.0.2
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$Repository = $(if ($env:GITHUB_REPOSITORY) { $env:GITHUB_REPOSITORY } else { 'pleymor/Pdf-Rider' })
)

$ErrorActionPreference = 'Stop'

if (-not $env:WINGET_TOKEN) {
  Write-Host '::notice::WINGET_TOKEN is not set: winget-pkgs is not updated for this version.'
  exit 0
}

$installer = "https://github.com/$Repository/releases/download/v$Version/pdf-rider-$Version-win-x64-setup.exe"
$temp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$wingetcreate = Join-Path $temp 'wingetcreate.exe'

# wingetcreate fills ReleaseDate only when the previous manifest has none: give the
# release's own publication day (UTC), also right when this runs later as a retry.
$release = Invoke-RestMethod "https://api.github.com/repos/$Repository/releases/tags/v$Version"
$releaseDate = ([datetime]$release.published_at).ToUniversalTime().ToString('yyyy-MM-dd')

Invoke-WebRequest 'https://aka.ms/wingetcreate/latest' -OutFile $wingetcreate

& $wingetcreate update Pleymor.PDFRider `
  --version $Version `
  --urls "$installer|x64" `
  --release-date $releaseDate `
  --release-notes-url"https://github.com/$Repository/releases/tag/v$Version" `
  --prtitle "New version: Pleymor.PDFRider version $Version" `
  --submit `
  --token $env:WINGET_TOKEN
if ($LASTEXITCODE -ne 0) { throw "wingetcreate update failed ($LASTEXITCODE)" }
