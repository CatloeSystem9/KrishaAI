# TEMPORARY check (deleted after the live check): prove that the FIXED internal
# script still works when it is COLLAPSED TO A SINGLE LINE and piped through the
# persistent PowerShell worker protocol (`powershell -Command -`), and measure
# how fast that path is compared with a fresh `-File` process.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\src\agent\computerUseGoal\uia-snapshot.ps1'
$raw = Get-Content $scriptPath -Raw
$collapsed = ($raw -replace '(?m)^\s*#.*$', '' -replace '\r?\n', ' ').Trim()
Write-Output ("collapsed length: " + $collapsed.Length)
$multi = ($raw -replace '(?m)^\s*#.*$', '').Trim()
$multi = $multi.Replace([string][char]0xFEFF, '')
Write-Output ("multiline length: " + $multi.Length)
Write-Output ("first 60: " + $multi.Substring(0, 60))

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'powershell.exe'
$psi.Arguments = '-NoProfile -NonInteractive -Command -'
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$proc = [System.Diagnostics.Process]::Start($psi)

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$payloadText = $multi + "`n" + 'Write-Output "REQDONE 1"' + "`n"
$bytes = [System.Text.Encoding]::UTF8.GetBytes($payloadText)
$proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
$proc.StandardInput.BaseStream.Flush()

$errTask = $proc.StandardError.ReadToEndAsync()
$buffer = ''
$marker = 'REQDONE 1'
while ($true) {
  $line = $proc.StandardOutput.ReadLine()
  if ($null -eq $line) { break }
  $buffer += $line + "`n"
  if ($line.Contains($marker)) { break }
}
$sw.Stop()
try { $proc.Kill() } catch { }
$payload = $buffer.Substring(0, $buffer.IndexOf($marker)).Trim()
Write-Output ("worker round-trip ms: " + $sw.ElapsedMilliseconds)
Write-Output ("STDERR: " + $errTask.Result.Trim())
Write-Output ("OUT: " + $payload.Substring(0, [Math]::Min(260, $payload.Length)))
