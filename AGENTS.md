# Project Rules

## Versioning & Release Policy

### Single Source of Truth
- `package.json` (`version`) is the single source of truth for the application version.
- Build metadata (`+b<buildNumber>.<gitSha>`) and `/version.json` are generated automatically at build time by `vite.config.ts` and GitHub Actions.
- **Never** hardcode release version strings (e.g., `'1.2.0'`) inside `src/`. Use `APP_VERSION_INFO` from `src/utils/version.ts` (with `'0.0.0-dev'` only as a non-Vite fallback).

### When to Bump Versions
- **Release-time only**: Do **NOT** bump `package.json` or manually edit `CHANGELOG.md` during normal feature/fix development or on feature branches.
- Version bumps are applied only at release time by merging the automated **Release Please** PR on `main` (or by running `npm run release` locally when doing a manual release).

### Semantic Versioning Criteria (User-Perceived Value First)
Judge version levels strictly by **user-perceived functional capability**, not by internal code churn:

- **MAJOR (`X.0.0`, e.g., `2.0.0`)**:
  - Reserved for a **major leap in user-facing product capability** that users clearly feel as a next-generation upgrade (e.g., adding a brand-new core practice mode such as sentence-making in the Live speaking exam).
  - Large internal refactors, architecture rewrites, or even major UI redesigns without a generational jump in core features do **NOT** qualify as MAJOR.
  - Because `MAJOR` is an explicit product decision, **never** use `!` (e.g., `feat!:`) or `BREAKING CHANGE:` in commits unless the user explicitly approves a MAJOR release. To trigger a MAJOR release intentionally with Release Please, use a `Release-As: X.0.0` commit footer after user confirmation.

- **MINOR (`x.Y.0`, e.g., `1.3.0`)**:
  - New user-facing features, UI/UX redesigns or streamlining, workflow improvements, settings additions, or substantial internal upgrades that enhance existing capabilities (`feat:` commits).

- **PATCH (`x.y.Z`, e.g., `1.3.1`)**:
  - Bug fixes, small copy/layout adjustments, performance improvements, and dependency or stability fixes (`fix:`, `perf:` commits).

### Commit Message Convention (Conventional Commits)
All commits MUST follow Conventional Commits so Release Please calculates the next version and generates `CHANGELOG.md` accurately:
- `feat:` / `feat(<scope>):` — New feature or meaningful UI/UX improvement → triggers **MINOR**
- `fix:` / `fix(<scope>):` — Bug fix or behavioral correction → triggers **PATCH**
- `perf:` — Performance optimization → triggers **PATCH**
- `refactor:`, `style:`, `docs:`, `test:`, `chore:` — Internal maintenance (does not bump version by itself)

### Agent Checklist on Every Change
1. Do not bump `package.json` or `CHANGELOG.md` while implementing features or fixes.
2. Never add `!:` or `BREAKING CHANGE:` to commit messages unless the user explicitly confirms a MAJOR version bump.
3. When preparing commits or finishing a branch, use an accurate Conventional Commit prefix aligned with the criteria above (and mention if the change qualifies for a `Release-As: X.0.0` MAJOR candidate so the user can decide).
