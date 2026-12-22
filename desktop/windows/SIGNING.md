# Windows signing for releases

The default build needs no certificate. Leave `CONCENTUS_WINDOWS_SIGNING` unset or set it to `unsigned` to package and check unsigned Windows clients.

## Enabling Authenticode

1. Prepare a dedicated, access-controlled Windows x64 signing runner. Install the Windows SDK x64 SignTool and configure a code signing certificate in the runner account's `CurrentUser\My` store. Use a hardware-backed key or provider that supports unattended SignTool operations. Keep the private key on that provider. Never run pull request code on the signing runner.
2. Protect the `windows-signing` GitHub environment and restrict access to trusted release workflows. Set the repository variable `CONCENTUS_WINDOWS_RUNNER` to the signing runner's unique label. Set `CONCENTUS_WINDOWS_THUMBPRINT` to the certificate's 40 hexadecimal digits with no spaces, then enable `CONCENTUS_WINDOWS_SIGNING=authenticode`. The public thumbprint selects the certificate. File and timestamp digests use SHA-256. Permit access to the DigiCert RFC 3161 timestamp service.
3. Run `./desktop/windows/build.ps1 -CheckCertificate` under that account to check the certificate before building. This check fails when the key is unavailable, the validity period has not started, or expiry is within 30 days. Rotate the certificate and update its thumbprint before expiry. A regular build warns during the last 30 days.

After the web build, `./desktop/windows/build.ps1` signs the client, the NSIS uninstaller before embedding, and the final installer. A missing signing configuration or a failed signature stops a signed build.

Use the same mode and public thumbprint on a separate, disposable Windows verification runner. The verification runner requires no private key. In GitHub Actions run `./desktop/windows/check.ps1 -Directory desktop-dist -Version 0.22.0` with the version from the tag, omitting the leading `v`. It verifies the installer and portable client, installs and replaces the app silently, checks the uninstaller, and confirms that the user profile survives removal. For local package inspection only, append `-PortableOnly` to skip installation.
