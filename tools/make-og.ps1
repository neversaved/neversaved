# Renders public/og.png, the link-preview card ("Let's chat") shown by WhatsApp, iMessage, Telegram, etc.
# Ghost (dark) look with the crossed-eye logo. Run: powershell -ExecutionPolicy Bypass -File tools/make-og.ps1
Add-Type -AssemblyName System.Drawing
$W = 1200; $H = 630
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'

$bg = [System.Drawing.Color]::FromArgb(14, 14, 16)
$white = [System.Drawing.Color]::FromArgb(241, 241, 243)
$dim = [System.Drawing.Color]::FromArgb(155, 155, 163)
$g.Clear($bg)

# Logo drawn on a 24-unit grid, scaled up. Origin = top-left of the icon box.
$k = 11.5; $ox = 250 - 12 * $k; $oy = 315 - 12 * $k
function Pt($x, $y) { New-Object System.Drawing.PointF ([single]($ox + $x * $k)), ([single]($oy + $y * $k)) }
$pen = New-Object System.Drawing.Pen $white, ([single](1.6 * $k))
$pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'

# Almond eye: two quadratic curves (2,12)->(22,12) with control points (12,0) and (12,24), as cubic beziers.
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddBezier((Pt 2 12), (Pt 8.667 4), (Pt 15.333 4), (Pt 22 12))
$path.AddBezier((Pt 22 12), (Pt 15.333 20), (Pt 8.667 20), (Pt 2 12))
$g.DrawPath($pen, $path)
$r = 3.6 * $k; $c = Pt 12 12
$g.DrawEllipse($pen, [single]($c.X - $r), [single]($c.Y - $r), [single](2 * $r), [single](2 * $r))
$star = @((Pt 12 9.2), (Pt 12.8 11.2), (Pt 14.8 12), (Pt 12.8 12.8), (Pt 12 14.8), (Pt 11.2 12.8), (Pt 9.2 12), (Pt 11.2 11.2))
$g.FillPolygon((New-Object System.Drawing.SolidBrush $white), [System.Drawing.PointF[]]$star)

# Slash with a gap cut around it (draw a wide background-coloured line first, then the thin white one).
$gap = New-Object System.Drawing.Pen $bg, ([single](4.6 * $k)); $gap.StartCap = 'Round'; $gap.EndCap = 'Round'
$g.DrawLine($gap, (Pt 3.5 20.5), (Pt 20.5 3.5))
$g.DrawLine($pen, (Pt 3.5 20.5), (Pt 20.5 3.5))

$dot = [string][char]0x00B7
$serif = New-Object System.Drawing.Font 'Palatino Linotype', 30, ([System.Drawing.FontStyle]::Bold -bor [System.Drawing.FontStyle]::Italic)
$g.DrawString('NeverSaved', $serif, (New-Object System.Drawing.SolidBrush $dim), 452, 188)
$g.DrawString("Let's chat", (New-Object System.Drawing.Font 'Segoe UI Semibold', 80), (New-Object System.Drawing.SolidBrush $white), 440, 232)
$g.DrawString("anonymous $dot encrypted $dot never saved", (New-Object System.Drawing.Font 'Segoe UI', 24), (New-Object System.Drawing.SolidBrush $dim), 452, 372)

$out = Join-Path $PSScriptRoot '..\public\og.png'
$bmp.Save((Resolve-Path (Split-Path $out)).Path + '\og.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "wrote public/og.png"
