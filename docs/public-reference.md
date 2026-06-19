# Public reference branch

This branch is a **sanitized** copy of investors-mcp for candidate reference work on the [X Engagement Reply Agent](https://github.com/prismteam-ai/x-engagement-reply-agent).

**Public fork:** https://github.com/prismteam-ai/investors-mcp  
Candidates should clone that repo (default branch `main`). It is published from this branch via `./scripts/publish-public-fork.sh`.

## What is included

- Application source code and DB migrations
- [`docs/reference-architecture.md`](./reference-architecture.md)
- Example config and prompt shapes under [`examples/public-reference/`](../examples/public-reference/)
- Stub data files required for TypeScript imports (no production watchlists or reports)

## What is excluded

- `data/scraping/` — scraped X content
- `data/reports/` — operational reports (stub ingestion report only)
- Internal author profiles (`lib/investors/authorProfiles.ts` is empty on this branch)
- Production `data/config/author-x-handles.json` (stub only)

## Regenerate this branch from `master`

```bash
./scripts/prepare-public-reference-branch.sh
git push -u origin public-reference --force-with-lease
```

Only run the push after reviewing the diff. Never force-push without `--force-with-lease`.

## Publish the public fork

From `master` (after regenerating this branch):

```bash
./scripts/publish-public-fork.sh
```

This creates or updates https://github.com/prismteam-ai/investors-mcp with `public-reference` pushed as `main`.
