import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = process.argv[2] || "http://localhost:3000";
// For write operations, set MCP_WRITE_TOKEN environment variable
const writeToken = process.env.MCP_WRITE_TOKEN;

async function main() {
  // Create transport with optional auth header for write operations
  const transportOptions = {};
  if (writeToken) {
    transportOptions.requestInit = {
      headers: {
        Authorization: `Bearer ${writeToken}`,
      },
    };
  }

  const transport = new StreamableHTTPClientTransport(
    new URL(`${origin}/mcp`),
    transportOptions
  );

  const client = new Client(
    {
      name: "investor-mcp-test-client",
      version: "1.0.0",
    },
    {
      capabilities: {
        prompts: {},
        resources: {},
        tools: {},
      },
    }
  );

  console.log("Connecting to", origin);
  if (writeToken) {
    console.log("Write token configured - write operations enabled");
  } else {
    console.log("No write token - write operations will fail (read-only mode)");
  }
  await client.connect(transport);

  console.log("Connected!", client.getServerCapabilities());
  console.log("\n--- Available Tools ---");

  const tools = await client.listTools();
  console.log(JSON.stringify(tools, null, 2));

  // Step 1: Add a record first
  const testContent =
    "The most successful startups are those that solve problems their founders personally experience. This authenticity drives deep understanding of the problem space and relentless pursuit of the solution.";
  const testAuthor = "Test Investor";
  const testTitle = "On Founder-Problem Fit";

  console.log("\n--- Step 1: Adding a record ---");
  try {
    const addResult = await client.callTool({
      name: "addInvestorParagraph",
      arguments: {
        content: testContent,
        author: testAuthor,
        title: testTitle,
        sourceUri: "https://example.com/test-article",
      },
    });
    console.log("Add paragraph result:", JSON.stringify(addResult, null, 2));
  } catch (error) {
    console.error("Add paragraph tool error:", error.message);
    console.log("Note: Write operations require MCP_WRITE_TOKEN to be set");
  }

  // Step 2: Query for the record we just added
  console.log("\n--- Step 2: Querying for the added record ---");
  try {
    const queryResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "founder problem fit authentic understanding",
        topK: 5,
      },
    });
    console.log("Query result:", JSON.stringify(queryResult, null, 2));
  } catch (error) {
    console.error("Query tool error:", error.message);
  }

  // Step 3: Query with author filter to find our specific record
  console.log("\n--- Step 3: Querying with author filter ---");
  try {
    const queryWithAuthorResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "successful startups solve problems",
        author: testAuthor,
        topK: 3,
      },
    });
    console.log(
      "Query with author result:",
      JSON.stringify(queryWithAuthorResult, null, 2)
    );
  } catch (error) {
    console.error("Query with author tool error:", error.message);
  }

  console.log("\n--- Tests complete ---");
  client.close();
}

main().catch((error) => {
  console.error("Client error:", error);
  process.exit(1);
});
