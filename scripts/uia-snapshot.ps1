# uia-snapshot.ps1
# Standalone UI Automation snapshot script for Krisha's computer.achieve module.
#
# Reads the foreground window: title, process name, virtual-screen bounds, and
# up to 300 named/identified UI Automation elements. Emits a single JSON object
# to stdout. This is the same script embedded as UIA_SNAPSHOT_SCRIPT in
# server.ts, extracted here so it can be run/inspected independently.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File uia-snapshot.ps1
#
# Output (JSON, one line):
#   { "title": "...", "app": "...", "bounds": {"x":..,"y":..,"width":..,"height":..},
#     "elements": [{"id":"..","name":"..","value":".."}, ...] }

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Stop'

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
function ConvertTo-SafeJson($obj) { $json = $obj | ConvertTo-Json -Depth 4 -Compress; return ($json -replace '[\x00-\x1F]', ' ') }

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  if (-not ([System.Management.Automation.PSTypeName]'KrishaUia.Fg').Type) {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; namespace KrishaUia { public static class Fg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i); } }'
  }
  $h = [KrishaUia.Fg]::GetForegroundWindow()
  $bounds = @{ x = [KrishaUia.Fg]::GetSystemMetrics(76); y = [KrishaUia.Fg]::GetSystemMetrics(77); width = [KrishaUia.Fg]::GetSystemMetrics(78); height = [KrishaUia.Fg]::GetSystemMetrics(79) }
  if ($h -eq [IntPtr]::Zero) {
    @{ title = ''; app = ''; bounds = $bounds; elements = @() } | ConvertTo-SafeJson
  } else {
    $sb = New-Object System.Text.StringBuilder 512
    [void][KrishaUia.Fg]::GetWindowText($h, $sb, $sb.Capacity)
    $procId = [uint32]0
    [void][KrishaUia.Fg]::GetWindowThreadProcessId($h, [ref]$procId)
    $app = ''
    try { $app = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
    $elements = New-Object System.Collections.Generic.List[object]
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      $count = 0
      foreach ($e in $all) {
        if ($count -ge 300) { break }
        try {
          $c = $e.Current
          $val = ''
          try {
            $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $val = [string]$vp.Current.Value
            if ($val.Length -gt 4000) { $val = $val.Substring(0, 4000) }
          } catch { }
          if ($c.Name -or $c.AutomationId -or $val) {
            $elements.Add(@{ id = [string]$c.AutomationId; name = [string]$c.Name; value = $val })
            $count++
          }
        } catch { }
      }
    } catch { }
    @{ title = $sb.ToString(); app = $app; bounds = $bounds; elements = $elements } | ConvertTo-SafeJson
  }
} catch {
  @{ title = ''; app = ''; bounds = @{ x = 0; y = 0; width = 0; height = 0 }; elements = @(); error = [string]$_.Exception.Message } | ConvertTo-SafeJson
} finally {
  $ErrorActionPreference = $prevEap
}
