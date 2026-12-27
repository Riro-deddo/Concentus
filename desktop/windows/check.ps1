# Use -PortableOnly for local inspection without installing or running the app.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9]+\.[0-9]+\.[0-9]+\z')][string]$Version,
    [switch]$PortableOnly,
    [switch]$TestPortableUpdate,
    [string]$PreviousArchive,
    [switch]$TestRecovery
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (!$PortableOnly -and ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows')) {
    throw 'Installation checks require a clean Windows CI runner. Use -PortableOnly to skip installation.'
}
. "$PSScriptRoot\signing.ps1"
$signer = Get-ConcentusSigner
$root = (Resolve-Path -LiteralPath $Directory).Path
$setup = Join-Path $root 'Concentus-Setup-x64.exe'
$zip = Join-Path $root 'Concentus-Windows-x64.zip'
Assert-ConcentusSignature $setup $signer
if ((Get-Item -LiteralPath $setup).VersionInfo.FileVersion -ne "$Version.0") { throw 'Wrong installer version.' }

# WebView2 appends its own profile and IndexedDB paths. Leave it enough
# room even under long per-session Windows temp directories.
$scratch = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('c-' + [Guid]::NewGuid().ToString('N').Substring(0,16)))).FullName
Expand-Archive -LiteralPath $zip -DestinationPath $scratch
$portable = Join-Path $scratch 'Concentus'
$verifiedFiles = @(
    'Concentus.ico','app\dist\mark.svg',
    'Concentus.exe','app\package.json','app\dist\index.html','app\server\desktop.mjs','runtime\node.exe',
    'app\server\workspace.mjs','app\server\workspace-reviews.mjs','app\server\desktop-updates.mjs',
    'app\server\update-download.mjs','app\shared\draft-cache.mjs','app\shared\update-events.mjs',
    'app\server\client-locations.mjs','app\server\providers.mjs','app\server\login-terminal.mjs',
    'app\server\client-setup.mjs','app\server\client-packages.json','THIRD_PARTY_NOTICES.md',
    'app\server\api-settings.mjs','app\server\api-transport.mjs','app\server\api-dispatch.mjs','app\server\api-attempts.mjs','app\server\api-privacy.mjs',
    'app\dist\assets\ocrCore.js','app\dist\assets\ocrText.js','app\dist\assets\pdfText.js',
    'app\dist\assets\chi_sim.traineddata','app\dist\assets\eng.traineddata','app\dist\assets\Adobe-GB1-UCS2.bcmap'
)
foreach ($module in 'extractAttachment','officeText','pdfText','ApiSettings') {
    $chunks = @(Get-ChildItem -LiteralPath "$portable\app\dist\assets" -File -Filter "$module-*.js")
    if ($chunks.Count -ne 1 -or !$chunks[0].Length) { throw "Missing or ambiguous $module chunk." }
    $verifiedFiles += ('app\dist\assets\' + $chunks[0].Name)
}
foreach ($file in $verifiedFiles) {
    if (!(Test-Path -LiteralPath "$portable\$file" -PathType Leaf) -or !(Get-Item -LiteralPath "$portable\$file").Length) {
        throw "Missing or empty portable $file"
    }
}
Write-Output 'Offline attachment readers and language assets present in the portable client.'
if ((Get-Item -LiteralPath "$portable\Concentus.exe").VersionInfo.FileVersion -ne "$Version.0" -or
    (Get-Content -Raw -LiteralPath "$portable\app\package.json" | ConvertFrom-Json).version -ne $Version) {
    throw 'Wrong portable application version.'
}
Assert-ConcentusSignature "$portable\Concentus.exe" $signer
. "$PSScriptRoot\icon.ps1"
New-ConcentusIcon "$scratch\expected.ico"
& node "$PSScriptRoot\icon-check.mjs" "$scratch\expected.ico" $portable $setup
if ($LASTEXITCODE) { throw 'Packaged Windows icons failed validation.' }
Write-Output "Concentus $Version installer and portable version and signature checks passed."
if ($env:GITHUB_OUTPUT) { Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "portable=$portable" -Encoding utf8 }
. "$PSScriptRoot\update-check.ps1"
if (!$PortableOnly -or $TestPortableUpdate) {
    $compiler = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    & $compiler /nologo /target:exe /platform:x64 /warnaserror+ /r:System.Drawing.dll "/out:$scratch\WindowLayoutCheck.exe" "$PSScriptRoot\WindowLayout.cs" "$PSScriptRoot\WindowLayoutCheck.cs"
    if ($LASTEXITCODE) { throw 'Window layout check compilation failed.' }
    & "$scratch\WindowLayoutCheck.exe"
    if ($LASTEXITCODE) { throw 'Window layout checks failed.' }
    # Match the macOS suite. Keep fixtures and the test feed signer outside the shipped app.
    [void](New-Item -ItemType Directory -Path "$scratch\test","$scratch\scripts")
    Copy-Item -LiteralPath "$PSScriptRoot\..\..\scripts\update-feed.mjs" -Destination "$scratch\scripts"
    foreach ($pattern in 'api-*.test.mjs','board*.test.mjs','workspace*.test.mjs','*budget*.test.mjs','cli-verified.test.mjs','update-resume.test.mjs','draft-cache.test.mjs','desktop-updates.test.mjs',
            'ip-*.test.mjs','privacy-review.test.mjs','browser-quote.test.mjs','task-materials.test.mjs','task-concurrency.test.mjs','review-trace.test.mjs','history-retention.test.mjs','history-archive.test.mjs','release-health.test.mjs','client-diagnostics.test.mjs','client-refresh.test.mjs','client-setup.test.mjs','team-checkpoint.test.mjs','relay-checkpoint.test.mjs') {
        Copy-Item -Path "$PSScriptRoot\..\..\test\$pattern" -Destination "$scratch\test"
    }
    Copy-Item -LiteralPath "$portable\app\server","$portable\app\shared" -Destination $scratch -Recurse
    $tests = @(Get-ChildItem -LiteralPath "$scratch\test" -File | Select-Object -ExpandProperty FullName)
    & "$portable\runtime\node.exe" --test --test-reporter=spec @tests
    if ($LASTEXITCODE) { throw 'Packaged workspace, draft or update tests failed.' }
    Test-ConcentusLongUpdate -Scratch $scratch -Package $zip -Version $Version
    # CI always fetches the pinned release. Local checks may supply its verified archive offline.
    if (!$PortableOnly) {
        Test-ConcentusPreviousUpdate -Scratch $scratch -Portable $portable -Package $zip -Version $Version
    } elseif ($PreviousArchive) {
        Test-ConcentusPreviousUpdate -Scratch $scratch -Portable $portable -Package $zip -Version $Version -Archive $PreviousArchive
    }
}
if (!$PortableOnly -or $TestRecovery) {
    . "$PSScriptRoot\recovery-check.ps1"
    Write-Output 'Checking task recovery in the portable Windows client.'
    Test-ConcentusRecovery -Scratch $scratch -Portable $portable
}
if ($PortableOnly) {
    if ($TestPortableUpdate) {
        Test-ConcentusUpdateRounds -Scratch $scratch -Package $zip -Version $Version
    }
    return
}

$dir = Join-Path $env:LOCALAPPDATA 'Programs\Concentus'
$data = Join-Path $env:LOCALAPPDATA 'Concentus\Data'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Concentus.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Concentus.lnk'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Concentus'
foreach ($path in $dir,$data,$link,$desktopLink,$key) {
    if (Test-Path -LiteralPath $path) { throw 'Expected a fresh user profile on a disposable CI runner.' }
}
function Invoke-ConcentusSetup([string]$File) {
    $process = Start-Process -FilePath $File -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (!$process.WaitForExit(130000)) { throw 'Installer did not exit. No further changes will be attempted.' }
    if ($process.ExitCode) { throw "Exit code $($process.ExitCode) from $File" }
}
function Assert-ConcentusInstallation {
    foreach ($file in $verifiedFiles) {
        if ((Get-FileHash -LiteralPath "$dir\$file").Hash -ne (Get-FileHash -LiteralPath "$portable\$file").Hash) {
            throw "Installed $file differs from the portable build."
        }
    }
    Assert-ConcentusSignature "$dir\Uninstall.exe" $signer
    $entry = Get-ItemProperty -LiteralPath $key
    if ($entry.InstallLocation -ne $dir -or $entry.DisplayVersion -ne $Version) { throw 'Wrong installation metadata.' }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $link,$desktopLink) {
        $shortcut = $shell.CreateShortcut($path)
        if ($shortcut.TargetPath -ne "$dir\Concentus.exe" -or $shortcut.IconLocation -ne "$dir\Concentus.ico,0") {
            throw "Missing or incorrect installer shortcut: $path"
        }
    }
}
Invoke-ConcentusSetup $setup
Assert-ConcentusInstallation
Write-Output 'Checking task recovery in the installed Windows client.'
$freshProfile = (New-Item -ItemType Directory -Path (Join-Path $scratch 'installed')).FullName
Test-ConcentusRecovery -Scratch $freshProfile -Portable $dir
New-Item -ItemType Directory -Path $data -Force | Out-Null
Set-Content -LiteralPath "$data\keep.txt" 'profile'
Set-Content -LiteralPath "$dir\keep.txt" 'user file'
Invoke-ConcentusSetup $setup
Assert-ConcentusInstallation
Test-ConcentusUpdateRounds -Scratch $scratch -Package $zip -Version $Version -Installation $dir -Installer $setup
Assert-ConcentusInstallation
Invoke-ConcentusSetup "$dir\Uninstall.exe"
for ($i = 0; $i -lt 30 -and (Test-Path -LiteralPath $key); $i++) { Start-Sleep -Milliseconds 500 }
foreach ($path in $key,$link,$desktopLink,"$dir\Concentus.exe","$dir\Concentus.ico","$dir\runtime\node.exe","$dir\app\dist\index.html","$dir\Uninstall.exe") {
    if (Test-Path -LiteralPath $path) { throw "Uninstall left $path behind." }
}
if ((Get-Content -LiteralPath "$data\keep.txt") -ne 'profile' -or (Get-Content -LiteralPath "$dir\keep.txt") -ne 'user file') {
    throw 'Uninstall did not preserve user files.'
}
Write-Output 'Install, same-version upgrade and uninstall checks passed.'

# Only the fresh CI profile above can reach this point. Ownership flags
# must not override changes made after the installer created these links.
Invoke-ConcentusSetup $setup
Assert-ConcentusInstallation
$shell = New-Object -ComObject WScript.Shell
$protected = @{}
foreach ($path in $link,$desktopLink) {
    $shortcut = $shell.CreateShortcut($path)
    if ($path -eq $desktopLink) {
        $shortcut.TargetPath = "$portable\Concentus.exe"
        $shortcut.IconLocation = "$portable\Concentus.ico,0"
    } else {
        $shortcut.IconLocation = "$scratch\expected.ico,0"
    }
    $shortcut.Save()
    $protected[$path] = (Get-FileHash -LiteralPath $path).Hash
}
Invoke-ConcentusSetup $setup
Invoke-ConcentusSetup "$dir\Uninstall.exe"
for ($i = 0; $i -lt 30 -and (Test-Path -LiteralPath $key); $i++) { Start-Sleep -Milliseconds 500 }
if (Test-Path -LiteralPath $key) { throw 'Uninstall did not finish.' }
foreach ($path in $protected.Keys) {
    if ((Get-FileHash -LiteralPath $path).Hash -ne $protected[$path]) {
        throw "Installer modified a customized link: $path"
    }
    Remove-Item -LiteralPath $path
}
Write-Output 'Custom and portable shortcuts survived reinstall and uninstall.'
