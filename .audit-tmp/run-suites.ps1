// run-suites.ps1 — run the existing Memory / Knowledge Graph / Skills / Learning
// test suites and report pass/fail per suite.
$ErrorActionPreference = 'Continue'
Set-Location 'C:\Users\Expert\OneDrive\Documents\GitHub\Krisha-AI'

$suites = @(
  'test-learning-mechanism.ts',
  'test-learning-verification.ts',
  'test-learning-phase12.ts',
  'test-memory-phase2.ts',
  'test-memory-consolidation.ts',
  'test-knowledge-graph.ts',
  'test-skills.ts',
  'test-agent-core.ts'
)

foreach ($s in $suites) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $out = & node_modules\.bin\tsx.cmd "scripts\$s" 2>&1 | Out-String
  $code = $LASTEXITCODE
  $sw.Stop()
  $tail = ($out -split "`n" | Where-Object { $_.Trim() -ne '' } | Select-Object -Last 6) -join ' | '
  Write-Output ("SUITE {0} exit={1} ms={2}" -f $s, $code, $sw.ElapsedMilliseconds)
  Write-Output ("  TAIL: " + $tail)
}
