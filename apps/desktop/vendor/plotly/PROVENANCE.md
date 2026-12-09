# Plotly.js (strict build) provenance

Charts, function graphs with sliders and rotatable 3D surfaces in replies (ui/visuals). Loaded only when a reply contains such a block.

- Package: `plotly.js-strict-dist-min` version `4.3.1` from the npm registry (`npm pack plotly.js-strict-dist-min@4.3.1`).
- Integrity of the package file: `sha512-OQmpj31UnTDakCHLa/QAuTcwlLMqtirJS6byQK7GIHS2YfM1jphWO1I9uZFF1WFKhmvN+iGkdYHJ0NggJ2moxA==`,
  the same as `npm view plotly.js-strict-dist-min@4.3.1 dist.integrity`.
- Files copied unchanged from the package: `plotly-strict.min.js` and `LICENSE` (MIT).
- The strict build works under the app's Content Security Policy without `eval`. Its one `new Function` is a fallback for environments without `globalThis`, which a browser never reaches.

To update: `npm pack plotly.js-strict-dist-min@<version>`, compare the integrity with `npm view`, copy the same files, and update this
note and the version in the test `apps/desktop/src/ui/visuals.test.mjs`.
