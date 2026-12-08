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

# UTF-8 on the pipe. The default Windows PowerShell output encoding is the OEM
# code page (437/850) whenever the process has no console - and the tray starts
# the server in a HIDDEN window, so the worker that runs this script has no
# console. In CP437/CP850 a curly quote (U+201C/U+201D) is encoded as byte 0x22 -
# a literal double quote - which ends the JSON string early and makes the whole
# snapshot unparseable. The host decodes this stream as UTF-8 (server.ts), so the
# stream must BE UTF-8. No BOM: the protocol is line based and the first byte of
# every line must be the line's own.
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = $script:Utf8NoBom
[Console]::OutputEncoding = $script:Utf8NoBom

# Windows PowerShell 5.1 ConvertTo-Json does NOT escape control characters, so a
# single byte < 0x20 inside a window's accessible name produces INVALID JSON and
# the host rejects the whole snapshot. JSON forbids raw control bytes in strings
# anyway, so they are replaced with a space here.
# The definition is deliberately on ONE line: the worker feeds this script to
# PowerShell through stdin ("-Command -"), where a multi-line function body is a
# parsing hazard. The whole script is meant to stay collapsible to one line.
function ConvertTo-SafeJson($obj) { $json = $obj | ConvertTo-Json -Depth 4 -Compress; return ($json -replace '[\x00-\x1F]', ' ') }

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

ConvertTo-SafeJson @{ title = $sb.ToString(); app = $app; elements = $elements; error = $uiaError; total = $total; max = $MaxElements }
