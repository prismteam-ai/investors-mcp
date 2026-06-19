#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Working tree must be clean before running. Commit or stash changes on master first."
  exit 1
fi

CURRENT_BRANCH="$(git branch --show-current)"
if [[ "$CURRENT_BRANCH" != "master" ]]; then
  echo "Checkout master before running this script."
  exit 1
fi

echo "Creating public-reference branch from master..."
git branch -D public-reference 2>/dev/null || true
git checkout -b public-reference

echo "Removing sensitive paths..."
git rm -rf data/scraping data/reports tmp 2>/dev/null || true
git rm -f data/config/author-x-handles.json 2>/dev/null || true

mkdir -p data/reports data/config
cp examples/public-reference/data/ingestion-report.stub.json data/reports/ingestion-report.json
cp examples/public-reference/data/author-x-handles.stub.json data/config/author-x-handles.json
git add data/reports/ingestion-report.json data/config/author-x-handles.json

cat > lib/investors/authorProfiles.ts << 'EOF'
/**
 * Public reference branch: internal author profiles are excluded.
 * The MCP server returns an empty profile map on this branch.
 */
export const authorProfiles: Record<string, string> = {};
EOF
git add lib/investors/authorProfiles.ts

cat > README.public-fork.md << 'EOF'
> **Public reference fork** — sanitized copy of Elephant's internal investors-mcp for [X Engagement Reply Agent](https://github.com/prismteam-ai/x-engagement-reply-agent) candidates. Operational watchlists, scraped data, and internal profiles are excluded. See [docs/public-reference.md](docs/public-reference.md).

EOF
cat README.public-fork.md README.md > README.combined.md
mv README.combined.md README.md
rm README.public-fork.md
git add README.md

git add docs/reference-architecture.md docs/public-reference.md examples/public-reference/

git commit -m "$(cat <<'EOF'
Add sanitized public-reference branch for candidate use

Removes scraping data, operational reports, and internal author profiles.
Adds reference docs, example configs/prompts, and stub data for imports.
EOF
)" || echo "Nothing new to commit on public-reference."

git checkout master
echo "Done. Review with: git diff master..public-reference --stat"
echo "Push with: git push -u origin public-reference"
