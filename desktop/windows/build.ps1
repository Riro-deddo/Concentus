# Run after npm ci and npm run build. No machine-wide installs.
[CmdletBinding()]
param(
    [string]$OutputDirectory,
    [string]$BuildRoot,
    [switch]$CheckCertificate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 leaves $PSScriptRoot empty in parameter defaults with -File.
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot '..\..\desktop-dist' }
if (!$BuildRoot) { $BuildRoot = Join-Path $PSScriptRoot '..\..\desktop-dist\build' }
. "$PSScriptRoot\signing.ps1"
$signer = Get-ConcentusSigner
$nsisOptions = @()
if ($CheckCertificate -and !$signer) { throw 'Certificate checks require authenticode mode.' }
if ($signer) {
    $certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$signer"
    $now = Get-Date
    if (!$certificate.HasPrivateKey -or $certificate.NotBefore -gt $now -or $certificate.NotAfter -le $now) {
        throw 'The signing certificate must be current and have a private key.'
    }
    if ($certificate.NotAfter -le $now.AddDays(30)) {
        $warning = "Windows signing certificate expires on $($certificate.NotAfter.ToString('yyyy-MM-dd'))."
        if ($CheckCertificate) { throw $warning }
        Write-Warning $warning
    }
    if ($CheckCertificate) {
        Write-Output "Windows signing certificate valid through $($certificate.NotAfter.ToString('yyyy-MM-dd'))."
        return
    }
    $kits = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin'
    $tool = Get-ChildItem -LiteralPath $kits -Directory |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
        Sort-Object { [Version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        Select-Object -First 1
    if (!$tool) { throw 'Install the Windows SDK x64 SignTool on the signing runner.' }
    $timestamp = 'http://timestamp.digicert.com'
    $nsisOptions = @("/DSIGNTOOL=$tool", "/DSIGNCERT=$signer", "/DTIMESTAMP=$timestamp")
}

function Complete-ConcentusBinary([string]$File) {
    if ($signer) {
        & $tool sign /sha1 $signer /fd SHA256 /tr $timestamp /td SHA256 $File
        if ($LASTEXITCODE) { throw "SignTool failed on $File." }
    }
    Assert-ConcentusSignature $File $signer
}

$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$version = (Get-Content -Raw -LiteralPath "$repo\package.json" | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a three-part package version' }
if (!(Test-Path -LiteralPath "$repo\dist\index.html")) { throw 'Run npm run build first.' }
$csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (!(Test-Path -LiteralPath $csc)) { throw 'Build on Windows x64 with .NET Framework 4.8.' }

$cache = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($BuildRoot)).FullName
$dest = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$stage = Join-Path $cache ([Guid]::NewGuid().ToString('N').Substring(0,12))
$payload = Join-Path $stage 'Concentus'
foreach ($dir in @('app\server','app\shared','runtime','ThirdParty')) {
    [void][IO.Directory]::CreateDirectory((Join-Path $payload $dir))
}

function Get-PinnedArtifact([string[]]$Sources,[string]$Name,[string]$Sha256) {
    $path = Join-Path $cache $Name
    if (!(Test-Path -LiteralPath $path)) {
        $download = Join-Path $stage $Name
        $verified = $false
        foreach ($uri in $Sources) {
            $server = ([uri]$uri).Host
            Write-Host "Fetching $Name from $server"
            try {
                Invoke-WebRequest -Uri $uri -UseBasicParsing -OutFile $download -TimeoutSec 120
            } catch {
                Write-Warning "Failed to fetch $Name from $server. $($_.Exception.Message)"
                continue
            }
            if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -eq $Sha256) {
                $verified = $true
                break
            }
            Write-Warning "Unexpected SHA-256 for $Name from $server."
        }
        if (!$verified) { throw "No verified download available for $Name" }
        Copy-Item -LiteralPath $download -Destination $path
    }
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $Sha256) { throw "Cache mismatch: $Name" }
    return $path
}

$nodeZip = Get-PinnedArtifact @(
    'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip',
    'https://nodejs.org/download/release/v24.24.0/node-v24.24.0-win-x64.zip'
) 'node-v24.24.0.zip' '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$sdk = Get-PinnedArtifact @(
    'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg',
    'https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.4402.50'
) 'webview2-1.0.4402.50.nupkg' 'ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b'
$nsis = 'mingw/ucrt64/mingw-w64-ucrt-x86_64-nsis-3.13-3-any.pkg.tar.zst'
$compiler = Get-PinnedArtifact @(
    "https://repo.msys2.org/$nsis",
    "https://mirror.umd.edu/msys2/$nsis",
    "https://mirror.msys2.org/$nsis"
) 'nsis-3.13-3.zst' 'd3a37a8df98b8da0369d501d30e434696e7bfdc36651cc5c006f1d7e3749636b'
$tar = "$env:SystemRoot\System32\tar.exe"
& $tar -xf $nodeZip -C $stage node-v24.24.0-win-x64/node.exe node-v24.24.0-win-x64/LICENSE
if ($LASTEXITCODE) { throw 'Unable to extract Node.js' }
& $tar -xf $sdk -C $stage lib/net462 runtimes/win-x64/native/WebView2Loader.dll LICENSE.txt NOTICE.txt
if ($LASTEXITCODE) { throw 'Unable to extract WebView2' }
Copy-Item -LiteralPath "$stage\node-v24.24.0-win-x64\node.exe" -Destination "$payload\runtime\node.exe"
Copy-Item -LiteralPath "$stage\node-v24.24.0-win-x64\LICENSE" -Destination "$payload\ThirdParty\Node-LICENSE.txt"
Copy-Item -LiteralPath "$stage\runtimes\win-x64\native\WebView2Loader.dll" -Destination $payload
foreach ($lib in 'Core','WinForms') {
    Copy-Item -LiteralPath "$stage\lib\net462\Microsoft.Web.WebView2.$lib.dll" -Destination $payload
}
foreach ($notice in 'LICENSE','NOTICE') {
    Copy-Item -LiteralPath "$stage\$notice.txt" -Destination "$payload\ThirdParty\WebView2-$notice.txt"
}
$unzip = "const fs=require('node:fs'); fs.writeFileSync(process.argv[2],require('node:zlib').zstdDecompressSync(fs.readFileSync(process.argv[1])))"
& "$payload\runtime\node.exe" -e $unzip $compiler "$stage\nsis.tar"
if ($LASTEXITCODE) { throw 'Could not decompress the compiler.' }
& $tar -xf "$stage\nsis.tar" -C $stage ucrt64
if ($LASTEXITCODE) { throw 'Could not extract the compiler.' }
Copy-Item -LiteralPath "$stage\ucrt64\share\licenses\nsis\COPYING" -Destination "$payload\ThirdParty\NSIS-COPYING.txt"

# Include only app runtime modules, built UI and notices. Never copy a user profile.
foreach ($dir in 'server','shared') {
    Get-ChildItem -LiteralPath "$repo\$dir" -File |
        Where-Object { $_.Extension -in '.mjs','.json' } |
        Copy-Item -Destination "$payload\app\$dir"
}
Copy-Item -LiteralPath "$repo\dist" -Destination "$payload\app\dist" -Recurse
Copy-Item -LiteralPath "$repo\package.json" -Destination "$payload\app"
Copy-Item -LiteralPath "$repo\LICENSE","$repo\THIRD_PARTY_NOTICES.md" -Destination $payload
. "$PSScriptRoot\icon.ps1"
New-ConcentusIcon "$payload\Concentus.ico"
$metadata = '[assembly:System.Reflection.AssemblyVersion("' + $version + '.0")]'
[IO.File]::WriteAllText("$stage\Version.cs",$metadata)
& $csc /nologo /target:winexe /optimize+ /platform:x64 /codepage:65001 /warnaserror+ "/out:$payload\Concentus.exe" "/win32icon:$payload\Concentus.ico" "/win32manifest:$PSScriptRoot\Concentus.manifest" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:System.IO.Compression.dll "/r:$payload\Microsoft.Web.WebView2.Core.dll" "/r:$payload\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\Concentus.cs" "$PSScriptRoot\ShortcutIcons.cs" "$PSScriptRoot\WindowLayout.cs" "$PSScriptRoot\Browser.cs" "$PSScriptRoot\Update.cs" "$stage\Version.cs"
if ($LASTEXITCODE) { throw 'Could not compile the desktop host.' }
Complete-ConcentusBinary "$payload\Concentus.exe"

# Only these application-owned files may be moved during a desktop update.
$inventory = 'app\client-files.txt'
$owned = @(Get-ChildItem -LiteralPath $payload -Recurse -File | ForEach-Object {
    $_.FullName.Substring($payload.Length + 1)
}) + $inventory
[IO.File]::WriteAllLines("$payload\$inventory",[string[]]$owned)

$entries = foreach ($sub in 'app','runtime','ThirdParty') {
    Get-Item -LiteralPath "$payload\$sub"
    Get-ChildItem -LiteralPath "$payload\$sub" -Recurse -Force
}
$uninstall = foreach ($entry in ($entries | Sort-Object { $_.FullName.Length } -Descending)) {
    $relative = $entry.FullName.Substring($payload.Length + 1)
    if ($relative -notmatch '^[A-Za-z0-9_\\.-]+$' -or $entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Unexpected package path: $relative"
    }
    $command = if ($entry.PSIsContainer) { 'RMDir' } else { 'Delete' }
    $command + ' "$INSTDIR\' + $relative + '"'
}
[IO.File]::WriteAllLines("$payload.uninstall.nsh",[string[]]$uninstall)
$setup = Join-Path $stage 'Concentus-Setup-x64.exe'
$portable = Join-Path $stage 'Concentus-Windows-x64.zip'
& "$stage\ucrt64\bin\makensis.exe" /V2 /INPUTCHARSET UTF8 @nsisOptions "/DVERSION=$version" "/DPAYLOAD=$payload" "/DOUTPUT=$setup" "$PSScriptRoot\installer.nsi"
if ($LASTEXITCODE) { throw 'NSIS failed to build the installer.' }
Complete-ConcentusBinary $setup
& $tar -a -cf $portable -C $stage Concentus
if ($LASTEXITCODE) { throw 'Could not create the portable archive.' }
Copy-Item -LiteralPath $setup,$portable -Destination $dest
Get-FileHash -LiteralPath $setup,$portable -Algorithm SHA256 | Format-Table Hash,Path -AutoSize
Write-Output "Desktop files: $payload"
