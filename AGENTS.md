# BimmerVision release instructions

## MGU Store publication

**For every Store release, update the shared `catalog.json` asset on the existing [`catalog` release](https://github.com/Hexphase/BimmerVision/releases/tag/catalog).** Publishing a versioned release and pushing `main` leave this asset unchanged. This is why iDrive still offered 0.2.149 after GitHub showed 0.2.155.

1. Generate the repository's shared `catalog.json` with `node scripts/store-catalog.js <stable-dir> <diagnostics-dir> <id8-dir>` using the exact release assets. Preserve all channels, including the ARM64 check. Each versioned release has its own narrower catalog.
2. Publish the versioned packages and push the matching catalog and checksums to `main`. Verify the referenced downloads, sizes, SHA-256 hashes and companion versions.
3. Upload the shared catalog under a temporary asset name on the `catalog` release and verify its digest. Rename the old `catalog.json` to a unique backup name, then rename the verified upload to `catalog.json`. Restore the backup if the switch fails. Keep the stable iDrive 7 release marked Latest.
4. Before reporting success, run these checks from the repository root with the three release directories set. Both comparisons must exit successfully. The second fetches the public URL used by iDrive.

```sh
node scripts/store-catalog.js "$STABLE_DIR" "$DIAGNOSTICS_DIR" "$ID8_DIR" | cmp catalog.json -
curl -fsSL https://github.com/Hexphase/BimmerVision/releases/download/catalog/catalog.json | cmp catalog.json -
```

If iDrive lists an older version, check that public URL first. Once it serves the expected app and recorder versions, refresh the Releases source in MGU Store.
