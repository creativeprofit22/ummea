# Fonts

- Seven OFL families from https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl, one folder each with its own `OFL.txt` (SIL Open Font License 1.1).
- `manifest.json` pins every font file's family and SHA-256; the render refuses to start if a file is missing or its hash differs.
- To change the set, replace the files and regenerate the hashes in the manifest.
