# KaTeX provenance

KaTeX draws the math in chat replies, agents' replies, reports, document previews and PDFs.

- Package: `katex` version `0.19.1` from the npm registry (`npm pack katex@0.19.1`).
- Integrity of the package file: `sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==`,
  the same as `npm view katex@0.19.1 dist.integrity`.
- Files copied unchanged from the package: `dist/katex.min.js`, `dist/katex.min.css`, `dist/fonts/*.woff2` and
  `LICENSE` (MIT). The `.woff` and `.ttf` fonts are left out: the app's Chromium uses the `.woff2` files, which the
  style sheet lists first.

To update: `npm pack katex@<version>`, compare the integrity with `npm view`, copy the same files, and update this
note and the version in the test `apps/desktop/src/ui/math.test.mjs`.
