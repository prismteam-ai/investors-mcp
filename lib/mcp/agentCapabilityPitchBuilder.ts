import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { generateText } from "ai";
import { z } from "zod";
import { createPreferredGateway } from "@/lib/ai/gateway";
import {
  applyPitchPromptPolicyDelta,
  type PitchPromptPolicy,
  type PitchPromptPolicyDelta,
  type PitchPromptPolicyReviewer,
  loadPitchPromptPolicy,
  savePitchPromptPolicy,
} from "@/lib/mcp/pitchPromptPolicy";

const pitchBuilderGateway = createPreferredGateway();
const DEFAULT_PITCH_BUILDER_MODEL = "openai/gpt-5.4-mini";

const pitchFieldKeys = [
  "agentName",
  "oneLiner",
  "primaryUserOrBuyer",
  "jobToBeDone",
  "customerProblem",
  "whyCurrentSolutionsFail",
  "whatAgentDoes",
  "agentBoundaries",
  "workflowTrigger",
  "workflowInputs",
  "workflowReasoning",
  "workflowActions",
  "workflowOutputs",
  "humanOversightModel",
  "businessValue",
  "differentiation",
  "standaloneAgentRationale",
  "pricingWhatYouChargeFor",
  "pricingWhySeparable",
  "pricingValueUnit",
  "pricingDrivers",
  "risksAndControls",
  "proofValidation",
  "finalAsk",
] as const;

const capabilityFieldKeys = [
  "capabilityName",
  "problem",
  "trigger",
  "inputs",
  "reasoning",
  "action",
  "output",
  "humanReview",
  "businessValue",
] as const;

type PitchFieldKey = (typeof pitchFieldKeys)[number];
type CapabilityFieldKey = (typeof capabilityFieldKeys)[number];
type RequiredCapabilityFieldKey = Exclude<CapabilityFieldKey, "capabilityName">;
type PitchBuilderMode = "pitch_builder" | "capability_card";
type PitchBuilderAction = "start" | "continue" | "finalize" | "reset";
type PitchBuilderPhase =
  | "understand_idea"
  | "define_agent"
  | "build_workflow"
  | "make_sellable"
  | "finalize_pitch";

type PitchFields = Partial<Record<PitchFieldKey, string>>;
type CapabilityDraft = Partial<Record<CapabilityFieldKey, string>>;

type CapabilityCard = {
  name: string;
  problem: string;
  trigger: string;
  inputs: string;
  reasoning: string;
  action: string;
  output: string;
  humanReview: string;
  businessValue: string;
};

type PitchBuilderConversationTurn = {
  role: "user" | "assistant";
  message: string;
  at: string;
};

export type PitchBuilderState = {
  version: 1;
  mode: PitchBuilderMode;
  phase: PitchBuilderPhase;
  fields: PitchFields;
  capabilityDraft: CapabilityDraft;
  capabilityCards: CapabilityCard[];
  identifiedAgents: string[];
  pressureFlags: string[];
  conversation: PitchBuilderConversationTurn[];
  lastUpdatedAt: string;
};

type ModelPayload = {
  mode?: unknown;
  summaryBack?: unknown;
  fieldUpdates?: unknown;
  capabilityDraftUpdates?: unknown;
  identifiedAgents?: unknown;
  splitRecommendation?: unknown;
  pressureTest?: unknown;
  nextQuestion?: unknown;
  readinessScore?: unknown;
  promptPolicyDelta?: unknown;
};

type SanitizedModelPayload = {
  mode?: PitchBuilderMode;
  summaryBack?: string;
  fieldUpdates: PitchFields;
  capabilityDraftUpdates: CapabilityDraft;
  identifiedAgents: string[];
  splitRecommendation?: {
    shouldSplit: boolean;
    rationale: string;
    proposedAgents: string[];
  };
  pressureTest?: string;
  nextQuestion?: string;
  readinessScore?: number;
  promptPolicyDelta?: PitchPromptPolicyDelta;
};

const requiredPitchFields: PitchFieldKey[] = [
  "agentName",
  "oneLiner",
  "primaryUserOrBuyer",
  "jobToBeDone",
  "customerProblem",
  "whyCurrentSolutionsFail",
  "whatAgentDoes",
  "agentBoundaries",
  "workflowTrigger",
  "workflowInputs",
  "workflowReasoning",
  "workflowActions",
  "workflowOutputs",
  "humanOversightModel",
  "businessValue",
  "differentiation",
  "standaloneAgentRationale",
  "pricingWhatYouChargeFor",
  "pricingWhySeparable",
  "pricingValueUnit",
  "pricingDrivers",
  "risksAndControls",
  "proofValidation",
  "finalAsk",
];

const requiredCapabilityFields: RequiredCapabilityFieldKey[] = [
  "problem",
  "trigger",
  "inputs",
  "reasoning",
  "action",
  "output",
  "humanReview",
  "businessValue",
];

const fallbackPitchQuestions: Record<PitchFieldKey, string> = {
  agentName: "What is the clearest commercial name for this Agent capability?",
  oneLiner:
    "Can you complete this in one sentence: '[Agent] helps [user] do [job] by [method], resulting in [outcome]'?",
  primaryUserOrBuyer: "Who is the primary user or buyer for this Agent?",
  jobToBeDone: "What is the exact job this user is trying to get done?",
  customerProblem: "What painful, recurring problem are they facing today?",
  whyCurrentSolutionsFail: "Why do current tools or workflows fail to solve this well enough?",
  whatAgentDoes: "What does this Agent do end-to-end that changes the outcome?",
  agentBoundaries:
    "Where does this Agent stop so it stays a single, standalone Agent rather than a broad platform?",
  workflowTrigger: "What event or condition triggers this Agent to start working?",
  workflowInputs: "What concrete inputs does the Agent need to operate reliably?",
  workflowReasoning: "What decisions or reasoning steps does the Agent perform?",
  workflowActions: "What actions does the Agent take in systems or workflows?",
  workflowOutputs: "What outputs does the Agent produce, and for whom?",
  humanOversightModel: "Where does human review or approval sit in this workflow?",
  businessValue: "What measurable business value does this Agent create?",
  differentiation: "Why is this meaningfully different from a basic feature or automation script?",
  standaloneAgentRationale:
    "Why should this be sold as a standalone Agent rather than bundled into another product?",
  pricingWhatYouChargeFor:
    "What exactly are you charging for per Agent (capacity, decisions, workflows, or outcomes)?",
  pricingWhySeparable: "Why is that pricing unit separable from your other product features?",
  pricingValueUnit: "What is the unit of value for pricing (for example: agent seat, workflow lane, or managed queue)?",
  pricingDrivers: "What variables should drive price changes as customer usage scales?",
  risksAndControls: "What are the top risks, and what controls reduce each risk?",
  proofValidation: "What proof points or pilots would validate this quickly?",
  finalAsk: "What specific decision or commitment are you asking for in the final pitch?",
};

const fallbackCapabilityQuestions: Record<CapabilityFieldKey, string> = {
  capabilityName: "What should we call this capability?",
  problem: "What problem does this capability solve?",
  trigger: "What triggers this capability to run?",
  inputs: "What inputs does it use?",
  reasoning: "What reasoning does it perform?",
  action: "What action does it take?",
  output: "What output does it produce?",
  humanReview: "Does this require human review, and where?",
  businessValue: "What business value does this capability create?",
};

export function getPitchBuilderFallbackQuestionCatalog(): {
  pitchBuilder: Array<{ field: PitchFieldKey; question: string }>;
  capabilityCard: Array<{ field: CapabilityFieldKey; question: string }>;
} {
  return {
    pitchBuilder: pitchFieldKeys.map((field) => ({
      field,
      question: fallbackPitchQuestions[field],
    })),
    capabilityCard: capabilityFieldKeys.map((field) => ({
      field,
      question: fallbackCapabilityQuestions[field],
    })),
  };
}

function normalizeText(value: unknown): string {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function coerceMode(value: unknown): PitchBuilderMode | undefined {
  const text = normalizeText(value).toLowerCase();
  if (text === "pitch_builder") return "pitch_builder";
  if (text === "capability_card") return "capability_card";
  return undefined;
}

function coerceAction(value: unknown): PitchBuilderAction | undefined {
  const text = normalizeText(value).toLowerCase();
  if (text === "start") return "start";
  if (text === "continue") return "continue";
  if (text === "finalize") return "finalize";
  if (text === "reset") return "reset";
  return undefined;
}

function coerceReviewerSource(value: unknown): PitchPromptPolicyReviewer["source"] {
  const text = normalizeText(value).toLowerCase();
  if (text === "google_chat") return "google_chat";
  if (text === "mcp") return "mcp";
  if (text === "api") return "api";
  return "unknown";
}

function coerceReviewerIdentity(value: unknown): PitchPromptPolicyReviewer | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const email = normalizeText(record.email).toLowerCase().slice(0, 320);
  const displayName = normalizeText(record.displayName).slice(0, 160);
  const id = normalizeText(record.id).slice(0, 160) || email || displayName;
  if (!id) return undefined;
  return {
    id,
    email: email || undefined,
    displayName: displayName || undefined,
    source: coerceReviewerSource(record.source),
  };
}

function uniqueTrimmed(values: string[], maxItems = 10): string[] {
  const deduped = new Set<string>();
  for (const value of values) {
    const normalized = normalizeText(value);
    if (!normalized) continue;
    deduped.add(normalized);
    if (deduped.size >= maxItems) break;
  }
  return Array.from(deduped);
}

function createInitialState(nowIso: string): PitchBuilderState {
  return {
    version: 1,
    mode: "pitch_builder",
    phase: "understand_idea",
    fields: {},
    capabilityDraft: {},
    capabilityCards: [],
    identifiedAgents: [],
    pressureFlags: [],
    conversation: [],
    lastUpdatedAt: nowIso,
  };
}

function coerceState(state: unknown, nowIso: string): PitchBuilderState {
  const base = createInitialState(nowIso);
  const record = asRecord(state);
  if (!record) return base;

  const mode = coerceMode(record.mode) || base.mode;
  const fieldsRecord = asRecord(record.fields) || {};
  const fields: PitchFields = {};
  for (const key of pitchFieldKeys) {
    const value = normalizeText(fieldsRecord[key]);
    if (value) fields[key] = value;
  }

  const capabilityDraftRecord = asRecord(record.capabilityDraft) || {};
  const capabilityDraft: CapabilityDraft = {};
  for (const key of capabilityFieldKeys) {
    const value = normalizeText(capabilityDraftRecord[key]);
    if (value) capabilityDraft[key] = value;
  }

  const cards = toArray(record.capabilityCards)
    .map((value) => asRecord(value))
    .filter((value): value is Record<string, unknown> => Boolean(value))
    .map((card) => ({
      name: normalizeText(card.name),
      problem: normalizeText(card.problem),
      trigger: normalizeText(card.trigger),
      inputs: normalizeText(card.inputs),
      reasoning: normalizeText(card.reasoning),
      action: normalizeText(card.action),
      output: normalizeText(card.output),
      humanReview: normalizeText(card.humanReview),
      businessValue: normalizeText(card.businessValue),
    }))
    .filter((card) =>
      requiredCapabilityFields.every((field) => Boolean(card[field]))
    )
    .slice(0, 40);

  const identifiedAgents = uniqueTrimmed(
    toArray(record.identifiedAgents).map((value) => normalizeText(value)),
    20
  );
  const pressureFlags = uniqueTrimmed(
    toArray(record.pressureFlags).map((value) => normalizeText(value)),
    30
  );
  const conversation = toArray(record.conversation)
    .map((value) => asRecord(value))
    .filter((value): value is Record<string, unknown> => Boolean(value))
    .map((turn) => {
      const role: "user" | "assistant" =
        normalizeText(turn.role).toLowerCase() === "assistant" ? "assistant" : "user";
      return {
        role,
        message: normalizeText(turn.message),
        at: normalizeText(turn.at) || nowIso,
      };
    })
    .filter((turn) => Boolean(turn.message))
    .slice(-40);

  const phase = inferPitchPhase(fields);
  return {
    version: 1,
    mode,
    phase,
    fields,
    capabilityDraft,
    capabilityCards: cards,
    identifiedAgents,
    pressureFlags,
    conversation,
    lastUpdatedAt: nowIso,
  };
}

function appendConversationTurn(
  state: PitchBuilderState,
  role: "user" | "assistant",
  message: string,
  nowIso: string
): void {
  const text = normalizeText(message);
  if (!text) return;
  state.conversation.push({ role, message: text, at: nowIso });
  if (state.conversation.length > 40) {
    state.conversation = state.conversation.slice(-40);
  }
}

function mergePitchFields(state: PitchBuilderState, updates: PitchFields): void {
  for (const key of pitchFieldKeys) {
    const value = normalizeText(updates[key]);
    if (value) state.fields[key] = value;
  }
}

function mergeCapabilityFields(state: PitchBuilderState, updates: CapabilityDraft): void {
  for (const key of capabilityFieldKeys) {
    const value = normalizeText(updates[key]);
    if (value) state.capabilityDraft[key] = value;
  }
}

function getMissingPitchFields(fields: PitchFields): PitchFieldKey[] {
  return requiredPitchFields.filter((key) => !normalizeText(fields[key]));
}

function getMissingCapabilityFields(draft: CapabilityDraft): CapabilityFieldKey[] {
  return requiredCapabilityFields.filter((key) => !normalizeText(draft[key]));
}

function inferPitchPhase(fields: PitchFields): PitchBuilderPhase {
  const missing = new Set(getMissingPitchFields(fields));
  const understandKeys: PitchFieldKey[] = ["customerProblem", "primaryUserOrBuyer", "jobToBeDone"];
  if (understandKeys.some((key) => missing.has(key))) return "understand_idea";

  const defineKeys: PitchFieldKey[] = [
    "whyCurrentSolutionsFail",
    "whatAgentDoes",
    "agentBoundaries",
  ];
  if (defineKeys.some((key) => missing.has(key))) return "define_agent";

  const workflowKeys: PitchFieldKey[] = [
    "workflowTrigger",
    "workflowInputs",
    "workflowReasoning",
    "workflowActions",
    "workflowOutputs",
    "humanOversightModel",
  ];
  if (workflowKeys.some((key) => missing.has(key))) return "build_workflow";

  const sellableKeys: PitchFieldKey[] = [
    "businessValue",
    "differentiation",
    "standaloneAgentRationale",
    "pricingWhatYouChargeFor",
    "pricingWhySeparable",
    "pricingValueUnit",
    "pricingDrivers",
  ];
  if (sellableKeys.some((key) => missing.has(key))) return "make_sellable";

  return "finalize_pitch";
}

function computeReadiness(state: PitchBuilderState): number {
  if (state.mode === "capability_card") {
    const missing = getMissingCapabilityFields(state.capabilityDraft);
    const completed = requiredCapabilityFields.length - missing.length;
    return Math.round((completed / requiredCapabilityFields.length) * 100);
  }
  const missing = getMissingPitchFields(state.fields);
  const completed = requiredPitchFields.length - missing.length;
  return Math.round((completed / requiredPitchFields.length) * 100);
}

function extractJsonObject(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return "";
  return text.slice(start, end + 1);
}

function sanitizeFieldUpdates(value: unknown): PitchFields {
  const record = asRecord(value) || {};
  const updates: PitchFields = {};
  for (const key of pitchFieldKeys) {
    const text = normalizeText(record[key]);
    if (!text) continue;
    updates[key] = text.slice(0, 2400);
  }
  return updates;
}

function sanitizeCapabilityUpdates(value: unknown): CapabilityDraft {
  const record = asRecord(value) || {};
  const updates: CapabilityDraft = {};
  for (const key of capabilityFieldKeys) {
    const text = normalizeText(record[key]);
    if (!text) continue;
    updates[key] = text.slice(0, 2400);
  }
  return updates;
}

function sanitizePromptPolicyDelta(value: unknown): PitchPromptPolicyDelta | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const summary = normalizeText(record.summary).slice(0, 2000);
  const addedDirectives = uniqueTrimmed(
    toArray(record.addedDirectives).map((row) => normalizeText(row).slice(0, 240)),
    8
  );
  const removedDirectives = uniqueTrimmed(
    toArray(record.removedDirectives).map((row) => normalizeText(row).slice(0, 240)),
    8
  );
  if (!summary && !addedDirectives.length && !removedDirectives.length) return undefined;
  return {
    summary,
    addedDirectives,
    removedDirectives,
  };
}

function fallbackPromptPolicyDeltaFromFeedback(feedback: string): PitchPromptPolicyDelta {
  const normalized = normalizeText(feedback).slice(0, 2000);
  if (!normalized) {
    return {
      summary: "",
      addedDirectives: [],
      removedDirectives: [],
    };
  }

  const sentenceCandidates = normalized
    .split(/(?<=[.!?])\s+/)
    .map((row) => normalizeText(row).replace(/[.!?]+$/, ""))
    .filter(Boolean)
    .slice(0, 3);
  const addedDirectives = sentenceCandidates.map(
    (sentence) => `Incorporate reviewer preference: ${sentence}`.slice(0, 240)
  );

  return {
    summary: `Reviewer feedback captured: ${normalized}`.slice(0, 2000),
    addedDirectives,
    removedDirectives: [],
  };
}

function sanitizeModelPayload(raw: ModelPayload | null): SanitizedModelPayload {
  const payload = raw || {};
  const splitRecord = asRecord(payload.splitRecommendation);
  const splitRecommendation = splitRecord
    ? {
        shouldSplit:
          normalizeText(splitRecord.shouldSplit).toLowerCase() === "true" ||
          splitRecord.shouldSplit === true,
        rationale: normalizeText(splitRecord.rationale).slice(0, 800),
        proposedAgents: uniqueTrimmed(
          toArray(splitRecord.proposedAgents).map((value) => normalizeText(value)),
          8
        ),
      }
    : undefined;

  const readinessRaw = Number(payload.readinessScore);
  const readinessScore = Number.isFinite(readinessRaw)
    ? Math.max(0, Math.min(100, Math.round(readinessRaw)))
    : undefined;

  return {
    mode: coerceMode(payload.mode),
    summaryBack: normalizeText(payload.summaryBack).slice(0, 2000) || undefined,
    fieldUpdates: sanitizeFieldUpdates(payload.fieldUpdates),
    capabilityDraftUpdates: sanitizeCapabilityUpdates(payload.capabilityDraftUpdates),
    identifiedAgents: uniqueTrimmed(
      toArray(payload.identifiedAgents).map((value) => normalizeText(value)),
      12
    ),
    splitRecommendation:
      splitRecommendation && (splitRecommendation.shouldSplit || splitRecommendation.rationale)
        ? splitRecommendation
        : undefined,
    pressureTest: normalizeText(payload.pressureTest).slice(0, 900) || undefined,
    nextQuestion: normalizeText(payload.nextQuestion).slice(0, 500) || undefined,
    readinessScore,
    promptPolicyDelta: sanitizePromptPolicyDelta(payload.promptPolicyDelta),
  };
}

function toSingleQuestion(value: string, fallback: string): string {
  const text = normalizeText(value) || normalizeText(fallback);
  if (!text) return "What is the most important missing detail to clarify next?";
  const match = text.match(/(.+?\?)(?:\s|$)/);
  const one = match?.[1] || `${text.replace(/[.]+$/, "")}?`;
  return one.replace(/\s+/g, " ").trim();
}

function wantsCapabilityMode(message: string): boolean {
  return /\b(let'?s|lets|switch|go)\s+(to\s+)?(define\s+)?capabilit(y|ies)\b/i.test(message);
}

function wantsPitchMode(message: string): boolean {
  return /\b(back|return|switch|go)\s+(to\s+)?pitch\b/i.test(message);
}

function wantsRecommendationAssistance(message: string): boolean {
  return /\b(recommend|recommendation|suggest|suggestion|what do you think|what should i choose|which is better)\b/i.test(
    message
  );
}

function shouldIncludePressureTest(params: {
  candidate: string;
  state: PitchBuilderState;
  readinessScore: number;
  latestUserInput: string;
  splitRecommendation?: {
    shouldSplit: boolean;
  };
}): boolean {
  const candidate = normalizeText(params.candidate);
  if (!candidate) return false;
  if (params.splitRecommendation?.shouldSplit) return true;
  if (wantsRecommendationAssistance(params.latestUserInput)) return false;

  if (params.state.phase !== "understand_idea" && params.readinessScore >= 30) {
    return false;
  }

  const lastPressure = normalizeText(params.state.pressureFlags.at(-1)).toLowerCase();
  if (lastPressure && lastPressure === candidate.toLowerCase()) {
    return false;
  }

  return true;
}

function buildFallbackQuestion(state: PitchBuilderState): string {
  if (state.mode === "capability_card") {
    const missingCapability = getMissingCapabilityFields(state.capabilityDraft);
    const firstMissingCapability = missingCapability[0] || "problem";
    return fallbackCapabilityQuestions[firstMissingCapability];
  }
  const missingPitch = getMissingPitchFields(state.fields);
  const firstMissingPitch = missingPitch[0] || "pricingValueUnit";
  return fallbackPitchQuestions[firstMissingPitch];
}

function buildSummaryBack(state: PitchBuilderState): string {
  if (state.mode === "capability_card") {
    const name = normalizeText(state.capabilityDraft.capabilityName) || "This capability";
    const problem = normalizeText(state.capabilityDraft.problem);
    if (problem) return `${name} is currently framed around solving: ${problem}`;
    return `${name} is in capability definition mode.`;
  }

  const user = normalizeText(state.fields.primaryUserOrBuyer);
  const problem = normalizeText(state.fields.customerProblem);
  const outcome = normalizeText(state.fields.businessValue);
  const parts = [
    user ? `Primary user/buyer: ${user}.` : "",
    problem ? `Problem: ${problem}.` : "",
    outcome ? `Value hypothesis: ${outcome}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return parts || "We have an initial idea draft but still need sharper commercial definition.";
}

function buildFinalPitch(state: PitchBuilderState): {
  sections: Array<{ title: string; content: string }>;
  threePagerMarkdown: string;
} {
  const get = (key: PitchFieldKey, fallback: string) => normalizeText(state.fields[key]) || fallback;
  const sections = [
    { title: "1. Agent Name", content: get("agentName", "TBD Agent Name") },
    {
      title: "2. One-Liner",
      content: get(
        "oneLiner",
        "[Agent] helps [user] do [job] by [method], resulting in [outcome]."
      ),
    },
    { title: "3. Customer Problem", content: get("customerProblem", "TBD") },
    { title: "4. Why Current Solutions Fail", content: get("whyCurrentSolutionsFail", "TBD") },
    { title: "5. What the Agent Does", content: get("whatAgentDoes", "TBD") },
    {
      title: "6. Workflow (End-to-End)",
      content: [
        `Trigger: ${get("workflowTrigger", "TBD")}`,
        `Inputs: ${get("workflowInputs", "TBD")}`,
        `Reasoning: ${get("workflowReasoning", "TBD")}`,
        `Actions: ${get("workflowActions", "TBD")}`,
        `Outputs: ${get("workflowOutputs", "TBD")}`,
      ].join("\n"),
    },
    {
      title: "7. Core Capabilities",
      content:
        state.capabilityCards.length > 0
          ? state.capabilityCards
              .map((card, index) => `${index + 1}. ${card.name}: ${card.businessValue}`)
              .join("\n")
          : "TBD",
    },
    { title: "8. Human Oversight Model", content: get("humanOversightModel", "TBD") },
    { title: "9. Business Value", content: get("businessValue", "TBD") },
    {
      title: "10. Why This Is a Standalone Agent",
      content: `${get("standaloneAgentRationale", "TBD")} Boundaries: ${get("agentBoundaries", "TBD")}`,
    },
    {
      title: "11. Pricing Logic (Per Agent)",
      content: [
        `What we charge for: ${get("pricingWhatYouChargeFor", "TBD")}`,
        `Why separable: ${get("pricingWhySeparable", "TBD")}`,
        `Unit of value: ${get("pricingValueUnit", "TBD")}`,
        `Price drivers: ${get("pricingDrivers", "TBD")}`,
      ].join("\n"),
    },
    { title: "12. Risks + Controls", content: get("risksAndControls", "TBD") },
    { title: "13. Proof / Validation", content: get("proofValidation", "TBD") },
    { title: "14. Final Ask", content: get("finalAsk", "TBD") },
  ];

  const threePagerMarkdown = sections
    .map((section) => `## ${section.title}\n${section.content}`)
    .join("\n\n");

  return { sections, threePagerMarkdown };
}

function buildPrompt(params: {
  state: PitchBuilderState;
  latestUserInput: string;
  reviewerFeedback: string;
  action: PitchBuilderAction;
  mode: PitchBuilderMode;
  promptPolicy: PitchPromptPolicy;
}): string {
  const { state, latestUserInput, reviewerFeedback, action, mode, promptPolicy } = params;
  const recentConversation = state.conversation.slice(-8);
  const recommendationRequested = wantsRecommendationAssistance(latestUserInput);
  const policyBlock =
    promptPolicy.activeDirectives.length > 0
      ? promptPolicy.activeDirectives.map((row, index) => `${index + 1}. ${row}`).join("\n")
      : "(none)";
  return [
    "You are Agent Capability Pitch Builder.",
    "You behave like a product strategist + product marketer + solution architect.",
    "Use guided conversation to turn a rough idea into a sellable, priceable Agent capability pitch.",
    "",
    "Hard rules:",
    "1) Ask ONE focused question at a time.",
    "2) Be opinionated, but constructive. Challenge vague ideas briefly and then help the user progress.",
    "3) Think commercially: would someone pay, is this one Agent, what is the value unit.",
    "4) If the idea contains multiple agents, recommend splitting and propose clear agent boundaries.",
    "5) Avoid generic AI language.",
    "6) Do not infer or invent missing facts. Only update fields explicitly grounded in user-provided content.",
    "7) Keep fieldUpdates sparse. Leave unknown fields unset.",
    "8) Unless action is 'finalize', always return one nextQuestion.",
    "9) If the user asks for a recommendation, provide 2-3 concrete options with brief tradeoffs in summaryBack, then ask one decisive follow-up question. Do not restart the discovery flow.",
    "10) Avoid repetitive gatekeeping. Once enough signal exists for a phase, move forward to the next phase.",
    "",
    "Living prompt policy directives (learned from prior reviewer feedback):",
    policyBlock,
    `Policy revision: ${promptPolicy.currentRevision}`,
    "",
    "Output strict JSON only with this exact shape:",
    '{',
    '  "mode": "pitch_builder | capability_card",',
    '  "summaryBack": "string",',
    '  "fieldUpdates": {',
    `    ${pitchFieldKeys.map((key) => `"${key}": "string"`).join(", ")}`,
    "  },",
    '  "capabilityDraftUpdates": {',
    `    ${capabilityFieldKeys.map((key) => `"${key}": "string"`).join(", ")}`,
    "  },",
    '  "identifiedAgents": ["string"],',
    '  "splitRecommendation": {"shouldSplit": true, "rationale": "string", "proposedAgents": ["string"]},',
    '  "pressureTest": "single challenge statement",',
    '  "nextQuestion": "exactly one question",',
    '  "readinessScore": 0,',
    '  "promptPolicyDelta": {"summary":"string","addedDirectives":["string"],"removedDirectives":["string"]}',
    "}",
    "",
    "Never output markdown or prose outside JSON.",
    "Only provide promptPolicyDelta when reviewer feedback exists.",
    "",
    `Current mode: ${mode}`,
    `Requested action: ${action}`,
    `Current phase: ${state.phase}`,
    "",
    "Current state JSON:",
    JSON.stringify(
      {
        mode: state.mode,
        phase: state.phase,
        fields: state.fields,
        capabilityDraft: state.capabilityDraft,
        capabilityCards: state.capabilityCards,
        identifiedAgents: state.identifiedAgents,
        pressureFlags: state.pressureFlags,
      },
      null,
      2
    ),
    "",
    "Recent conversation:",
    JSON.stringify(recentConversation, null, 2),
    "",
    "Latest user input:",
    latestUserInput || "(none)",
    `Recommendation requested by user: ${recommendationRequested ? "yes" : "no"}`,
    "",
    "Reviewer feedback (if any):",
    reviewerFeedback || "(none)",
  ].join("\n");
}

function parseModelPayload(raw: string): SanitizedModelPayload | null {
  try {
    const jsonText = extractJsonObject(raw);
    if (!jsonText) return null;
    const parsed = JSON.parse(jsonText) as ModelPayload;
    return sanitizeModelPayload(parsed);
  } catch {
    return null;
  }
}

function shouldFinalizePitch(state: PitchBuilderState, action: PitchBuilderAction): boolean {
  if (state.mode !== "pitch_builder") return false;
  return action === "finalize";
}

function completeCapabilityCardIfReady(state: PitchBuilderState): boolean {
  if (state.mode !== "capability_card") return false;
  const missing = getMissingCapabilityFields(state.capabilityDraft);
  if (missing.length > 0) return false;

  const nextCard: CapabilityCard = {
    name:
      normalizeText(state.capabilityDraft.capabilityName) ||
      `Capability ${state.capabilityCards.length + 1}`,
    problem: normalizeText(state.capabilityDraft.problem),
    trigger: normalizeText(state.capabilityDraft.trigger),
    inputs: normalizeText(state.capabilityDraft.inputs),
    reasoning: normalizeText(state.capabilityDraft.reasoning),
    action: normalizeText(state.capabilityDraft.action),
    output: normalizeText(state.capabilityDraft.output),
    humanReview: normalizeText(state.capabilityDraft.humanReview),
    businessValue: normalizeText(state.capabilityDraft.businessValue),
  };

  const fingerprint = JSON.stringify(nextCard);
  if (!state.capabilityCards.some((card) => JSON.stringify(card) === fingerprint)) {
    state.capabilityCards.push(nextCard);
  }
  state.capabilityDraft = {};
  return true;
}

export type AgentCapabilityPitchBuilderInput = {
  brainDump?: string;
  userResponse?: string;
  reviewerFeedback?: string;
  reviewerIdentity?: {
    id?: string;
    email?: string;
    displayName?: string;
    source?: "google_chat" | "mcp" | "api" | "unknown";
  };
  context?: string;
  mode?: "auto" | "pitch_builder" | "capability_card";
  action?: "start" | "continue" | "finalize" | "reset";
  state?: unknown;
};

export type AgentCapabilityPitchBuilderResult = {
  success: true;
  mode: PitchBuilderMode;
  phase: PitchBuilderPhase;
  readinessScore: number;
  summaryBack: string;
  pressureTest?: string;
  splitRecommendation?: {
    shouldSplit: boolean;
    rationale: string;
    proposedAgents: string[];
  };
  capabilityCardCompleted: boolean;
  capabilityCards: CapabilityCard[];
  nextQuestion?: string;
  finalPitch: {
    sections: Array<{ title: string; content: string }>;
    threePagerMarkdown: string;
  } | null;
  promptPolicy: {
    currentRevision: number;
    updatedAt: string;
    activeDirectiveCount: number;
    activeDirectives: string[];
    persisted: boolean;
    latestRevision?: unknown;
  };
  promptPolicyUpdate?:
    | {
        applied: boolean;
        persisted: boolean;
        revision?: number;
        summary: string;
        addedDirectives: string[];
        removedDirectives: string[];
        error?: string;
      }
    | undefined;
  state: PitchBuilderState;
};

export async function runAgentCapabilityPitchBuilder(
  input: AgentCapabilityPitchBuilderInput
): Promise<AgentCapabilityPitchBuilderResult> {
  const nowIso = new Date().toISOString();
  const normalizedAction = coerceAction(input.action) || "continue";
  const reviewerFeedbackText = normalizeText(input.reviewerFeedback);
  const reviewerIdentity = coerceReviewerIdentity(input.reviewerIdentity);
  const userText = [
    normalizeText(input.brainDump),
    normalizeText(input.userResponse),
    normalizeText(input.context),
  ]
    .filter(Boolean)
    .join("\n\n");

  let workingState =
    normalizedAction === "reset" ? createInitialState(nowIso) : coerceState(input.state, nowIso);

  const requestedMode = normalizeText(input.mode).toLowerCase();
  const explicitMode = requestedMode === "pitch_builder" || requestedMode === "capability_card"
    ? (requestedMode as PitchBuilderMode)
    : undefined;
  if (explicitMode) workingState.mode = explicitMode;
  if (requestedMode === "auto" && wantsCapabilityMode(userText)) {
    workingState.mode = "capability_card";
  }
  if (wantsCapabilityMode(userText)) {
    workingState.mode = "capability_card";
  } else if (wantsPitchMode(userText)) {
    workingState.mode = "pitch_builder";
  }

  if (!userText && normalizedAction === "start" && workingState.conversation.length === 0) {
    throw new Error(
      "Please provide an initial brainDump or userResponse to start the Agent Capability Pitch Builder."
    );
  }

  if (userText) {
    appendConversationTurn(workingState, "user", userText, nowIso);
  }
  if (reviewerFeedbackText) {
    appendConversationTurn(
      workingState,
      "user",
      `Reviewer feedback: ${reviewerFeedbackText}`,
      nowIso
    );
  }

  let {
    policy: promptPolicy,
    persisted: promptPolicyPersisted,
  } = await loadPitchPromptPolicy(nowIso);

  const modelId = process.env.AGENT_CAPABILITY_PITCH_MODEL || DEFAULT_PITCH_BUILDER_MODEL;
  const prompt = buildPrompt({
    state: workingState,
    latestUserInput: userText,
    reviewerFeedback: reviewerFeedbackText,
    action: normalizedAction,
    mode: workingState.mode,
    promptPolicy,
  });

  let modelPayload: SanitizedModelPayload | null = null;
  try {
    const result = await generateText({
      model: pitchBuilderGateway.languageModel(modelId),
      temperature: 0.2,
      maxOutputTokens: 1200,
      prompt,
    });
    modelPayload = parseModelPayload(result.text);
  } catch {
    modelPayload = null;
  }

  if (modelPayload?.mode) {
    workingState.mode = modelPayload.mode;
  }
  mergePitchFields(workingState, modelPayload?.fieldUpdates || {});
  mergeCapabilityFields(workingState, modelPayload?.capabilityDraftUpdates || {});

  if (modelPayload?.identifiedAgents?.length) {
    workingState.identifiedAgents = uniqueTrimmed(
      workingState.identifiedAgents.concat(modelPayload.identifiedAgents),
      20
    );
  }

  let promptPolicyUpdate:
    | {
        applied: boolean;
        persisted: boolean;
        revision?: number;
        summary: string;
        addedDirectives: string[];
        removedDirectives: string[];
        error?: string;
      }
    | undefined;
  if (reviewerFeedbackText) {
    const proposedDelta =
      modelPayload?.promptPolicyDelta ||
      fallbackPromptPolicyDeltaFromFeedback(reviewerFeedbackText);
    const applied = applyPitchPromptPolicyDelta({
      policy: promptPolicy,
      feedback: reviewerFeedbackText,
      delta: proposedDelta,
      reviewer: reviewerIdentity,
      nowIso,
    });
    promptPolicy = applied.nextPolicy;
    if (applied.applied) {
      try {
        const saved = await savePitchPromptPolicy(promptPolicy);
        promptPolicy = saved.policy;
        promptPolicyPersisted = saved.persisted;
        promptPolicyUpdate = {
          applied: true,
          persisted: saved.persisted,
          revision: applied.revision?.revision,
          summary: proposedDelta.summary,
          addedDirectives: proposedDelta.addedDirectives,
          removedDirectives: proposedDelta.removedDirectives,
        };
      } catch (error) {
        promptPolicyUpdate = {
          applied: true,
          persisted: false,
          revision: applied.revision?.revision,
          summary: proposedDelta.summary,
          addedDirectives: proposedDelta.addedDirectives,
          removedDirectives: proposedDelta.removedDirectives,
          error:
            error instanceof Error
              ? error.message
              : "Failed to persist prompt policy update.",
        };
      }
    } else {
      promptPolicyUpdate = {
        applied: false,
        persisted: promptPolicyPersisted,
        summary: proposedDelta.summary,
        addedDirectives: proposedDelta.addedDirectives,
        removedDirectives: proposedDelta.removedDirectives,
      };
    }
  }

  const capabilityCardCompleted = completeCapabilityCardIfReady(workingState);
  workingState.phase = inferPitchPhase(workingState.fields);
  workingState.lastUpdatedAt = nowIso;

  const heuristicReadiness = computeReadiness(workingState);
  const readinessScore =
    typeof modelPayload?.readinessScore === "number"
      ? Math.round((heuristicReadiness + modelPayload.readinessScore) / 2)
      : heuristicReadiness;

  const splitRecommendation = modelPayload?.splitRecommendation;
  const summaryBack = modelPayload?.summaryBack || buildSummaryBack(workingState);
  const pressureTestCandidate =
    modelPayload?.pressureTest ||
    (splitRecommendation?.shouldSplit
      ? "This may be multiple Agents. Splitting it will improve positioning and pricing clarity."
      : undefined);
  const pressureTest = shouldIncludePressureTest({
    candidate: pressureTestCandidate || "",
    state: workingState,
    readinessScore,
    latestUserInput: userText,
    splitRecommendation,
  })
    ? pressureTestCandidate
    : undefined;
  if (pressureTest) {
    workingState.pressureFlags = uniqueTrimmed(
      workingState.pressureFlags.concat([pressureTest]),
      30
    );
  }

  const finalPitch = shouldFinalizePitch(workingState, normalizedAction)
    ? buildFinalPitch(workingState)
    : null;

  let nextQuestion = "";
  if (!finalPitch) {
    if (capabilityCardCompleted) {
      nextQuestion =
        "Capability card captured. Do you want to define another capability or return to the main pitch?";
    } else {
      nextQuestion = toSingleQuestion(
        modelPayload?.nextQuestion || "",
        buildFallbackQuestion(workingState)
      );
    }
  }

  const assistantMessage = finalPitch
    ? "Pitch draft is complete. Review sections and refine any weak commercial claims."
    : [pressureTest, nextQuestion].filter(Boolean).join(" ");
  appendConversationTurn(workingState, "assistant", assistantMessage, nowIso);

  return {
    success: true,
    mode: workingState.mode,
    phase: workingState.phase,
    readinessScore,
    summaryBack,
    pressureTest: pressureTest || undefined,
    splitRecommendation:
      splitRecommendation && splitRecommendation.shouldSplit
        ? splitRecommendation
        : undefined,
    capabilityCardCompleted,
    capabilityCards: workingState.capabilityCards,
    nextQuestion: finalPitch ? undefined : nextQuestion,
    finalPitch,
    promptPolicy: {
      currentRevision: promptPolicy.currentRevision,
      updatedAt: promptPolicy.updatedAt,
      activeDirectiveCount: promptPolicy.activeDirectives.length,
      activeDirectives: promptPolicy.activeDirectives,
      persisted: promptPolicyPersisted,
      latestRevision: promptPolicy.revisions.at(-1) || undefined,
    },
    promptPolicyUpdate,
    state: workingState,
  };
}

export function registerAgentCapabilityPitchBuilderTool(server: McpServer): void {
  server.registerTool(
    "agentCapabilityPitchBuilder",
    {
      description:
        "Turn a rough idea into a sellable Agent capability pitch through guided, one-question-at-a-time conversation. Supports pitch-builder mode and capability-card mode, then outputs a structured 3-pager with per-Agent pricing logic.",
      inputSchema: {
        brainDump: z
          .string()
          .optional()
          .describe("Initial rough idea dump (typically used to start the session)"),
        userResponse: z
          .string()
          .optional()
          .describe("Latest user response in the guided conversation"),
        reviewerFeedback: z
          .string()
          .optional()
          .describe(
            "Optional reviewer feedback on the generated pitch. This is used to refine content and update the versioned prompt policy."
          ),
        reviewerIdentity: z
          .object({
            id: z.string().optional(),
            email: z.string().optional(),
            displayName: z.string().optional(),
            source: z.enum(["google_chat", "mcp", "api", "unknown"]).optional(),
          })
          .optional()
          .describe(
            "Optional reviewer identity metadata captured with prompt-policy version history."
          ),
        context: z
          .string()
          .optional()
          .describe("Optional extra context such as target customer segment or market"),
        mode: z
          .enum(["auto", "pitch_builder", "capability_card"])
          .optional()
          .describe("Optional mode override. Use 'auto' to infer from conversation."),
        action: z
          .enum(["start", "continue", "finalize", "reset"])
          .optional()
          .describe("Conversation control action"),
        state: z.any().optional().describe("Opaque state object returned by this tool"),
      },
    },
    async ({
      brainDump,
      userResponse,
      reviewerFeedback,
      reviewerIdentity,
      context,
      mode,
      action,
      state,
    }) => {
      try {
        const response = await runAgentCapabilityPitchBuilder({
          brainDump,
          userResponse,
          reviewerFeedback,
          reviewerIdentity,
          context,
          mode,
          action,
          state,
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(response, null, 2),
            },
          ],
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error: errorMessage,
                },
                null,
                2
              ),
            },
          ],
          isError: true,
        };
      }
    }
  );
}
