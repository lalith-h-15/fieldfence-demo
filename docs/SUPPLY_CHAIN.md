# Supply-chain notes

| Check | Command | What it shows | What it does NOT show |
|---|---|---|---|
| Lockfile integrity | `npm run check:lock` (also a step in `npm run verify`) | Every third-party package is pinned with an integrity hash and resolves from registry.npmjs.org; no git/http/tarball sources. | That the packages are free of vulnerabilities or malice. |
| SBOM | `npm run sbom` → `sbom/fieldfence.cdx.json` | CycloneDX 1.5 list of the installed dependency tree (197 components on the generating Linux machine; 190 list a licence). | Platform-specific optional packages for other OSes may differ. No vulnerability scan was run. |
| Reproducible dashboard build | `npm run check:repro` | Two clean dashboard builds on one machine produce byte-identical output. | Cross-machine or cross-Node-version reproducibility (not tested). The backend bundle and release signing are not covered. |

Release signing is not done: there is no signing key in this project.
