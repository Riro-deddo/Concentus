# The verifier runs on a disposable machine and only needs the public thumbprint.
function Get-ConcentusSigner {
    $mode = $env:CONCENTUS_WINDOWS_SIGNING
    if ($null -eq $mode -or $mode -ceq 'unsigned') { return $null }
    if ($mode -cne 'authenticode') { throw 'CONCENTUS_WINDOWS_SIGNING must be unsigned or authenticode.' }
    $id = $env:CONCENTUS_WINDOWS_THUMBPRINT
    if ($id -notmatch '\A[0-9a-fA-F]{40}\z') {
        throw 'Set CONCENTUS_WINDOWS_THUMBPRINT to the signing certificate thumbprint (40 hex digits).'
    }
    return $id.ToUpperInvariant()
}

function Assert-ConcentusSignature([string]$File, [string]$Signer) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if (!$Signer) {
        if ($signature.Status -ne 'NotSigned') { throw "Expected an unsigned build of $File." }
        return
    }
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or
        $signature.SignerCertificate.Thumbprint -ne $Signer -or !$signature.TimeStamperCertificate) {
        throw "Expected a valid timestamped signature by the configured publisher on $File."
    }
}
