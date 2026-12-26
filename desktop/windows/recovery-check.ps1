# Use a fresh disposable profile per package. Installation checks run only on Windows CI.
function Test-ConcentusRecovery {
    param([string]$Scratch, [string]$Portable)
    $profileRoot = (New-Item -ItemType Directory -Path "$Scratch\recovery").FullName
    # Windows CI can use a legacy 8.3 alias for the temporary directory. Open
    # the canonical path, as the real project-folder validator requires.
    $profileRoot = & "$Portable\runtime\node.exe" -p "require('node:fs').realpathSync.native(process.argv[1])" "$profileRoot"
    if ($LASTEXITCODE -or !$profileRoot) { throw 'Could not resolve the test profile.' }
    foreach ($name in 'Project A', 'Project B') {
        [void](New-Item -ItemType Directory -Path "$profileRoot\$name")
    }
    Copy-Item -LiteralPath "$PSScriptRoot\..\recovery-check.js" -Destination $profileRoot
    $fixture = Join-Path $profileRoot 'CLI fixture'
    & "$Portable\runtime\node.exe" "$PSScriptRoot\..\client-check.mjs" "$Portable\app" $fixture
    if ($LASTEXITCODE) { throw 'Packaged client discovery and login failed.' }
    $compiler = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $hostExe = Join-Path $Portable 'RecoveryCheck.exe'
    if (Test-Path -LiteralPath $hostExe) { throw 'Unexpected test host in archive.' }
    & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 /warnaserror+ "/out:$hostExe" /r:System.Web.Extensions.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "/r:$Portable\Microsoft.Web.WebView2.Core.dll" "/r:$Portable\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\RecoveryCheck.cs"
    if ($LASTEXITCODE) { throw 'Failed to compile the WebView2 recovery check.' }
    . "$PSScriptRoot\shortcut-check.ps1"
    $exe = & "$Portable\runtime\node.exe" -p "require('node:fs').realpathSync.native(process.argv[1])" "$Portable\Concentus.exe"
    $shortcuts = New-ConcentusShortcutFixture "$profileRoot\links" $exe
    foreach ($pass in 'first', 'second', 'third') {
        $start = [Diagnostics.ProcessStartInfo]::new($hostExe)
        $start.Arguments = '"' + $profileRoot + '" ' + $pass
        $start.WorkingDirectory = $Portable
        $start.WindowStyle = 'Hidden'
        $start.UseShellExecute = $false
        $start.Environment['PATH'] = "$fixture;$env:SystemRoot\System32;$env:SystemRoot"
        $start.Environment['USERPROFILE'] = $profileRoot
        $start.Environment['HOME'] = $profileRoot
        $start.Environment['LOCALAPPDATA'] = $profileRoot
        $start.Environment['APPDATA'] = $profileRoot
        $process = [Diagnostics.Process]::Start($start)
        try {
            if (!$process.WaitForExit(100000)) {
                $process.Kill()
                throw "WebView2 recovery check timed out on $pass launch."
            }
            $message = Join-Path $profileRoot "$pass.log"
            if (Test-Path -LiteralPath $message) { Write-Host ([IO.File]::ReadAllText($message)) }
            if ($process.ExitCode -or !(Test-Path -LiteralPath $message)) {
                throw "WebView2 recovery check failed on $pass launch (exit $($process.ExitCode))."
            }
        } finally {
            $process.Dispose()
        }
        Assert-ConcentusShortcutFixture "$profileRoot\links" $exe $shortcuts $true
        $port = Get-Content -LiteralPath "$profileRoot\data\service-port" -Raw
        if ($pass -eq 'first') { $saved = $port }
        elseif ($saved -ne $port) { throw 'The local service address changed on relaunch.' }
    }
    foreach ($name in 'Project A', 'Project B') {
        if (Get-ChildItem -LiteralPath "$profileRoot\$name" -Force) { throw 'Project memory wrote files to disk inside the project.' }
    }
    Remove-Item -LiteralPath $hostExe
}
