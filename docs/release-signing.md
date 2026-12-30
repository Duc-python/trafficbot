# Trafficbot Release Signing & Key Inventory

Trafficbot uses cryptographic keys to protect worker fleet updates and release provenance. The web dashboard is served locally by the controller and has no separate desktop update channel.

## Worker Fleet ECDSA Keys

The Worker fleet verifies its own updates (Control Server to Worker, and GitHub Release to Worker) using an ECDSA `prime256v1` key pair.

- **Public Key (`RELEASE_PUBLIC_KEY`):** Bundled into the worker binary or passed via environment to `ReleaseManager`.
- **Private Key (`RELEASE_PRIVATE_KEY`):** Provided securely to GitHub Actions to run `scripts/sign-release.cjs` when publishing `manifest.json.sig`.

This key is **strictly** responsible for verifying `manifest.json` signatures, ensuring that the worker only downloads and executes SHA-256 artifacts cryptographically signed by the Trafficbot publisher.

For local signing, store keys under the ignored `.local/signing/` directory, with directory permissions `700` and private-key permissions `600`. Never commit or upload the private key; GitHub Actions receives it through secrets.

## GitHub Artifact Attestations

Release workflows use `actions/attest-build-provenance` to issue cryptographically signed SLSA provenance attestations tied to the GitHub Actions OIDC identity. These attestations prove that release artifacts were built by the repository's CI workflows and have not been tampered with after the build.
