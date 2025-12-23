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

  // Test echo tool
  console.log("\n--- Testing echo tool ---");
  try {
    const echoResult = await client.callTool({
      name: "echo",
      arguments: { message: "Hello from test client!" },
    });
    console.log("Echo result:", echoResult);
  } catch (error) {
    console.error("Echo tool error:", error.message);
  }

  // Test queryInvestorContent tool - basic query
  console.log("\n--- Testing queryInvestorContent (basic query) ---");
  try {
    const queryResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "What makes a good startup idea?",
        topK: 3,
      },
    });
    console.log("Query result:", JSON.stringify(queryResult, null, 2));
  } catch (error) {
    console.error("Query tool error:", error.message);
  }

  // Test queryInvestorContent tool - with author filter
  console.log("\n--- Testing queryInvestorContent (with author filter) ---");
  try {
    const queryWithAuthorResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "How to evaluate startup founders?",
        author: "Paul Graham",
        topK: 2,
      },
    });
    console.log(
      "Query with author result:",
      JSON.stringify(queryWithAuthorResult, null, 2)
    );
  } catch (error) {
    console.error("Query with author tool error:", error.message);
  }

  // Test addInvestorParagraph tool (requires MCP_WRITE_TOKEN)
  console.log("\n--- Testing addInvestorParagraph (requires auth) ---");
  try {
    const addResult = await client.callTool({
      name: "addInvestorParagraph",
      arguments: {
        content:
          "The best startup ideas are often ones that the founders themselves want. That's probably the single most important piece of advice for starting a startup: build something you want.",
        author: "Paul Graham",
        title: "How to Get Startup Ideas",
        sourceUri: "https://paulgraham.com/startupideas.html",
      },
    });
    console.log("Add paragraph result:", JSON.stringify(addResult, null, 2));
  } catch (error) {
    console.error("Add paragraph tool error:", error.message);
  }

  console.log("\n--- Tests complete ---");
  client.close();
}

main().catch((error) => {
  console.error("Client error:", error);
  process.exit(1);
});
