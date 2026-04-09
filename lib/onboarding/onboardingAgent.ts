export type OnboardingSystem = "google_workspace" | "asana" | "deel";

export type OnboardingActor = {
  id?: string;
  email?: string;
  displayName?: string;
};

export type OnboardingCandidateProfile = {
  fullName: string;
  personalEmail: string;
  workEmail: string;
  role: string;
  startDate: string;
  managerEmail: string;
  location: string;
};

export type OnboardingActionStatus =
  | "pending_approval"
  | "approved"
  | "completed"
  | "rejected"
  | "failed";

export type OnboardingProvisioningAction = {
  id: string;
  system: OnboardingSystem;
  status: OnboardingActionStatus;
  requestedAt: string;
  requestedBy: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectedReason?: string;
  executedAt?: string;
  resultRef?: string;
  resultMessage?: string;
  errorMessage?: string;
  dryRun: boolean;
};

export type OnboardingConversationTurn = {
  role: "user" | "assistant";
  message: string;
  at: string;
};

export type OnboardingState = {
  version: 1;
  profile: OnboardingCandidateProfile;
  requestedSystems: OnboardingSystem[];
  actions: OnboardingProvisioningAction[];
  dryRunOnly: boolean;
  lastQuestion: string;
  lastSummary: string;
  lastUpdatedAt: string;
  conversation: OnboardingConversationTurn[];
};

export type RunOnboardingAgentInput = {
  state?: OnboardingState | null;
  message: string;
  actor?: OnboardingActor;
  now?: string;
  dryRunOnly?: boolean;
  enabledSystems?: OnboardingSystem[];
  executeAction?: (params: {
    action: OnboardingProvisioningAction;
    profile: OnboardingCandidateProfile;
    at: string;
  }) => Promise<{ ref: string; message: string }>;
};

export type RunOnboardingAgentResult = {
  state: OnboardingState;
  summary: string;
  nextQuestion: string;
  pendingApprovalCount: number;
  completedCount: number;
  failedCount: number;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeEmail(value: unknown): string {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeDate(value: unknown): string {
  const text = normalizeWhitespace(value);
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function isOnboardingSystem(value: unknown): value is OnboardingSystem {
  return value === "google_workspace" || value === "asana" || value === "deel";
}

function sanitizeSystems(values: unknown[], fallback: OnboardingSystem[]): OnboardingSystem[] {
  const out: OnboardingSystem[] = [];
  const seen = new Set<OnboardingSystem>();
  for (const value of values) {
    if (!isOnboardingSystem(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  if (out.length > 0) return out;
  return [...fallback];
}

function emptyProfile(): OnboardingCandidateProfile {
  return {
    fullName: "",
    personalEmail: "",
    workEmail: "",
    role: "",
    startDate: "",
    managerEmail: "",
    location: "",
  };
}

function emptyState(dryRunOnly: boolean, nowIso: string): OnboardingState {
  return {
    version: 1,
    profile: emptyProfile(),
    requestedSystems: [],
    actions: [],
    dryRunOnly,
    lastQuestion: "What is the candidate's full name and email?",
    lastSummary: "No onboarding details captured yet.",
    lastUpdatedAt: nowIso,
    conversation: [],
  };
}

function actorLabel(actor?: OnboardingActor): string {
  const label =
    normalizeWhitespace(actor?.displayName) ||
    normalizeEmail(actor?.email) ||
    normalizeWhitespace(actor?.id);
  return label || "unknown";
}

function parseExplicitField(message: string, labels: string[]): string {
  for (const label of labels) {
    const regex = new RegExp(`${label}\\s*:\\s*([^\\n]+)`, "i");
    const match = message.match(regex);
    if (!match) continue;
    const value = normalizeWhitespace(match[1]);
    if (value) return value;
  }
  return "";
}

function inferRequestedSystems(
  message: string,
  defaultSystems: OnboardingSystem[]
): OnboardingSystem[] {
  const normalized = normalizeWhitespace(message).toLowerCase();
  const systems = new Set<OnboardingSystem>();
  if (
    /\bgoogle workspace\b|\bworkspace account\b|\bgmail account\b|\bgoogle account\b/.test(
      normalized
    )
  ) {
    systems.add("google_workspace");
  }
  if (/\basana\b/.test(normalized)) {
    systems.add("asana");
  }
  if (/\bdeel\b/.test(normalized)) {
    systems.add("deel");
  }
  if (
    systems.size === 0 &&
    /\bonboard\b|\bonboarding\b|\bnew hire\b|\bhire\b|\bemployee setup\b/.test(normalized)
  ) {
    for (const system of defaultSystems) {
      systems.add(system);
    }
  }
  return Array.from(systems);
}

function profileUpdatesFromMessage(message: string): Partial<OnboardingCandidateProfile> {
  const updates: Partial<OnboardingCandidateProfile> = {};
  const fullName = parseExplicitField(message, ["name", "candidate", "full name"]);
  if (fullName) updates.fullName = fullName;

  const role = parseExplicitField(message, ["role", "title", "position"]);
  if (role) updates.role = role;

  const location = parseExplicitField(message, ["location", "country", "region"]);
  if (location) updates.location = location;

  const startDateRaw = parseExplicitField(message, ["start date", "start"]);
  const startDate = normalizeDate(startDateRaw);
  if (startDate) updates.startDate = startDate;

  const managerEmailRaw = parseExplicitField(message, ["manager", "manager email"]);
  const managerEmail = normalizeEmail(managerEmailRaw);
  if (managerEmail) updates.managerEmail = managerEmail;

  const explicitWorkEmail = normalizeEmail(
    parseExplicitField(message, ["work email", "company email"])
  );
  if (explicitWorkEmail) updates.workEmail = explicitWorkEmail;
  const explicitPersonalEmail = normalizeEmail(
    parseExplicitField(message, ["personal email", "candidate email", "email"])
  );
  if (explicitPersonalEmail) updates.personalEmail = explicitPersonalEmail;

  const discoveredEmails = Array.from(
    new Set(
      (message.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])
        .map((row) => normalizeEmail(row))
        .filter(Boolean)
    )
  );
  if (discoveredEmails.length) {
    if (!updates.workEmail && discoveredEmails.some((row) => !/gmail\.com$/i.test(row))) {
      updates.workEmail = discoveredEmails.find((row) => !/gmail\.com$/i.test(row)) || "";
    }
    if (!updates.personalEmail) {
      updates.personalEmail = discoveredEmails[0];
    }
    if (!updates.managerEmail && discoveredEmails.length > 1) {
      updates.managerEmail = discoveredEmails[1];
    }
  }

  const dateMatches = message.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  if (!updates.startDate && dateMatches.length) {
    const inferred = normalizeDate(dateMatches[0]);
    if (inferred) updates.startDate = inferred;
  }

  return updates;
}

function mergeProfile(
  current: OnboardingCandidateProfile,
  updates: Partial<OnboardingCandidateProfile>
): OnboardingCandidateProfile {
  return {
    fullName: normalizeWhitespace(updates.fullName || current.fullName),
    personalEmail: normalizeEmail(updates.personalEmail || current.personalEmail),
    workEmail: normalizeEmail(updates.workEmail || current.workEmail),
    role: normalizeWhitespace(updates.role || current.role),
    startDate: normalizeDate(updates.startDate || current.startDate),
    managerEmail: normalizeEmail(updates.managerEmail || current.managerEmail),
    location: normalizeWhitespace(updates.location || current.location),
  };
}

function missingProfileFields(profile: OnboardingCandidateProfile): string[] {
  const missing: string[] = [];
  if (!profile.fullName) missing.push("full name");
  if (!profile.personalEmail && !profile.workEmail) missing.push("candidate email");
  if (!profile.startDate) missing.push("start date");
  return missing;
}

function actionId(system: OnboardingSystem, nowIso: string, index: number): string {
  const compact = nowIso.replace(/[^0-9]/g, "").slice(0, 14);
  return `${system}-${compact}-${index + 1}`;
}

function existingActionForSystem(
  actions: OnboardingProvisioningAction[],
  system: OnboardingSystem
): OnboardingProvisioningAction | undefined {
  return actions.find(
    (row) => row.system === system && row.status !== "rejected" && row.status !== "failed"
  );
}

function simulateProvisioning(params: {
  system: OnboardingSystem;
  profile: OnboardingCandidateProfile;
  dryRun: boolean;
  at: string;
}): { ref: string; message: string } {
  const { system, profile, dryRun, at } = params;
  const ref = `${system}:${profile.workEmail || profile.personalEmail}:${at.slice(0, 19)}`;
  if (system === "google_workspace") {
    return {
      ref,
      message: dryRun
        ? `DRY-RUN: would create Google Workspace account for ${profile.fullName}.`
        : `Created Google Workspace account for ${profile.fullName}.`,
    };
  }
  if (system === "asana") {
    return {
      ref,
      message: dryRun
        ? `DRY-RUN: would invite ${profile.fullName} to Asana.`
        : `Invited ${profile.fullName} to Asana.`,
    };
  }
  return {
    ref,
    message: dryRun
      ? `DRY-RUN: would start Deel onboarding for ${profile.fullName}.`
      : `Started Deel onboarding for ${profile.fullName}.`,
  };
}

function parseCommand(message: string): {
  kind: "help" | "reset" | "status" | "approve" | "reject" | "message";
  target?: string;
  reason?: string;
} {
  const text = normalizeWhitespace(message);
  if (!text) return { kind: "message" };
  if (/^\/help\b/i.test(text)) return { kind: "help" };
  if (/^\/reset\b/i.test(text)) return { kind: "reset" };
  if (/^\/status\b/i.test(text)) return { kind: "status" };
  const approve = text.match(/^\/approve(?:\s+([\w:-]+|all))?$/i);
  if (approve) return { kind: "approve", target: normalizeWhitespace(approve[1] || "all").toLowerCase() };
  const reject = text.match(/^\/reject\s+([\w:-]+|all)(?:\s+(.+))?$/i);
  if (reject) {
    return {
      kind: "reject",
      target: normalizeWhitespace(reject[1]).toLowerCase(),
      reason: normalizeWhitespace(reject[2] || ""),
    };
  }
  return { kind: "message" };
}

function helpText(): string {
  return [
    "Onboarding agent can draft and execute onboarding actions with approvals.",
    "Provide candidate details and requested systems (Google Workspace, Asana, Deel).",
    "Commands:",
    "- /status",
    "- /approve <action-id|all>",
    "- /reject <action-id|all> [reason]",
    "- /reset",
  ].join("\n");
}

function summarizeState(state: OnboardingState): string {
  const pending = state.actions.filter((row) => row.status === "pending_approval").length;
  const completed = state.actions.filter((row) => row.status === "completed").length;
  const failed = state.actions.filter((row) => row.status === "failed").length;
  const requestedSystems = state.requestedSystems.length
    ? state.requestedSystems.join(", ")
    : "none";
  const candidate = state.profile.fullName || "unknown";
  const email = state.profile.workEmail || state.profile.personalEmail || "unknown";
  return `Candidate: ${candidate} (${email}) | Requested: ${requestedSystems} | Pending approvals: ${pending} | Completed: ${completed} | Failed: ${failed}`;
}

function nextQuestion(state: OnboardingState): string {
  const pending = state.actions.filter((row) => row.status === "pending_approval");
  if (pending.length) {
    const ids = pending.map((row) => row.id).join(", ");
    return `Approve pending actions with /approve <id> or /approve all. Pending IDs: ${ids}`;
  }
  const missing = missingProfileFields(state.profile);
  if (missing.length) {
    return `Missing required details: ${missing.join(", ")}.`;
  }
  if (!state.requestedSystems.length) {
    return "Which systems should be onboarded? (google workspace, asana, deel)";
  }
  return "Add updates or run /status.";
}

async function applyApprove(
  state: OnboardingState,
  actor: string,
  target: string,
  nowIso: string,
  executeAction?: RunOnboardingAgentInput["executeAction"]
): Promise<OnboardingState> {
  const nextActions = state.actions.map((action) => ({ ...action }));
  const candidates = nextActions.filter((row) => row.status === "pending_approval");
  const targets =
    target === "all" ? candidates : candidates.filter((row) => row.id.toLowerCase() === target);

  for (const action of targets) {
    action.status = "approved";
    action.approvedAt = nowIso;
    action.approvedBy = actor;
    try {
      const result = executeAction
        ? await executeAction({ action: { ...action }, profile: state.profile, at: nowIso })
        : simulateProvisioning({
            system: action.system,
            profile: state.profile,
            dryRun: action.dryRun,
            at: nowIso,
          });
      action.status = "completed";
      action.executedAt = nowIso;
      action.resultRef = result.ref;
      action.resultMessage = result.message;
    } catch (error) {
      action.status = "failed";
      action.errorMessage = error instanceof Error ? error.message : String(error);
      action.executedAt = nowIso;
    }
  }

  return {
    ...state,
    actions: nextActions,
  };
}

function applyReject(
  state: OnboardingState,
  actor: string,
  target: string,
  reason: string,
  nowIso: string
): OnboardingState {
  const nextActions = state.actions.map((action) => ({ ...action }));
  const pending = nextActions.filter((row) => row.status === "pending_approval");
  const targets =
    target === "all" ? pending : pending.filter((row) => row.id.toLowerCase() === target);
  for (const action of targets) {
    action.status = "rejected";
    action.rejectedAt = nowIso;
    action.rejectedBy = actor;
    action.rejectedReason = reason || "No reason provided.";
  }
  return {
    ...state,
    actions: nextActions,
  };
}

export async function runOnboardingAgent(
  input: RunOnboardingAgentInput
): Promise<RunOnboardingAgentResult> {
  const nowIso = normalizeWhitespace(input.now) || new Date().toISOString();
  const actor = actorLabel(input.actor);
  const enabledSystems = sanitizeSystems(
    input.enabledSystems || ["google_workspace", "asana", "deel"],
    ["google_workspace", "asana", "deel"]
  );
  const dryRunOnly =
    typeof input.dryRunOnly === "boolean" ? input.dryRunOnly : input.state?.dryRunOnly ?? true;

  let state = input.state ? { ...input.state } : emptyState(dryRunOnly, nowIso);
  state.profile = { ...state.profile };
  state.actions = [...state.actions];
  state.requestedSystems = sanitizeSystems(state.requestedSystems || [], []);
  state.conversation = [...state.conversation];
  state.dryRunOnly = dryRunOnly;

  const message = normalizeWhitespace(input.message);
  const command = parseCommand(message);

  if (command.kind === "reset") {
    state = emptyState(dryRunOnly, nowIso);
    state.conversation.push({ role: "user", message, at: nowIso });
  } else if (command.kind === "help") {
    state.conversation.push({ role: "user", message, at: nowIso });
    state.lastSummary = "Displayed onboarding help.";
    state.lastQuestion = "Share candidate details to start onboarding.";
    state.lastUpdatedAt = nowIso;
    return {
      state,
      summary: helpText(),
      nextQuestion: state.lastQuestion,
      pendingApprovalCount: state.actions.filter((row) => row.status === "pending_approval").length,
      completedCount: state.actions.filter((row) => row.status === "completed").length,
      failedCount: state.actions.filter((row) => row.status === "failed").length,
    };
  } else {
    state.conversation.push({ role: "user", message: message || "(empty)", at: nowIso });

    if (command.kind === "approve") {
      state = await applyApprove(
        state,
        actor,
        command.target || "all",
        nowIso,
        input.executeAction
      );
    } else if (command.kind === "reject") {
      state = applyReject(state, actor, command.target || "all", command.reason || "", nowIso);
    } else if (command.kind === "status") {
      // no state change
    } else {
      const updates = profileUpdatesFromMessage(message);
      state.profile = mergeProfile(state.profile, updates);
      const inferredSystems = inferRequestedSystems(message, enabledSystems);
      if (inferredSystems.length) {
        state.requestedSystems = sanitizeSystems(
          [...state.requestedSystems, ...inferredSystems],
          []
        );
      }

      const missing = missingProfileFields(state.profile);
      if (!missing.length && state.requestedSystems.length) {
        const nextActions = [...state.actions];
        for (const system of state.requestedSystems) {
          if (existingActionForSystem(nextActions, system)) continue;
          nextActions.push({
            id: actionId(system, nowIso, nextActions.length),
            system,
            status: "pending_approval",
            requestedAt: nowIso,
            requestedBy: actor,
            dryRun: state.dryRunOnly,
          });
        }
        state.actions = nextActions;
      }
    }
  }

  const summary = summarizeState(state);
  const followUp = nextQuestion(state);
  state.lastSummary = summary;
  state.lastQuestion = followUp;
  state.lastUpdatedAt = nowIso;
  state.conversation.push({ role: "assistant", message: `${summary}\n${followUp}`, at: nowIso });

  const pendingApprovalCount = state.actions.filter((row) => row.status === "pending_approval").length;
  const completedCount = state.actions.filter((row) => row.status === "completed").length;
  const failedCount = state.actions.filter((row) => row.status === "failed").length;

  return {
    state,
    summary,
    nextQuestion: followUp,
    pendingApprovalCount,
    completedCount,
    failedCount,
  };
}

export function buildOnboardingHelpText(): string {
  return helpText();
}
