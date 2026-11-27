# Renders the home-screen app icons (crossed eye, Ghost dark) into public/.
# Run: powershell -ExecutionPolicy Bypass -File tools/make-icons.ps1
Add-Type -AssemblyName System.Drawing
$bgC = [System.Drawing.Color]::FromArgb(14, 14, 16)
$fg = [System.Drawing.Color]::FromArgb(241, 241, 243)

function Draw-Icon([int]$size, [double]$logoShare, [string]$file) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear($bgC)
  # logo drawn on a 24-unit grid, centred, taking $logoShare of the icon width
  $k = $size * $logoShare / 24.0
  $ox = ($size - 24 * $k) / 2; $oy = $ox
  $P = { param($x, $y) New-Object System.Drawing.PointF ([single]($ox + $x * $k)), ([single]($oy + $y * $k)) }
  $pen = New-Object System.Drawing.Pen $fg, ([single](1.8 * $k)); $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddBezier((& $P 2 12), (& $P 8.667 4), (& $P 15.333 4), (& $P 22 12))
  $path.AddBezier((& $P 22 12), (& $P 15.333 20), (& $P 8.667 20), (& $P 2 12))
  $g.DrawPath($pen, $path)
  $c = & $P 12 12; $r = 3.6 * $k
  $g.DrawEllipse($pen, [single]($c.X - $r), [single]($c.Y - $r), [single](2 * $r), [single](2 * $r))
  $star = @((& $P 12 9.2), (& $P 12.8 11.2), (& $P 14.8 12), (& $P 12.8 12.8), (& $P 12 14.8), (& $P 11.2 12.8), (& $P 9.2 12), (& $P 11.2 11.2))
  $g.FillPolygon((New-Object System.Drawing.SolidBrush $fg), [System.Drawing.PointF[]]$star)
  $gap = New-Object System.Drawing.Pen $bgC, ([single](4.8 * $k)); $gap.StartCap = 'Round'; $gap.EndCap = 'Round'
  $g.DrawLine($gap, (& $P 3.5 20.5), (& $P 20.5 3.5))
  $g.DrawLine($pen, (& $P 3.5 20.5), (& $P 20.5 3.5))
  $out = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\public')).Path $file
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Output "wrote public/$file"
}
Draw-Icon 192 0.66 'icon-192.png'
Draw-Icon 512 0.66 'icon-512.png'
Draw-Icon 512 0.50 'icon-maskable-512.png'   # extra margin: phones crop maskable icons into circles/squircles
Draw-Icon 180 0.62 'apple-touch-icon.png'
