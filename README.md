# Investors MCP Server

A Next.js-based MCP (Model Context Protocol) server that provides semantic search over investor content using Upstash Vector and Vercel Blob storage.

**Uses `mcp-handler`**

## Features

- **Semantic Search**: Query investor content using natural language via `queryInvestorContent` tool
- **Content Ingestion**: Add new paragraphs via `addInvestorParagraph` tool (authenticated)
- **Author Filtering**: Optionally filter results by investor/author name
- **RAG-Ready**: Returns full document content from Vercel Blob for retrieval-augmented generation
- **Streamable HTTP Transport**: Built for modern MCP clients

## Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/YOUR_USERNAME/investors-mcp)

### Quick Deploy Steps

1. **Deploy the project** to Vercel via the button above or by connecting your repo

2. **Add Upstash Vector** from Vercel Marketplace:
   - Go to your project's **Storage** tab in Vercel dashboard
   - Click **Connect Store** → **Create New** → **Upstash Vector**
   - **Important**: Create an index with **3072 dimensions** (for `text-embedding-3-large`)
   - This automatically sets `UPSTASH_VECTOR_REST_URL` and `UPSTASH_VECTOR_REST_TOKEN`

3. **Add Vercel Blob** storage:
   - In the **Storage** tab, click **Connect Store** → **Create New** → **Blob**
   - This automatically sets `BLOB_READ_WRITE_TOKEN`

4. **Add AI Gateway API Key**:
   - Go to [Vercel AI Gateway](https://vercel.com/dashboard/ai/api-keys) and create an API key
   - In your project's **Settings** → **Environment Variables**, add:
     - `AI_GATEWAY_API_KEY` = your API key

5. **Redeploy** to pick up the new environment variables

## Environment Variables

| Variable | Source | Description |
|----------|--------|-------------|
| `AI_GATEWAY_API_KEY` | [Vercel AI Gateway](https://vercel.com/dashboard/ai/api-keys) | Required for embeddings |
| `UPSTASH_VECTOR_REST_URL` | Vercel Marketplace (auto) | Upstash Vector endpoint |
| `UPSTASH_VECTOR_REST_TOKEN` | Vercel Marketplace (auto) | Upstash Vector auth token |
| `BLOB_READ_WRITE_TOKEN` | Vercel Storage (auto) | Vercel Blob access token |
| `MCP_WRITE_TOKEN` | Self-generated | Optional. Bearer token for write operations (`addInvestorParagraph`) |

### Generating MCP_WRITE_TOKEN

To enable write operations, generate a secure random token:

```bash
# Linux/macOS
openssl rand -hex 32

# Or with Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Add the generated token as `MCP_WRITE_TOKEN` in your Vercel Environment Variables. Clients must include this token in the `Authorization: Bearer <token>` header when calling write tools.

### Index Requirements

Your Upstash Vector index **must be 3072 dimensions** to match `openai/text-embedding-3-large` embeddings.

## Available Tools

### `echo`
Simple echo tool for testing connectivity.

**Parameters:**
- `message` (string, required): Message to echo back

### `queryInvestorContent`
Query relevant investor content using semantic search.

**Parameters:**
- `query` (string, required): The search query to find relevant investor content
- `author` (string, optional): Author name to filter results (e.g., "Paul Graham", "Marc Andreessen")
- `company` (string, optional): Company name to filter results (e.g., "16z", "Y Combinator")
- `topK` (number, optional): Number of results to return (1-20, default: 5)

**Response Structure:**
```json
{
  "query": "what makes a good startup idea?",
  "author": "Paul Graham",
  "authorNormalized": "paulgraham",
  "company": "Y Combinator",
  "topK": 5,
  "matchCount": 3,
  "matches": [
    {
      "id": "essay-123",
      "score": 0.89,
      "key": "investors/paulgraham/essay-123.json",
      "metadata": {
        "blobKey": "investors/paulgraham/essay-123.json",
        "authorNormalized": "paulgraham",
        "company": "Y Combinator",
        "date": "2012-11-01"
      },
      "blob": {
        "title": "How to Get Startup Ideas",
        "content": "...",
        "author": "Paul Graham",
        "company": "Y Combinator",
        "date": "2012-11-01"
      }
    }
  ]
}
```

### `addInvestorParagraph`
Add a new investor paragraph to the knowledge base. **Requires authentication** with `write:investors` scope.

**Authentication:**
Include `Authorization: Bearer <MCP_WRITE_TOKEN>` header in your MCP client request.

**Parameters:**
- `content` (string, required): The paragraph text content (10-10000 characters)
- `author` (string, required): The primary author name (e.g., "Paul Graham")
- `company` (string, optional): Company/organization name (e.g., "16z", "Y Combinator")
- `date` (string, optional): Publication date in ISO format (YYYY-MM-DD)
- `title` (string, optional): Title or context for the paragraph
- `authors` (string[], optional): List of all authors if multiple
- `sourceUri` (string, optional): Source URL where the content was originally published

**Request Example:**
```json
{
  "content": "The best startup ideas are often ones that the founders themselves want...",
  "author": "Paul Graham",
  "company": "Y Combinator",
  "date": "2012-11-01",
  "title": "How to Get Startup Ideas",
  "sourceUri": "https://paulgraham.com/startupideas.html"
}
```

**Response Structure:**
```json
{
  "success": true,
  "vectorId": "investors/paulgraham/paragraph-abc123.json",
  "blobKey": "investors/paulgraham/paragraph-abc123.json",
  "blobUrl": "https://xyz.public.blob.vercel-storage.com/investors/paulgraham/paragraph-abc123.json",
  "authorNormalized": "paulgraham",
  "company": "Y Combinator",
  "date": "2012-11-01",
  "createdAt": "2024-01-15T10:30:00.000Z"
}
```

**Error Response (Unauthorized):**
```json
{
  "error": "Unauthorized",
  "message": "This tool requires authentication with write:investors scope. Please provide a valid Authorization header with Bearer token."
}
```

## Data Schema

### Upstash Vector Metadata

Each vector record should have metadata with:
- `blobKey` (string, required): Key/URL to retrieve full content from Vercel Blob
- `authorNormalized` (string, optional): Normalized author name for filtering (lowercase, no spaces)
- `company` (string, optional): Company/organization name for filtering
- `date` (string, optional): Publication date in ISO format (YYYY-MM-DD)
- `title` (string, optional): Title or context
- `sourceUri` (string, optional): Source URL
- `createdAt` (string, optional): When the record was added to the system
- `kind` (string, optional): Type of content (e.g., "paragraph")

### Vercel Blob Content

Store your content as JSON in Vercel Blob. The full JSON object is returned in the `blob` field of each match.

## Local Development

```bash
# Install dependencies
pnpm install

# Copy environment variables
cp .env.example .env.local
# Then fill in your values in .env.local

# Start development server
pnpm dev
```

### Sample MCP Client

```bash
# Test with Streamable HTTP transport
node scripts/test-streamable-http-client.mjs http://localhost:3000

# Test with SSE transport (requires Redis - see below)
node scripts/test-client.mjs http://localhost:3000
```

## Notes for Production on Vercel

- **Fluid Compute**: Enable [Fluid compute](https://vercel.com/docs/functions/fluid-compute) for efficient execution
- **Max Duration**: With Vercel Pro/Enterprise, you can increase `maxDuration` to 800 in `vercel.json`
- **SSE Transport**: Requires Redis. Add Upstash Redis from Vercel Marketplace and set `disableSse: false` in `app/mcp/route.ts`

## Architecture

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ MCP Client  │────▶│ app/mcp/route.ts │────▶│ Vercel AI       │
│             │     │                  │     │ Gateway         │
└─────────────┘     └──────────────────┘     │ (embeddings)    │
                            │                └─────────────────┘
                            │
                            ▼
                    ┌──────────────────┐
                    │ Upstash Vector   │
                    │ (semantic search)│
                    └──────────────────┘
                            │
                            ▼
                    ┌──────────────────┐
                    │ Vercel Blob      │
                    │ (full content)   │
                    └──────────────────┘
```

## License

See [LICENSE](./LICENSE) file.
