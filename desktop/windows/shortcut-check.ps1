# Real Shell links under a disposable directory. No test redirects the
# production host to the developer's desktop or enumerates personal links.
function New-ConcentusShortcutFixture([string]$Directory, [string]$Client) {
    $shell = New-Object -ComObject WScript.Shell
    $hashes = @{}
    foreach ($name in 'desktop','programs','custom','indexed','other','missing') {
        $folder = (New-Item -ItemType Directory -Path (Join-Path $Directory $name)).FullName
        if ($name -eq 'missing') { continue }
        $path = Join-Path $folder 'Concentus.lnk'
        $link = $shell.CreateShortcut($path)
        $link.TargetPath = if ($name -eq 'other') { "$folder\Concentus.exe" } else { $Client }
        $link.WorkingDirectory = $folder
        $link.Arguments = '--sample "A B"'
        $link.Description = 'Preserve shortcut properties'
        if ($name -eq 'desktop') { $link.IconLocation = "$Client,0" }
        if ($name -eq 'custom') { $link.IconLocation = "$folder\personal.ico,0" }
        if ($name -eq 'indexed') { $link.IconLocation = "$Client,2" }
        $link.Save()
        $hashes[$name] = (Get-FileHash -LiteralPath $path).Hash
    }
    return $hashes
}

function Assert-ConcentusShortcutFixture([string]$Directory, [string]$Client, $Hashes, [bool]$Migrated) {
    $shell = New-Object -ComObject WScript.Shell
    $icon = Join-Path (Split-Path -LiteralPath $Client) 'Concentus.ico'
    foreach ($name in $Hashes.Keys) {
        $folder = Join-Path $Directory $name
        $path = Join-Path $folder 'Concentus.lnk'
        if (!$Migrated -or $name -notin 'desktop','programs') {
            if ((Get-FileHash -LiteralPath $path).Hash -ne $Hashes[$name]) { throw "Unexpected shortcut change: $name." }
            continue
        }
        $link = $shell.CreateShortcut($path)
        if ($link.TargetPath -ne $Client -or $link.IconLocation -ne "$icon,0" -or
            $link.WorkingDirectory -ne $folder -or $link.Arguments -cne '--sample "A B"' -or
            $link.Description -cne 'Preserve shortcut properties') {
            throw "Shortcut migration failed for $name, icon source $($link.IconLocation)."
        }
    }
    if (@(Get-ChildItem -LiteralPath $Directory -File -Recurse -Force).Count -ne $Hashes.Count) {
        throw 'Unexpected or leftover shortcut files.'
    }
    Write-Host "Checked shortcuts, user properties and other copies. Migrated defaults: $Migrated."
}
