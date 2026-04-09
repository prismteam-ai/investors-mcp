import {
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";
import type { PitchPromptPolicyReviewer } from "@/lib/mcp/pitchPromptPolicy";

const PITCH_FIELD_POLICY_KEY = "agent-capability-pitch-field-policy";
const MAX_FIELDS = 120;
const MAX_REVISIONS = 120;
const MAX_KEY_LENGTH = 64;
const MAX_LABEL_LENGTH = 120;
const MAX_QUESTION_LENGTH = 320;
const MAX_SECTION_LENGTH = 120;

export type PitchFieldMode = "pitch_builder" | "capability_card";
export type PitchFieldPhase =
  | "understand_idea"
  | "define_agent"
  | "build_workflow"
  | "make_sellable"
  | "finalize_pitch";

export type PitchFieldDefinition = {
  key: string;
  mode: PitchFieldMode;
  label: string;
  sectionTitle: string;
  fallbackQuestion: string;
  phase: PitchFieldPhase;
  required: boolean;
  active: boolean;
  order: number;
};

export type PitchFieldPolicyRevision = {
  revision: number;
  createdAt: string;
  trigger: "reviewer_feedback";
  reviewer?: PitchPromptPolicyReviewer;
  feedback: string;
  summary: string;
  addedFieldKeys: string[];
  updatedFieldKeys: string[];
  removedFieldKeys: string[];
};

export type PitchFieldPolicy = {
  version: 1;
  key: string;
  updatedAt: string;
  currentRevision: number;
  fields: PitchFieldDefinition[];
  revisions: PitchFieldPolicyRevision[];
};

export type PitchFieldPolicyDeltaField = {
  key: string;
  mode?: PitchFieldMode;
  label?: string;
  sectionTitle?: string;
  fallbackQuestion?: string;
  phase?: PitchFieldPhase;
  required?: boolean;
  active?: boolean;
  order?: number;
};

export type PitchFieldPolicyDelta = {
  summary: string;
  addFields: PitchFieldPolicyDeltaField[];
  updateFields: PitchFieldPolicyDeltaField[];
  removeFieldKeys: string[];
};

const defaultPitchFields: Array<
  Omit<PitchFieldDefinition, "mode" | "order" | "active"> & { key: string }
> = [
  {
    key: "agentName",
    label: "Agent Name",
    sectionTitle: "Agent Name",
    fallbackQuestion: "What is the clearest commercial name for this Agent capability?",
    phase: "define_agent",
    required: true,
  },
  {
    key: "oneLiner",
    label: "One-Liner",
    sectionTitle: "One-Liner",
    fallbackQuestion:
      "Can you complete this in one sentence: '[Agent] helps [user] do [job] by [method], resulting in [outcome]'?",
    phase: "define_agent",
    required: true,
  },
  {
    key: "primaryUserOrBuyer",
    label: "Primary User or Buyer",
    sectionTitle: "Primary User or Buyer",
    fallbackQuestion: "Who is the primary user or buyer for this Agent?",
    phase: "understand_idea",
    required: true,
  },
  {
    key: "jobToBeDone",
    label: "Job To Be Done",
    sectionTitle: "Job To Be Done",
    fallbackQuestion: "What is the exact job this user is trying to get done?",
    phase: "understand_idea",
    required: true,
  },
  {
    key: "customerProblem",
    label: "Customer Problem",
    sectionTitle: "Customer Problem",
    fallbackQuestion: "What painful, recurring problem are they facing today?",
    phase: "understand_idea",
    required: true,
  },
  {
    key: "whyCurrentSolutionsFail",
    label: "Why Current Solutions Fail",
    sectionTitle: "Why Current Solutions Fail",
    fallbackQuestion: "Why do current tools or workflows fail to solve this well enough?",
    phase: "define_agent",
    required: true,
  },
  {
    key: "whatAgentDoes",
    label: "What the Agent Does",
    sectionTitle: "What the Agent Does",
    fallbackQuestion: "What does this Agent do end-to-end that changes the outcome?",
    phase: "define_agent",
    required: true,
  },
  {
    key: "agentBoundaries",
    label: "Agent Boundaries",
    sectionTitle: "Agent Boundaries",
    fallbackQuestion:
      "Where does this Agent stop so it stays a single, standalone Agent rather than a broad platform?",
    phase: "define_agent",
    required: true,
  },
  {
    key: "workflowTrigger",
    label: "Workflow Trigger",
    sectionTitle: "Workflow Trigger",
    fallbackQuestion: "What event or condition triggers this Agent to start working?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "workflowInputs",
    label: "Workflow Inputs",
    sectionTitle: "Workflow Inputs",
    fallbackQuestion: "What concrete inputs does the Agent need to operate reliably?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "workflowReasoning",
    label: "Workflow Reasoning",
    sectionTitle: "Workflow Reasoning",
    fallbackQuestion: "What decisions or reasoning steps does the Agent perform?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "workflowActions",
    label: "Workflow Actions",
    sectionTitle: "Workflow Actions",
    fallbackQuestion: "What actions does the Agent take in systems or workflows?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "workflowOutputs",
    label: "Workflow Outputs",
    sectionTitle: "Workflow Outputs",
    fallbackQuestion: "What outputs does the Agent produce, and for whom?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "humanOversightModel",
    label: "Human Oversight Model",
    sectionTitle: "Human Oversight Model",
    fallbackQuestion: "Where does human review or approval sit in this workflow?",
    phase: "build_workflow",
    required: true,
  },
  {
    key: "businessValue",
    label: "Business Value",
    sectionTitle: "Business Value",
    fallbackQuestion: "What measurable business value does this Agent create?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "differentiation",
    label: "Differentiation",
    sectionTitle: "Differentiation",
    fallbackQuestion: "Why is this meaningfully different from a basic feature or automation script?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "standaloneAgentRationale",
    label: "Standalone Agent Rationale",
    sectionTitle: "Why This Is a Standalone Agent",
    fallbackQuestion:
      "Why should this be sold as a standalone Agent rather than bundled into another product?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "pricingWhatYouChargeFor",
    label: "Pricing: What You Charge For",
    sectionTitle: "Pricing Logic (Per Agent)",
    fallbackQuestion:
      "What exactly are you charging for per Agent (capacity, decisions, workflows, or outcomes)?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "pricingWhySeparable",
    label: "Pricing: Why Separable",
    sectionTitle: "Pricing Logic (Per Agent)",
    fallbackQuestion: "Why is that pricing unit separable from your other product features?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "pricingValueUnit",
    label: "Pricing: Value Unit",
    sectionTitle: "Pricing Logic (Per Agent)",
    fallbackQuestion:
      "What is the unit of value for pricing (for example: agent seat, workflow lane, or managed queue)?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "pricingDrivers",
    label: "Pricing Drivers",
    sectionTitle: "Pricing Logic (Per Agent)",
    fallbackQuestion: "What variables should drive price changes as customer usage scales?",
    phase: "make_sellable",
    required: true,
  },
  {
    key: "risksAndControls",
    label: "Risks + Controls",
    sectionTitle: "Risks + Controls",
    fallbackQuestion: "What are the top risks, and what controls reduce each risk?",
    phase: "finalize_pitch",
    required: true,
  },
  {
    key: "proofValidation",
    label: "Proof / Validation",
    sectionTitle: "Proof / Validation",
    fallbackQuestion: "What proof points or pilots would validate this quickly?",
    phase: "finalize_pitch",
    required: true,
  },
  {
    key: "finalAsk",
    label: "Final Ask",
    sectionTitle: "Final Ask",
    fallbackQuestion: "What specific decision or commitment are you asking for in the final pitch?",
    phase: "finalize_pitch",
    required: true,
  },
];

const defaultCapabilityFields: Array<
  Omit<PitchFieldDefinition, "mode" | "order" | "active" | "phase"> & {
    key: string;
    phase?: PitchFieldPhase;
  }
> = [
  {
    key: "capabilityName",
    label: "Capability Name",
    sectionTitle: "Capability Name",
    fallbackQuestion: "What should we call this capability?",
    required: false,
  },
  {
    key: "problem",
    label: "Problem",
    sectionTitle: "Problem",
    fallbackQuestion: "What problem does this capability solve?",
    required: true,
  },
  {
    key: "trigger",
    label: "Trigger",
    sectionTitle: "Trigger",
    fallbackQuestion: "What triggers this capability to run?",
    required: true,
  },
  {
    key: "inputs",
    label: "Inputs",
    sectionTitle: "Inputs",
    fallbackQuestion: "What inputs does it use?",
    required: true,
  },
  {
    key: "reasoning",
    label: "Reasoning",
    sectionTitle: "Reasoning",
    fallbackQuestion: "What reasoning does it perform?",
    required: true,
  },
  {
    key: "action",
    label: "Action",
    sectionTitle: "Action",
    fallbackQuestion: "What action does it take?",
    required: true,
  },
  {
    key: "output",
    label: "Output",
    sectionTitle: "Output",
    fallbackQuestion: "What output does it produce?",
    required: true,
  },
  {
    key: "humanReview",
    label: "Human Review",
    sectionTitle: "Human Review",
    fallbackQuestion: "Does this require human review, and where?",
    required: true,
  },
  {
    key: "businessValue",
    label: "Business Value",
    sectionTitle: "Business Value",
    fallbackQuestion: "What business value does this capability create?",
    required: true,
  },
];

function normalizeText(value: unknown): string {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeFieldKey(value: unknown): string {
  const slug = normalizeText(value)
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_KEY_LENGTH);
  if (!slug) return "";
  if (/^[a-zA-Z_]/.test(slug)) return slug;
  return `f_${slug}`.slice(0, MAX_KEY_LENGTH);
}

function normalizePhase(value: unknown): PitchFieldPhase {
  const phase = normalizeText(value).toLowerCase();
  if (phase === "understand_idea") return "understand_idea";
  if (phase === "define_agent") return "define_agent";
  if (phase === "build_workflow") return "build_workflow";
  if (phase === "make_sellable") return "make_sellable";
  if (phase === "finalize_pitch") return "finalize_pitch";
  return "make_sellable";
}

function normalizeMode(value: unknown): PitchFieldMode {
  const mode = normalizeText(value).toLowerCase();
  return mode === "capability_card" ? "capability_card" : "pitch_builder";
}

function normalizeReviewerSource(
  value: unknown
): PitchPromptPolicyReviewer["source"] {
  const source = normalizeText(value).toLowerCase();
  if (source === "google_chat") return "google_chat";
  if (source === "mcp") return "mcp";
  if (source === "api") return "api";
  return "unknown";
}

function normalizeReviewer(value: unknown): PitchPromptPolicyReviewer | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const email = normalizeText(source.email).toLowerCase().slice(0, 320);
  const displayName = normalizeText(source.displayName).slice(0, 160);
  const id = normalizeText(source.id).slice(0, 160) || email || displayName || "";
  if (!id) return undefined;
  return {
    id,
    email: email || undefined,
    displayName: displayName || undefined,
    source: normalizeReviewerSource(source.source),
  };
}

function createDefaultFields(): PitchFieldDefinition[] {
  let order = 1;
  const pitchRows: PitchFieldDefinition[] = defaultPitchFields.map((field) => ({
    key: field.key,
    mode: "pitch_builder" as const,
    label: field.label,
    sectionTitle: field.sectionTitle,
    fallbackQuestion: field.fallbackQuestion,
    phase: field.phase,
    required: field.required,
    active: true,
    order: order++,
  }));
  const capabilityRows: PitchFieldDefinition[] = defaultCapabilityFields.map((field) => ({
    key: field.key,
    mode: "capability_card" as const,
    label: field.label,
    sectionTitle: field.sectionTitle,
    fallbackQuestion: field.fallbackQuestion,
    phase: field.phase || "build_workflow",
    required: field.required,
    active: true,
    order: order++,
  }));
  return [...pitchRows, ...capabilityRows];
}

function createDefaultPolicy(nowIso: string): PitchFieldPolicy {
  return {
    version: 1,
    key: PITCH_FIELD_POLICY_KEY,
    updatedAt: nowIso,
    currentRevision: 0,
    fields: createDefaultFields(),
    revisions: [],
  };
}

function normalizeFieldDefinition(
  value: unknown,
  orderFallback: number
): PitchFieldDefinition | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const key = normalizeFieldKey(row.key);
  if (!key) return null;
  const mode = normalizeMode(row.mode);
  const label = normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) || key;
  const sectionTitle = normalizeText(row.sectionTitle).slice(0, MAX_SECTION_LENGTH) || label;
  const fallbackQuestion =
    normalizeText(row.fallbackQuestion).slice(0, MAX_QUESTION_LENGTH) ||
    `What should we define for ${label}?`;
  const phase = normalizePhase(row.phase);
  const required = row.required === true || normalizeText(row.required).toLowerCase() === "true";
  const active = row.active !== false && normalizeText(row.active).toLowerCase() !== "false";
  const parsedOrder = Number.parseInt(String(row.order || ""), 10);
  const order = Number.isFinite(parsedOrder) ? Math.max(1, parsedOrder) : orderFallback;
  return {
    key,
    mode,
    label,
    sectionTitle,
    fallbackQuestion,
    phase,
    required,
    active,
    order,
  };
}

function normalizePolicy(value: unknown, nowIso: string): PitchFieldPolicy {
  const fallback = createDefaultPolicy(nowIso);
  const source =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  const revisionRaw = Number.parseInt(String(source.currentRevision || ""), 10);
  const fieldSource = Array.isArray(source.fields) ? source.fields : fallback.fields;
  const dedupe = new Map<string, PitchFieldDefinition>();
  let fallbackOrder = 1;
  for (const row of fieldSource) {
    const normalized = normalizeFieldDefinition(row, fallbackOrder++);
    if (!normalized) continue;
    const composite = `${normalized.mode}:${normalized.key}`;
    dedupe.set(composite, normalized);
    if (dedupe.size >= MAX_FIELDS) break;
  }
  const fields = Array.from(dedupe.values()).sort((a, b) => a.order - b.order);

  const revisions = (Array.isArray(source.revisions) ? source.revisions : [])
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const record = row as Record<string, unknown>;
      const revision = Number.parseInt(String(record.revision || ""), 10);
      if (!Number.isFinite(revision) || revision < 1) return null;
      const feedback = normalizeText(record.feedback).slice(0, 8000);
      const summary = normalizeText(record.summary).slice(0, 2000);
      const addedFieldKeys = Array.isArray(record.addedFieldKeys)
        ? record.addedFieldKeys.map((v) => normalizeFieldKey(v)).filter(Boolean).slice(0, 40)
        : [];
      const updatedFieldKeys = Array.isArray(record.updatedFieldKeys)
        ? record.updatedFieldKeys.map((v) => normalizeFieldKey(v)).filter(Boolean).slice(0, 40)
        : [];
      const removedFieldKeys = Array.isArray(record.removedFieldKeys)
        ? record.removedFieldKeys.map((v) => normalizeFieldKey(v)).filter(Boolean).slice(0, 40)
        : [];
      const next: PitchFieldPolicyRevision = {
        revision,
        createdAt: normalizeText(record.createdAt) || nowIso,
        trigger: "reviewer_feedback",
        feedback,
        summary,
        addedFieldKeys,
        updatedFieldKeys,
        removedFieldKeys,
      };
      const reviewer = normalizeReviewer(record.reviewer);
      if (reviewer) next.reviewer = reviewer;
      return next;
    })
    .filter((row): row is PitchFieldPolicyRevision => row !== null)
    .sort((a, b) => a.revision - b.revision)
    .slice(-MAX_REVISIONS);

  return {
    version: 1,
    key: PITCH_FIELD_POLICY_KEY,
    updatedAt: normalizeText(source.updatedAt) || nowIso,
    currentRevision:
      Number.isFinite(revisionRaw) && revisionRaw >= 0 ? revisionRaw : revisions.at(-1)?.revision || 0,
    fields: fields.length ? fields : fallback.fields,
    revisions,
  };
}

function pruneRevisionList(revisions: PitchFieldPolicyRevision[]): PitchFieldPolicyRevision[] {
  if (revisions.length <= MAX_REVISIONS) return revisions;
  return revisions.slice(revisions.length - MAX_REVISIONS);
}

function normalizeDeltaField(value: unknown): PitchFieldPolicyDeltaField | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const key = normalizeFieldKey(row.key);
  if (!key) return null;
  const modeRaw = normalizeText(row.mode).toLowerCase();
  const mode = modeRaw ? normalizeMode(modeRaw) : undefined;
  const label = normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) || undefined;
  const sectionTitle = normalizeText(row.sectionTitle).slice(0, MAX_SECTION_LENGTH) || undefined;
  const fallbackQuestion = normalizeText(row.fallbackQuestion).slice(0, MAX_QUESTION_LENGTH) || undefined;
  const phase = normalizeText(row.phase) ? normalizePhase(row.phase) : undefined;
  const orderRaw = Number.parseInt(String(row.order || ""), 10);
  const required =
    row.required === true
      ? true
      : row.required === false
        ? false
        : undefined;
  const active =
    row.active === true
      ? true
      : row.active === false
        ? false
        : undefined;
  return {
    key,
    mode,
    label,
    sectionTitle,
    fallbackQuestion,
    phase,
    required,
    active,
    order: Number.isFinite(orderRaw) ? Math.max(1, orderRaw) : undefined,
  };
}

export function sanitizePitchFieldPolicyDelta(value: unknown): PitchFieldPolicyDelta | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const summary = normalizeText(source.summary).slice(0, 2000);
  const addFields = (Array.isArray(source.addFields) ? source.addFields : [])
    .map((row) => normalizeDeltaField(row))
    .filter((row): row is PitchFieldPolicyDeltaField => Boolean(row))
    .slice(0, 24);
  const updateFields = (Array.isArray(source.updateFields) ? source.updateFields : [])
    .map((row) => normalizeDeltaField(row))
    .filter((row): row is PitchFieldPolicyDeltaField => Boolean(row))
    .slice(0, 24);
  const removeFieldKeys = (Array.isArray(source.removeFieldKeys) ? source.removeFieldKeys : [])
    .map((row) => normalizeFieldKey(row))
    .filter(Boolean)
    .slice(0, 24);

  if (!summary && !addFields.length && !updateFields.length && !removeFieldKeys.length) {
    return undefined;
  }

  return {
    summary,
    addFields,
    updateFields,
    removeFieldKeys,
  };
}

export function getDefaultPitchFieldPolicy(nowIso = new Date().toISOString()): PitchFieldPolicy {
  return createDefaultPolicy(nowIso);
}

export async function loadPitchFieldPolicy(
  nowIso = new Date().toISOString()
): Promise<{ policy: PitchFieldPolicy; persisted: boolean }> {
  if (!isPostgresConfigured()) {
    return { policy: createDefaultPolicy(nowIso), persisted: false };
  }
  const raw = await loadAutomationSettingsFromDb(PITCH_FIELD_POLICY_KEY);
  return { policy: normalizePolicy(raw, nowIso), persisted: true };
}

export async function savePitchFieldPolicy(
  policy: PitchFieldPolicy
): Promise<{ policy: PitchFieldPolicy; persisted: boolean }> {
  const normalized = normalizePolicy(policy, new Date().toISOString());
  if (!isPostgresConfigured()) {
    return { policy: normalized, persisted: false };
  }
  await saveAutomationSettingsToDb(PITCH_FIELD_POLICY_KEY, normalized);
  return { policy: normalized, persisted: true };
}

export function getActivePitchFieldDefinitions(
  policy: PitchFieldPolicy,
  mode: PitchFieldMode
): PitchFieldDefinition[] {
  return policy.fields
    .filter((field) => field.mode === mode && field.active)
    .sort((a, b) => a.order - b.order);
}

export function getPitchFieldQuestionCatalog(policy: PitchFieldPolicy): {
  pitchBuilder: Array<{
    field: string;
    label: string;
    question: string;
    required: boolean;
    phase: PitchFieldPhase;
  }>;
  capabilityCard: Array<{
    field: string;
    label: string;
    question: string;
    required: boolean;
    phase: PitchFieldPhase;
  }>;
} {
  const pitchBuilder = getActivePitchFieldDefinitions(policy, "pitch_builder").map((field) => ({
    field: field.key,
    label: field.label,
    question: field.fallbackQuestion,
    required: field.required,
    phase: field.phase,
  }));
  const capabilityCard = getActivePitchFieldDefinitions(policy, "capability_card").map((field) => ({
    field: field.key,
    label: field.label,
    question: field.fallbackQuestion,
    required: field.required,
    phase: field.phase,
  }));
  return { pitchBuilder, capabilityCard };
}

export function applyPitchFieldPolicyDelta(params: {
  policy: PitchFieldPolicy;
  feedback: string;
  delta: PitchFieldPolicyDelta;
  reviewer?: PitchPromptPolicyReviewer | null;
  nowIso?: string;
}): {
  nextPolicy: PitchFieldPolicy;
  applied: boolean;
  revision?: PitchFieldPolicyRevision;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const feedback = normalizeText(params.feedback).slice(0, 8000);
  const summary = normalizeText(params.delta.summary).slice(0, 2000);
  const addFields = params.delta.addFields || [];
  const updateFields = params.delta.updateFields || [];
  const removeFieldKeys = new Set((params.delta.removeFieldKeys || []).map((row) => normalizeFieldKey(row)));

  let changed = false;
  const addedFieldKeys: string[] = [];
  const updatedFieldKeys: string[] = [];
  const removedFieldKeys: string[] = [];

  let fields = params.policy.fields.map((field) => ({ ...field }));

  if (removeFieldKeys.size > 0) {
    const beforeCount = fields.length;
    fields = fields.filter((field) => !removeFieldKeys.has(field.key));
    if (fields.length !== beforeCount) {
      changed = true;
      for (const key of removeFieldKeys) removedFieldKeys.push(key);
    }
  }

  const fieldIndexByComposite = new Map<string, number>();
  fields.forEach((field, index) => {
    fieldIndexByComposite.set(`${field.mode}:${field.key}`, index);
  });

  const maxOrder = fields.reduce((max, field) => Math.max(max, field.order), 0);
  let nextOrder = maxOrder + 1;

  for (const row of addFields) {
    const key = normalizeFieldKey(row.key);
    if (!key) continue;
    const mode = row.mode || "pitch_builder";
    const composite = `${mode}:${key}`;
    if (fieldIndexByComposite.has(composite)) continue;
    const next: PitchFieldDefinition = {
      key,
      mode,
      label: normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) || key,
      sectionTitle:
        normalizeText(row.sectionTitle).slice(0, MAX_SECTION_LENGTH) ||
        normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) ||
        key,
      fallbackQuestion:
        normalizeText(row.fallbackQuestion).slice(0, MAX_QUESTION_LENGTH) ||
        `What should we define for ${normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) || key}?`,
      phase: row.phase || (mode === "capability_card" ? "build_workflow" : "make_sellable"),
      required: row.required === true,
      active: row.active !== false,
      order: Number.isFinite(row.order || NaN) ? Math.max(1, Number(row.order)) : nextOrder++,
    };
    fields.push(next);
    fieldIndexByComposite.set(composite, fields.length - 1);
    addedFieldKeys.push(key);
    changed = true;
    if (fields.length >= MAX_FIELDS) break;
  }

  for (const row of updateFields) {
    const key = normalizeFieldKey(row.key);
    if (!key) continue;
    const candidateModes: PitchFieldMode[] = row.mode
      ? [row.mode]
      : ["pitch_builder", "capability_card"];

    for (const mode of candidateModes) {
      const composite = `${mode}:${key}`;
      const index = fieldIndexByComposite.get(composite);
      if (index === undefined) continue;
      const existing = fields[index];
      const next: PitchFieldDefinition = {
        ...existing,
        label: normalizeText(row.label).slice(0, MAX_LABEL_LENGTH) || existing.label,
        sectionTitle:
          normalizeText(row.sectionTitle).slice(0, MAX_SECTION_LENGTH) || existing.sectionTitle,
        fallbackQuestion:
          normalizeText(row.fallbackQuestion).slice(0, MAX_QUESTION_LENGTH) ||
          existing.fallbackQuestion,
        phase: row.phase || existing.phase,
        required: row.required === undefined ? existing.required : row.required,
        active: row.active === undefined ? existing.active : row.active,
        order:
          row.order && Number.isFinite(row.order)
            ? Math.max(1, Math.round(row.order))
            : existing.order,
      };
      const fingerprintBefore = JSON.stringify(existing);
      const fingerprintAfter = JSON.stringify(next);
      if (fingerprintBefore !== fingerprintAfter) {
        fields[index] = next;
        updatedFieldKeys.push(key);
        changed = true;
      }
    }
  }

  fields = fields
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_FIELDS);

  if (!changed && !summary) {
    return { nextPolicy: params.policy, applied: false };
  }

  const revision: PitchFieldPolicyRevision = {
    revision: params.policy.currentRevision + 1,
    createdAt: nowIso,
    trigger: "reviewer_feedback",
    feedback,
    summary,
    addedFieldKeys: Array.from(new Set(addedFieldKeys)).slice(0, 40),
    updatedFieldKeys: Array.from(new Set(updatedFieldKeys)).slice(0, 40),
    removedFieldKeys: Array.from(new Set(removedFieldKeys)).slice(0, 40),
  };
  const reviewer = normalizeReviewer(params.reviewer);
  if (reviewer) revision.reviewer = reviewer;

  const nextPolicy: PitchFieldPolicy = {
    ...params.policy,
    updatedAt: nowIso,
    currentRevision: revision.revision,
    fields,
    revisions: pruneRevisionList(params.policy.revisions.concat(revision)),
  };
  return { nextPolicy, applied: true, revision };
}
