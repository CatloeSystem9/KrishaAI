# TEMPORARY (deleted after the run): an image with ONLY ASCII text, to test
# whether the OCR worker's JSON round-trip breaks on non-ASCII content.
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(400, 120)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font("Arial", 28)
$brush = [System.Drawing.Brushes]::Black
$g.DrawString("Hello World 12345", $font, $brush, 10, 30)
$g.Dispose()
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$bmp.Dispose()
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
$ms.Dispose()
