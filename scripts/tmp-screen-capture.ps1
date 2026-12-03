# TEMPORARY (deleted after the run): capture the screen as a base64 JPEG.
# The production capture source is the BROWSER's getDisplayMedia capture
# (src/agent/vision/browserCapture.ts); this file only exists so the Node-side
# real-machine check can feed a REAL frame to the vision path.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$src = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height)
$g = [System.Drawing.Graphics]::FromImage($src)
$g.CopyFromScreen($vs.Left, $vs.Top, 0, 0, $src.Size)
$g.Dispose()
$w = [Math]::Min(1024, $src.Width)
$h = [int]($src.Height * ($w / $src.Width))
$dst = New-Object System.Drawing.Bitmap($w, $h)
$g2 = [System.Drawing.Graphics]::FromImage($dst)
$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g2.DrawImage($src, 0, 0, $w, $h)
$g2.Dispose()
$src.Dispose()
$ms = New-Object System.IO.MemoryStream
$dst.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$dst.Dispose()
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
$ms.Dispose()
