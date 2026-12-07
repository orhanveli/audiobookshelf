# Plan 0: GHCR Publishing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish this fork's Docker image to a public GHCR package from GitHub Actions, and publish the current legacy code as `ghcr.io/orhanveli/audiobookshelf:2.38.0`, the rollback target.

**Architecture:** One new workflow on `master` (CI-only change, allowed under the feature freeze). It builds the existing `Dockerfile` with buildx for amd64 + arm64 and pushes to GHCR using the job's `GITHUB_TOKEN`. Upstream's workflows stay as they are (they are gated on `advplyr/audiobookshelf` and never run here).

**Tech Stack:** GitHub Actions, `docker/setup-qemu-action`, `docker/setup-buildx-action`, `docker/login-action`, `docker/metadata-action`, `docker/build-push-action` (current major versions, checked against their READMEs at implementation time).

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.5.1

## Global Constraints
- Registry/image: `ghcr.io/orhanveli/audiobookshelf` (lowercase).
- Platforms: `linux/amd64,linux/arm64`.
- Auth: `GITHUB_TOKEN` only; job permissions `contents: read`, `packages: write`. No PATs, no repo secrets.
- Tags: `vX.Y.Z` → `X.Y.Z` and `X.Y`; newest release → `latest`; push to `master` → `edge`.
- Owner-only: pushing the `v2.38.0` tag, and switching package visibility to public. Ask before each.

## Review Focus
- A push to `master` touching only docs must not build (path filter), but a workflow-file change must.
- A tag that doesn't match `v*.*.*` (e.g. `v2.38.0-rc1`) must not move `latest`.
- Forks of this fork must not try to push (`if: github.repository == 'orhanveli/audiobookshelf'`).
- The workflow must not run on `pull_request` with write permissions.

---

### Task 1: Publishing workflow

**Files:**
- Create: `.github/workflows/ghcr-publish.yml`

- [ ] **Step 1: Write the workflow**
  - Triggers: `push` to `master` (paths: `client/**`, `server/**`, `index.js`, `package.json`, `package-lock.json`, `tsconfig.server.json`, `Dockerfile`, `.github/workflows/ghcr-publish.yml`); `push` of tags `v*.*.*`; `workflow_dispatch`.
  - Job guard: `if: github.repository == 'orhanveli/audiobookshelf'`. Permissions as in Global Constraints. `concurrency: ghcr-${{ github.ref }}`, cancel in progress.
  - `metadata-action` tags: `type=semver,pattern={{version}}`, `type=semver,pattern={{major}}.{{minor}}`, `type=raw,value=edge,enable={{is_default_branch}}`; `latest` auto from semver (default `flavor: latest=auto`), so pre-release tags don't get it.
  - `build-push-action`: `context: .`, `platforms` from constraints, `push: true`, `cache-from/to: type=gha,mode=max`, OCI labels from metadata (`org.opencontainers.image.source` = repo URL so GHCR links the package to the repo).

- [ ] **Step 2: Lint it**

Run: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest -color .github/workflows/ghcr-publish.yml`
Expected: no output, exit 0.

- [ ] **Step 3: Commit, push the branch, open a PR**

```bash
git switch -c chore/ghcr-publish master
git add .github/workflows/ghcr-publish.yml
git commit -m "ci: publish multi-arch image to GHCR"
git push -u origin chore/ghcr-publish
gh pr create --repo orhanveli/audiobookshelf --base master --title "ci: publish multi-arch image to GHCR" --body "..."
```
Merge only with the owner's OK. After merge, the `master` push builds and pushes `:edge`.

- [ ] **Step 4: Verify the `edge` image**

Run: `gh run list --repo orhanveli/audiobookshelf --workflow ghcr-publish.yml --limit 1` → `completed success`.
Run: `docker buildx imagetools inspect ghcr.io/orhanveli/audiobookshelf:edge` → manifest lists `linux/amd64` and `linux/arm64`. (While the package is still private this needs `gh auth token | docker login ghcr.io -u orhanveli --password-stdin`.)

### Task 2: Legacy rollback image `2.38.0` (owner-gated)

- [ ] **Step 1: Ask the owner** to (a) push tag `v2.38.0` on the merge commit that contains the workflow, and (b) set the package to public (GitHub → Packages → audiobookshelf → Package settings → Change visibility). Don't do either without an explicit yes.
- [ ] **Step 2: After the tag build, verify anonymously**

Run: `docker logout ghcr.io; docker pull ghcr.io/orhanveli/audiobookshelf:2.38.0 && docker run --rm -d -p 13378:80 --name abs-238 ghcr.io/orhanveli/audiobookshelf:2.38.0 && sleep 5 && curl -s localhost:13378/audiobookshelf/status; docker rm -f abs-238`
Expected: pull works without login; `/status` JSON contains `"serverVersion":"2.38.0"`. Also confirm the tags `2.38.0`, `2.38` and `latest` exist.
