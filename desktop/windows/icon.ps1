# Both native builds use the transparent 1024px export of public/mark.svg.
function New-ConcentusIcon([string] $Destination) {
    Add-Type -AssemblyName System.Drawing
    $sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
    $stream = [IO.File]::Create($Destination)
    $ico = [IO.BinaryWriter]::new($stream)
    $mark = $null
    try {
        $mark = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\mark.png'))
        $ico.Write([UInt16]0)
        $ico.Write([UInt16]1)
        $ico.Write([UInt16]$sizes.Count)
        $offset = [int](6 + 16 * $sizes.Count)
        $images = foreach ($size in $sizes) {
            $bmp = [Drawing.Bitmap]::new($size,$size)
            $g = [Drawing.Graphics]::FromImage($bmp)
            $png = [IO.MemoryStream]::new()
            try {
                $g.InterpolationMode = 'HighQualityBicubic'
                $g.PixelOffsetMode = 'HighQuality'
                $g.DrawImage($mark, [Drawing.Rectangle]::new(0, 0, $size, $size))
                $bmp.Save($png,[Drawing.Imaging.ImageFormat]::Png)
                $ico.Write([byte]($size % 256))
                $ico.Write([byte]($size % 256))
                $ico.Write([UInt16]0)
                $ico.Write([UInt16]1)
                $ico.Write([UInt16]32)
                $ico.Write([int]$png.Length)
                $ico.Write([int]$offset)
                $offset += $png.Length
                ,$png.ToArray()
            } finally { $g.Dispose(); $bmp.Dispose(); $png.Dispose() }
        }
        foreach ($image in $images) { $ico.Write([byte[]]$image) }
    } finally {
        if ($mark) { $mark.Dispose() }
        $ico.Dispose()
    }
}
