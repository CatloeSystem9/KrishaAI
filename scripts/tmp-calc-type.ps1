# TEMPORARY test helper (deleted after the live check).
#   -Mode start : Win + type <Text> + Enter  (exactly what the goal runner does)
#   -Mode type  : type <Text> (+ Enter) into the CURRENT foreground window
#   -Mode key   : press a single named key (e.g. escape) in the current foreground
param(
  [ValidateSet('start', 'type', 'key')][string]$Mode = 'type',
  [string]$Text = '1+1',
  [string]$Key = 'escape',
  [switch]$Enter
)

$ErrorActionPreference = 'Stop'

if (-not ([System.Management.Automation.PSTypeName]'W.Kbd').Type) {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; namespace W { public static class Kbd {
[StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
[StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public uint pad0; [FieldOffset(0)] public uint pad1; [FieldOffset(0)] public uint pad2; }
[StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
const uint KEYUP = 2; const uint UNICODE = 4; const uint KEYBOARD = 1;
[DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
static int Send(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = KEYBOARD; i.U.ki.wVk = vk; i.U.ki.wScan = scan; i.U.ki.dwFlags = flags; return (int)SendInput(1, new INPUT[]{i}, Marshal.SizeOf(typeof(INPUT))); }
public static string TypeText(string text, int delayMs) { int ok = 0; foreach (char c in text) { if (c == 13) continue; if (c == 10) { int d = Send(13, 0, 0); System.Threading.Thread.Sleep(delayMs); int u = Send(13, 0, KEYUP); System.Threading.Thread.Sleep(delayMs); if (d != 0 && u != 0) ok++; continue; } int dd = Send(0, (ushort)c, UNICODE); System.Threading.Thread.Sleep(delayMs); int uu = Send(0, (ushort)c, UNICODE | KEYUP); System.Threading.Thread.Sleep(delayMs); if (dd != 0 && uu != 0) ok++; } return "SENT " + ok; }
public static string Tap(ushort vk) { int d = Send(vk, 0, 0); System.Threading.Thread.Sleep(30); int u = Send(vk, 0, KEYUP); return (d != 0 && u != 0) ? "TAP " + vk : "TAPFAIL " + vk; }
} }'
}

if (-not ([System.Management.Automation.PSTypeName]'W.Fg').Type) {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; namespace W { public static class Fg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c); public static string Title() { var sb = new StringBuilder(512); GetWindowText(GetForegroundWindow(), sb, sb.Capacity); return sb.ToString(); } } }'
}

$VK = @{ enter = 13; escape = 27; tab = 9; backspace = 8; delete = 46; win = 91; ctrl = 17; alt = 18; shift = 16 }

if ($Mode -eq 'key') {
  Write-Output ("FG0=" + [W.Fg]::Title())
  Write-Output ([W.Kbd]::Tap([uint16]$VK[$Key.ToLower()]))
  Start-Sleep -Milliseconds 1200
  Write-Output ("FG1=" + [W.Fg]::Title())
  exit 0
}

if ($Mode -eq 'start') {
  Write-Output ("FG0=" + [W.Fg]::Title())
  Write-Output ([W.Kbd]::Tap(91))
  Start-Sleep -Milliseconds 1200
  Write-Output ([W.Kbd]::TypeText($Text, 12))
  Start-Sleep -Milliseconds 1500
  Write-Output ([W.Kbd]::Tap(13))
  Start-Sleep -Milliseconds 4000
  Write-Output ("FG1=" + [W.Fg]::Title())
  exit 0
}

Write-Output ("FG0=" + [W.Fg]::Title())
Write-Output ([W.Kbd]::TypeText($Text, 8))
if ($Enter) {
  Start-Sleep -Milliseconds 300
  Write-Output ([W.Kbd]::Tap(13))
}
Start-Sleep -Milliseconds 1500
Write-Output ("FG1=" + [W.Fg]::Title())
