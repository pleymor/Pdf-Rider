# Test certificates

`signer-rsa.pfx` (RSA 2048) and `signer-ecdsa.pfx` (ECDSA P-256) are self-signed
certificates made for the tests only ("PDF Rider Test Signer", password
`rider-sign`). They sign nothing real and no PC trusts them: a signature made
with them checks out as intact, from a signer this PC does not trust.

Made with OpenSSL:

    openssl req -x509 -newkey rsa:2048 -nodes -keyout k -out c.crt -days 36500 \
      -subj "/CN=PDF Rider Test Signer/O=PDF Rider tests" \
      -addext "keyUsage=critical,digitalSignature,nonRepudiation"
    openssl pkcs12 -export -in c.crt -inkey k -out signer-rsa.pfx -passout pass:rider-sign \
      -name "PDF Rider Test Signer" -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1

(the ECDSA one with `-newkey ec -pkeyopt ec_paramgen_curve:P-256`).
