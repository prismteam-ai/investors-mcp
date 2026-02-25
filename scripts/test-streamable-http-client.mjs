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

  // Step 1: Add a test record first
  const testContent =
    "The most successful startups are those that solve problems their founders personally experience. This authenticity drives deep understanding of the problem space and relentless pursuit of the solution.";
  const testAuthor = "Test Investor";
  const testTitle = "On Founder-Problem Fit";
  const testContentCreatedAt = "2021-05-10T14:00:00.000Z";

  console.log("\n--- Step 1: Adding a test record ---");
  try {
    const addResult = await client.callTool({
      name: "addInvestorParagraph",
      arguments: {
        content: testContent,
        author: testAuthor,
        title: testTitle,
        contentCreatedAt: testContentCreatedAt,
        sourceUri: "https://example.com/test-article",
      },
    });
    console.log("Add paragraph result:", JSON.stringify(addResult, null, 2));
  } catch (error) {
    console.error("Add paragraph tool error:", error.message);
    console.log("Note: Write operations require MCP_WRITE_TOKEN to be set");
  }

  // Step 2: Query for the test record we just added
  console.log("\n--- Step 2: Querying for the added test record ---");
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

  // Step 3: Query with author filter to find our specific test record
  console.log("\n--- Step 3: Querying test record with author filter ---");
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

  // Step 4: Query with original content creation datetime filter
  console.log("\n--- Step 4: Querying with contentCreatedAtFrom filter ---");
  try {
    const temporalQueryResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "startup ideas and founders",
        contentCreatedAtFrom: "2021-01-01T00:00:00.000Z",
        contentCreatedAtTo: "2021-12-31T23:59:59.999Z",
        topK: 3,
      },
    });
    console.log(
      "Query with contentCreatedAt window result:",
      JSON.stringify(temporalQueryResult, null, 2)
    );
  } catch (error) {
    console.error("Content creation datetime query tool error:", error.message);
  }

  // Step 5: Query with indexed record creation datetime filter
  console.log("\n--- Step 5: Querying with createdAtFrom filter ---");
  try {
    const indexedTemporalQueryResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "startup ideas and founders",
        createdAtFrom: "2024-01-01T00:00:00.000Z",
        topK: 3,
      },
    });
    console.log(
      "Query with createdAtFrom result:",
      JSON.stringify(indexedTemporalQueryResult, null, 2)
    );
  } catch (error) {
    console.error("Indexed temporal query tool error:", error.message);
  }

  // Test queryInvestorContent - Ethereum rollups (general query)
  console.log("\n--- Testing queryInvestorContent (Ethereum rollups) ---");
  try {
    const rollupResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "Ethereum scalability and rollups",
        topK: 3,
      },
    });
    console.log("Rollups query result:", JSON.stringify(rollupResult, null, 2));
  } catch (error) {
    console.error("Rollups query error:", error.message);
  }

  // Test queryInvestorContent - Ali Yahya on EigenLayer and restaking
  console.log("\n--- Testing queryInvestorContent (Ali Yahya - EigenLayer) ---");
  try {
    const aliYahyaResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "EigenLayer restaking and cryptoeconomic security",
        author: "Ali Yahya",
        topK: 3,
      },
    });
    console.log(
      "Ali Yahya query result:",
      JSON.stringify(aliYahyaResult, null, 2)
    );
  } catch (error) {
    console.error("Ali Yahya query error:", error.message);
  }

  // Test queryInvestorContent - Ali Yahya on distributed energy
  console.log("\n--- Testing queryInvestorContent (Ali Yahya - Energy/DERs) ---");
  try {
    const energyResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "distributed energy resources and virtual power plants",
        author: "Ali Yahya",
        topK: 3,
      },
    });
    console.log(
      "Energy/DERs query result:",
      JSON.stringify(energyResult, null, 2)
    );
  } catch (error) {
    console.error("Energy query error:", error.message);
  }

  // Test queryInvestorContent - Chris Dixon on stablecoins
  console.log("\n--- Testing queryInvestorContent (Chris Dixon - Stablecoins) ---");
  try {
    const chrisDixonResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "stablecoins payments and GENIUS Act regulation",
        author: "Chris Dixon",
        topK: 3,
      },
    });
    console.log(
      "Chris Dixon stablecoins result:",
      JSON.stringify(chrisDixonResult, null, 2)
    );
  } catch (error) {
    console.error("Chris Dixon query error:", error.message);
  }

  // Test queryInvestorContent - Chris Dixon on AI and crypto
  console.log("\n--- Testing queryInvestorContent (Chris Dixon - AI & Crypto) ---");
  try {
    const aiCryptoResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "AI artificial intelligence and crypto blockchain intersection",
        author: "Chris Dixon",
        topK: 3,
      },
    });
    console.log(
      "Chris Dixon AI & Crypto result:",
      JSON.stringify(aiCryptoResult, null, 2)
    );
  } catch (error) {
    console.error("Chris Dixon AI query error:", error.message);
  }

  // Test queryInvestorContent - decentralization and DAOs
  console.log("\n--- Testing queryInvestorContent (Decentralization & DAOs) ---");
  try {
    const daoResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "decentralization DAOs governance web3",
        topK: 3,
      },
    });
    console.log(
      "Decentralization query result:",
      JSON.stringify(daoResult, null, 2)
    );
  } catch (error) {
    console.error("Decentralization query error:", error.message);
  }

  // Test queryInvestorContent - Arianna Simpson on Play-to-Earn gaming
  console.log("\n--- Testing queryInvestorContent (Arianna Simpson - Play-to-Earn) ---");
  try {
    const p2eResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "play to earn gaming NFT Axie Infinity player owned economy",
        author: "Arianna Simpson",
        topK: 3,
      },
    });
    console.log(
      "Arianna Simpson P2E result:",
      JSON.stringify(p2eResult, null, 2)
    );
  } catch (error) {
    console.error("Arianna Simpson P2E query error:", error.message);
  }

  // Test queryInvestorContent - Arianna Simpson on DeFi lending
  console.log("\n--- Testing queryInvestorContent (Arianna Simpson - DeFi Lending) ---");
  try {
    const defiLendingResult = await client.callTool({
      name: "queryInvestorContent",
      arguments: {
        query: "undercollateralized lending DeFi creditworthiness emerging markets",
        author: "Arianna Simpson",
        topK: 3,
      },
    });
    console.log(
      "Arianna Simpson DeFi Lending result:",
      JSON.stringify(defiLendingResult, null, 2)
    );
  } catch (error) {
    console.error("Arianna Simpson DeFi query error:", error.message);
  }

  console.log("\n--- Tests complete ---");
  client.close();
}

main().catch((error) => {
  console.error("Client error:", error);
  process.exit(1);
});
