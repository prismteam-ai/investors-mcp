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
import {
  applyPitchFieldPolicyDelta,
  type PitchFieldPolicy,
  type PitchFieldPolicyDelta,
  type PitchFieldDefinition,
  type PitchFieldPhase,
  getActivePitchFieldDefinitions,
  loadPitchFieldPolicy,
  sanitizePitchFieldPolicyDelta,
  savePitchFieldPolicy,
} from "@/lib/mcp/pitchFieldPolicy";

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
type PitchBuilderMode = "pitch_builder" | "capability_card";
type PitchBuilderAction = "start" | "continue" | "finalize" | "reset";
type PitchBuilderPhase =
  | "understand_idea"
  | "define_agent"
  | "build_workflow"
  | "make_sellable"
  | "finalize_pitch";

type PitchFields = Record<string, string>;
type CapabilityDraft = Record<string, string>;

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
  extraFields?: Record<string, string>;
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
  fieldPolicyDelta?: unknown;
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
  fieldPolicyDelta?: PitchFieldPolicyDelta;
};

const coreCapabilityRequiredKeys: string[] = [
  "problem",
  "trigger",
  "inputs",
  "reasoning",
  "action",
  "output",
  "humanReview",
  "businessValue",
];

const weakCapabilityPlaceholders = new Set([
  "tbd",
  "todo",
  "n/a",
  "na",
  "none",
  "unknown",
  "not sure",
  "unsure",
  "later",
  "same",
  "same as above",
  "placeholder",
]);

const capabilityFieldAliasEntries: Array<[CapabilityFieldKey, string[]]> = [
  [
    "capabilityName",
    [
      "capability",
      "capability name",
      "capability title",
      "name",
      "title",
    ],
  ],
  ["problem", ["problem", "pain", "pain point", "user problem", "customer problem"]],
  [
    "trigger",
    [
      "trigger",
      "when",
      "start condition",
      "event",
      "workflow trigger",
      "condition",
    ],
  ],
  [
    "inputs",
    [
      "input",
      "inputs",
      "required inputs",
      "workflow inputs",
      "data inputs",
    ],
  ],
  [
    "reasoning",
    [
      "reasoning",
      "logic",
      "decision logic",
      "analysis",
      "workflow reasoning",
    ],
  ],
  ["action", ["action", "actions", "workflow actions", "execution"]],
  ["output", ["output", "outputs", "workflow outputs", "result", "deliverable"]],
  [
    "humanReview",
    [
      "human review",
      "human oversight",
      "oversight",
      "approval",
      "human approval",
      "review",
      "review step",
    ],
  ],
  [
    "businessValue",
    [
      "business value",
      "value",
      "business impact",
      "impact",
      "roi",
      "commercial value",
    ],
  ],
];

const capabilityAliasMap = (() => {
  const map = new Map<string, CapabilityFieldKey>();
  for (const [key, aliases] of capabilityFieldAliasEntries) {
    map.set(key.toLowerCase(), key);
    for (const alias of aliases) {
      map.set(alias.toLowerCase(), key);
    }
  }
  return map;
})();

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

function coercePhase(value: unknown): PitchBuilderPhase | undefined {
  const text = normalizeText(value).toLowerCase();
  if (text === "understand_idea") return "understand_idea";
  if (text === "define_agent") return "define_agent";
  if (text === "build_workflow") return "build_workflow";
  if (text === "make_sellable") return "make_sellable";
  if (text === "finalize_pitch") return "finalize_pitch";
  return undefined;
}

function normalizeDynamicFieldKey(value: unknown): string {
  const key = normalizeText(value)
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  if (!key) return "";
  return /^[a-zA-Z_]/.test(key) ? key : `f_${key}`.slice(0, 64);
}

function normalizeAliasKey(value: unknown): string {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9 ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCapabilityFieldKey(value: unknown, allowedKeys: Set<string>): string {
  const alias = normalizeAliasKey(value);
  const mapped = alias ? capabilityAliasMap.get(alias) : undefined;
  if (mapped) return mapped;
  const normalized = normalizeDynamicFieldKey(value);
  if (!normalized) return "";
  if (allowedKeys.size > 0 && !allowedKeys.has(normalized)) return "";
  return normalized;
}

function pickCapabilityRecord(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  const nested =
    asRecord(record.capabilityDraft) ||
    asRecord(record.capabilityDraftUpdates) ||
    asRecord(record.capabilityDefinition) ||
    asRecord(record.capabilityCard) ||
    asRecord(record.capability) ||
    asRecord(record.card);
  return nested || record;
}

function extractCapabilityUpdatesFromJsonText(
  rawText: string,
  allowedKeys: Set<string>
): CapabilityDraft {
  const text = String(rawText || "").trim();
  if (!text) return {};

  const candidates: string[] = [];
  if (text.startsWith("{") && text.endsWith("}")) candidates.push(text);
  const extracted = extractJsonObject(text);
  if (extracted) candidates.push(extracted);
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const candidate = String(match[1] || "").trim();
    if (candidate) candidates.push(candidate);
    if (candidates.length >= 6) break;
  }

  let best: CapabilityDraft = {};
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const source = pickCapabilityRecord(parsed);
      if (!source) continue;
      const updates: CapabilityDraft = {};
      for (const [rawKey, rawValue] of Object.entries(source)) {
        const key = normalizeCapabilityFieldKey(rawKey, allowedKeys);
        if (!key) continue;
        const value = normalizeText(rawValue).slice(0, 2400);
        if (!value) continue;
        updates[key] = value;
      }
      if (Object.keys(updates).length > Object.keys(best).length) {
        best = updates;
      }
    } catch {
      continue;
    }
  }

  return best;
}

function extractCapabilityUpdatesFromStructuredText(
  rawText: string,
  allowedKeys: Set<string>
): CapabilityDraft {
  const text = String(rawText || "").replace(/\r/g, "");
  if (!text.trim()) return {};

  const updates: CapabilityDraft = {};
  const lines = text.split("\n");
  let activeKey = "";
  let buffer: string[] = [];

  const commit = () => {
    if (!activeKey) return;
    const value = normalizeText(buffer.join(" ")).slice(0, 2400);
    if (value) updates[activeKey] = value;
    activeKey = "";
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+?)\s*$/);
    if (headingMatch) {
      const nextKey = normalizeCapabilityFieldKey(headingMatch[1], allowedKeys);
      if (nextKey) {
        commit();
        activeKey = nextKey;
        continue;
      }
    }

    const fieldMatch = trimmed.match(
      /^(?:[-*]\s*)?([a-zA-Z][a-zA-Z0-9 _()/-]{1,80})\s*[:\-]\s*([\s\S]*)$/
    );
    if (fieldMatch) {
      const nextKey = normalizeCapabilityFieldKey(fieldMatch[1], allowedKeys);
      if (nextKey) {
        commit();
        activeKey = nextKey;
        const initial = normalizeText(fieldMatch[2].replace(/^[-*]\s*/, ""));
        if (initial) buffer.push(initial);
        continue;
      }
    }

    if (activeKey) {
      buffer.push(trimmed.replace(/^[-*]\s*/, ""));
    }
  }

  commit();
  return updates;
}

function extractCapabilityDraftFromText(rawText: string, allowedKeys: Set<string>): CapabilityDraft {
  const fromJson = extractCapabilityUpdatesFromJsonText(rawText, allowedKeys);
  const fromStructuredText = extractCapabilityUpdatesFromStructuredText(rawText, allowedKeys);
  return { ...fromStructuredText, ...fromJson };
}

function looksLikeCapabilityDefinition(rawText: string): boolean {
  const text = String(rawText || "");
  if (!normalizeText(text)) return false;
  if (/\bcapability\s+(definition|card)\b/i.test(text)) return true;
  if (
    /\b(problem|trigger|inputs?|reasoning|action|output|human review|business value)\b\s*[:\-]/i.test(
      text
    )
  ) {
    const matches = text.match(
      /\b(problem|trigger|inputs?|reasoning|action|output|human review|business value)\b\s*[:\-]/gi
    );
    if ((matches?.length || 0) >= 3) return true;
  }
  return false;
}

function isWeakCapabilityValue(fieldKey: string, value: string): boolean {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return true;
  if (weakCapabilityPlaceholders.has(normalized)) return true;
  if (/^(yes|no|maybe|tbd|n\/a|na|none|unknown)$/i.test(normalized)) return true;
  if (normalized.length < 8) return true;
  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  if (fieldKey !== "capabilityName" && wordCount < 3) return true;
  return false;
}

function getWeakCapabilityFields(
  draft: CapabilityDraft,
  policy: PitchFieldPolicy
): string[] {
  const required = getRequiredFieldsForMode(policy, "capability_card");
  return required
    .map((field) => field.key)
    .filter((key) => {
      const value = normalizeText(draft[key]);
      if (!value) return false;
      return isWeakCapabilityValue(key, value);
    });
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

function coerceStringRecord(value: unknown): Record<string, string> {
  const record = asRecord(value) || {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const key = normalizeDynamicFieldKey(rawKey);
    if (!key) continue;
    const text = normalizeText(rawValue).slice(0, 2400);
    if (!text) continue;
    out[key] = text;
  }
  return out;
}

function coerceState(state: unknown, nowIso: string): PitchBuilderState {
  const base = createInitialState(nowIso);
  const record = asRecord(state);
  if (!record) return base;

  const mode = coerceMode(record.mode) || base.mode;
  const fields: PitchFields = coerceStringRecord(record.fields);
  const capabilityDraft: CapabilityDraft = coerceStringRecord(record.capabilityDraft);

  const cards = toArray(record.capabilityCards)
    .map((value) => asRecord(value))
    .filter((value): value is Record<string, unknown> => Boolean(value))
    .map((card) => {
      const extraFields = coerceStringRecord(card.extraFields);
      const next: CapabilityCard = {
        name: normalizeText(card.name),
        problem: normalizeText(card.problem),
        trigger: normalizeText(card.trigger),
        inputs: normalizeText(card.inputs),
        reasoning: normalizeText(card.reasoning),
        action: normalizeText(card.action),
        output: normalizeText(card.output),
        humanReview: normalizeText(card.humanReview),
        businessValue: normalizeText(card.businessValue),
      };
      if (Object.keys(extraFields).length > 0) next.extraFields = extraFields;
      return next;
    })
    .filter((card) =>
      coreCapabilityRequiredKeys.every((field) =>
        Boolean(normalizeText((card as Record<string, unknown>)[field]))
      )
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

  const phase = coercePhase(record.phase) || base.phase;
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
  for (const [rawKey, rawValue] of Object.entries(updates || {})) {
    const key = normalizeDynamicFieldKey(rawKey);
    if (!key) continue;
    const value = normalizeText(rawValue);
    if (value) state.fields[key] = value;
  }
}

function mergeCapabilityFields(state: PitchBuilderState, updates: CapabilityDraft): void {
  for (const [rawKey, rawValue] of Object.entries(updates || {})) {
    const key = normalizeDynamicFieldKey(rawKey);
    if (!key) continue;
    const value = normalizeText(rawValue);
    if (value) state.capabilityDraft[key] = value;
  }
}

function getRequiredFieldsForMode(
  policy: PitchFieldPolicy,
  mode: PitchBuilderMode
): PitchFieldDefinition[] {
  const normalizedMode = mode === "capability_card" ? "capability_card" : "pitch_builder";
  return getActivePitchFieldDefinitions(policy, normalizedMode).filter((field) => field.required);
}

function getMissingPitchFields(
  fields: PitchFields,
  policy: PitchFieldPolicy
): string[] {
  const required = getRequiredFieldsForMode(policy, "pitch_builder");
  return required
    .map((field) => field.key)
    .filter((key) => !normalizeText(fields[key]));
}

function getMissingCapabilityFields(
  draft: CapabilityDraft,
  policy: PitchFieldPolicy
): string[] {
  const required = getRequiredFieldsForMode(policy, "capability_card");
  return required
    .map((field) => field.key)
    .filter((key) => !normalizeText(draft[key]));
}

function inferPitchPhase(
  fields: PitchFields,
  policy: PitchFieldPolicy
): PitchBuilderPhase {
  const required = getRequiredFieldsForMode(policy, "pitch_builder");
  const missing = new Set(
    required
      .filter((field) => !normalizeText(fields[field.key]))
      .map((field) => field.key)
  );
  const phaseOrder: PitchFieldPhase[] = [
    "understand_idea",
    "define_agent",
    "build_workflow",
    "make_sellable",
    "finalize_pitch",
  ];
  for (const phase of phaseOrder) {
    if (required.some((field) => field.phase === phase && missing.has(field.key))) {
      return phase;
    }
  }
  return "finalize_pitch";
}

function computeReadiness(state: PitchBuilderState, policy: PitchFieldPolicy): number {
  if (state.mode === "capability_card") {
    const required = getRequiredFieldsForMode(policy, "capability_card");
    if (!required.length) return 100;
    const missing = getMissingCapabilityFields(state.capabilityDraft, policy);
    const weak = getWeakCapabilityFields(state.capabilityDraft, policy);
    const completed = required.length - missing.length;
    const baseScore = Math.round((completed / required.length) * 100);
    const weakPenalty = Math.round((weak.length / required.length) * 30);
    return Math.max(0, Math.min(100, baseScore - weakPenalty));
  }
  const required = getRequiredFieldsForMode(policy, "pitch_builder");
  if (!required.length) return 100;
  const missing = getMissingPitchFields(state.fields, policy);
  const completed = required.length - missing.length;
  return Math.max(0, Math.min(100, Math.round((completed / required.length) * 100)));
}

function extractJsonObject(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return "";
  return text.slice(start, end + 1);
}

function sanitizeFieldUpdates(
  value: unknown,
  allowedKeys: Set<string>
): PitchFields {
  const record = asRecord(value) || {};
  const updates: PitchFields = {};
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const key = normalizeDynamicFieldKey(rawKey);
    if (!key) continue;
    if (allowedKeys.size > 0 && !allowedKeys.has(key)) continue;
    const text = normalizeText(rawValue);
    if (!text) continue;
    updates[key] = text.slice(0, 2400);
  }
  return updates;
}

function sanitizeCapabilityUpdates(
  value: unknown,
  allowedKeys: Set<string>
): CapabilityDraft {
  const record = asRecord(value) || {};
  const updates: CapabilityDraft = {};
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const key = normalizeDynamicFieldKey(rawKey);
    if (!key) continue;
    if (allowedKeys.size > 0 && !allowedKeys.has(key)) continue;
    const text = normalizeText(rawValue);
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

function fallbackFieldPolicyDeltaFromFeedback(
  feedback: string
): PitchFieldPolicyDelta | undefined {
  const normalized = normalizeText(feedback).slice(0, 2000);
  if (!normalized) return undefined;

  const addMatches = Array.from(
    normalized.matchAll(/\badd\s+(?:a\s+)?field[:\s]+([a-zA-Z0-9 _-]{2,60})/gi)
  )
    .map((match) => normalizeText(match[1]))
    .filter(Boolean)
    .slice(0, 6);
  const removeMatches = Array.from(
    normalized.matchAll(/\bremove\s+(?:the\s+)?field[:\s]+([a-zA-Z0-9 _-]{2,60})/gi)
  )
    .map((match) => normalizeDynamicFieldKey(match[1]))
    .filter(Boolean)
    .slice(0, 6);

  if (!addMatches.length && !removeMatches.length) {
    return undefined;
  }

  const addFields: PitchFieldPolicyDelta["addFields"] = addMatches.map((label) => {
    const key = normalizeDynamicFieldKey(label.toLowerCase());
    return {
      key,
      mode: "pitch_builder",
      label,
      sectionTitle: label,
      fallbackQuestion: `What is the key point for ${label}?`,
      phase: "make_sellable",
      required: false,
      active: true,
    };
  });

  return {
    summary: `Field policy adjusted from reviewer feedback: ${normalized}`.slice(0, 2000),
    addFields,
    updateFields: [],
    removeFieldKeys: removeMatches,
  };
}

function sanitizeModelPayload(params: {
  raw: ModelPayload | null;
  allowedPitchKeys: Set<string>;
  allowedCapabilityKeys: Set<string>;
}): SanitizedModelPayload {
  const { raw, allowedPitchKeys, allowedCapabilityKeys } = params;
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
    fieldUpdates: sanitizeFieldUpdates(payload.fieldUpdates, allowedPitchKeys),
    capabilityDraftUpdates: sanitizeCapabilityUpdates(payload.capabilityDraftUpdates, allowedCapabilityKeys),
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
    fieldPolicyDelta: sanitizePitchFieldPolicyDelta(payload.fieldPolicyDelta),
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
  return (
    /\b(let'?s|lets|switch|go)\s+(to\s+)?(define\s+)?capabilit(y|ies)\b/i.test(message) ||
    /\bcapability\s+(definition|card)\s+mode\b/i.test(message)
  );
}

function wantsPitchMode(message: string): boolean {
  return (
    /\b(back|return|switch|go)\s+(to\s+)?pitch\b/i.test(message) ||
    /\bpitch\s+mode\b/i.test(message)
  );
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

function buildFallbackQuestion(
  state: PitchBuilderState,
  fieldPolicy: PitchFieldPolicy
): string {
  const mode = state.mode === "capability_card" ? "capability_card" : "pitch_builder";
  const activeFields = getActivePitchFieldDefinitions(fieldPolicy, mode);
  if (!activeFields.length) {
    return "What is the most important missing detail to clarify next?";
  }

  const missingKeys =
    mode === "capability_card"
      ? getMissingCapabilityFields(state.capabilityDraft, fieldPolicy)
      : getMissingPitchFields(state.fields, fieldPolicy);
  if (mode === "capability_card") {
    const weakKeys = getWeakCapabilityFields(state.capabilityDraft, fieldPolicy);
    if (weakKeys.length > 0) {
      const weakField = activeFields.find((field) => field.key === weakKeys[0]);
      if (weakField) {
        return `Can you make "${weakField.label}" more specific with concrete details instead of a placeholder?`;
      }
    }
  }
  const nextField = activeFields.find((field) => field.key === missingKeys[0])
    || activeFields.find((field) => field.required)
    || activeFields[0];
  return nextField?.fallbackQuestion || "What is the most important missing detail to clarify next?";
}

function buildSummaryBack(
  state: PitchBuilderState
): string {
  if (state.mode === "capability_card") {
    const name = normalizeText(state.capabilityDraft.capabilityName) || "This capability";
    const problem = normalizeText(state.capabilityDraft.problem);
    if (problem) return `${name} is currently framed around solving: ${problem}`;
    return `${name} is in capability definition mode (separate from pitch drafting, but connected to the final pitch).`;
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

function buildFinalPitch(
  state: PitchBuilderState,
  fieldPolicy: PitchFieldPolicy
): {
  sections: Array<{ title: string; content: string }>;
  threePagerMarkdown: string;
} {
  const get = (key: string, fallback: string) => normalizeText(state.fields[key]) || fallback;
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

  const corePitchKeys = new Set(pitchFieldKeys);
  const additionalFields = getActivePitchFieldDefinitions(fieldPolicy, "pitch_builder")
    .filter((field) => !corePitchKeys.has(field.key as PitchFieldKey));
  for (const field of additionalFields) {
    sections.push({
      title: `${sections.length + 1}. ${field.sectionTitle || field.label}`,
      content: get(field.key, "TBD"),
    });
  }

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
  fieldPolicy: PitchFieldPolicy;
}): string {
  const { state, latestUserInput, reviewerFeedback, action, mode, promptPolicy, fieldPolicy } = params;
  const recentConversation = state.conversation.slice(-8);
  const recommendationRequested = wantsRecommendationAssistance(latestUserInput);
  const policyBlock =
    promptPolicy.activeDirectives.length > 0
      ? promptPolicy.activeDirectives.map((row, index) => `${index + 1}. ${row}`).join("\n")
      : "(none)";
  const pitchFieldSchemaRows = getActivePitchFieldDefinitions(fieldPolicy, "pitch_builder").map((field) => ({
    key: field.key,
    label: field.label,
    phase: field.phase,
    required: field.required,
    question: field.fallbackQuestion,
  }));
  const capabilityFieldSchemaRows = getActivePitchFieldDefinitions(fieldPolicy, "capability_card").map((field) => ({
    key: field.key,
    label: field.label,
    phase: field.phase,
    required: field.required,
    question: field.fallbackQuestion,
  }));
  const pitchUpdateSchema = pitchFieldSchemaRows.length
    ? pitchFieldSchemaRows.map((row) => `"${row.key}": "string"`).join(", ")
    : '"field_key": "string"';
  const capabilityUpdateSchema = capabilityFieldSchemaRows.length
    ? capabilityFieldSchemaRows.map((row) => `"${row.key}": "string"`).join(", ")
    : '"field_key": "string"';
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
    "11) Capability definition is separate from pitch drafting: use capabilityDraftUpdates for capability-card content, and fieldUpdates for main pitch content.",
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
    `    ${pitchUpdateSchema}`,
    "  },",
    '  "capabilityDraftUpdates": {',
    `    ${capabilityUpdateSchema}`,
    "  },",
    '  "identifiedAgents": ["string"],',
    '  "splitRecommendation": {"shouldSplit": true, "rationale": "string", "proposedAgents": ["string"]},',
    '  "pressureTest": "single challenge statement",',
    '  "nextQuestion": "exactly one question",',
    '  "readinessScore": 0,',
    '  "promptPolicyDelta": {"summary":"string","addedDirectives":["string"],"removedDirectives":["string"]},',
    '  "fieldPolicyDelta": {"summary":"string","addFields":[{"key":"string","mode":"pitch_builder|capability_card","label":"string","sectionTitle":"string","fallbackQuestion":"string","phase":"understand_idea|define_agent|build_workflow|make_sellable|finalize_pitch","required":true,"active":true}],"updateFields":[{"key":"string","mode":"pitch_builder|capability_card","label":"string","sectionTitle":"string","fallbackQuestion":"string","phase":"understand_idea|define_agent|build_workflow|make_sellable|finalize_pitch","required":true,"active":true}],"removeFieldKeys":["string"]}',
    "}",
    "",
    "Never output markdown or prose outside JSON.",
    "Only provide promptPolicyDelta and fieldPolicyDelta when reviewer feedback exists.",
    "",
    `Current mode: ${mode}`,
    `Requested action: ${action}`,
    `Current phase: ${state.phase}`,
    `Field policy revision: ${fieldPolicy.currentRevision}`,
    "",
    "Active pitch_builder field schema:",
    JSON.stringify(pitchFieldSchemaRows, null, 2),
    "",
    "Active capability_card field schema:",
    JSON.stringify(capabilityFieldSchemaRows, null, 2),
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

function parseModelPayload(params: {
  raw: string;
  allowedPitchKeys: Set<string>;
  allowedCapabilityKeys: Set<string>;
}): SanitizedModelPayload | null {
  try {
    const jsonText = extractJsonObject(params.raw);
    if (!jsonText) return null;
    const parsed = JSON.parse(jsonText) as ModelPayload;
    return sanitizeModelPayload({
      raw: parsed,
      allowedPitchKeys: params.allowedPitchKeys,
      allowedCapabilityKeys: params.allowedCapabilityKeys,
    });
  } catch {
    return null;
  }
}

function shouldFinalizePitch(state: PitchBuilderState, action: PitchBuilderAction): boolean {
  if (state.mode !== "pitch_builder") return false;
  return action === "finalize";
}

function completeCapabilityCardIfReady(
  state: PitchBuilderState,
  fieldPolicy: PitchFieldPolicy
): boolean {
  if (state.mode !== "capability_card") return false;
  const missing = getMissingCapabilityFields(state.capabilityDraft, fieldPolicy);
  if (missing.length > 0) return false;
  const weak = getWeakCapabilityFields(state.capabilityDraft, fieldPolicy);
  if (weak.length > 0) return false;

  const extraFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(state.capabilityDraft)) {
    if (capabilityFieldKeys.includes(key as CapabilityFieldKey)) continue;
    const cleaned = normalizeText(value);
    if (!cleaned) continue;
    extraFields[key] = cleaned;
  }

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
  if (Object.keys(extraFields).length > 0) {
    nextCard.extraFields = extraFields;
  }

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
  modelId?: string;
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
  fieldPolicy: {
    currentRevision: number;
    updatedAt: string;
    activePitchFieldCount: number;
    activeCapabilityFieldCount: number;
    persisted: boolean;
    latestRevision?: unknown;
  };
  fieldPolicyUpdate?:
    | {
        applied: boolean;
        persisted: boolean;
        revision?: number;
        summary: string;
        addedFieldKeys: string[];
        updatedFieldKeys: string[];
        removedFieldKeys: string[];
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
  let {
    policy: fieldPolicy,
    persisted: fieldPolicyPersisted,
  } = await loadPitchFieldPolicy(nowIso);

  const allowedPitchKeys = new Set(
    getActivePitchFieldDefinitions(fieldPolicy, "pitch_builder").map((field) => field.key)
  );
  const allowedCapabilityKeys = new Set(
    getActivePitchFieldDefinitions(fieldPolicy, "capability_card").map((field) => field.key)
  );
  const heuristicCapabilityUpdates = extractCapabilityDraftFromText(
    userText,
    allowedCapabilityKeys
  );
  if (Object.keys(heuristicCapabilityUpdates).length > 0) {
    mergeCapabilityFields(workingState, heuristicCapabilityUpdates);
  }

  const capabilitySignalStrong =
    Object.keys(heuristicCapabilityUpdates).length >= 3 || looksLikeCapabilityDefinition(userText);
  if (!explicitMode) {
    if (wantsPitchMode(userText)) {
      workingState.mode = "pitch_builder";
    } else if (wantsCapabilityMode(userText)) {
      workingState.mode = "capability_card";
    } else if (
      normalizedAction !== "finalize" &&
      capabilitySignalStrong &&
      !wantsPitchMode(userText)
    ) {
      workingState.mode = "capability_card";
    }
  }
  workingState.phase = inferPitchPhase(workingState.fields, fieldPolicy);

  const requestedModelId = normalizeText(input.modelId).slice(0, 120);
  const modelId =
    requestedModelId ||
    process.env.AGENT_CAPABILITY_PITCH_MODEL ||
    DEFAULT_PITCH_BUILDER_MODEL;
  const prompt = buildPrompt({
    state: workingState,
    latestUserInput: userText,
    reviewerFeedback: reviewerFeedbackText,
    action: normalizedAction,
    mode: workingState.mode,
    promptPolicy,
    fieldPolicy,
  });

  let modelPayload: SanitizedModelPayload | null = null;
  try {
    const result = await generateText({
      model: pitchBuilderGateway.languageModel(modelId),
      temperature: 0.2,
      maxOutputTokens: 1200,
      prompt,
    });
    modelPayload = parseModelPayload({
      raw: result.text,
      allowedPitchKeys,
      allowedCapabilityKeys,
    });
  } catch {
    modelPayload = null;
  }

  if (modelPayload?.mode) {
    workingState.mode = modelPayload.mode;
  }
  mergePitchFields(workingState, modelPayload?.fieldUpdates || {});
  mergeCapabilityFields(workingState, heuristicCapabilityUpdates);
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
  let fieldPolicyUpdate:
    | {
        applied: boolean;
        persisted: boolean;
        revision?: number;
        summary: string;
        addedFieldKeys: string[];
        updatedFieldKeys: string[];
        removedFieldKeys: string[];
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

    const proposedFieldDelta =
      modelPayload?.fieldPolicyDelta ||
      fallbackFieldPolicyDeltaFromFeedback(reviewerFeedbackText);
    if (proposedFieldDelta) {
      const appliedFieldPolicy = applyPitchFieldPolicyDelta({
        policy: fieldPolicy,
        feedback: reviewerFeedbackText,
        delta: proposedFieldDelta,
        reviewer: reviewerIdentity,
        nowIso,
      });
      fieldPolicy = appliedFieldPolicy.nextPolicy;
      if (appliedFieldPolicy.applied) {
        try {
          const saved = await savePitchFieldPolicy(fieldPolicy);
          fieldPolicy = saved.policy;
          fieldPolicyPersisted = saved.persisted;
          fieldPolicyUpdate = {
            applied: true,
            persisted: saved.persisted,
            revision: appliedFieldPolicy.revision?.revision,
            summary: proposedFieldDelta.summary,
            addedFieldKeys: appliedFieldPolicy.revision?.addedFieldKeys || [],
            updatedFieldKeys: appliedFieldPolicy.revision?.updatedFieldKeys || [],
            removedFieldKeys: appliedFieldPolicy.revision?.removedFieldKeys || [],
          };
        } catch (error) {
          fieldPolicyUpdate = {
            applied: true,
            persisted: false,
            revision: appliedFieldPolicy.revision?.revision,
            summary: proposedFieldDelta.summary,
            addedFieldKeys: appliedFieldPolicy.revision?.addedFieldKeys || [],
            updatedFieldKeys: appliedFieldPolicy.revision?.updatedFieldKeys || [],
            removedFieldKeys: appliedFieldPolicy.revision?.removedFieldKeys || [],
            error:
              error instanceof Error
                ? error.message
                : "Failed to persist field policy update.",
          };
        }
      } else {
        fieldPolicyUpdate = {
          applied: false,
          persisted: fieldPolicyPersisted,
          summary: proposedFieldDelta.summary,
          addedFieldKeys: [],
          updatedFieldKeys: [],
          removedFieldKeys: [],
        };
      }
    }
  }

  const capabilityCardCompleted = completeCapabilityCardIfReady(workingState, fieldPolicy);
  workingState.phase = inferPitchPhase(workingState.fields, fieldPolicy);
  workingState.lastUpdatedAt = nowIso;

  const heuristicReadiness = computeReadiness(workingState, fieldPolicy);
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
    ? buildFinalPitch(workingState, fieldPolicy)
    : null;

  let nextQuestion = "";
  if (!finalPitch) {
    if (capabilityCardCompleted) {
      nextQuestion =
        "Capability card captured. Do you want to define another capability or return to the main pitch?";
    } else {
      nextQuestion = toSingleQuestion(
        modelPayload?.nextQuestion || "",
        buildFallbackQuestion(workingState, fieldPolicy)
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
    fieldPolicy: {
      currentRevision: fieldPolicy.currentRevision,
      updatedAt: fieldPolicy.updatedAt,
      activePitchFieldCount: getActivePitchFieldDefinitions(fieldPolicy, "pitch_builder").length,
      activeCapabilityFieldCount: getActivePitchFieldDefinitions(fieldPolicy, "capability_card").length,
      persisted: fieldPolicyPersisted,
      latestRevision: fieldPolicy.revisions.at(-1) || undefined,
    },
    fieldPolicyUpdate,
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
        modelId: z
          .string()
          .optional()
          .describe("Optional model override for this run."),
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
      modelId,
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
          modelId,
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
