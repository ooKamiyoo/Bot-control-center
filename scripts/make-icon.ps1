# 生成天网应用图标：镜头光圈（机械叶片收缩）+ 蓝白 LED 内光
# 输出：build/icon.ico（多尺寸 16/32/48/64/128/256）与 electron/icon.png（32x32，托盘/窗口图标）
# 可选：-Preview 额外输出 docs/verify-shots/icon-aperture-preview.png 供效果确认
param([switch]$Preview)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$outDir = Join-Path $root 'build'
$outIco = Join-Path $outDir 'icon.ico'
$outPng = Join-Path $root 'electron\icon.png'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedRectPath([double]$x, [double]$y, [double]$w, [double]$h, [double]$r) {
  $d = $r * 2
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddArc([float]$x, [float]$y, [float]$d, [float]$d, 180, 90)
  $p.AddArc([float]($x + $w - $d), [float]$y, [float]$d, [float]$d, 270, 90)
  $p.AddArc([float]($x + $w - $d), [float]($y + $h - $d), [float]$d, [float]$d, 0, 90)
  $p.AddArc([float]$x, [float]($y + $h - $d), [float]$d, [float]$d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-PolarPoint([double]$cx, [double]$cy, [double]$radius, [double]$angle) {
  return New-Object System.Drawing.PointF([float]($cx + $radius * [Math]::Cos($angle)), [float]($cy + $radius * [Math]::Sin($angle)))
}

function New-IconBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)
  # 在 256 设计坐标中绘制，按目标尺寸整体缩放（矢量直接渲染，小尺寸依然锐利）
  $scale = $size / 256.0
  $g.ScaleTransform($scale, $scale)
  $u = 256.0 / $size   # 目标 1 像素对应的设计单位（用于保证小尺寸线条不消失）

  $cx = 128.0
  $cy = 128.0
  $small = $size -le 32

  # 圆角深色底板
  $plate = New-RoundedRectPath 0 0 256 256 48
  $plateBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF(0, 256)),
    [System.Drawing.Color]::FromArgb(255, 38, 46, 58),
    [System.Drawing.Color]::FromArgb(255, 16, 21, 28))
  $g.FillPath($plateBrush, $plate)
  $platePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 96, 122, 152), [float][Math]::Max(2.0, $u * 0.75))
  $innerPlate = New-RoundedRectPath 2.5 2.5 251 251 45.5
  $g.DrawPath($platePen, $innerPlate)

  # 机械镜筒外环（金属斜面）
  $bezelBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(28, 28)),
    (New-Object System.Drawing.PointF(228, 228)),
    [System.Drawing.Color]::FromArgb(255, 108, 126, 148),
    [System.Drawing.Color]::FromArgb(255, 30, 39, 51))
  $g.FillEllipse($bezelBrush, [float]($cx - 104), [float]($cy - 104), [float]208, [float]208)

  $recessBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(36, 36)),
    (New-Object System.Drawing.PointF(220, 220)),
    [System.Drawing.Color]::FromArgb(255, 15, 22, 32),
    [System.Drawing.Color]::FromArgb(255, 22, 31, 44))
  $g.FillEllipse($recessBrush, [float]($cx - 96), [float]($cy - 96), [float]192, [float]192)

  # 外环上的机械刻度（仅中大尺寸绘制，小尺寸省略避免糊成噪点）
  if (-not $small) {
    $tickPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 170, 200, 235), [float][Math]::Max(1.5, $u * 0.55))
    for ($k = 0; $k -lt 12; $k++) {
      $a = $k * ([Math]::PI * 2 / 12) + [Math]::PI / 12
      $p1 = New-PolarPoint $cx $cy 99 $a
      $p2 = New-PolarPoint $cx $cy 103 $a
      $g.DrawLine($tickPen, $p1, $p2)
    }
    $tickPen.Dispose()
  }

  # 外环内侧蓝色氛围边
  $rimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(120, 70, 140, 255), [float][Math]::Max(2.0, $u * 0.8))
  $g.DrawEllipse($rimPen, [float]($cx - 94), [float]($cy - 94), [float]188, [float]188)
  $rimPen.Dispose()

  # 光圈机械叶片（7 片，向内收缩成多边形开口）
  $bladeCount = 7
  $delta = [Math]::PI * 2 / $bladeCount
  $half = $delta / 2
  $rIn = 40.0
  $rOut = 90.0
  $rVertex = $rIn / [Math]::Cos($half)
  $phi = [Math]::Acos($rIn / $rOut)
  $rot = -[Math]::PI / 2 + $delta * 0.30

  $edgePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(185, 170, 208, 250), [float][Math]::Max(2.4, $u * 0.95))
  $shadowPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(150, 4, 9, 16), [float][Math]::Max(4.0, $u * 1.7))

  for ($i = 0; $i -lt $bladeCount; $i++) {
    $beta = $rot + $i * $delta
    $vStart = New-PolarPoint $cx $cy $rVertex ($beta - $half)
    $vEnd = New-PolarPoint $cx $cy $rVertex ($beta + $half)
    $rimStart = $beta + $phi
    $rimSweep = $delta
    $pRimEnd = New-PolarPoint $cx $cy $rOut ($rimStart + $rimSweep)

    $bp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $bp.AddLine($vStart, (New-PolarPoint $cx $cy $rOut $rimStart))
    $bp.AddArc([float]($cx - $rOut), [float]($cy - $rOut), [float]($rOut * 2), [float]($rOut * 2),
      [float]($rimStart * 180 / [Math]::PI), [float]($rimSweep * 180 / [Math]::PI))
    $bp.AddLine($pRimEnd, $vEnd)
    $bp.CloseFigure()

    if ($i % 2 -eq 0) {
      $cOuter = [System.Drawing.Color]::FromArgb(255, 54, 76, 106)
      $cInner = [System.Drawing.Color]::FromArgb(255, 27, 41, 62)
    } else {
      $cOuter = [System.Drawing.Color]::FromArgb(255, 45, 65, 92)
      $cInner = [System.Drawing.Color]::FromArgb(255, 22, 34, 53)
    }
    $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-PolarPoint $cx $cy $rOut ($beta + $half)),
      (New-PolarPoint $cx $cy $rIn ($beta + $half)),
      $cOuter, $cInner)
    $g.FillPath($grad, $bp)
    $grad.Dispose()
    $bp.Dispose()
  }

  # 叶片棱线与重叠阴影，强调机械层叠感
  for ($i = 0; $i -lt $bladeCount; $i++) {
    $beta = $rot + $i * $delta
    $vStart = New-PolarPoint $cx $cy $rVertex ($beta - $half)
    $pOuter = New-PolarPoint $cx $cy $rOut ($beta + $phi)
    $shadowOffset = New-Object System.Drawing.PointF([float](-0.8), [float]1.8)
    $s1 = New-Object System.Drawing.PointF([float]($vStart.X + $shadowOffset.X), [float]($vStart.Y + $shadowOffset.Y))
    $s2 = New-Object System.Drawing.PointF([float]($pOuter.X + $shadowOffset.X), [float]($pOuter.Y + $shadowOffset.Y))
    if (-not $small) { $g.DrawLine($shadowPen, $s1, $s2) }
    $g.DrawLine($edgePen, $vStart, $pOuter)
  }
  $edgePen.Dispose()
  $shadowPen.Dispose()

  # 中心开口多边形（与叶片边共同围成收缩光阑）
  $holePts = New-Object System.Drawing.PointF[] $bladeCount
  for ($i = 0; $i -lt $bladeCount; $i++) {
    $holePts[$i] = New-PolarPoint $cx $cy $rVertex ($rot + $i * $delta + $half)
  }
  $holePath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $holePath.AddPolygon($holePts)

  # 内部 LED 光晕溢出到叶片内侧
  $glowAlpha = 70
  if ($size -le 16) { $glowAlpha = 0 }
  if ($glowAlpha -gt 0) {
    $glowR = 72.0
    $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $glowPath.AddEllipse([float]($cx - $glowR), [float]($cy - $glowR), [float]($glowR * 2), [float]($glowR * 2))
    $glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
    $glowBrush.CenterColor = [System.Drawing.Color]::FromArgb($glowAlpha, 130, 195, 255)
    $glowBrush.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(0, 130, 195, 255))
    $glowBrush.CenterPoint = New-Object System.Drawing.PointF([float]$cx, [float]$cy)
    $g.FillPath($glowBrush, $glowPath)
    $glowBrush.Dispose()
    $glowPath.Dispose()
  }

  # LED 开口：中心蓝白强光 → 边缘蓝光
  $ledBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($holePath)
  $ledBrush.CenterColor = [System.Drawing.Color]::FromArgb(255, 247, 252, 255)
  $ledBrush.CenterPoint = New-Object System.Drawing.PointF([float]$cx, [float]$cy)
  $surround = New-Object System.Drawing.Color[] $bladeCount
  for ($i = 0; $i -lt $bladeCount; $i++) {
    $surround[$i] = [System.Drawing.Color]::FromArgb(255, 46, 114, 246)
  }
  $ledBrush.SurroundColors = $surround
  $ledBrush.FocusScales = New-Object System.Drawing.PointF([float]0.34, [float]0.34)
  $g.FillPath($ledBrush, $holePath)
  $ledBrush.Dispose()

  # 开口边缘亮圈 + 蓝色外发光
  $holeGlowPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 96, 178, 255), [float][Math]::Max(5.0, $u * 1.8))
  $g.DrawPath($holeGlowPen, $holePath)
  $holeGlowPen.Dispose()
  $holeRimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(235, 200, 230, 255), [float][Math]::Max(2.2, $u * 0.85))
  $g.DrawPath($holeRimPen, $holePath)
  $holeRimPen.Dispose()

  # 中心高光点（LED 灯珠感）
  $specSize = [Math]::Max(8.0, 11.0 - $u * 0.5)
  $specBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245, 255, 255, 255))
  $g.FillEllipse($specBrush, [float]($cx - $specSize / 2 - 5), [float]($cy - $specSize / 2 - 5), [float]$specSize, [float]($specSize * 0.78))
  $specBrush.Dispose()

  $holePath.Dispose()
  $plate.Dispose()
  $innerPlate.Dispose()
  $g.Dispose()
  return $bmp
}

function Convert-BitmapToPngBytes($bmp) {
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()
  $ms.Dispose()
  return $bytes
}

function Convert-BitmapToDibBytes($bmp) {
  $w = $bmp.Width
  $h = $bmp.Height
  $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $raw = New-Object byte[] ($stride * $h)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $raw, 0, $raw.Length)
  $bmp.UnlockBits($data)

  $xorSize = $w * $h * 4
  $andRow = ([int](($w + 31) / 32)) * 4
  $andSize = $andRow * $h
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  # BITMAPINFOHEADER
  $bw.Write([uint32]40)
  $bw.Write([int32]$w)
  $bw.Write([int32]($h * 2))
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]0)
  $bw.Write([uint32]$xorSize)
  $bw.Write([int32]0); $bw.Write([int32]0)
  $bw.Write([uint32]0); $bw.Write([uint32]0)
  # XOR 像素（BGRA，自下而上）
  for ($y = $h - 1; $y -ge 0; $y--) {
    $bw.Write($raw, $y * $stride, $w * 4)
  }
  # AND 掩码全 0（32 位图标靠 alpha 通道）
  $bw.Write((New-Object byte[] $andSize), 0, $andSize)
  $bw.Flush()
  $bytes = $ms.ToArray()
  $bw.Dispose()
  return $bytes
}

# 1) 多尺寸 ICO：16/32/48/64/128 用 BMP(DIB) 条目，256 用 PNG 压缩条目
$sizes = @(16, 32, 48, 64, 128, 256)
$entries = @()
foreach ($s in $sizes) {
  $bmp = New-IconBitmap $s
  if ($s -ge 256) { $img = Convert-BitmapToPngBytes $bmp }
  else { $img = Convert-BitmapToDibBytes $bmp }
  $entries += [PSCustomObject]@{ Size = $s; Bytes = $img }
  $bmp.Dispose()
}

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($out)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$entries.Count)
$offset = 6 + 16 * $entries.Count
foreach ($e in $entries) {
  $dim = if ($e.Size -ge 256) { 0 } else { $e.Size }
  $bw.Write([byte]$dim)
  $bw.Write([byte]$dim)
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$e.Bytes.Length)
  $bw.Write([uint32]$offset)
  $offset += $e.Bytes.Length
}
foreach ($e in $entries) { $bw.Write($e.Bytes, 0, $e.Bytes.Length) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($outIco, $out.ToArray())
$bw.Dispose()
Write-Output ("[make-icon] written: {0} ({1} bytes, sizes {2})" -f $outIco, (Get-Item $outIco).Length, ($sizes -join '/'))

# 2) 托盘 / 窗口图标（32x32 PNG）
$trayBmp = New-IconBitmap 32
$trayPng = Convert-BitmapToPngBytes $trayBmp
$trayBmp.Dispose()
[System.IO.File]::WriteAllBytes($outPng, $trayPng)
Write-Output ("[make-icon] written: {0} ({1} bytes png)" -f $outPng, $trayPng.Length)

# 3) 可选效果预览图
if ($Preview) {
  $prevDir = Join-Path $root 'docs\verify-shots'
  New-Item -ItemType Directory -Force -Path $prevDir | Out-Null
  $big = New-IconBitmap 256
  $bigPath = Join-Path $prevDir 'icon-aperture-256.png'
  [System.IO.File]::WriteAllBytes($bigPath, (Convert-BitmapToPngBytes $big))

  $sheet = New-Object System.Drawing.Bitmap(560, 320, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $sg = [System.Drawing.Graphics]::FromImage($sheet)
  $sg.Clear([System.Drawing.Color]::FromArgb(255, 20, 23, 28))
  $sg.DrawImage($big, 16, 32, 256, 256)
  $sg.DrawImage((New-IconBitmap 64), 312, 32, 64, 64)
  $sg.DrawImage((New-IconBitmap 48), 392, 40, 48, 48)
  $sg.DrawImage((New-IconBitmap 32), 456, 48, 32, 32)
  $sg.DrawImage((New-IconBitmap 16), 504, 56, 16, 16)
  $lightBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 235, 238, 242))
  $sg.FillRectangle($lightBrush, 304, 128, 232, 96)
  $sg.DrawImage((New-IconBitmap 48), 328, 150, 48, 48)
  $sg.DrawImage((New-IconBitmap 32), 400, 158, 32, 32)
  $sg.DrawImage((New-IconBitmap 16), 456, 166, 16, 16)
  $sg.Dispose()
  $sheetPath = Join-Path $prevDir 'icon-aperture-preview.png'
  [System.IO.File]::WriteAllBytes($sheetPath, (Convert-BitmapToPngBytes $sheet))
  $sheet.Dispose()
  $big.Dispose()
  Write-Output ("[make-icon] preview: {0}" -f $sheetPath)
}
