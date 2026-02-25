import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const origin = process.argv[2] || "http://localhost:3000";

async function main() {
  const transport = new SSEClientTransport(new URL(`${origin}/sse`));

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

  // Test queryInvestorContent tool - with date range filter
  console.log("\n--- Testing queryInvestorContent (with date range filter) ---");
  try {
    const temporalResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "How to evaluate startup founders?",
        dateFrom: "2020-01-01",
        dateTo: "2025-12-31",
        topK: 2,
      },
    });
    console.log("Temporal query result:", JSON.stringify(temporalResult, null, 2));
  } catch (error) {
    console.error("Temporal query tool error:", error.message);
  }

  // Test queryInvestorContent tool - with content creation datetime filter
  console.log(
    "\n--- Testing queryInvestorContent (with content creation datetime filter) ---"
  );
  try {
    const contentCreatedAtResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "How to evaluate startup founders?",
        contentCreatedAtFrom: "2020-01-01T00:00:00.000Z",
        contentCreatedAtTo: "2025-12-31T23:59:59.999Z",
        topK: 2,
      },
    });
    console.log(
      "Content creation datetime query result:",
      JSON.stringify(contentCreatedAtResult, null, 2)
    );
  } catch (error) {
    console.error("Content creation datetime query tool error:", error.message);
  }

  console.log("\n--- Tests complete ---");
  client.close();
}

main().catch((error) => {
  console.error("Client error:", error);
  process.exit(1);
});
