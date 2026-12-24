# macOS release signing

The default `CONCENTUS_MACOS_SIGNING=adhoc` builds a universal DMG without credentials. An ad hoc signature does not establish an Apple developer identity. No file is submitted to Apple in this mode.

## Enable Developer ID

1. Obtain a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) for the team. Export that one signing identity, including its private key, as a password-protected PKCS#12 file.
2. Create an App Store Connect **team** API key with access to notarization. Keep its private key offline outside the runner.
3. Configure the following secrets in the protected `macos-signing` environment. Use single-line Base64 for the two files. Base64 alone provides no secrecy. Keep the files out of the repository, logs and build artifacts.
4. Set the repository variable `CONCENTUS_MACOS_SIGNING` to `developer-id`. Test the complete release on both Mac architectures before distributing the signed application. An unrecognized mode, invalid credentials or failed Apple checks will block the build.

| Secret | Value |
| --- | --- |
| `MACOS_CERTIFICATE_BASE64` | Base64 of the exported `.p12` |
| `MACOS_CERTIFICATE_PASSWORD` | Export password |
| `APPLE_TEAM_ID` | Ten-character team ID of the certificate |
| `APPLE_API_KEY_BASE64` | Base64 of the team's App Store Connect `.p8` private key |
| `APPLE_API_KEY_ID` | API key ID |
| `APPLE_API_ISSUER_ID` | API issuer UUID |

Run `npm run build` without credentials. On a disposable macOS runner expose the six secrets only to `bash desktop/macos/build.sh`. The script imports the identity into a temporary keychain, validates the certificate and team, and signs the Node runtime, app and disk image in order. Only the Node executable receives the [JIT entitlement](https://developer.apple.com/documentation/BundleResources/Entitlements/com.apple.security.cs.allow-jit). The script waits for [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow/), requires an accepted result, staples the ticket to the DMG and checks Gatekeeper before publishing the local file. Its exit trap removes the temporary keychain and private files.

Pass only the signing mode to `bash desktop/macos/check.sh` on each disposable GitHub Actions Mac. These jobs verify the stapled image, assess the installed app and confirm recovery across three launches. Never expose signing keys to pull requests or untrusted code.

## Monitoring

Run `bash desktop/macos/signing.sh --check-certificate` on macOS with only the first three secrets. A valid identity expiring within 30 days returns exit code 3. Other nonzero results also need investigation. The release build warns during the renewal window and rejects invalid or expired identities.

Run `bash desktop/macos/test-signing.sh` without credentials to test input handling and simulated Apple responses. These checks do not exercise live signing or notarization.
