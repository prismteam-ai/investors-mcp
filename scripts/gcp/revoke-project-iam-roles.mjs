#!/usr/bin/env node

import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

function parseArgs(argv) {
  const out = {
    project: "",
    member: "",
    roles: [
      "roles/serviceusage.serviceUsageAdmin",
      "roles/iam.serviceAccountAdmin",
    ],
    keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS || "",
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (arg === "--project" && next) {
      out.project = next.trim();
      i += 1;
      continue;
    }
    if (arg === "--member" && next) {
      out.member = next.trim();
      i += 1;
      continue;
    }
    if (arg === "--roles" && next) {
      out.roles = next
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean);
      i += 1;
      continue;
    }
    if (arg === "--key-file" && next) {
      out.keyFile = next.trim();
      i += 1;
      continue;
    }
  }

  if (!out.project || !out.member || !out.keyFile || out.roles.length === 0) {
    throw new Error(
      [
        "Usage:",
        "  node scripts/gcp/revoke-project-iam-roles.mjs \\",
        "    --project eevee-492802 \\",
        '    --member "serviceAccount:google-chat-media-reader@eevee-492802.iam.gserviceaccount.com"',
        "Optional:",
        '  --roles "roles/serviceusage.serviceUsageAdmin,roles/iam.serviceAccountAdmin"',
        "  --key-file /abs/path/service-account.json",
      ].join("\n")
    );
  }

  return out;
}

function toBase64Url(value) {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getAccessToken({ clientEmail, privateKey }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const exp = issuedAt + 3500;
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = {
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp,
  };

  const claimSet = toBase64Url(JSON.stringify(payload));
  const unsignedJwt = `${header}.${claimSet}`;

  const signer = createSign("RSA-SHA256");
  signer.update(unsignedJwt);
  signer.end();

  const signature = signer
    .sign(privateKey, "base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  const assertion = `${unsignedJwt}.${signature}`;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Token request failed: ${tokenRes.status} ${await tokenRes.text()}`);
  }

  const tokenJson = await tokenRes.json();
  const token = String(tokenJson.access_token || "").trim();
  if (!token) throw new Error("Token response missing access_token");
  return token;
}

function normalizePrivateKey(value) {
  return String(value || "").replace(/\\n/g, "\n").trim();
}

async function getProjectIamPolicy(projectId, token) {
  const res = await fetch(
    `https://cloudresourcemanager.googleapis.com/v1/projects/${encodeURIComponent(projectId)}:getIamPolicy`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    }
  );

  if (!res.ok) {
    throw new Error(`getIamPolicy failed: ${res.status} ${await res.text()}`);
  }

  return await res.json();
}

async function setProjectIamPolicy(projectId, token, policy) {
  const res = await fetch(
    `https://cloudresourcemanager.googleapis.com/v1/projects/${encodeURIComponent(projectId)}:setIamPolicy`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ policy }),
    }
  );

  if (!res.ok) {
    throw new Error(`setIamPolicy failed: ${res.status} ${await res.text()}`);
  }

  return await res.json();
}

function removeMemberFromRoles(policy, member, roles) {
  const bindings = Array.isArray(policy.bindings) ? policy.bindings : [];
  let changed = false;

  const nextBindings = bindings
    .map((binding) => {
      if (!roles.includes(binding.role)) return binding;

      const members = Array.isArray(binding.members) ? binding.members : [];
      const filteredMembers = members.filter((m) => m !== member);
      if (filteredMembers.length !== members.length) changed = true;

      return {
        ...binding,
        members: filteredMembers,
      };
    })
    .filter((binding) => Array.isArray(binding.members) && binding.members.length > 0);

  return {
    changed,
    policy: {
      ...policy,
      bindings: nextBindings,
    },
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const raw = await readFile(args.keyFile, "utf8");
  const parsed = JSON.parse(raw);
  const clientEmail = String(parsed.client_email || "").trim();
  const privateKey = normalizePrivateKey(parsed.private_key);

  if (!clientEmail || !privateKey) {
    throw new Error(`Invalid service account key file: ${args.keyFile}`);
  }

  const token = await getAccessToken({ clientEmail, privateKey });
  const currentPolicy = await getProjectIamPolicy(args.project, token);
  const result = removeMemberFromRoles(currentPolicy, args.member, args.roles);

  if (!result.changed) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          changed: false,
          project: args.project,
          member: args.member,
          roles: args.roles,
          message: "No matching role bindings found for member.",
        },
        null,
        2
      )
    );
    return;
  }

  await setProjectIamPolicy(args.project, token, result.policy);
  console.log(
    JSON.stringify(
      {
        ok: true,
        changed: true,
        project: args.project,
        member: args.member,
        roles: args.roles,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exit(1);
});
