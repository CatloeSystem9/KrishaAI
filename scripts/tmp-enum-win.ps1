# TEMPORARY diagnostic (deleted after the live check): enumerate visible
# top-level windows with their owning process, class and title.
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; namespace E { public delegate bool P(IntPtr h, IntPtr l); public static class Win { [DllImport("user32.dll")] public static extern bool EnumWindows(P cb, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c); [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder t, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); } }'

$rows = New-Object System.Collections.Generic.List[object]
$cb = [E.P]{
  param($h, $l)
  $sb = New-Object System.Text.StringBuilder 512
  [void][E.Win]::GetWindowText($h, $sb, 512)
  $cn = New-Object System.Text.StringBuilder 256
  [void][E.Win]::GetClassName($h, $cn, 256)
  $procId = [uint32]0
  [void][E.Win]::GetWindowThreadProcessId($h, [ref]$procId)
  $pn = ''
  try { $pn = (Get-Process -Id $procId).ProcessName } catch { }
  if ($sb.Length -gt 0) {
    $rows.Add([pscustomobject]@{ Proc = $pn; Title = $sb.ToString(); Class = $cn.ToString(); Vis = [E.Win]::IsWindowVisible($h); Min = [E.Win]::IsIconic($h) })
  }
  return $true
}
[void][E.Win]::EnumWindows($cb, [IntPtr]::Zero)
$rows | Where-Object { $_.Vis } | Format-Table -AutoSize | Out-String -Width 160
