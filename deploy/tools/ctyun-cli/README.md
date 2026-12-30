# Vendored Tianyi Cloud CLI binaries

`deploy/Dockerfile.server` installs two Tianyi Cloud CLI binaries required by the
cloud-worker operations scripts:

- `/usr/local/bin/ctyun-cli` — v0.1.1
- `/usr/local/bin/ctyun-rental-cli` — v0.3.0

The upstream download endpoint (`huabei-2.zos.ctyun.cn`) has returned
`403 AccessDenied` for these public objects, which blocks server image builds in
CI and production. The official linux-amd64 binaries are therefore vendored here
as gzip files (`gzip -9 -n`) and installed from the build context. The Dockerfile
verifies the SHA-256 of each decompressed binary before installing it.

## Provenance

| File | Installed binary | Decompressed SHA-256 | Official source tarball SHA-256 |
| --- | --- | --- | --- |
| `ctyun-cli-v0.1.1-linux-amd64.gz` | `/usr/local/bin/ctyun-cli` (v0.1.1) | `6e724df4fb575ab6135152693a3b0be33729d638470cb17b6f6804cf6149f504` | `93272c3fd377a6f642a89cb326fa2f4a3d2fab7dfc9587e49906527230b767fa` |
| `ctyun-cli-v0.3.0-linux-amd64.gz` | `/usr/local/bin/ctyun-rental-cli` (v0.3.0) | `3680a4698192687f35376aba8638eb1c2851f94e794359e6f024c53f23c65d07` | `235427105cdf8699cf569a7583f2bdca6e5797caf86c4be72e8afdeb8a4c5b58` |

The gzip files were exported from the production server container built from
those official setup tarballs. Their decompressed SHA-256 values are pinned in
`deploy/Dockerfile.server`; the original tarball hashes are recorded above for
provenance.

## Updating

1. Download the official setup tarball and verify its SHA-256.
2. Extract `ctyun-cli` from the tarball.
3. Compress deterministically: `gzip -9 -n -c ctyun-cli > deploy/tools/ctyun-cli/<new-file>.gz`.
4. Update the matching `COPY` path and `*_BINARY_SHA256` build arguments in
   `deploy/Dockerfile.server`, plus this table.
5. Build the server image to verify the SHA-256 checks and `version` commands.
