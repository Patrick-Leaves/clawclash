param([Parameter(Mandatory=$true)][string]$InputPath,[Parameter(Mandatory=$true)][string]$OutputPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($InputPath)
try {
  $max=1024
  $scale=[Math]::Min(1.0, [Math]::Min($max/$src.Width, $max/$src.Height))
  $w=[Math]::Max(1,[Math]::Round($src.Width*$scale))
  $h=[Math]::Max(1,[Math]::Round($src.Height*$scale))
  $bmp=New-Object System.Drawing.Bitmap($w,$h,[System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $g=[System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.Clear([System.Drawing.Color]::Transparent)
      $g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
      $g.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::Half
      $g.CompositingMode=[System.Drawing.Drawing2D.CompositingMode]::SourceCopy
      $g.DrawImage($src,0,0,$w,$h)
    } finally { $g.Dispose() }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputPath)) | Out-Null
    $bmp.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $bmp.Dispose() }
} finally { $src.Dispose() }
[pscustomobject]@{width=$w;height=$h} | ConvertTo-Json -Compress
