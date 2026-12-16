$ErrorActionPreference = 'Stop'

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

foreach ($programs in [Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs')) {
  Remove-Item (Join-Path $programs 'PDF Rider.lnk') -Force -ErrorAction SilentlyContinue
}

# Settings > Set as default writes the .pdf association of the current user in HKCU, pointing at
# this package's exe. Remove it only when it points here: the installer version of PDF Rider
# uses the same ProgID.
$progId = 'HKCU:\Software\Classes\com.pdfrider.app'
$open = (Get-ItemProperty "$progId\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
if ($open -and $open.IndexOf("$toolsDir\", [StringComparison]::OrdinalIgnoreCase) -ge 0) {
  Remove-Item $progId -Recurse -Force
  Remove-Item 'HKCU:\Software\Classes\Applications\pdf-rider.exe' -Recurse -Force -ErrorAction SilentlyContinue
  if ((Get-ItemProperty 'HKCU:\Software\Classes\.pdf' -ErrorAction SilentlyContinue).'(default)' -eq 'com.pdfrider.app') {
    Set-ItemProperty 'HKCU:\Software\Classes\.pdf' -Name '(default)' -Value ''
  }
}
