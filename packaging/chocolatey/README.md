# Chocolatey package (pdf-rider)

`pdf-rider/` is the package for the
[Chocolatey Community Repository](https://community.chocolatey.org/), maintained by the author of
PDF Rider. It is the 1.1.0 package except for `tools\pdf-rider.exe`, which is not in git.
`scripts/chocolatey/choco-pack.ps1 -Version X.Y.Z` builds the package of any release:

1. It downloads the release's portable exe and checks it against the SHA256 digest GitHub records
   for the asset.
2. It puts the version and SHA256 in the nuspec and `VERIFICATION.txt`.
3. It runs `choco pack`.

The package adds a `pdf-rider` command (a GUI shim, `pdf-rider.exe.gui`, which does not wait for
the window) and a *PDF Rider* Start Menu shortcut. Uninstalling removes both. It also removes the
.pdf association made by *Settings › Set as default* when that association points into the
package. The installer version's association uses the same ProgID and is left alone.

## Embedded, not downloaded

The exe is in the package rather than downloaded by the install script:

- **The right to distribute is plain.** The maintainer is the vendor, and the MIT license allows
  redistribution. That is the condition Chocolatey sets for embedding
  ([legal](https://docs.chocolatey.org/en-us/information/legal/)). `LICENSE.txt` and
  `VERIFICATION.txt` are included, as rules CPMR0005, CPMR0006 and CPMR0060 require when binaries
  are included.
- **Installs work without GitHub.** They work offline, behind proxies that allow only the
  Chocolatey feed, and from an organization's internal repository without internalizing the
  package. A release asset that is renamed or deleted breaks no installs.
- **Moderators check one file, once.** The file is reviewed and scanned (VirusTotal) inside the
  package, and the install script is a plain copy with no checksum to keep in step (CPMR0073).
- **The size stays small.** The exe is 6.7 MB, and the compressed package is 3.4 MB.

The cost is a new upload of the exe for each version, and a `VERIFICATION.txt` to regenerate.
`choco-pack.ps1` does both.

## Release

After the GitHub release, *Bump & Release* and *Release* run `choco-pack.ps1 -Push`. Retry it with
**Update Chocolatey** (`gh workflow run chocolatey.yml -f version=X.Y.Z`). The step is skipped for
a pre-release and is non-blocking. Without the `CHOCOLATEY_API_KEY` secret it does nothing: no
download, no package, exit 0. Until the package exists on the Community Repository, the secret is
not set.

The first version is pushed by hand from a Chocolatey account (`choco push` with its API key).
Moderation is in several stages:

1. The package validator
2. The verifier's install and uninstall test
3. A VirusTotal scan
4. A human review

Each pushed version waits for its own moderation. While one is pending, a new release queues
another, so leave the secret unset until the first version is approved.

## Checks

- **`choco pack`** (Chocolatey 2.8.0, the `chocolatey/choco` Linux image) builds
  `pdf-rider.1.1.0.nupkg`, 3.4 MB. Its `tools\pdf-rider.exe` has the release asset's SHA256
  (`27910aaa…71d4f`).
- **Every nuspec URL answers 200**, except `packageSourceUrl`. That URL points at this folder on
  `main`, so it exists once this is merged.
- **PSScriptAnalyzer** finds nothing in the install and uninstall scripts.
- **The Packaging workflow** (`.github/workflows/packaging.yml`) runs on Windows for pull requests
  that touch `packaging/`:
  1. It builds the package with `choco-pack.ps1` and installs it from that folder.
  2. It checks the shim, the shortcut, that the shim returns at once and that the app starts.
  3. It uninstalls with the installer version's association set, and checks it is kept.
  4. It reinstalls and uninstalls with the package's own association set, and checks it is
     removed.

  This covers what the verifier does.
- **Not checked here.** The package validator runs only on the Community Repository, so the
  rules below were checked by hand. VirusTotal was not checked, since uploading the exe is a
  submission.

## The moderation rules

The [validator rules](https://docs.chocolatey.org/en-us/community-repository/moderation/package-validator/rules/)
and what the package meets, as of December 2026:

- **Requirements.** All met:
  - The description is 1,565 characters (30–4,000), and its Markdown headings are valid.
  - It has projectUrl, licenseUrl (`requireLicenseAcceptance` false), copyright and tags (no
    commas, no `chocolatey`).
  - The id has no pre-release part and no `.config`. There is no email and no template value left.
  - `LICENSE.txt` and `VERIFICATION.txt` come with the binary.
  - The scripts are `chocolateyInstall.ps1` and `chocolateyUninstall.ps1`. They do not touch
    Program Files, call `choco` or import Chocolatey's module.
  - Nothing is downloaded, so there is no checksum to validate.
  - The icon is served from jsDelivr, not raw.githubusercontent.com (CPMR0076).
- **Guidelines.** All met:
  - It has packageSourceUrl, releaseNotes, summary, a title different from the id, a PNG
    iconUrl, docsUrl and bugTrackerUrl.
  - licenseUrl and projectSourceUrl differ from projectUrl.
  - The nuspec is UTF-8, and the uninstall script undoes the shortcut.
- **Notes the package will raise, as expected.**
  - CPMR0060: binaries are included, covered by `LICENSE.txt` and `VERIFICATION.txt`.
  - CPMR0068: owners and authors are the same, which is the case for a vendor-maintained
    package.
- **Risks.**
  - The exe is not code-signed. The rules say nothing against unsigned binaries, but an unsigned
    exe can draw VirusTotal detections. With 6 to 10 detections, a version needs a moderator's
    exemption.
  - The first version always goes through human review.
  - No rule found asks that the software be well known.
- **Id.** It is `pdf-rider`, with no `.portable` suffix: `.install`/`.portable` pairs are for
  software published in both forms, and this package has only one.
