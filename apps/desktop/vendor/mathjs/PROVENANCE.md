# math.js provenance

Reads the formulas in function graphs and 3D surfaces (ui/visuals), with no `eval`. Loaded only when a reply contains such a block.

- Package: `mathjs` version `15.3.0` from the npm registry (`npm pack mathjs@15.3.0`).
- Integrity of the package file: `sha512-btNnlM9hAaxg02qO6om/PxVHLHmI9r3xGoORaUQmMIxJ6JbmG54UFnZYh//ThofM/pHvbqDA+f5LaA6QSNO1hg==`,
  the same as `npm view mathjs@15.3.0 dist.integrity`.
- Files copied unchanged from the package: `lib/browser/math.js` (saved as `math.min.js`), `lib/browser/math.js.LICENSE.txt` (saved as `THIRD-PARTY-LICENSES.txt`) and `LICENSE` (Apache-2.0).
- The app builds a limited instance: `import`, `createUnit`, `evaluate`, `parse`, `simplify`, `derivative` and `resolve` are switched off. Each formula is first checked against the variables and functions the block allows.

To update: `npm pack mathjs@<version>`, compare the integrity with `npm view`, copy the same files, and update this
note and the version in the test `apps/desktop/src/ui/visuals.test.mjs`.
