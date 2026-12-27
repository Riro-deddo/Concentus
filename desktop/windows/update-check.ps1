# Include the inventory itself and files unique to either release. Ignore only
# the two unmanaged files that this test adds to a portable client.
function Get-ConcentusUpdatePayload([string]$Root, [string]$Version) {
    if ((Get-Item -LiteralPath "$Root\Concentus.exe").VersionInfo.FileVersion -ne "$Version.0" -or
        (Get-Content -Raw -LiteralPath "$Root\app\package.json" | ConvertFrom-Json).version -ne $Version) {
        throw "Expected Windows client and app version $Version."
    }
    $hashes = @{}
    foreach ($file in Get-ChildItem -LiteralPath $Root -Recurse -File -Force) {
        $relative = $file.FullName.Substring($Root.Length + 1)
        if ($relative -notin 'UpdateProbe.exe','user-file.txt') {
            $hashes.Add($relative, (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash)
        }
    }
    return $hashes
}

# Called only from check.ps1 with a private temporary directory and freshly
# extracted portable client. Installed checks run only on disposable CI hosts.
function Test-ConcentusUpdates {
    param([string]$Scratch, [string]$Portable, [string]$Package, [string]$Version,
          [string]$Installation, [string]$Installer, [switch]$LongPaths,
          [string]$Previous, [ValidatePattern('\A\d+\.\d+\.\d+\z')][string]$From = '0.0.1')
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
    $metadata = '[assembly:System.Reflection.AssemblyVersion("' + $From + '.0")]'
    [IO.File]::WriteAllText("$fixture\Version.cs", $metadata)
    & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /warnaserror+ "/out:$hostExe" /r:System.IO.Compression.dll /r:System.Web.Extensions.dll "$source" "$PSScriptRoot\UpdateCheck.cs" "$fixture\Version.cs"
    if ($LASTEXITCODE) { throw 'Failed to compile update fixture.' }
    if (!$LongPaths) {
        . "$PSScriptRoot\shortcut-check.ps1"
        $waitTest = Start-Process -FilePath $hostExe -ArgumentList '--test-wait' -WindowStyle Hidden -PassThru
        if (!$waitTest.WaitForExit(20000) -or $waitTest.ExitCode -ne 0) {
            throw 'Failed to protect a live installer or recognize exit during grace.'
        }
        Write-Host 'Windows timeout check passed (live writer protected, late exit confirmed).'
    }
    $oldHash = (Get-FileHash -LiteralPath $hostExe).Hash
    $newHash = (Get-FileHash -LiteralPath "$Portable\Concentus.exe").Hash
    if (!$LongPaths) {
        $probe = Join-Path $fixture 'UpdateProbe.exe'
        & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /warnaserror+ "/out:$probe" "/win32manifest:$PSScriptRoot\Concentus.manifest" /r:System.Drawing.dll /r:System.Windows.Forms.dll "/r:$Portable\Microsoft.Web.WebView2.Core.dll" "/r:$Portable\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\UpdateProbe.cs"
        if ($LASTEXITCODE) { throw 'Failed to compile the update WebView probe.' }
        # Keep local machine accounts out of both the success and failure cases.
        $bin = (New-Item -ItemType Directory -Path "$fixture\bin").FullName
        [IO.File]::WriteAllText("$fixture\Stub.cs", 'class Stub { static int Main() { return 1; } }')
        & $csc /nologo /target:exe "/out:$bin\codex.exe" "$fixture\Stub.cs"
        if ($LASTEXITCODE) { throw 'Could not create isolated CLI fixtures.' }
        foreach ($cli in 'claude','agy','gemini','qwen','ollama') {
            Copy-Item -LiteralPath "$bin\codex.exe" -Destination "$bin\$cli.exe"
        }
    }
    $clientKinds = @(@{ kind = 'portable'; path = $Portable; package = $Package })
    if ($Previous) {
        if ($Installation -or $LongPaths) { throw 'Expected a separate portable upgrade fixture.' }
        $clientKinds[0].path = $Previous
        $before = Get-ConcentusUpdatePayload $Previous $From
        $after = Get-ConcentusUpdatePayload $Portable $Version
        # Only the launcher is replaced by the version-matched test host.
        $before['Concentus.exe'] = $oldHash
    }
    if ($Installation) {
        $clientKinds += @{ kind = 'installed'; path = $Installation; package = $Installer }
    }
    foreach ($kind in $clientKinds) {
        $folder = $kind.path
        $client = Join-Path $folder 'Concentus.exe'
        if (!$LongPaths) {
            $runner = Join-Path $folder 'UpdateProbe.exe'
            if (Test-Path -LiteralPath $runner) { throw 'Unexpected update probe in client.' }
            Copy-Item -LiteralPath $probe -Destination $runner
        }
        if ($LongPaths) {
            # The original and new exe hashes alone cannot prove that data
            # files survived a failed launch. Mark a real, deeply nested asset.
            $assetName = Get-Content -LiteralPath "$folder\app\client-files.txt" |
                Where-Object { $_ -like 'app\dist\assets\*.svg' } |
                Sort-Object Length -Descending | Select-Object -First 1
            if (!$assetName) { throw 'No asset for the long path test.' }
            $asset = Join-Path $folder $assetName
            $staging = "$local\Concentus\Updater\$('0' * 32)\$assetName"
            $backup = "$folder\.concentus-rollback-$('0' * 32)\$assetName"
            if ($staging.Length -lt 260 -or $backup.Length -lt 260) { throw 'Fixture paths too short.' }
            Write-Host "Windows long paths: staging $($staging.Length), backup $($backup.Length) characters."
            $newAsset = (Get-FileHash -LiteralPath $asset).Hash
            [IO.File]::AppendAllText($asset, '<!-- prior version -->')
            $oldAsset = (Get-FileHash -LiteralPath $asset).Hash
        }
        $keep = Join-Path $folder 'user-file.txt'
        Set-Content -LiteralPath $keep 'untouched'
        Copy-Item -LiteralPath $hostExe -Destination $client -Force
        foreach ($testCase in 'rejected', 'rollback', 'upgrade') {
            $status = Join-Path $fixture "$($kind.kind)-$testCase.txt"
            if (!$LongPaths) {
                $exe = & "$folder\runtime\node.exe" -p "require('node:fs').realpathSync.native(process.argv[1])" $client
                $shortcuts = New-ConcentusShortcutFixture "$status.links" $exe
            }
            $file = Join-Path $updates (([guid]::NewGuid().ToString('D')) + [IO.Path]::GetExtension($kind.package))
            Copy-Item -LiteralPath $kind.package -Destination $file
            $sha = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
            if ($testCase -eq 'rejected') {
                # Damage only this disposable copy. The trusted expected hash stays unchanged.
                $stream = [IO.File]::Open($file, 'Open', 'ReadWrite', 'None')
                try {
                    $first = $stream.ReadByte()
                    $stream.Position = 0
                    $stream.WriteByte($first -bxor 1)
                } finally { $stream.Dispose() }
            }
            $json = @{ version = $Version; path = $file; sha256 = $sha } | ConvertTo-Json -Compress
            [IO.File]::WriteAllText("$status.json", $json)
            # The actual WebView2 host must notify its private service only
            # after both the UI and the authenticated health check succeeded.
            $receipt = $null
            if (!$LongPaths -and $testCase -ne 'rejected' -and (Test-Path -LiteralPath "$folder\app\server\update-health.mjs")) {
                [void](New-Item -ItemType Directory -Path "$fixture\offline" -Force)
                $receipt = "$fixture\offline\update-health-v1.json"
                $id = [guid]::NewGuid().ToString('D')
                $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $target = if ($kind.kind -eq 'installed') { 'windows-installer' } else { 'windows-portable' }
                $pending = @{ id = $id; from = $From; version = $Version; platform = $target; stage = 'restart'
                    result = 'pending'; start = $now; at = $now } | ConvertTo-Json -Compress
                [IO.File]::WriteAllText($receipt, $pending)
            }
            $start = [Diagnostics.ProcessStartInfo]::new($client)
            $start.WorkingDirectory = $folder
            $start.UseShellExecute = $false
            $start.WindowStyle = 'Hidden'
            $start.Environment['CONCENTUS_TEST_CASE'] = $testCase
            $start.Environment['CONCENTUS_TEST_STATUS'] = $status
            $start.Environment['CONCENTUS_TEST_LONG'] = if ($LongPaths) { '1' } else { '0' }
            $initial = [Diagnostics.Process]::Start($start)
            if (!$initial.WaitForExit(70000) -or $initial.ExitCode -ne 0) {
                if (Test-Path -LiteralPath $status) { Write-Host ([IO.File]::ReadAllText($status)) }
                throw "Unexpected $($kind.kind) update handoff result for $testCase."
            }
            for ($i=0; $i -lt 1350 -and !(Test-Path -LiteralPath $status); $i++) { Start-Sleep -Milliseconds 200 }
            Start-Sleep -Milliseconds 500
            if (!(Test-Path -LiteralPath $status)) { throw "Worker timeout for $($kind.kind) $testCase." }
            $actual = [IO.File]::ReadAllText($status)
            if (!$LongPaths -and $testCase -ne 'rejected' -and (Test-Path -LiteralPath ($status + '.view'))) {
                Write-Host "WebView2 update $testCase $([IO.File]::ReadAllText($status + '.view'))"
            }
            $expected = if ($testCase -eq 'upgrade') { $newHash } else { $oldHash }
            if ($actual -cne $testCase -or (Get-FileHash -LiteralPath $client).Hash -ne $expected) {
                throw "Unexpected $($kind.kind) result for $testCase ($actual)."
            }
            if (!$LongPaths) {
                Assert-ConcentusShortcutFixture "$status.links" $exe $shortcuts ($testCase -eq 'upgrade')
            }
            if ($receipt) {
                $record = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
                $expectedResult = if ($testCase -eq 'upgrade') { 'installed' } else { 'pending' }
                if ($record.id -cne $id -or $record.result -cne $expectedResult -or
                    $record.from -cne $From -or $record.version -cne $Version -or $record.platform -cne $target) {
                    throw "Unexpected $($kind.kind) startup receipt for $testCase (same ID $($record.id -ceq $id), platform $($record.platform), result $($record.result), expected $expectedResult)."
                }
                Write-Host "Windows $($kind.kind) startup receipt: $expectedResult."
            }
            if ((Get-Content -LiteralPath $keep) -ne 'untouched') { throw 'Update changed an unrelated file.' }
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
            if ((Get-ChildItem -LiteralPath $folder -Force -Directory -Filter '.concentus-rollback-*') -or
                (Get-ChildItem -LiteralPath "$local\Concentus\Updater" -Force -Directory)) {
                throw "Staging or backup left after $($kind.kind) $testCase."
            }
            if ($LongPaths) {
                $expectedAsset = if ($testCase -eq 'upgrade') { $newAsset } else { $oldAsset }
                if ((Get-FileHash -LiteralPath $asset).Hash -ne $expectedAsset) {
                    throw "Wrong asset after long path $testCase."
                }
            }
            if ($Previous) {
                $wanted = if ($testCase -eq 'upgrade') { $after } else { $before }
                $release = if ($testCase -eq 'upgrade') { $Version } else { $From }
                $files = Get-ConcentusUpdatePayload $folder $release
                if ($files.Count -ne $wanted.Count) { throw "Unexpected file count after $testCase." }
                foreach ($name in $wanted.Keys) {
                    if ($files[$name] -cne $wanted[$name]) { throw "Wrong $name after $testCase." }
                }
                Write-Host "Verified Windows $release and all $($files.Count) package files after $testCase."
            }
            Write-Host "Windows $($kind.kind) update test passed ($testCase)."
        }
        if (!$LongPaths) { Remove-Item -LiteralPath $runner }
    }
}

function Test-ConcentusPreviousUpdate {
    param([string]$Scratch, [string]$Portable, [string]$Package, [string]$Version, [string]$Archive)
    $target = @{Scratch=$Scratch; Portable=$Portable; Package=$Package; Version=$Version}
    if (!$Archive) {
        Test-ConcentusPinnedUpdate @target -From '0.33.11' -Digest '726f0417755758a1e347e983ed3a18eb045cde362477417f58f11eb78a3565c0'
        Test-ConcentusPinnedUpdate @target -From '0.33.12' -Digest '559ee5533f4d92a9114ed967f275619cbe112432f2479cd497fbe37a226c1960'
        Test-ConcentusPinnedUpdate @target -From '0.33.13' -Digest '8c286b16b278726cfca048645d5ef9ecc0aeb4d834d2fa290664f70d7acb8d2c'
        Test-ConcentusPinnedUpdate @target -From '0.33.14' -Digest '3fa8534b671a1295a3bf80c7113d688b2bacf58aae96862c8415bf2b11351b38'
        Test-ConcentusPinnedUpdate @target -From '0.33.15' -Digest '8b945ef750acd45983dc7d9f5d30904e4fe51022e4805d967dbdc8cc91102f2f'
    }
    Test-ConcentusPinnedUpdate @target -From '0.33.16' -Digest '958ddf2f9785c70163a6880d94e45a259afedbe46730bc30db7d09b81c2b82b8' -Archive $Archive
}

function Test-ConcentusPinnedUpdate {
    param([string]$Scratch, [string]$Portable, [string]$Package, [string]$Version, [string]$From, [string]$Digest, [string]$Archive)
    if ([version]$Version -le [version]$from) { throw "Expected a newer release than $from." }
    $work = (New-Item -ItemType Directory -Path "$Scratch\previous-$from").FullName
    if (!$Archive) {
        $Archive = "$work\previous.zip"
        $url = "https://github.com/Riro-deddo/Concentus/releases/download/v$from/Concentus-Windows-x64.zip"
        & curl.exe --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 60 --retry-max-time 90 $url -o $Archive
        if ($LASTEXITCODE) { throw "Failed to fetch Windows $from." }
    }
    if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $digest) {
        throw "Wrong Windows $from SHA-256."
    }
    Write-Host "Windows portable update from pinned release $from to $Version."
    Expand-Archive -LiteralPath $Archive -DestinationPath $work
    Test-ConcentusUpdates -Scratch $work -Portable $Portable -Package $Package -Version $Version -Previous "$work\Concentus" -From $from
}

function Test-ConcentusUpdateRounds {
    param([string]$Scratch, [string]$Package, [string]$Version, [string]$Installation, [string]$Installer)
    foreach ($round in 1..3) {
        $work = Join-Path $Scratch ("update-" + $round)
        if (Test-Path -LiteralPath $work) { throw 'A clean update fixture is required for each round.' }
        Write-Host "Windows update round $round of 3."
        Expand-Archive -LiteralPath $Package -DestinationPath $work
        Test-ConcentusUpdates -Scratch $work -Portable "$work\Concentus" -Package $Package -Version $Version `
            -Installation $Installation -Installer $Installer
    }
}

# Disposable portable profile only. Both private update trees cross MAX_PATH,
# even when the CI runner has a short TEMP directory.
function Test-ConcentusLongUpdate {
    param([string]$Scratch, [string]$Package, [string]$Version)
    # In pwsh, also exercise the CLR's pre-Main .config path limit and a
    # download path over MAX_PATH. Windows PowerShell's own ZIP/file APIs
    # need a shorter fixture, still deep enough for staging and rollback.
    $length = if ($PSVersionTable.PSEdition -eq 'Core') { 204 } else { 166 }
    $deep = (Join-Path $Scratch 'long profile').PadRight($length, 'x')
    Expand-Archive -LiteralPath $Package -DestinationPath $deep
    Test-ConcentusUpdates -Scratch $deep -Portable "$deep\Concentus" -Package $Package -Version $Version -LongPaths
}
