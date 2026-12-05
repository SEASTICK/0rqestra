# DOMPurify provenance

Cleans SVG teaching figures before they are shown (ui/visuals). Loaded only when a reply contains such a block.

- Package: `dompurify` version `3.5.1` from the npm registry (`npm pack dompurify@3.5.1`).
- Integrity of the package file: `sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==`,
  the same as `npm view dompurify@3.5.1 dist.integrity`.
- Files copied unchanged from the package: `dist/purify.min.js` and `LICENSE` (MPL-2.0 or Apache-2.0).
- The cleaned SVG is shown as `<img src="data:image/svg+xml">`, so even a missed element could not run a script or load anything.

To update: `npm pack dompurify@<version>`, compare the integrity with `npm view`, copy the same files, and update this
note and the version in the test `apps/desktop/src/ui/visuals.test.mjs`.
