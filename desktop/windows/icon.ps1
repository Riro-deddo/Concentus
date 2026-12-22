# Scalable desktop version of public/mark.svg, drawing the same six bars.
function New-ConcentusIcon([string] $Destination) {
    Add-Type -AssemblyName System.Drawing
    $sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
    $stream = [IO.File]::Create($Destination)
    $ico = [IO.BinaryWriter]::new($stream)
    try {
        $ico.Write([UInt16]0)
        $ico.Write([UInt16]1)
        $ico.Write([UInt16]$sizes.Count)
        $offset = [int](6 + 16 * $sizes.Count)
        $images = foreach ($size in $sizes) {
            $bmp = [Drawing.Bitmap]::new($size,$size)
            $g = [Drawing.Graphics]::FromImage($bmp)
            $png = [IO.MemoryStream]::new()
            try {
                $g.SmoothingMode = 'AntiAlias'
                $g.ScaleTransform($size/44, $size/44)
                $g.TranslateTransform(2,4)
                $heights = @(4,14,26,14,5,4)
                for ($i=0; $i -lt $heights.Length; $i++) {
                    $ink = if ($i -in 0,2,3) { '#1047ff' } else { '#3276ff' }
                    $pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml($ink),4.6)
                    try {
                        $pen.StartCap = 'Round'
                        $pen.EndCap = 'Round'
                        $x = [single](3+6.8*$i)
                        $g.DrawLine($pen, $x, [single](18-$heights[$i]/2), $x, [single](18+$heights[$i]/2))
                    } finally { $pen.Dispose() }
                }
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
    } finally { $ico.Dispose() }
}
