import {
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

const PITCH_PROMPT_POLICY_KEY = "agent-capability-pitch-policy";
const MAX_DIRECTIVES = 40;
const MAX_DIRECTIVE_LENGTH = 240;
const MAX_REVISIONS = 120;
const MAX_REVIEWER_ID_LENGTH = 160;
const MAX_REVIEWER_EMAIL_LENGTH = 320;
const MAX_REVIEWER_NAME_LENGTH = 160;

export type PitchPromptPolicyReviewer = {
  id: string;
  email?: string;
  displayName?: string;
  source: "google_chat" | "mcp" | "api" | "unknown";
};

export type PitchPromptPolicyRevision = {
  revision: number;
  createdAt: string;
  trigger: "reviewer_feedback";
  reviewer?: PitchPromptPolicyReviewer;
  feedback: string;
  summary: string;
  addedDirectives: string[];
  removedDirectives: string[];
};

export type PitchPromptPolicy = {
  version: 1;
  key: string;
  updatedAt: string;
  currentRevision: number;
  activeDirectives: string[];
  revisions: PitchPromptPolicyRevision[];
};

export type PitchPromptPolicyDelta = {
  summary: string;
  addedDirectives: string[];
  removedDirectives: string[];
};

const DEFAULT_DIRECTIVES = [
  "Prioritize one-question-at-a-time guidance and avoid multi-question turns.",
  "Challenge vague statements and force concrete, commercial language.",
  "Stress-test whether the idea is truly a standalone Agent and not just a feature.",
  "Surface pricing logic in terms of unit of value, separability, and measurable outcomes.",
  "Call out when multiple Agents are bundled together and propose a split.",
];

function normalizeText(value: unknown): string {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

  const email = normalizeText(source.email).toLowerCase().slice(0, MAX_REVIEWER_EMAIL_LENGTH);
  const displayName = normalizeText(source.displayName).slice(0, MAX_REVIEWER_NAME_LENGTH);
  const id = normalizeText(source.id)
    .slice(0, MAX_REVIEWER_ID_LENGTH)
    || email
    || displayName
    || "";
  if (!id) return undefined;

  return {
    id,
    email: email || undefined,
    displayName: displayName || undefined,
    source: normalizeReviewerSource(source.source),
  };
}

function uniqueDirectives(values: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const value of values) {
    const cleaned = normalizeText(value).slice(0, MAX_DIRECTIVE_LENGTH);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_DIRECTIVES) break;
  }

  return out;
}

function createDefaultPolicy(nowIso: string): PitchPromptPolicy {
  return {
    version: 1,
    key: PITCH_PROMPT_POLICY_KEY,
    updatedAt: nowIso,
    currentRevision: 0,
    activeDirectives: DEFAULT_DIRECTIVES,
    revisions: [],
  };
}

function normalizePolicy(value: unknown, nowIso: string): PitchPromptPolicy {
  const fallback = createDefaultPolicy(nowIso);
  const source =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  const revisionRaw = Number.parseInt(String(source.currentRevision || ""), 10);
  const activeDirectives = uniqueDirectives(
    Array.isArray(source.activeDirectives) ? source.activeDirectives : fallback.activeDirectives
  );
  const revisions = (Array.isArray(source.revisions) ? source.revisions : [])
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const record = row as Record<string, unknown>;
      const revision = Number.parseInt(String(record.revision || ""), 10);
      const triggerRaw = normalizeText(record.trigger).toLowerCase();
      const trigger: PitchPromptPolicyRevision["trigger"] =
        triggerRaw === "reviewer_feedback" ? "reviewer_feedback" : "reviewer_feedback";
      const createdAt = normalizeText(record.createdAt) || nowIso;
      const reviewer = normalizeReviewer(record.reviewer);
      const feedback = normalizeText(record.feedback).slice(0, 8000);
      const summary = normalizeText(record.summary).slice(0, 2000);
      const addedDirectives = uniqueDirectives(
        Array.isArray(record.addedDirectives) ? record.addedDirectives : []
      );
      const removedDirectives = uniqueDirectives(
        Array.isArray(record.removedDirectives) ? record.removedDirectives : []
      );
      if (!Number.isFinite(revision) || revision < 1) return null;
      const next: PitchPromptPolicyRevision = {
        revision,
        createdAt,
        trigger,
        feedback,
        summary,
        addedDirectives,
        removedDirectives,
      };
      if (reviewer) next.reviewer = reviewer;
      return next;
    })
    .filter((row): row is PitchPromptPolicyRevision => row !== null)
    .sort((left, right) => left.revision - right.revision)
    .slice(-MAX_REVISIONS);

  return {
    version: 1,
    key: PITCH_PROMPT_POLICY_KEY,
    updatedAt: normalizeText(source.updatedAt) || nowIso,
    currentRevision:
      Number.isFinite(revisionRaw) && revisionRaw >= 0 ? revisionRaw : revisions.at(-1)?.revision || 0,
    activeDirectives: activeDirectives.length ? activeDirectives : fallback.activeDirectives,
    revisions,
  };
}

export function getDefaultPitchPromptPolicy(nowIso = new Date().toISOString()): PitchPromptPolicy {
  return createDefaultPolicy(nowIso);
}

export async function loadPitchPromptPolicy(
  nowIso = new Date().toISOString()
): Promise<{ policy: PitchPromptPolicy; persisted: boolean }> {
  if (!isPostgresConfigured()) {
    return { policy: createDefaultPolicy(nowIso), persisted: false };
  }

  const raw = await loadAutomationSettingsFromDb(PITCH_PROMPT_POLICY_KEY);
  return { policy: normalizePolicy(raw, nowIso), persisted: true };
}

export async function savePitchPromptPolicy(
  policy: PitchPromptPolicy
): Promise<{ policy: PitchPromptPolicy; persisted: boolean }> {
  const normalized = normalizePolicy(policy, new Date().toISOString());
  if (!isPostgresConfigured()) {
    return { policy: normalized, persisted: false };
  }
  await saveAutomationSettingsToDb(PITCH_PROMPT_POLICY_KEY, normalized);
  return { policy: normalized, persisted: true };
}

function pruneRevisionList(revisions: PitchPromptPolicyRevision[]): PitchPromptPolicyRevision[] {
  if (revisions.length <= MAX_REVISIONS) return revisions;
  return revisions.slice(revisions.length - MAX_REVISIONS);
}

export function applyPitchPromptPolicyDelta(params: {
  policy: PitchPromptPolicy;
  feedback: string;
  delta: PitchPromptPolicyDelta;
  reviewer?: PitchPromptPolicyReviewer | null;
  nowIso?: string;
}): {
  nextPolicy: PitchPromptPolicy;
  applied: boolean;
  revision?: PitchPromptPolicyRevision;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const feedback = normalizeText(params.feedback).slice(0, 8000);
  const summary = normalizeText(params.delta.summary).slice(0, 2000);
  const addedDirectives = uniqueDirectives(params.delta.addedDirectives || []);
  const removedDirectives = uniqueDirectives(params.delta.removedDirectives || []);
  const removedKeys = new Set(removedDirectives.map((value) => value.toLowerCase()));

  const retained = params.policy.activeDirectives.filter(
    (directive) => !removedKeys.has(directive.toLowerCase())
  );
  const retainedKeys = new Set(retained.map((value) => value.toLowerCase()));

  for (const directive of addedDirectives) {
    const key = directive.toLowerCase();
    if (retainedKeys.has(key)) continue;
    retained.push(directive);
    retainedKeys.add(key);
    if (retained.length >= MAX_DIRECTIVES) break;
  }

  const changed =
    retained.length !== params.policy.activeDirectives.length ||
    retained.some((value, index) => value !== params.policy.activeDirectives[index]) ||
    Boolean(summary);

  if (!changed) {
    return { nextPolicy: params.policy, applied: false };
  }

  const revision: PitchPromptPolicyRevision = {
    revision: params.policy.currentRevision + 1,
    createdAt: nowIso,
    trigger: "reviewer_feedback",
    feedback,
    summary,
    addedDirectives,
    removedDirectives,
  };
  const reviewer = normalizeReviewer(params.reviewer);
  if (reviewer) revision.reviewer = reviewer;

  const nextPolicy: PitchPromptPolicy = {
    ...params.policy,
    updatedAt: nowIso,
    currentRevision: revision.revision,
    activeDirectives: retained.slice(0, MAX_DIRECTIVES),
    revisions: pruneRevisionList(params.policy.revisions.concat(revision)),
  };

  return { nextPolicy, applied: true, revision };
}
