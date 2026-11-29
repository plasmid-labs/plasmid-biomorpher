# BioMorph 3D

Interactive, real-time WebGL studio for **parametric human anatomy sculpting**, **multilayer skin rendering**
(6-Gaussian multipole SSS, Kelemen/Szirmay-Kalos specular, Voronoi dermal pores), **viscoelastic soft-body
tissue simulation** and **surface bio-fluid hydrodynamics**. Built on Three.js r128, Tone.js and Tailwind CSS.

## Live site (GitHub Pages)

| URL | Version | Status |
| :--- | :--- | :--- |
| `https://<owner>.github.io/plasmid-biomorpher/` | **v3.7** | Main studio: bilateral symmetry, centred camera + X offset, multi-mesh `.OBJ`/`.JSON` + Settings Shelf, continuous bio-fluid flow. Review closed in [`docs/REVIEW_v3.7.md`](docs/REVIEW_v3.7.md). |
| `https://<owner>.github.io/plasmid-biomorpher/v3.3/` | **v3.3** | Previous stable baseline |

`/v3.7/` redirects to the root for old links.

### Enabling Pages (one-time)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Merge to `main` (or run the *Build & deploy to GitHub Pages* workflow manually from the **Actions** tab).

## Local development

```bash
npm install
npm run dev        # http://localhost:5173/ (v3.7)  and  /v3.3/
npm run build      # static site in dist/
npm run preview    # serve dist/
npm run typecheck && npm test
npm run smoke      # headless Chromium check of dist/ (needs Playwright + Chromium)
```

No CDN is needed at runtime: `three@0.128.0` and `tone@14.8.49` are installed from npm and copied to
`public/vendor/`, and Tailwind is compiled at build time (the prototypes used the Tailwind Play CDN).
Only the Inter / JetBrains Mono web fonts load from Google Fonts.

## Repository layout

```text
index.html            v3.7 studio (site root)
v3.3/index.html       v3.3 previous stable studio
v3.7/index.html       redirect to the root for old links
legacy/               verbatim, never-edited archives of every prototype received
docs/REPO_BOOTSTRAP.md  full project context, research sources and phased modularisation plan
docs/PHASE2_PLAN.md   slice-by-slice plan for the modular TypeScript port
docs/wiki/            wiki: theory, findings and sources (start at docs/wiki/Home.md)
docs/PROVENANCE.md    where each file came from + licensing boundary
AGENTS.md             engineering rules & guardrails for humans and coding agents
scripts/              vendor copy + headless smoke test
tests/                Vitest integrity gates for the pages
```

## Roadmap

See [`docs/REPO_BOOTSTRAP.md`](docs/REPO_BOOTSTRAP.md) §5: modular TypeScript port of v3.3 (Phase 2),
clean v3.4–v3.7 integration (Phases 3–4), geometry/serializer unit tests (Phase 5), then glTF export,
CC0 morph targets and an MCP control surface (Milestone 2).

## License

Apache-2.0 — see [`LICENSE`](LICENSE) and the clean-room asset policy in [`docs/PROVENANCE.md`](docs/PROVENANCE.md).
