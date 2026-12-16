# Code signing of the installer and the portable exe

The Microsoft Store package (MSIX) is signed by the Store. The installer (`pdf-rider-<version>-win-x64-setup.exe`) and the portable exe (`pdf-rider-portable-<version>-win-x64.exe`) are built by the release workflows and, up to v1.1.0, are **not signed**. Windows SmartScreen and some antivirus software warn about unsigned downloads, and Smart App Control on Windows 11 blocks unsigned files that have no reputation ([Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)). Until the exes are signed, the README sends people to the Store first.

## v1.1.0: what was checked

Both files were downloaded from the [v1.1.0 release](https://github.com/pleymor/pdf-rider/releases/tag/v1.1.0) on 2026-12-16 and checked in two ways:

| File | SHA-256 | PE Certificate Table | `Get-AuthenticodeSignature` |
|---|---|---|---|
| `pdf-rider-1.1.0-win-x64-setup.exe` | `90e40df7817fe1ce9c2097e72315e1925469901adeb6747a28dbd18de2b71d4f` | offset 0, size 0 | `NotSigned` |
| `pdf-rider-portable-1.1.0-win-x64.exe` | `27910aaa4918c45b7eeb3299ebc219c51c1a1891975ac9ddd85f059287980fb1` | offset 0, size 0 | `NotSigned` |

The PE Certificate Table is the image data directory that holds an Authenticode signature. It is empty in both files, and Windows' own check agrees:

```powershell
Get-ChildItem *.exe | Get-AuthenticodeSignature | Format-List Path,Status,SignerCertificate
```

From now on every release run reports the status of both files in its job summary (`scripts/signing/authenticode-status.ps1`).

## Options for an open-source Windows app

This table applies to an individual maintainer in France. It was checked on 2026-12-16 against the sources linked below; programme rules change, so read them again before applying.

| | SignPath Foundation | Azure Artifact Signing (formerly Trusted Signing) | OV certificate from a public CA | EV certificate from a public CA |
|---|---|---|---|---|
| Cost | Free for open-source projects | Paid Azure subscription (free and trial subscriptions are not accepted) | Paid | Paid |
| Open to an individual in France | Yes: the certificate is issued to SignPath Foundation, so there is no personal identity check | **No**: individuals must be in the United States or Canada. EU organisations are accepted | Yes, after a check of a government photo ID | No: EV is for organisations (a sole proprietorship may qualify; ask the CA) |
| Publisher shown by Windows | "SignPath Foundation" | The validated legal name | Your name | The organisation's name |
| Instant SmartScreen reputation | No | No | No | No (no longer since 2024) |
| Fits this workflow | Yes, wired in this repository (below) | Yes, through Tauri's `signCommand` | Yes, with a cloud HSM through Tauri's `signCommand` | As OV |

Sources:

- **SignPath Foundation**: [signpath.org](https://signpath.org/), [terms and conditions](https://signpath.org/terms) (OSI licence with no commercial dual licensing, no malware or PUP, actively maintained and already released, code signing policy on the project pages, team roles, MFA, manual approval of every release), [GitHub trusted build system](https://docs.signpath.io/trusted-build-systems/github), [GitHub action](https://github.com/signpath/github-action-submit-signing-request). Microsoft also refers open-source projects to it ([code signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)).
- **Azure Artifact Signing**: [quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) ("Individual developers must be located in the United States or Canada"), [FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq) (paid subscription, no EV, subject not customisable), [GitHub action](https://github.com/Azure/artifact-signing-action) (OIDC). Microsoft's pages do not agree on which countries are open to organisations, and do not settle whether an organisation needs a minimum history: ask Azure support first if this route becomes relevant.
- **OV and EV certificates**: [CA/Browser Forum Code Signing Baseline Requirements](https://cabforum.org/working-groups/code-signing/requirements/). Since 2023-06-01 the private key must stay in a hardware module (FIPS 140-2 level 2 or Common Criteria EAL 4+) or a cloud HSM or signing service, so a `.pfx` in a GitHub secret is no longer possible. Since 2026-03-01 a certificate lasts at most 460 days. CI then goes through a cloud signing service such as [DigiCert Software Trust Manager](https://github.com/digicert/code-signing-software-trust-action), [SSL.com eSigner](https://github.com/SSLcom/esigner-codesign) or Azure Key Vault ([Tauri guide](https://v2.tauri.app/distribute/sign/windows/)).
- **EV and SmartScreen**: "EV certificates no longer bypass SmartScreen" ([Microsoft, SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)); "That behavior was removed in 2024" ([Microsoft, code signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)). Reputation is earned per signing identity over weeks of clean installs and carries over to new versions signed with the same identity.

**Recommendation: SignPath Foundation.** It is the only option above that is free, open to an individual in France, and needs no company. In exchange, Windows shows "SignPath Foundation" as the publisher rather than "Pleymor", and every release waits for a manual approval in SignPath. If PDF Rider is later published by a company, Azure Artifact Signing becomes an option. It would sign through Tauri's `bundle.windows.signCommand`, which also signs the NSIS uninstaller.

## What the release workflows do

Both **Release** (`release.yml`) and **Bump & Release** (`bump.yml`) do this after `npm run tauri build`:

1. **Sign the app exe** (`.github/actions/sign-windows`). The exe is `pdf-rider-portable.exe`, shipped as the portable exe and packed into the installer and the MSIX. The step uploads it as an artifact of the run and sends a signing request to SignPath. It waits for the request, approval included, for up to an hour. It then checks that the returned file has a valid signature and puts it back in place.
2. **Rebuild the installer around the signed exe** with `npm run tauri bundle`. This runs only when step 1 signed the exe. `tauri build` writes the bundle type into the exe before packing it, so the exe is signed after that build. The second bundling writes the same bytes again, which leaves the signature intact. This was checked locally with a throwaway certificate: the signed exe had the same SHA-256 before and after `tauri bundle`.
3. **Sign the installer**, in the same way as the exe.
4. The MSIX is built from the signed exe, as before, and the Store signs the package. winget, Chocolatey and Scoop take the files from the GitHub release, so they get the signed ones too.
5. **Code signing status** writes the signature status of both files to the job summary.

**Without the `SIGNPATH_API_TOKEN` secret, steps 1 to 3 do nothing** apart from a notice in the log, and the release is built exactly as before, unsigned.

The run fails in three cases:

- the secret is set but a variable is missing;
- a signing request fails, is rejected or times out;
- a returned file is not validly signed.

It fails before the release is created, and for Bump & Release before the tag is pushed, so no unsigned file goes out by mistake. Run it again once the cause is fixed.

The NSIS uninstaller that the installer writes to disk is not signed, even with SignPath. Tauri signs it only through its synchronous `signCommand`, and SignPath works asynchronously.

Settings read by the workflows (**Settings › Secrets and variables › Actions**):

| Name | Kind | Value |
|---|---|---|
| `SIGNPATH_API_TOKEN` | Secret | API token of a SignPath CI user that may submit to the project |
| `SIGNPATH_ORGANIZATION_ID` | Variable | SignPath organization ID |
| `SIGNPATH_PROJECT_SLUG` | Variable | SignPath project slug |
| `SIGNPATH_SIGNING_POLICY_SLUG` | Variable | Slug of the signing policy that uses the Foundation's release certificate |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | Variable | Slug of the artifact configuration below |

The artifact configuration to create in the SignPath project: the GitHub artifact arrives as a ZIP holding one exe.

```xml
<?xml version="1.0" encoding="utf-8"?>
<artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
  <zip-file>
    <pe-file path="*.exe">
      <authenticode-sign/>
    </pe-file>
  </zip-file>
</artifact-configuration>
```

## What the maintainer has to do

None of this has been done. No account, application, purchase or secret was created for this change.

1. Read the [SignPath Foundation terms](https://signpath.org/terms) and check that PDF Rider meets them: MIT licence, every dependency under an OSI licence, the product name "PDF Rider" and the version identical in every signed file.
2. Turn on multi-factor authentication for every team member, on GitHub and later on SignPath.
3. Add a **Code signing policy** section to the README, which is also the download page, before applying. The terms require the words "Code signing policy" on the home page and the download page. A draft is below.
4. Apply at [signpath.org/apply](https://signpath.org/apply) and wait for acceptance; SignPath decides.
5. Once accepted, in SignPath:
   - install the SignPath GitHub App on `pleymor/Pdf-Rider`;
   - link the predefined GitHub.com trusted build system to the project;
   - create the artifact configuration above;
   - create a CI user with submitter rights on the release signing policy, and an API token for it.
6. In GitHub, add the secret `SIGNPATH_API_TOKEN` and the variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG` and `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`.
7. Release as usual. Approve the two signing requests in SignPath while the run waits: the app exe first, then the installer. Check the run's **Code signing** summary.
8. Then update the README's download notes: drop "not code-signed yet" and say who signs. Keep the Store as the main link until SmartScreen stops warning about the signed files, since signing alone does not remove the warning at first.

Draft of the README section (step 3), to adapt to the roles SignPath accepts for a one-person team:

```markdown
## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Committers and reviewers: [Pleymor](https://github.com/pleymor)
- Approvers: [Pleymor](https://github.com/pleymor)

Only files built by this repository's GitHub Actions release workflows from its own source are signed, and each release is approved by hand.

Privacy: this program makes no network requests of its own and will not transfer any information to other networked systems.
```

Still to confirm with SignPath before step 4:

- whether one person may hold the author, reviewer and approver roles;
- the exact wording they want in the privacy statement.
