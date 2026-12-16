# Report the Authenticode signature of release files, in the log and in the job summary.
# Informational: never fails, so an unsigned release (no signing configured) still goes out.
#   ./scripts/signing/authenticode-status.ps1 file1.exe file2.exe

param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Files)

$lines = @('| File | Authenticode | Signer |', '|---|---|---|')
foreach ($f in $Files) {
    $leaf = Split-Path -Leaf $f
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) {
        $lines += "| $leaf | missing | |"
        continue
    }
    $sig = Get-AuthenticodeSignature -LiteralPath $f
    $signer = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '' }
    Write-Host ("{0}: {1} {2}" -f $leaf, $sig.Status, $signer)
    $lines += "| $leaf | $($sig.Status) | $signer |"
}
if ($env:GITHUB_STEP_SUMMARY) {
    "### Code signing`n" | Out-File -Append -Encoding utf8 $env:GITHUB_STEP_SUMMARY
    $lines | Out-File -Append -Encoding utf8 $env:GITHUB_STEP_SUMMARY
}
exit 0
