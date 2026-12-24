#!/usr/bin/env bash
set -euo pipefail

test "${CI_REPO:-}" = Luwei-Soft-House/mailflare
test "${CI_PIPELINE_EVENT:-}" = manual
test "${CI_COMMIT_REF:-}" = refs/heads/main
sha="${CI_COMMIT_SHA:?}"
test "${MAILFLARE_DEPLOY_SHA:-}" = "$sha" || {
  echo 'Informe o SHA completo aprovado em MAILFLARE_DEPLOY_SHA.'
  exit 1
}
test "$(git rev-parse HEAD)" = "$sha"
test "$(git ls-remote --exit-code https://github.com/Luwei-Soft-House/mailflare.git refs/heads/main | cut -f1)" = "$sha"
