# Agent notes

Before working in this repo or deploying, read **`docs/runbook.md`** — it
documents the environment (WSL + OMV server), the deploy flow, verification
recipes, and the environment-specific gotchas (localhost vs 127.0.0.1, Docker
volume vs local DB, CDP testing rules). `README.md` is viewer-first.

House rules:
- Machine-specific *values* stay out of git: they live in `deploy.env` and
  `ssh-creds.txt` (both gitignored; `deploy.env.example` is the tracked
  template). The runbook and AGENTS.md are tracked — they describe how
  things work and reference `deploy.env` for this machine's targets.
- Commits follow `type(scope): subject`:
  - `type` is `feat` or `fix` (others like `docs:`/`refactor:` when they fit);
  - `scope` is the area touched — `viewer` for the app, `tools` for the
    grabber/repair scripts;
  - the subject names the feature/fix, stays under 100 characters, and
    carries no em-dash detail clause (no stage/phase prefixes like
    "stage N of the search DB");
  - all detail — the why, the behavior it fixes, how it works — lives in
    the commit body (one blank line after the subject);
- Commit before deploying — `./deploy.sh` pushes `origin`, and everything after
  that is downstream of git: CI builds the images from the pushed commit and the
  server's deployer container pulls them. Work sitting only in the local tree
  never ships.
- When an agent commits finished work, deploy it right away with `./deploy.sh` —
  don't leave commits pending a deploy decision or batch them up. It waits for
  CI to publish that commit's images (a red run aborts the deploy, and the gate
  lives on the server as "the `:<sha>` tags exist") and then converges the box.
  `--no-push` converges to whatever is already on `origin` — use it when the
  deploy is explicitly a rebuild-only request. `--local-build` is
  emergency-only: it skips CI and GHCR.
- `docs/search-db.md` is the tracked search-stack design/tracker doc — keep
  machine-specific values (local paths, cache state) out of it.
- Deploys are automatic; releases are not. Cut one at a milestone with
  `task release` (it dispatches `.github/workflows/release.yaml`; the version
  and notes are computed from the commits since the last tag). Versioning is
  minor/patch only — `task release:major` is reserved for a viewer overhaul.
  Don't hand-tag, and never make a release a gate or a deploy trigger: the tag
  is a label on what the deployer already shipped.
- `media/`, `logs/`, `chrome-profile/` never go into git or images.
- When running headless Chrome, only kill the PIDs you spawned.
