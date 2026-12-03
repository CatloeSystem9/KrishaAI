# uia-snapshot.ps1
# ---------------------------------------------------------------------------
# Reads the FOREGROUND window's UI Automation tree and prints ONE line of JSON:
#   {"title":"Calculator","app":"ApplicationFrameHost","elements":[{"id":"CalculatorResults","name":"Display is 2"}, ...]}
#
# This is what lets Krisha VERIFY a result by reading the screen's text locally
# (no screenshot analysis, no AI call). It only READS; it never clicks or types.
#
# Try it by hand first:  open Calculator, type 1+1 Enter, then run
#   powershell -NoProfile -ExecutionPolicy Bypass -File uia-snapshot.ps1
# and confirm the output contains "Display is 2". If not, find the real element
# names with Accessibility Insights for Windows (free from Microsoft) and adjust
# readCalculatorDisplay() in calculatorRecipe.ts to match.
#
# The script is a FIXED INTERNAL script: no parameters, no user input, no
# side effects. It is written so it can be COLLAPSED TO A SINGLE LINE and still
# run — the C# helper is compiled from a single-quoted PowerShell string (no
# here-string, no single quotes inside) — so the server can push it through the
# persistent PowerShell worker (fast) or run it with -File (hand check).
#
# Verified live on Windows 11 (Calculator 11.2607.0.0):
#   title "Calculator", app "ApplicationFrameHost",
#   element id "CalculatorResults" named "Display is 2".
# ---------------------------------------------------------------------------

# Bounded element count — a fixed limit, never taken from the caller.
$MaxElements = 300

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (-not ([System.Management.Automation.PSTypeName]'W.KrishaFg').Type) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; namespace W { public static class KrishaFg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId); } }' }

$h = [W.KrishaFg]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) {
  Write-Output '{"title":"","app":"","elements":[]}'
  exit 0
}

$sb = New-Object System.Text.StringBuilder 512
[void][W.KrishaFg]::GetWindowText($h, $sb, $sb.Capacity)

$procId = [uint32]0
[void][W.KrishaFg]::GetWindowThreadProcessId($h, [ref]$procId)
$app = ''
try { $app = (Get-Process -Id $procId).ProcessName } catch { }

$elements = New-Object System.Collections.Generic.List[object]
$uiaError = ''
$total = 0
try {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $total = $all.Count
  foreach ($e in $all) {
    if ($elements.Count -ge $MaxElements) { break }
    $c = $e.Current
    if ($c.Name -or $c.AutomationId) {
      $elements.Add([ordered]@{ id = [string]$c.AutomationId; name = [string]$c.Name })
    }
  }
} catch { $uiaError = [string]$_.Exception.Message }

@{ title = $sb.ToString(); app = $app; elements = $elements; error = $uiaError; total = $total; max = $MaxElements } | ConvertTo-Json -Depth 4 -Compress
