# winget manifest (Pleymor.PDFRider)

`manifests/p/Pleymor/PDFRider/1.0.1/` is the manifest first submitted to
[microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs), laid out as it is there. Once that
pull request is merged, `winget install Pleymor.PDFRider` installs the NSIS setup of the GitHub
release.

The installer: Tauri's NSIS setup (`InstallerType: nullsoft`, silent with `/S`), installed for the
current user (`Scope: user`, Tauri's default `installMode`), registered in Apps & Features as
*PDF Rider* by *Pleymor* (`ProductCode: PDF Rider`, the uninstall key Tauri writes). It installs
WebView2 when it is missing (Tauri's default `downloadBootstrapper`), so it needs Windows 10 or later.

New versions are not edited here: the release workflows run `scripts/winget/winget-update.ps1`,
which takes the manifest of the previous version from winget-pkgs (see *Releasing* in the
repository README). This copy is the reference for a manifest rebuilt by hand.

Check a manifest on Windows:

```powershell
winget validate --manifest packaging\winget\manifests\p\Pleymor\PDFRider\1.0.1
# In Windows Sandbox, from a clone of winget-pkgs:
.\Tools\SandboxTest.ps1 <path to the manifest folder>
```
