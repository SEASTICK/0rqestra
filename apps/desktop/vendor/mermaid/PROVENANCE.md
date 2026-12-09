# Mermaid provenance

Flowcharts and process diagrams in replies (ui/visuals). Loaded only when a reply contains such a block.

- Package: `mermaid` version `12.4.1` from the npm registry (`npm pack mermaid@12.4.1`).
- Integrity of the package file: `sha512-8uCLCSeow+N6CrNzAB54lbNFipC1DOPXZeOTeSlfvJaNUohg0A9eebmJNxs4Ik/OyEDqmF2thvyCzkwkmNnTtg==`,
  the same as `npm view mermaid@12.4.1 dist.integrity`.
- Files copied unchanged from the package: `dist/mermaid.min.js` and `LICENSE` (MIT).
- Used with `securityLevel: "strict"` and no HTML labels. The drawing is shown as an image. Its `Function("return this")` calls are fallbacks for environments without `self`, never reached in a browser.

To update: `npm pack mermaid@<version>`, compare the integrity with `npm view`, copy the same files, and update this
note and the version in the test `apps/desktop/src/ui/visuals.test.mjs`.
