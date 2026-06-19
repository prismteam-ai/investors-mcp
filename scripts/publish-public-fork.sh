#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PUBLIC_ORG="${PUBLIC_FORK_ORG:-prismteam-ai}"
PUBLIC_REPO="${PUBLIC_FORK_REPO:-investors-mcp}"
PUBLIC_REMOTE="${PUBLIC_FORK_REMOTE:-public-fork}"
PUBLIC_URL="https://github.com/${PUBLIC_ORG}/${PUBLIC_REPO}.git"

if ! git show-ref --verify --quiet refs/heads/public-reference; then
  echo "Missing local public-reference branch. Run ./scripts/prepare-public-reference-branch.sh first."
  exit 1
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Working tree must be clean before publishing."
  exit 1
fi

gh_token="$(
  git credential fill <<EOF | awk -F= '/^password=/ { print $2; exit }'
protocol=https
host=github.com

EOF
)"

if [[ -z "${gh_token}" ]]; then
  echo "No GitHub credentials found. Configure git credential helper or set GITHUB_TOKEN."
  exit 1
fi

create_repo() {
  curl -sf -X POST \
    -H "Authorization: Bearer ${gh_token}" \
    -H "Accept: application/vnd.github+json" \
    "https://api.github.com/orgs/${PUBLIC_ORG}/repos" \
    -d "{\"name\":\"${PUBLIC_REPO}\",\"description\":\"Sanitized public reference fork of investors-mcp for X Engagement Reply Agent candidates\",\"private\":false,\"auto_init\":false}" \
    >/dev/null
}

if ! git remote get-url "${PUBLIC_REMOTE}" >/dev/null 2>&1; then
  git remote add "${PUBLIC_REMOTE}" "${PUBLIC_URL}"
else
  git remote set-url "${PUBLIC_REMOTE}" "${PUBLIC_URL}"
fi

if ! git ls-remote "${PUBLIC_REMOTE}" HEAD >/dev/null 2>&1; then
  echo "Creating public repo ${PUBLIC_ORG}/${PUBLIC_REPO}..."
  if ! create_repo; then
    echo "Repo create failed (it may already exist under another visibility). Continuing to push..."
  fi
fi

echo "Pushing public-reference branch to ${PUBLIC_URL} (main)..."
git push "${PUBLIC_REMOTE}" public-reference:main --force-with-lease

echo "Published: https://github.com/${PUBLIC_ORG}/${PUBLIC_REPO}"
