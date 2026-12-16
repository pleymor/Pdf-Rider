# Builds the Chocolatey package pdf-rider for a published GitHub release, and with -Push
# submits it to the Chocolatey Community Repository.
#
# The package in packaging/chocolatey/pdf-rider/ is the template: a copy gets the release's
# portable exe (tools\pdf-rider.exe, checked against the SHA256 digest GitHub records for the
# asset), the new version and SHA256 in place of the template's own (nuspec, VERIFICATION.txt),
# then `choco pack`. The exe is taken from the release, never from a local build, so the package
# holds exactly the file that VERIFICATION.txt tells moderators to download.
#
# -Push needs CHOCOLATEY_API_KEY (the API key of the Chocolatey account that owns the
# pdf-rider package). Without it the script says so and does nothing, so a release is never
# blocked.
#
#   pwsh scripts/chocolatey/choco-pack.ps1 -Version 1.1.0 [-OutputDirectory dir] [-Push]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$OutputDirectory = '.',
  [switch]$Push,
  [string]$Repository = $(if ($env:GITHUB_REPOSITORY) { $env:GITHUB_REPOSITORY } else { 'pleymor/Pdf-Rider' })
)

$ErrorActionPreference = 'Stop'

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Not a release version: $Version" }
if ($Push -and -not $env:CHOCOLATEY_API_KEY) {
  Write-Host '::notice::CHOCOLATEY_API_KEY is not set: the Chocolatey package is not pushed for this version.'
  exit 0
}

$template = Join-Path $PSScriptRoot '..\..\packaging\chocolatey\pdf-rider' | Resolve-Path
$temp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$stage = Join-Path $temp "choco-pdf-rider-$Version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
Copy-Item $template $stage -Recurse
Remove-Item (Join-Path $stage 'tools\pdf-rider.exe') -ErrorAction SilentlyContinue

# The template's version and SHA256, replaced by the release's
$nuspec = Join-Path $stage 'pdf-rider.nuspec'
$verification = Join-Path $stage 'tools\VERIFICATION.txt'
$oldVersion = ([xml](Get-Content $nuspec -Raw)).package.metadata.version
$oldHash = [regex]::Match((Get-Content $verification -Raw), 'SHA256: ([0-9A-F]{64})').Groups[1].Value
if (-not $oldHash) { throw 'No "SHA256: <hash>" line in VERIFICATION.txt' }

$asset = "pdf-rider-portable-$Version-win-x64.exe"
# Authenticated when GITHUB_TOKEN is set: a shared runner IP soon runs out of anonymous requests
$headers = if ($env:GITHUB_TOKEN) { @{ Authorization = "Bearer $env:GITHUB_TOKEN" } } else { @{} }
$release = Invoke-RestMethod "https://api.github.com/repos/$Repository/releases/tags/v$Version" -Headers $headers
$entry = $release.assets | Where-Object name -eq $asset
if (-not $entry) { throw "The release v$Version has no $asset" }
$exe = Join-Path $stage 'tools\pdf-rider.exe'
Invoke-WebRequest $entry.browser_download_url -OutFile $exe
$hash = (Get-FileHash $exe -Algorithm SHA256).Hash
if ($entry.digest -and $entry.digest -ne "sha256:$($hash.ToLower())") {
  throw "SHA256 of the downloaded $asset ($hash) differs from the release's digest ($($entry.digest))"
}
Write-Host "$asset SHA256 $hash"

foreach ($file in $nuspec, $verification) {
  $text = (Get-Content $file -Raw).Replace($oldVersion, $Version).Replace($oldHash, $hash)
  [IO.File]::WriteAllText($file, $text, [Text.UTF8Encoding]::new($false))
}

New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
choco pack $nuspec --outputdirectory $OutputDirectory
if ($LASTEXITCODE -ne 0) { throw "choco pack failed ($LASTEXITCODE)" }
$nupkg = Join-Path (Resolve-Path $OutputDirectory) "pdf-rider.$Version.nupkg"
Write-Host "Built $nupkg"

if ($Push) {
  choco push $nupkg --source 'https://push.chocolatey.org/' --api-key $env:CHOCOLATEY_API_KEY
  if ($LASTEXITCODE -ne 0) { throw "choco push failed ($LASTEXITCODE)" }
}
