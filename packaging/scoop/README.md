# Scoop manifest (pdf-rider)

`pdf-rider.json` installs the portable exe of the GitHub release, renamed `pdf-rider.exe`. It adds a
*PDF Rider* Start Menu shortcut (*Scoop Apps*) and a `pdf-rider` command, since the app takes
arguments (`pdf-rider file.pdf`, `pdf-rider --print file.pdf`). It is not in any bucket yet.

- `checkver` reads the latest GitHub release, ignoring pre-releases. `autoupdate` builds the new
  version's URL, and Scoop takes the SHA256 that GitHub records for the asset. Run from a 1.0.1
  copy, `checkver.ps1 -Update` rewrites this manifest exactly.
- Nothing to `persist`: the app keeps its settings in its WebView2 profile
  (`%LOCALAPPDATA%\com.pdfrider.app`), outside the app folder. Updates keep them, and uninstalling
  leaves them.
- `pre_uninstall`, on `scoop uninstall` only (not on update), removes the .pdf association that
  *Settings › Set as default* wrote, but only when it points into this app's folder. An
  association made by the installer version uses the same ProgID and is left alone. Scoop sets
  `$subCommand`. Some Extras manifests test `$cmd`, which current Scoop no longer sets.
- CRLF line endings, as Scoop's bucket tests require (`.gitattributes`).

Install it without a bucket:

```powershell
scoop install https://raw.githubusercontent.com/pleymor/Pdf-Rider/main/packaging/scoop/pdf-rider.json
```

## Checks

- **Scoop's bucket tests** (`test/Import-Bucket-Tests.ps1`, Pester, the suite buckets run in CI):
  7/7 pass, including validation against `schema.json`.
- **`formatjson.ps1`** leaves the file unchanged.
- **`checkver.ps1`** finds 1.1.0, and `-Update` from 1.0.1 gives this file back.
- **The Packaging workflow** (`.github/workflows/packaging.yml`) runs on Windows for pull requests
  that touch `packaging/`. It installs Scoop, runs the bucket tests and checkver, installs 1.0.1,
  starts the app through the shim, and sets the association. It then updates to this manifest
  (association kept) and uninstalls (association removed). Last, it checks that the installer's
  association is left alone.

## The Extras bucket

The Extras rules and what PDF Rider meets, as of December 2026:

- **Criteria.** Extras is for "manifests that don't fit the Main criteria"
  ([Extras README](https://github.com/ScoopInstaller/Extras/blob/master/README.md)). Main excludes
  GUI apps, so a GUI app belongs in Extras. Extras itself states no popularity threshold.
  [Main's](https://github.com/ScoopInstaller/Scoop/wiki/Criteria-for-including-apps-in-the-main-bucket)
  is "at least 500 stars and 150 forks" for a GitHub project.
- **Process.** The [contributing guide](https://github.com/ScoopInstaller/.github/blob/main/.github/CONTRIBUTING.md)
  asks for an issue (a package request) before a new-package pull request. Maintainers "are very
  reluctant to accept random pull requests without a related issue". The pull request title is
  `pdf-rider: Add version 1.1.0`, followed by a `/verify` comment.
- **Met.**
  - SPDX `license`
  - One-line `description`
  - `architecture` (64-bit only)
  - A version-specific URL with `hash`
  - `checkver` and `autoupdate`
  - `shortcuts` for a GUI app, and `bin` because it accepts arguments
  - The guide's field order, 4-space indent, CRLF
  - A short uninstall hook rather than elaborate scripts
- **Not met.** "Portable configuration is highly preferred (by using `persist`)": the settings live
  in the WebView2 profile, so they cannot be persisted from the app folder.
- **The open question is notability.** The repository has 5 stars and 2 forks, and the releases a
  handful of downloads. Extras sets no threshold, but maintainers decide on the request issue. A
  refusal as too little known is plausible.
- **Fallback.** Our own bucket, from [BucketTemplate](https://github.com/ScoopInstaller/BucketTemplate):
  `scoop bucket add pdf-rider https://github.com/pleymor/<bucket repo>`. Its Excavator workflow
  runs this manifest's `autoupdate`.

Neither the request issue nor the bucket exists yet: each needs the maintainer's go-ahead.
