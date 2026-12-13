# Explorer multi-file Print, end to end, on the installed PDF Rider.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File e2e\multiprint.ps1 [-Count 3]
#
# Creates -Count synthetic files named repro-*.pdf in a temp folder. They are
# NOT valid PDFs, so nothing reaches the printer: PDF Rider fails to load each
# one and lists every file it received in its "printing failed" dialog.
# The script then invokes the "Print" verb of the default PDF app on all of
# them at once, as Explorer does for a multiple selection (FolderItems3
# .InvokeVerbEx), logs the processes started, reads and dismisses the
# dialogs, and checks that every selected file reached PDF Rider.
#
# Requires PDF Rider as the default PDF app. Close any open PDF Rider window
# first. Exit code 0 = PASS, 1 = FAIL.

param([int]$Count = 3)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$UIA = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$ExeName = "pdf-rider-portable.exe"

if (Get-CimInstance Win32_Process -Filter "Name='$ExeName'") {
    Write-Error "Close every PDF Rider window first."
    exit 1
}

$dir = Join-Path $env:TEMP ("pdfrider-multiprint-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory $dir | Out-Null
$names = 1..$Count | ForEach-Object { "repro-$_.pdf" }
foreach ($n in $names) { Set-Content -Path (Join-Path $dir $n) -Value "not a pdf ($n)" }

$shell = New-Object -ComObject Shell.Application
$items = $shell.NameSpace($dir).Items()
$items.Filter(64 + 128, "repro-*.pdf")
Write-Host "Invoking Print on $($items.Count) selected files in $dir"
$items.InvokeVerbEx("print")

$seen = @{}          # pid -> command line
$reported = @{}      # file name -> $true
$deadline = (Get-Date).AddSeconds(30)
$quietSince = $null
while ((Get-Date) -lt $deadline) {
    $procs = @(Get-CimInstance Win32_Process -Filter "Name='$ExeName'")
    foreach ($p in $procs) {
        if (-not $seen.ContainsKey($p.ProcessId)) {
            $seen[$p.ProcessId] = $p.CommandLine
            Write-Host "launch pid=$($p.ProcessId): $($p.CommandLine)"
        }
        $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::ProcessIdProperty, [int]$p.ProcessId)
        foreach ($w in $UIA::RootElement.FindAll($Scope::Children, $cond)) {
            $textCond = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
            $text = ($w.FindAll($Scope::Descendants, $textCond) | ForEach-Object { $_.Current.Name }) -join "`n"
            if ($text -notmatch "repro-") { continue }
            foreach ($n in $names) { if ($text -match [regex]::Escape($n)) { $reported[$n] = $true } }
            # Dismiss the dialog so the session goes on with files handed over meanwhile
            $btnCond = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
            $btn = $w.FindAll($Scope::Descendants, $btnCond) | Select-Object -First 1
            if ($btn) { $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
        }
    }
    if ($procs.Count -eq 0 -and $seen.Count -gt 0) {
        if (-not $quietSince) { $quietSince = Get-Date }
        if (((Get-Date) - $quietSince).TotalSeconds -gt 3) { break }  # no relaunch came
    } else { $quietSince = $null }
    Start-Sleep -Milliseconds 50
}

# Only stop the processes this run started
foreach ($id in $seen.Keys) { Stop-Process -Id $id -ErrorAction SilentlyContinue }
Remove-Item -Recurse -Force $dir

$missing = @($names | Where-Object { -not $reported.ContainsKey($_) })
Write-Host "processes started: $($seen.Count); files that reached PDF Rider: $($reported.Count) of $Count"
if ($missing.Count -gt 0) {
    Write-Host "FAIL: never reached PDF Rider: $($missing -join ', ')" -ForegroundColor Red
    exit 1
}
Write-Host "PASS: every selected file reached the print session" -ForegroundColor Green
exit 0
