# Called only from check.ps1 with a private temporary directory and freshly
# extracted portable client. Installed checks run only on disposable CI hosts.
function Test-ConcentusUpdates {
    param([string]$Scratch, [string]$Portable, [string]$Package, [string]$Version,
          [string]$Installation, [string]$Installer)
    $fixture = Join-Path $Scratch 'fixture'
    [void](New-Item -ItemType Directory -Path $fixture)
    $source = Join-Path $PSScriptRoot 'Update.cs'
    if ($Installation) {
        if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'CI only.' }
        $local = $env:LOCALAPPDATA
    } else {
        # Compile the local portable fixture with a sandboxed profile root.
        $local = Join-Path $fixture 'local'
        $text = [IO.File]::ReadAllText($source).Replace(
            'Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)',
            ('@"' + $local + '"'))
        if (!$text.Contains('@"' + $local + '"')) { throw 'Failed to isolate the test data.' }
        $source = Join-Path $fixture 'Update.cs'
        [IO.File]::WriteAllText($source, $text)
    }
    $profileDir = Join-Path $local 'Concentus\Data'
    $updates = Join-Path $profileDir 'updates'
    [void](New-Item -ItemType Directory -Path $updates -Force)
    $csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $hostExe = Join-Path $fixture 'Concentus.exe'
    & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /warnaserror+ "/out:$hostExe" /r:System.IO.Compression.dll /r:System.Web.Extensions.dll "$source" "$PSScriptRoot\UpdateCheck.cs"
    if ($LASTEXITCODE) { throw 'Failed to compile update fixture.' }
    $oldHash = (Get-FileHash -LiteralPath $hostExe).Hash
    $newHash = (Get-FileHash -LiteralPath "$Portable\Concentus.exe").Hash
    $clientKinds = @(@{ kind = 'portable'; path = $Portable; package = $Package })
    if ($Installation) {
        $clientKinds += @{ kind = 'installed'; path = $Installation; package = $Installer }
    }
    foreach ($kind in $clientKinds) {
        $folder = $kind.path
        $client = Join-Path $folder 'Concentus.exe'
        $keep = Join-Path $folder 'user-file.txt'
        Set-Content -LiteralPath $keep 'untouched'
        Copy-Item -LiteralPath $hostExe -Destination $client -Force
        foreach ($testCase in 'rejected', 'rollback', 'upgrade') {
            $status = Join-Path $fixture "$($kind.kind)-$testCase.txt"
            $file = Join-Path $updates (([guid]::NewGuid().ToString('D')) + [IO.Path]::GetExtension($kind.package))
            Copy-Item -LiteralPath $kind.package -Destination $file
            $sha = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
            if ($testCase -eq 'rejected') { $sha = '0' * 64 }
            $json = @{ version = $Version; path = $file; sha256 = $sha } | ConvertTo-Json -Compress
            [IO.File]::WriteAllText("$status.json", $json)
            $start = [Diagnostics.ProcessStartInfo]::new($client)
            $start.WorkingDirectory = $folder
            $start.UseShellExecute = $false
            $start.WindowStyle = 'Hidden'
            $start.Environment['CONCENTUS_TEST_CASE'] = $testCase
            $start.Environment['CONCENTUS_TEST_STATUS'] = $status
            $initial = [Diagnostics.Process]::Start($start)
            if (!$initial.WaitForExit(70000) -or $initial.ExitCode -ne 0) {
                if (Test-Path -LiteralPath $status) { Write-Host ([IO.File]::ReadAllText($status)) }
                throw "Unexpected $($kind.kind) update handoff result for $testCase."
            }
            for ($i=0; $i -lt 450 -and !(Test-Path -LiteralPath $status); $i++) { Start-Sleep -Milliseconds 200 }
            Start-Sleep -Milliseconds 500
            $actual = [IO.File]::ReadAllText($status)
            $expected = if ($testCase -eq 'upgrade') { $newHash } else { $oldHash }
            if ($actual -cne $testCase -or (Get-FileHash -LiteralPath $client).Hash -ne $expected) {
                throw "Unexpected $($kind.kind) result for $testCase ($actual)."
            }
            if ((Get-Content -LiteralPath $keep) -ne 'untouched') { throw 'Update changed an unrelated file.' }
            Write-Host "Windows $($kind.kind) update test passed ($testCase)."
        }
    }
}
