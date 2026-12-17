"""Checks the signatures of the PDFs in a folder with OpenSSL (see certsign-verify.sh)."""
import pathlib, re, subprocess, sys, tempfile

folder, fixtures = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
failed = False

def check(ok, what):
    global failed
    failed |= not ok
    print(f"{'PASS' if ok else 'FAIL'} {what}")

with tempfile.TemporaryDirectory() as tmp:
    tmp = pathlib.Path(tmp)
    # The test certificates, as trust anchors (public parts only)
    anchors = tmp / "anchors.crt"
    with anchors.open("wb") as f:
        for pfx in sorted(fixtures.glob("*.pfx")):
            f.write(subprocess.run(["openssl", "pkcs12", "-in", str(pfx), "-nokeys", "-clcerts", "-passin", "pass:rider-sign"],
                                   capture_output=True, check=True).stdout)
    files = sorted(folder.glob("signed-*.pdf"))
    check(len(files) >= 7, f"{len(files)} signed samples")
    for pdf in files:
        data = pdf.read_bytes()
        ranges = [tuple(map(int, m.groups())) for m in re.finditer(rb"/ByteRange \[(\d+) (\d+) (\d+) (\d+) *\]", data)]
        check(len(ranges) == (2 if "twice" in pdf.name else 1), f"{pdf.name}: {len(ranges)} signature(s)")
        for i, (a0, a1, b0, b1) in enumerate(ranges):
            last = i == len(ranges) - 1
            check(a0 == 0 and data[a1:a1 + 1] == b"<" and data[b0 - 1:b0] == b">", f"{pdf.name} #{i + 1}: the range leaves out /Contents only")
            check((b0 + b1 == len(data)) == last, f"{pdf.name} #{i + 1}: covers the whole file: {b0 + b1 == len(data)}")
            cms = bytes.fromhex(data[a1 + 1:b0 - 1].decode())
            # Cut the zero padding at the end of the DER
            n = cms[1]
            length = (int.from_bytes(cms[2:2 + (n & 0x7F)], "big") + 2 + (n & 0x7F)) if n & 0x80 else n + 2
            (tmp / "sig.der").write_bytes(cms[:length])
            (tmp / "content.bin").write_bytes(data[a0:a0 + a1] + data[b0:b0 + b1])
            r = subprocess.run(["openssl", "cms", "-verify", "-binary", "-inform", "DER", "-in", str(tmp / "sig.der"),
                                "-content", str(tmp / "content.bin"), "-CAfile", str(anchors), "-purpose", "any", "-out", "/dev/null"],
                               capture_output=True, text=True)
            check(r.returncode == 0, f"{pdf.name} #{i + 1}: OpenSSL verifies the CMS {r.stderr.strip()}")
            dump = subprocess.run(["openssl", "cms", "-cmsout", "-print", "-inform", "DER", "-in", str(tmp / "sig.der")],
                                  capture_output=True, text=True).stdout
            check("sha256" in dump, f"{pdf.name} #{i + 1}: SHA-256")
            check("id-smime-aa-signingCertificateV2" in dump or "1.2.840.113549.1.9.16.2.47" in dump, f"{pdf.name} #{i + 1}: signing-certificate-v2")
            # Tampering one covered byte breaks it
            content = bytearray(data[a0:a0 + a1] + data[b0:b0 + b1])
            content[20] ^= 1
            (tmp / "content.bin").write_bytes(bytes(content))
            r = subprocess.run(["openssl", "cms", "-verify", "-binary", "-inform", "DER", "-in", str(tmp / "sig.der"),
                                "-content", str(tmp / "content.bin"), "-CAfile", str(anchors), "-purpose", "any", "-out", "/dev/null"],
                               capture_output=True, text=True)
            check(r.returncode != 0, f"{pdf.name} #{i + 1}: a changed byte fails")
sys.exit(1 if failed else 0)
