#requires -version 5.1
<#
  Krisha Chibi Desktop Companion (RedMagic Mora-style)
  - Always-on-top, transparent WPF overlay that stays active when Krisha's main
    window is minimized or unfocused.
  - Uses user-supplied images from assets/chibi/ (idle.png, talk.png, move.png,
    thinking.png, happy.png) with a built-in fallback if the folder is empty.
  - Animates idle breathing, smooth desktop roaming, talking lip-sync,
    translucent speech bubble, Windows TTS voice, and Quick-Ask chat bar.
#>

$ErrorActionPreference = 'Stop'
$repoRoot  = Split-Path -Parent $PSScriptRoot
$chibiDir  = Join-Path $repoRoot 'assets\chibi'
$baseUrl   = 'http://127.0.0.1:3000'

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Speech

# Single-instance mutex so we don't spawn duplicate chibis
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'KrishaChibiOverlayMutex', [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

# ------------------------------------------------------------------ state
$script:sprites        = @{}
$script:currentPose    = 'idle'
$script:facingLeft     = $false
$script:autoRoam       = $true
$script:speakAloud     = $true
$script:hideWhenFocused = $false
$script:isDragging     = $false
$script:isThinking     = $false
$script:isSpeaking     = $false
$script:speakUntil     = [DateTime]::MinValue
$script:bubbleUntil    = [DateTime]::MinValue
$script:lastSeq        = -1
$script:talkFrame      = $false
$script:tickCount      = 0
$script:roamTargetX    = $null
$script:roamTargetY    = $null
$script:nextRoamAt     = (Get-Date).AddSeconds(4)
$script:rand           = New-Object System.Random

# Speech synthesizer (async, non-blocking)
$script:synth = $null
try {
    $script:synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $script:synth.Rate = 1
    # Prefer a female voice if installed on Windows
    foreach ($v in $script:synth.GetInstalledVoices()) {
        if ($v.Enabled -and $v.VoiceInfo.Gender -eq 'Female') {
            $script:synth.SelectVoice($v.VoiceInfo.Name)
            break
        }
    }
} catch {
    $script:synth = $null
}

# ------------------------------------------------------------------ sprites
function Load-ChibiSprites {
    $script:sprites = @{}
    if (-not (Test-Path $chibiDir)) {
        New-Item -ItemType Directory -Path $chibiDir -Force | Out-Null
    }
    $exts = @('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp')
    $files = Get-ChildItem -Path $chibiDir -File -ErrorAction SilentlyContinue |
        Where-Object { $exts -contains $_.Extension.ToLowerInvariant() }

    foreach ($f in $files) {
        $key = $f.BaseName.ToLowerInvariant()
        if ($key -eq 'talking') { $key = 'talk' }
        if ($key -eq 'walk' -or $key -eq 'walking') { $key = 'move' }
        try {
            $bmp = New-Object System.Windows.Media.Imaging.BitmapImage
            $bmp.BeginInit()
            $bmp.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
            $bmp.UriSource = New-Object System.Uri($f.FullName)
            $bmp.EndInit()
            $bmp.Freeze()
            $script:sprites[$key] = $bmp
        } catch { }
    }

    # If user dropped an arbitrarily named image, use the first one as idle
    if (-not $script:sprites.ContainsKey('idle') -and $files.Count -gt 0) {
        foreach ($k in $script:sprites.Keys) {
            $script:sprites['idle'] = $script:sprites[$k]
            break
        }
    }
}

Load-ChibiSprites

# ------------------------------------------------------------------ XAML UI
[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Krisha Chibi"
        Width="270" Height="340"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ResizeMode="NoResize">
  <Grid Margin="6">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- Translucent Speech Bubble -->
    <Border x:Name="SpeechBubble"
            Grid.Row="0"
            Visibility="Collapsed"
            Margin="4,0,4,6"
            Padding="10,8"
            CornerRadius="14"
            Background="#E6070B16"
            BorderBrush="#663B82F6"
            BorderThickness="1"
            MaxWidth="250"
            HorizontalAlignment="Center">
      <Border.Effect>
        <DropShadowEffect Color="#000000" BlurRadius="14" ShadowDepth="2" Opacity="0.65"/>
      </Border.Effect>
      <TextBlock x:Name="SpeechText"
                 Text=""
                 Foreground="#E2E8F0"
                 FontFamily="Segoe UI"
                 FontSize="11.5"
                 TextWrapping="Wrap"
                 MaxHeight="95"
                 TextTrimming="CharacterEllipsis"/>
    </Border>

    <!-- Chibi Sprite / Fallback Area -->
    <Grid x:Name="SpriteHost"
          Grid.Row="1"
          Width="156" Height="156"
          HorizontalAlignment="Center"
          VerticalAlignment="Bottom"
          Cursor="Hand"
          Background="#01000000">
      <Grid.RenderTransform>
        <TransformGroup>
          <ScaleTransform x:Name="SpriteFlip" ScaleX="1" ScaleY="1" CenterX="78" CenterY="78"/>
          <TranslateTransform x:Name="SpriteBob" X="0" Y="0"/>
        </TransformGroup>
      </Grid.RenderTransform>

      <Image x:Name="ChibiImage"
             Stretch="Uniform"
             RenderOptions.BitmapScalingMode="HighQuality"/>

      <!-- Built-in fallback chibi badge when assets/chibi/ has no images yet -->
      <Border x:Name="FallbackBadge"
              Visibility="Collapsed"
              Width="110" Height="110"
              CornerRadius="55"
              Background="#E60A1024"
              BorderBrush="#9960A5FA"
              BorderThickness="2"
              HorizontalAlignment="Center"
              VerticalAlignment="Center">
        <Border.Effect>
          <DropShadowEffect Color="#3B82F6" BlurRadius="18" ShadowDepth="0" Opacity="0.45"/>
        </Border.Effect>
        <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
          <TextBlock Text="KRISHA" Foreground="#BFDBFE" FontFamily="Segoe UI" FontWeight="SemiBold" FontSize="12" HorizontalAlignment="Center"/>
          <TextBlock x:Name="FallbackFace" Text="( ^ ᴗ ^ )" Foreground="#93C5FD" FontFamily="Segoe UI" FontSize="16" Margin="0,4,0,2" HorizontalAlignment="Center"/>
          <TextBlock Text="Drop PNGs in" Foreground="#64748B" FontSize="9" HorizontalAlignment="Center"/>
          <TextBlock Text="assets/chibi" Foreground="#64748B" FontSize="9" HorizontalAlignment="Center"/>
        </StackPanel>
      </Border>
    </Grid>

    <!-- Compact Quick-Ask Bar -->
    <Border x:Name="AskBar"
            Grid.Row="2"
            Visibility="Collapsed"
            Margin="6,6,6,0"
            Padding="8,5"
            CornerRadius="14"
            Background="#EB070B16"
            BorderBrush="#663B82F6"
            BorderThickness="1">
      <Grid>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>
        <TextBox x:Name="AskInput"
                 Grid.Column="0"
                 Background="Transparent"
                 Foreground="#F1F5F9"
                 CaretBrush="#60A5FA"
                 BorderThickness="0"
                 FontFamily="Segoe UI"
                 FontSize="11.5"
                 VerticalContentAlignment="Center"/>
        <Button x:Name="AskSend"
                Grid.Column="1"
                Content="Ask"
                Margin="6,0,0,0"
                Padding="8,2"
                Background="#3B82F6"
                Foreground="White"
                BorderThickness="0"
                FontSize="10.5"
                Cursor="Hand"/>
      </Grid>
    </Border>
  </Grid>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)

$speechBubble  = $window.FindName('SpeechBubble')
$speechText    = $window.FindName('SpeechText')
$spriteHost    = $window.FindName('SpriteHost')
$spriteFlip    = $window.FindName('SpriteFlip')
$spriteBob     = $window.FindName('SpriteBob')
$chibiImage    = $window.FindName('ChibiImage')
$fallbackBadge = $window.FindName('FallbackBadge')
$fallbackFace  = $window.FindName('FallbackFace')
$askBar        = $window.FindName('AskBar')
$askInput      = $window.FindName('AskInput')
$askSend       = $window.FindName('AskSend')

# Place initially at bottom-right above taskbar
$work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$window.Left = [Math]::Max($work.Left + 20, $work.Right - $window.Width - 24)
$window.Top  = [Math]::Max($work.Top + 20, $work.Bottom - $window.Height - 12)

function Set-ChibiPose {
    param([string]$Pose)
    $script:currentPose = $Pose
    if ($script:sprites.Count -eq 0) {
        $chibiImage.Visibility = 'Collapsed'
        $fallbackBadge.Visibility = 'Visible'
        switch ($Pose) {
            'talk'     { $fallbackFace.Text = '( ^ ▽ ^ )' }
            'thinking' { $fallbackFace.Text = '( • ‿ • )?' }
            'move'     { $fallbackFace.Text = '( > ᴗ < )' }
            'happy'    { $fallbackFace.Text = '( ★ ▽ ★ )' }
            default    { $fallbackFace.Text = '( ^ ᴗ ^ )' }
        }
        return
    }
    $fallbackBadge.Visibility = 'Collapsed'
    $chibiImage.Visibility = 'Visible'
    $bmp = $null
    if ($script:sprites.ContainsKey($Pose)) { $bmp = $script:sprites[$Pose] }
    elseif ($script:sprites.ContainsKey('idle')) { $bmp = $script:sprites['idle'] }
    if ($null -ne $bmp) {
        $chibiImage.Source = $bmp
    }
}

function Show-ChibiSpeech {
    param([string]$Text, [int]$Seconds = 8)
    $clean = ([string]$Text).Trim()
    if (-not $clean) { return }
    $speechText.Text = $clean
    $speechBubble.Visibility = 'Visible'
    $now = Get-Date
    $dur = [Math]::Min(18, [Math]::Max(4, [int]($clean.Length / 14)))
    $script:isSpeaking = $true
    $script:speakUntil = $now.AddSeconds([Math]::Min($dur, 8))
    $script:bubbleUntil = $now.AddSeconds([Math]::Max($Seconds, $dur))
    if ($script:speakAloud -and $null -ne $script:synth) {
        try {
            $script:synth.SpeakAsyncCancelAll()
            [void]$script:synth.SpeakAsync($clean)
        } catch { }
    }
}

Set-ChibiPose 'idle'

# ------------------------------------------------------------------ Quick-Ask
function Send-QuickAsk {
    $q = $askInput.Text.Trim()
    if (-not $q) { return }
    $askInput.Text = ''
    $askBar.Visibility = 'Collapsed'
    $script:isThinking = $true
    Set-ChibiPose 'thinking'
    $speechText.Text = 'Thinking...'
    $speechBubble.Visibility = 'Visible'
    $script:bubbleUntil = (Get-Date).AddSeconds(20)

    # Background thread so UI stays smooth while waiting on /api/chat
    $rs = [runspacefactory]::CreateRunspace()
    $rs.Open()
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript({
        param($url, $question)
        try {
            $body = @{ messages = @(@{ role = 'user'; content = $question }) } | ConvertTo-Json -Depth 4
            $resp = Invoke-RestMethod -Method Post -Uri "$url/api/chat" -ContentType 'application/json' -Body $body -TimeoutSec 45
            return [string]$resp.reply
        } catch {
            return "Sorry, I couldn't reach the Krisha server right now."
        }
    }).AddArgument($baseUrl).AddArgument($q)

    $handle = $ps.BeginInvoke()
    $pollJob = New-Object System.Windows.Threading.DispatcherTimer
    $pollJob.Interval = [TimeSpan]::FromMilliseconds(120)
    $pollJob.Add_Tick({
        if ($handle.IsCompleted) {
            $pollJob.Stop()
            $reply = ''
            try { $reply = ($ps.EndInvoke($handle) | Select-Object -First 1) } catch { }
            $ps.Dispose()
            $rs.Close()
            $rs.Dispose()
            $script:isThinking = $false
            if ($reply) { Show-ChibiSpeech $reply }
            else { Set-ChibiPose 'idle'; $speechBubble.Visibility = 'Collapsed' }
        }
    })
    $pollJob.Start()
}

$askSend.Add_Click({ Send-QuickAsk })
$askInput.Add_KeyDown({
    param($s, $e)
    if ($e.Key -eq 'Return') {
        $e.Handled = $true
        Send-QuickAsk
    } elseif ($e.Key -eq 'Escape') {
        $askBar.Visibility = 'Collapsed'
    }
})

# ------------------------------------------------------------------ Mouse & Context Menu
$spriteHost.Add_MouseLeftButtonDown({
    param($s, $e)
    if ($e.ClickCount -eq 2) {
        if ($askBar.Visibility -eq 'Visible') {
            $askBar.Visibility = 'Collapsed'
        } else {
            $askBar.Visibility = 'Visible'
            $askInput.Focus() | Out-Null
        }
        return
    }
    $script:isDragging = $true
    $script:roamTargetX = $null
    try { $window.DragMove() } catch { }
    $script:isDragging = $false
    $script:nextRoamAt = (Get-Date).AddSeconds(6)
})

$speechBubble.Add_MouseLeftButtonDown({
    $speechBubble.Visibility = 'Collapsed'
    $script:isSpeaking = $false
})

$ctx = New-Object System.Windows.Controls.ContextMenu

$miAsk = New-Object System.Windows.Controls.MenuItem
$miAsk.Header = 'Ask Krisha...'
$miAsk.Add_Click({
    $askBar.Visibility = 'Visible'
    $askInput.Focus() | Out-Null
})
[void]$ctx.Items.Add($miAsk)

$miRoam = New-Object System.Windows.Controls.MenuItem
$miRoam.Header = 'Auto-Roam (Move)'
$miRoam.IsCheckable = $true
$miRoam.IsChecked = $script:autoRoam
$miRoam.Add_Click({ $script:autoRoam = $miRoam.IsChecked; if (-not $script:autoRoam) { $script:roamTargetX = $null } })
[void]$ctx.Items.Add($miRoam)

$miVoice = New-Object System.Windows.Controls.MenuItem
$miVoice.Header = 'Speak Aloud'
$miVoice.IsCheckable = $true
$miVoice.IsChecked = $script:speakAloud
$miVoice.Add_Click({
    $script:speakAloud = $miVoice.IsChecked
    if (-not $script:speakAloud -and $null -ne $script:synth) {
        try { $script:synth.SpeakAsyncCancelAll() } catch { }
    }
})
[void]$ctx.Items.Add($miVoice)

[void]$ctx.Items.Add((New-Object System.Windows.Controls.Separator))

$miReload = New-Object System.Windows.Controls.MenuItem
$miReload.Header = 'Reload Chibi Images'
$miReload.Add_Click({
    Load-ChibiSprites
    Set-ChibiPose 'idle'
    Show-ChibiSpeech "Reloaded $($script:sprites.Count) chibi image(s)!" 4
})
[void]$ctx.Items.Add($miReload)

$miFolder = New-Object System.Windows.Controls.MenuItem
$miFolder.Header = 'Open Chibi Images Folder'
$miFolder.Add_Click({
    if (-not (Test-Path $chibiDir)) { New-Item -ItemType Directory -Path $chibiDir -Force | Out-Null }
    Start-Process explorer.exe $chibiDir | Out-Null
})
[void]$ctx.Items.Add($miFolder)

$miMain = New-Object System.Windows.Controls.MenuItem
$miMain.Header = 'Open Main Krisha Window'
$miMain.Add_Click({
    Start-Process 'powershell.exe' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSScriptRoot\krisha-tray.ps1`"", '-SummonOnly' -WindowStyle Hidden | Out-Null
})
[void]$ctx.Items.Add($miMain)

[void]$ctx.Items.Add((New-Object System.Windows.Controls.Separator))

$miHide = New-Object System.Windows.Controls.MenuItem
$miHide.Header = 'Close Chibi'
$miHide.Add_Click({ $window.Close() })
[void]$ctx.Items.Add($miHide)

$spriteHost.ContextMenu = $ctx

# ------------------------------------------------------------------ Animation & Sync Timers
$animTimer = New-Object System.Windows.Threading.DispatcherTimer
$animTimer.Interval = [TimeSpan]::FromMilliseconds(55)
$animTimer.Add_Tick({
    $script:tickCount++
    $now = Get-Date

    # 1. Gentle idle breathing bob
    $spriteBob.Y = [Math]::Sin($script:tickCount * 0.16) * 3.0

    # 2. Hide speech bubble when done
    if ($speechBubble.Visibility -eq 'Visible' -and -not $script:isThinking -and $now -gt $script:bubbleUntil) {
        $speechBubble.Visibility = 'Collapsed'
    }

    # 3. Pose state machine (thinking > speaking > moving > idle)
    if ($script:isThinking) {
        Set-ChibiPose 'thinking'
        return
    }
    if ($script:isSpeaking) {
        if ($now -gt $script:speakUntil) {
            $script:isSpeaking = $false
            Set-ChibiPose 'idle'
        } else {
            if (($script:tickCount % 4) -eq 0) {
                $script:talkFrame = -not $script:talkFrame
                $talkPose = if ($script:sprites.ContainsKey('talk')) { 'talk' } elseif ($script:sprites.ContainsKey('happy')) { 'happy' } else { 'idle' }
                Set-ChibiPose $(if ($script:talkFrame) { $talkPose } else { 'idle' })
            }
            return
        }
    }

    # 4. Mora-style desktop roaming
    if ($script:autoRoam -and -not $script:isDragging -and $askBar.Visibility -ne 'Visible') {
        $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        if ($null -eq $script:roamTargetX -and $now -ge $script:nextRoamAt) {
            $minX = $area.Left + 24
            $maxX = [Math]::Max($minX + 40, $area.Right - $window.Width - 24)
            $minY = [Math]::Max($area.Top + 40, $area.Bottom - $window.Height - 160)
            $maxY = [Math]::Max($minY + 10, $area.Bottom - $window.Height - 8)
            $script:roamTargetX = $script:rand.Next([int]$minX, [int]$maxX)
            $script:roamTargetY = $script:rand.Next([int]$minY, [int]$maxY)
        }
        if ($null -ne $script:roamTargetX) {
            $dx = $script:roamTargetX - $window.Left
            $dy = $script:roamTargetY - $window.Top
            $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
            if ($dist -lt 4) {
                $script:roamTargetX = $null
                $script:roamTargetY = $null
                $script:nextRoamAt = $now.AddSeconds($script:rand.Next(5, 11))
                Set-ChibiPose 'idle'
            } else {
                $step = 2.6
                $window.Left += ($dx / $dist) * $step
                $window.Top  += ($dy / $dist) * $step
                $spriteFlip.ScaleX = if ($dx -lt -0.5) { -1 } else { 1 }
                Set-ChibiPose 'move'
            }
        } else {
            Set-ChibiPose 'idle'
        }
    } else {
        Set-ChibiPose 'idle'
    }
})
$animTimer.Start()

# Poll /api/chibi/state every 750ms so main-window / proactive replies appear on chibi too
$syncTimer = New-Object System.Windows.Threading.DispatcherTimer
$syncTimer.Interval = [TimeSpan]::FromMilliseconds(750)
$syncTimer.Add_Tick({
    try {
        $req = [System.Net.WebRequest]::Create("$baseUrl/api/chibi/state")
        $req.Timeout = 500
        $resp = $req.GetResponse()
        $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
        $raw = $sr.ReadToEnd()
        $sr.Close()
        $resp.Close()
        $data = $raw | ConvertFrom-Json
        if ($data.seq -ne $script:lastSeq) {
            $firstSync = ($script:lastSeq -eq -1)
            $script:lastSeq = [int]$data.seq
            if (-not $firstSync -and $data.status -eq 'speaking' -and $data.text) {
                Show-ChibiSpeech ([string]$data.text)
            }
        }
    } catch { }
})
$syncTimer.Start()

$window.Add_Closed({
    $animTimer.Stop()
    $syncTimer.Stop()
    if ($null -ne $script:synth) {
        try { $script:synth.SpeakAsyncCancelAll(); $script:synth.Dispose() } catch { }
    }
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch { }
})

[void]$window.ShowDialog()
