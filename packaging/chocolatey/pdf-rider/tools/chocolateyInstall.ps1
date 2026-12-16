$ErrorActionPreference = 'Stop'

# pdf-rider.exe (the portable exe of the GitHub release, see VERIFICATION.txt) is embedded in
# this folder: Chocolatey shims it as the pdf-rider command, and pdf-rider.exe.gui makes the
# shim start it without waiting for the window to close.
$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$exe = Join-Path $toolsDir 'pdf-rider.exe'

$programs = if (Test-ProcessAdminRights) { [Environment]::GetFolderPath('CommonPrograms') } else { [Environment]::GetFolderPath('Programs') }
Install-ChocolateyShortcut -ShortcutFilePath (Join-Path $programs 'PDF Rider.lnk') `
  -TargetPath $exe -WorkingDirectory $toolsDir -Description 'PDF Rider: read, annotate and sign PDF documents'
