import { executeAsanaProvisioning } from "@/lib/onboarding/adapters/asana";
import { executeDeelProvisioning } from "@/lib/onboarding/adapters/deel";
import { executeGoogleWorkspaceProvisioning } from "@/lib/onboarding/adapters/googleWorkspace";
import type {
  OnboardingCandidateProfile,
  OnboardingProvisioningAction,
  OnboardingSystem,
} from "@/lib/onboarding/onboardingAgent";
import type { OnboardingRuntimeSettings } from "@/lib/onboarding/runtimeSettings";

function isAdapterEnabled(system: OnboardingSystem, runtime: OnboardingRuntimeSettings): boolean {
  if (system === "google_workspace") return runtime.adapters.googleWorkspace;
  if (system === "asana") return runtime.adapters.asana;
  return runtime.adapters.deel;
}

export async function executeOnboardingProvisioningAction(params: {
  action: OnboardingProvisioningAction;
  profile: OnboardingCandidateProfile;
  runtime: OnboardingRuntimeSettings;
  requestedAt: string;
}): Promise<{ ref: string; message: string }> {
  const { action, profile, runtime, requestedAt } = params;

  if (!isAdapterEnabled(action.system, runtime)) {
    throw new Error(`Adapter ${action.system} is disabled in onboarding runtime settings.`);
  }

  const dryRun = runtime.dryRunOnly || action.dryRun;
  if (action.system === "google_workspace") {
    return executeGoogleWorkspaceProvisioning({
      profile,
      dryRun,
      requestedAt,
    });
  }

  if (action.system === "asana") {
    return executeAsanaProvisioning({
      profile,
      dryRun,
      requestedBy: action.requestedBy,
      requestedAt,
    });
  }

  return executeDeelProvisioning({
    profile,
    dryRun,
    requestedBy: action.requestedBy,
    requestedAt,
  });
}
