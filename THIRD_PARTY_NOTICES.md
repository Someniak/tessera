# Third-party notices

Tessera bundles the following open-source packages. Their licences apply to the
bundled code, not to Tessera itself.

| Package | Licence | Use |
|---|---|---|
| [`@aiden0z/pptx-renderer`](https://github.com/aiden0z/pptx-renderer) | Apache-2.0 | Browser preview rendering of imported slides |
| [`echarts`](https://github.com/apache/echarts) (via the renderer) | Apache-2.0 | Charts inside rendered previews |
| [`jszip`](https://github.com/Stuk/jszip) | MIT | Reading and writing `.pptx` packages |
| [`react`](https://github.com/facebook/react), [`react-dom`](https://github.com/facebook/react) | MIT | UI runtime |
| [Syne](https://gitlab.com/bonjour-monde/fonderie/syne-typeface) | SIL OFL 1.1 | Brand tagline typeface |

No preview or export work is sent to a server. Rendering is pure JavaScript and
DOM; the WASM and native variants of the renderer are deliberately not used.
