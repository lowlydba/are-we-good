![are-we-good: job and matrix statuses rolled up into one pass/fail check](assets/hero.png)

[![CI](https://github.com/lowlydba/are-we-good/actions/workflows/ci.yml/badge.svg)](https://github.com/lowlydba/are-we-good/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/lowlydba/are-we-good/badge)](https://scorecard.dev/viewer/?uri=github.com/lowlydba/are-we-good)
[![immutable release ruleset](https://img.shields.io/badge/immutable%20tags-active-green?logo=github)](https://github.com/lowlydba/are-we-good/rules/14655229)
[![sustainable-npm](https://img.shields.io/badge/sustainable--npm-🌱-blue?style=flat)](https://github.com/lowlydba/sustainable-npm)

Aggregates multiple job and matrix statuses into a single pass/fail status check.

- 🔒 single dependency (GitHub's `@actions/core` package)
- 📌 immutable releases — tags are locked via [repository rulesets](https://github.com/lowlydba/are-we-good/rules)

## Usage

Add a final job that depends on your CI jobs, runs `if: always()`, and passes `jobs: ${{ toJSON(needs) }}`.

```yaml
jobs:
  test:
    strategy:
      matrix:
        node: [22, 24]
    runs-on: ubuntu-slim
    steps:
      - run: npm test

  are-we-good:
    runs-on: ubuntu-slim
    needs: [test]
    if: always()
    steps:
      - uses: lowlydba/are-we-good@375b418aa07a163e0614537a3fa5c51e53a757e9 # v1.0.0
        with:
          jobs: ${{ toJSON(needs) }}
```

Require the `are-we-good` check in branch protection. It stays the same as jobs and matrix dimensions change.

## Allowlists

```yaml
with:
  jobs: ${{ toJSON(needs) }}
  allowed-to-fail: lint
  allowed-to-cancel: lint
  allowed-to-skip: docs-only-job
```

Every job may be skipped by default. Setting `allowed-to-skip` limits skips to the listed jobs.

## Uniquely-named check run

The native check is named after the job, so same-named jobs in two workflows share one required check, satisfied when _either_ succeeds. To get a check per workflow, named `"<workflow name> / are-we-good"`, enable `create-check-run`:

```yaml
permissions:
  checks: write

jobs:
  are-we-good:
    runs-on: ubuntu-slim
    needs: [test]
    if: always()
    steps:
      - uses: lowlydba/are-we-good@375b418aa07a163e0614537a3fa5c51e53a757e9 # v1.0.0
        with:
          jobs: ${{ toJSON(needs) }}
          create-check-run: "true"
```

Then require the created check (e.g. `"CI / are-we-good"`) instead of the job-level one.

## Inputs

| Input                | Required | Default               | Description                                                                                                         |
| -------------------- | -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `jobs`               | yes      | —                     | JSON string of job results. Pass `${{ toJSON(needs) }}` from the calling workflow.                                  |
| `allowed-to-skip`    | no       | `""`                  | Comma-separated job names whose `skipped` result is acceptable. Empty = all jobs may be skipped (wildcard).         |
| `allowed-to-cancel`  | no       | `""`                  | Comma-separated job names whose `cancelled` result is acceptable.                                                   |
| `allowed-to-fail`    | no       | `""`                  | Comma-separated job names whose `failure` result is acceptable.                                                     |
| `summary`            | no       | `true`                | Set to `false` to disable the markdown step summary table.                                                          |
| `notify-ubuntu-slim` | no       | `true`                | Set to `false` to disable the notice recommending [`ubuntu-slim`](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) on `ubuntu-latest`. |
| `create-check-run`   | no       | `false`               | Set to `true` to create a uniquely-named check run via the Checks API. Requires `github-token` and `checks: write`. |
| `check-name`         | no       | `""`                  | Overrides the default `"<workflow name> / are-we-good"` name used when `create-check-run` is enabled.               |
| `github-token`       | no       | `${{ github.token }}` | Token used to create the check run when `create-check-run` is enabled. Requires `checks: write`.                    |

## Outputs

| Key           | Value                      |
| ------------- | -------------------------- |
| `result`      | `"success"` \| `"failure"` |
| `are-we-good` | `"true"` \| `"false"`      |

## Decision table

| Result      | Default behavior   | Override input      |
| ----------- | ------------------ | ------------------- |
| `success`   | ✅ always ok       | n/a                 |
| `skipped`   | ✅ ok for all jobs | `allowed-to-skip`   |
| `cancelled` | ❌ fails           | `allowed-to-cancel` |
| `failure`   | ❌ fails           | `allowed-to-fail`   |

## Output

Each run writes a step summary table and prints the result to the log. [Runner debug logging](https://docs.github.com/en/actions/monitoring-and-troubleshooting-workflows/enabling-debug-logging) adds per-job decisions.

![log output screenshot](assets/log-output-screenshot.png)

## Related

- [are-we-changed](https://github.com/lowlysre/are-we-changed) reports the files a push, pull request, or merge group changed, filtered by glob patterns, with zero runtime dependencies and no build step.
