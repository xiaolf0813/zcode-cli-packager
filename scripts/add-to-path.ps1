param(
  # Directory to add to the user PATH. Defaults to the standalone package's bin
  # directory produced by scripts/assemble.mjs.
  [string]$Entry = (Join-Path $env:USERPROFILE 'zcode-cli\bin')
)

$p = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($null -eq $p) { $p = '' }
$parts = $p -split ';' | Where-Object { $_ -ne '' }
if ($parts -contains $Entry) {
  Write-Output "ALREADY-PRESENT: $Entry"
} else {
  $parts += $Entry
  # SetEnvironmentVariable writes HKCU\Environment and broadcasts
  # WM_SETTINGCHANGE, so newly started terminals pick it up immediately.
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  Write-Output "ADDED: $Entry"
}
Write-Output ('TOTAL-ENTRIES=' + $parts.Count)
