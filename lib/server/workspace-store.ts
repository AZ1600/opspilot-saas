import { access, link, lstat, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { assertAuthenticatedIdentity, authenticatedBusinessId, AuthIdentityConflictError } from "@/lib/server/authenticated-identity";
import { completeExistingOnboarding } from "@/lib/server/onboarding";
import { assertDemoSessionUser } from "@/lib/server/demo-session";
import { demoWorkspace } from "@/lib/demo-data";
import { getPlan } from "@/lib/billing";
import { getWritableDataDir } from "@/lib/server/file-storage";
import { createWorkspaceFromOnboarding } from "@/lib/workspace-factory";
import type {
  ActionStatus,
  ApprovalEvent,
  BusinessAction,
  ExecutionJob,
  ImpactEntry,
  OnboardingProfile,
  TeamInvite,
  TeamMember,
  WorkspaceUser,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from "@/lib/types";
import type {
  ApprovalActor,
  AuthenticatedIdentity,
  BillingState,
  DecisionStatus,
  DemoSessionOptions,
  ExecutionStatus,
  InboxImport,
  InboxScanInsert,
  InboxScanResult,
  IngestionInsert,
  ResolvedSession,
  StripeBillingUpdate,
  StripeCustomerBillingUpdate,
  WorkspaceRepository,
} from "@/lib/server/workspace-repository";

export async function checkHealth() {
  let candidate = resolve(getWritableDataDir());
  while (true) {
    let info;
    try {
      info = await lstat(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      candidate = parent;
      continue;
    }
    // A dangling configured symlink is unavailable, not a missing directory to create.
    if (info.isSymbolicLink()) info = await stat(candidate);
    if (!info.isDirectory()) throw new Error("Storage path is not a directory.");
    await access(candidate, constants.R_OK | constants.W_OK | constants.X_OK);
    return;
  }
}

function workspacePathFor(businessId: string) {
  return join(getWritableDataDir(), `${businessId}.json`);
}

function seedWorkspaceFor(businessId: string): WorkspaceSnapshot {
  return {
    ...demoWorkspace,
    businessId,
    currentUser: {
      ...demoWorkspace.currentUser,
      businessId,
    },
    teamMembers: demoWorkspace.teamMembers.map((member) => ({
      ...member,
      businessId,
    })),
  };
}

function normalizeWorkspace(
  workspace: Partial<WorkspaceSnapshot>,
  businessId: string,
): WorkspaceSnapshot {
  const seed = seedWorkspaceFor(businessId);

  return {
    ...seed,
    ...workspace,
    businessId,
    onboardingCompleted: workspace.onboardingCompleted ?? seed.onboardingCompleted,
    primaryPainPoint: workspace.primaryPainPoint ?? seed.primaryPainPoint,
    billingPlan: workspace.billingPlan ?? seed.billingPlan,
    currentUser: {
      ...seed.currentUser,
      ...workspace.currentUser,
      businessId,
    },
    teamMembers: (workspace.teamMembers ?? seed.teamMembers).map((member) => ({
      ...member,
      businessId,
    })),
    actions: workspace.actions ?? seed.actions,
    revenueLeaks: workspace.revenueLeaks ?? seed.revenueLeaks,
    customerRisks: workspace.customerRisks ?? seed.customerRisks,
    connectedAccounts: workspace.connectedAccounts ?? seed.connectedAccounts,
    inboxMessages: workspace.inboxMessages ?? seed.inboxMessages,
    ingestions: workspace.ingestions ?? seed.ingestions,
    knowledgeDocuments: workspace.knowledgeDocuments ?? seed.knowledgeDocuments,
    timeline: workspace.timeline ?? seed.timeline,
    approvalEvents: workspace.approvalEvents ?? seed.approvalEvents,
    impactEntries: workspace.impactEntries ?? seed.impactEntries,
    executionJobs: workspace.executionJobs ?? seed.executionJobs,
  };
}

export async function resolveDemoSession(
  user: WorkspaceUser,
  options: DemoSessionOptions = {},
): Promise<ResolvedSession> {
  assertDemoSessionUser(user);
  const workspace = await readWorkspace(user.businessId);
  const existing = workspace.teamMembers.find((entry) => entry.id === user.id);
  // Older file settings writes updated only currentUser; keep that saved owner name.
  const storedName = workspace.currentUser.id === user.id
    ? workspace.currentUser.fullName : existing?.fullName;
  const member: TeamMember = {
    ...user,
    fullName: !options.updateName && storedName ? storedName : user.fullName.trim(),
    status: "active",
  };

  if (
    !existing ||
    existing.businessId !== member.businessId ||
    existing.fullName !== member.fullName ||
    existing.email !== member.email ||
    existing.role !== member.role ||
    existing.status !== "active"
  ) {
    await writeWorkspace(user.businessId, {
      ...workspace,
      currentUser: workspace.currentUser.id === member.id
        ? { ...workspace.currentUser, ...user, fullName: member.fullName }
        : workspace.currentUser,
      teamMembers: existing
        ? workspace.teamMembers.map((entry) => entry.id === member.id ? member : entry)
        : [...workspace.teamMembers, member],
    });
  }

  return { businessId: member.businessId, user: member };
}

export async function updateBillingPlan(
  businessId: string,
  planId: "starter" | "growth" | "pro",
) {
  const workspace = await readWorkspace(businessId);
  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    billingPlan: getPlan(planId),
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function readBillingState(): Promise<BillingState> {
  return {
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    subscriptionStatus: null,
  };
}

export async function updateStripeBilling(update: StripeBillingUpdate) {
  await updateBillingPlan(update.businessId, update.planId);
}

export async function updateStripeBillingByCustomer(
  _update: StripeCustomerBillingUpdate,
) {
  return;
}

export async function inviteTeamMember(
  businessId: string,
  invite: TeamInvite,
) {
  const workspace = await readWorkspace(businessId);
  const normalizedEmail = invite.email.trim().toLowerCase();
  const existingMember = workspace.teamMembers.find(
    (member) => member.email.toLowerCase() === normalizedEmail,
  );

  if (existingMember) {
    return workspace;
  }

  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    teamMembers: [
      ...workspace.teamMembers,
      {
        id: `user-${Date.now()}`,
        businessId,
        email: normalizedEmail,
        fullName: invite.fullName.trim(),
        role: invite.role,
        status: "invited",
        invitedAt: new Date().toISOString(),
      },
    ],
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}


async function ensureWorkspaceFile(businessId: string) {
  const workspacePath = workspacePathFor(businessId);
  await mkdir(getWritableDataDir(), { recursive: true });

  try {
    await readFile(workspacePath, "utf8");
  } catch {
    await writeWorkspace(businessId, seedWorkspaceFor(businessId));
  }
}

export async function readWorkspace(businessId: string): Promise<WorkspaceSnapshot> {
  await ensureWorkspaceFile(businessId);

  const workspacePath = workspacePathFor(businessId);
  const raw = await readFile(workspacePath, "utf8");
  return normalizeWorkspace(JSON.parse(raw) as Partial<WorkspaceSnapshot>, businessId);
}

export async function writeWorkspace(
  businessId: string,
  workspace: WorkspaceSnapshot,
) {
  const workspacePath = workspacePathFor(businessId);
  await mkdir(getWritableDataDir(), { recursive: true });
  await writeFile(workspacePath, JSON.stringify(workspace, null, 2));
}

export async function resetWorkspace(businessId: string) {
  const workspace = seedWorkspaceFor(businessId);
  await writeWorkspace(businessId, workspace);
  return workspace;
}

const onboardingWrites = new Map<string, Promise<void>>();

export async function onboardWorkspace(
  businessId: string,
  profile: OnboardingProfile,
  owner?: WorkspaceUser,
) {
  // Serialize onboarding submissions for a business within this file-store process.
  const previous = onboardingWrites.get(businessId) ?? Promise.resolve();
  const result = previous.then(async () => {
    let raw: string | null = null;
    try {
      raw = await readFile(workspacePathFor(businessId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const existing = raw === null ? null : normalizeWorkspace(JSON.parse(raw), businessId);
    const workspace = existing
      ? completeExistingOnboarding(existing, profile, owner)
      : createWorkspaceFromOnboarding(businessId, profile, owner);
    if (workspace !== existing) await writeWorkspace(businessId, workspace);
    return workspace;
  });
  const pending = result.then(() => undefined, () => undefined);
  onboardingWrites.set(businessId, pending);
  try {
    return await result;
  } finally {
    if (onboardingWrites.get(businessId) === pending) onboardingWrites.delete(businessId);
  }
}

export async function resolveAuthenticatedSession(
  identity: AuthenticatedIdentity,
): Promise<ResolvedSession> {
  assertAuthenticatedIdentity(identity);
  const userId = `${identity.provider}-${identity.providerUserId}`;
  const businessId = authenticatedBusinessId(identity);
  const legacyId = `business-${slugifyIdentity(identity.providerUserId)}`;

  for (const candidate of [businessId, legacyId]) {
    let raw: string;
    try {
      raw = await readFile(workspacePathFor(candidate), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const workspace = normalizeWorkspace(JSON.parse(raw), candidate);
    const member = workspace.teamMembers.find((entry) => entry.id === userId);
    if (member) {
      if (member.status !== "active") throw new AuthIdentityConflictError();
      return { businessId: candidate, user: {
        id: member.id, businessId: candidate, email: member.email,
        fullName: member.fullName, role: member.role,
      } };
    }
    // A legacy slug may belong to a different identity. Never overwrite it.
    if (candidate === businessId) throw new AuthIdentityConflictError();
  }

  const user: WorkspaceUser = {
    id: userId, businessId, email: identity.email.trim().toLowerCase(),
    fullName: identity.fullName, role: "owner",
  };
  const workspace = {
    ...seedWorkspaceFor(businessId), onboardingCompleted: false,
    currentUser: user, teamMembers: [{ ...user, status: "active" as const }],
  };
  await mkdir(getWritableDataDir(), { recursive: true });
  const temporaryPath = join(getWritableDataDir(), `.auth-${randomUUID()}.json`);
  await writeFile(temporaryPath, JSON.stringify(workspace, null, 2), { flag: "wx" });
  try {
    // Publish a complete file atomically without replacing another sign-in's file.
    await link(temporaryPath, workspacePathFor(businessId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Concurrent first sign-ins must read the winner, never replace its data.
    return resolveAuthenticatedSession(identity);
  } finally {
    await unlink(temporaryPath);
  }
  return { businessId, user };
}

export async function updateWorkspaceSettings(
  businessId: string,
  settings: WorkspaceSettings,
) {
  const workspace = await readWorkspace(businessId);
  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    businessName: settings.businessName,
    niche: settings.niche,
    primaryPainPoint: settings.primaryPainPoint,
    currentUser: {
      ...workspace.currentUser,
      fullName: settings.ownerName,
    },
    teamMembers: workspace.teamMembers.map((member) =>
      member.id === workspace.currentUser.id
        ? { ...member, fullName: settings.ownerName }
        : member,
    ),
    knowledgeDocuments: workspace.knowledgeDocuments.map((document) =>
      document.id === "doc-002"
        ? {
            ...document,
            body: `OpsPilot should prioritize ${settings.primaryPainPoint.replaceAll("_", " ")} for ${settings.businessName}.`,
          }
        : document,
    ),
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function addIngestionToWorkspace(
  businessId: string,
  ingestion: IngestionInsert,
) {
  const workspace = await readWorkspace(businessId);
  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    ingestions: [ingestion.ingestion, ...(workspace.ingestions ?? [])],
    actions: [...ingestion.actions, ...workspace.actions],
    revenueLeaks: [...ingestion.revenueLeaks, ...workspace.revenueLeaks],
    customerRisks: [...ingestion.customerRisks, ...workspace.customerRisks],
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function addInboxScanToWorkspace(
  businessId: string,
  scans: InboxScanInsert[],
): Promise<InboxScanResult> {
  const workspace = await readWorkspace(businessId);
  const unscannedIds = new Set(
    workspace.inboxMessages
      .filter((message) => message.status === "unscanned")
      .map((message) => message.id),
  );
  const accepted = scans.filter((scan) => unscannedIds.has(scan.messageId));
  const scannedMessageIds = accepted.map((scan) => scan.messageId);

  if (accepted.length === 0) {
    return { scannedMessageIds, workspace };
  }

  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    inboxMessages: workspace.inboxMessages.map((message) =>
      scannedMessageIds.includes(message.id)
        ? { ...message, status: "scanned" }
        : message,
    ),
    ingestions: [
      ...accepted.map((scan) => scan.ingestion),
      ...workspace.ingestions,
    ],
    actions: [...accepted.flatMap((scan) => scan.actions), ...workspace.actions],
    revenueLeaks: [
      ...accepted.flatMap((scan) => scan.revenueLeaks),
      ...workspace.revenueLeaks,
    ],
    customerRisks: [
      ...accepted.flatMap((scan) => scan.customerRisks),
      ...workspace.customerRisks,
    ],
  };

  await writeWorkspace(businessId, nextWorkspace);
  return { scannedMessageIds, workspace: nextWorkspace };
}

export async function upsertConnectedAccount(
  businessId: string,
  account: WorkspaceSnapshot["connectedAccounts"][number],
) {
  const workspace = await readWorkspace(businessId);
  const existing = workspace.connectedAccounts.some((item) => item.id === account.id);
  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    connectedAccounts: existing
      ? workspace.connectedAccounts.map((item) =>
          item.id === account.id ? account : item,
        )
      : [account, ...workspace.connectedAccounts],
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function importInboxMessages(
  businessId: string,
  inboxImport: InboxImport,
) {
  const workspace = await readWorkspace(businessId);
  const existingIds = new Set(workspace.inboxMessages.map((message) => message.id));
  const importedMessages = inboxImport.messages.filter(
    (message) => !existingIds.has(message.id),
  );
  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    connectedAccounts: workspace.connectedAccounts.map((account) =>
      account.id === inboxImport.account.id ? inboxImport.account : account,
    ),
    inboxMessages: [...importedMessages, ...workspace.inboxMessages],
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function updateActionDecision(
  businessId: string,
  actionId: string,
  status: Extract<ActionStatus, "approved" | "dismissed">,
  actor: ApprovalActor,
) {
  const workspace = await readWorkspace(businessId);
  const action = workspace.actions.find((item) => item.id === actionId);

  if (!action) {
    return null;
  }

  const actorUser = workspace.teamMembers.find(
    (member) =>
      member.id === actor.id &&
      member.businessId === businessId &&
      member.status === "active",
  );

  if (!actorUser) {
    throw new Error("Approval actor must be an active member of this business.");
  }

  if (action.status === status) {
    return workspace;
  }

  const event: ApprovalEvent = {
    id: `approval-${Date.now()}`,
    actionId,
    actionTitle: action.title,
    decision: status,
    actor: actorUser.fullName,
    actorId: actorUser.id,
    createdAt: new Date().toISOString(),
  };
  const impact = status === "approved" ? createImpactEntry(action) : null;
  const executionJob = status === "approved" ? createExecutionJob(action, actorUser.fullName) : null;

  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    actions: workspace.actions.map((item) =>
      item.id === actionId ? { ...item, status } : item,
    ),
    approvalEvents: [event, ...workspace.approvalEvents],
    impactEntries: impact
      ? [impact, ...workspace.impactEntries.filter((item) => item.actionId !== actionId)]
      : workspace.impactEntries,
    executionJobs: executionJob
      ? [
          executionJob,
          ...workspace.executionJobs.filter((item) => item.actionId !== actionId),
        ]
      : workspace.executionJobs,
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

export async function updateExecutionJobStatus(
  businessId: string,
  jobId: string,
  status: ExecutionStatus,
) {
  const workspace = await readWorkspace(businessId);
  const job = workspace.executionJobs.find((item) => item.id === jobId);

  if (!job) {
    return null;
  }

  const nextWorkspace: WorkspaceSnapshot = {
    ...workspace,
    executionJobs: workspace.executionJobs.map((item) =>
      item.id === jobId
        ? { ...item, status, updatedAt: new Date().toISOString() }
        : item,
    ),
  };

  await writeWorkspace(businessId, nextWorkspace);
  return nextWorkspace;
}

function createExecutionJob(action: BusinessAction, actor: string): ExecutionJob {
  const now = new Date().toISOString();
  const type = executionTypeFor(action);

  return {
    id: `exec-${Date.now()}`,
    actionId: action.id,
    actionTitle: action.title,
    type,
    status: "queued",
    customer: action.customer,
    owner: actor,
    detail: executionDetailFor(type, action),
    createdAt: now,
    updatedAt: now,
  };
}

function executionTypeFor(action: BusinessAction): ExecutionJob["type"] {
  const reasonText = action.reasonCodes.join(" ").toLowerCase();
  const title = action.title.toLowerCase();

  if (reasonText.includes("invoice") || title.includes("invoice")) {
    return "invoice_reminder";
  }

  if (reasonText.includes("complaint") || reasonText.includes("churn")) {
    return "customer_recovery";
  }

  if (action.source === "Gmail" || action.source === "Customer messages") {
    return "send_email";
  }

  return "create_follow_up";
}

function executionDetailFor(
  type: ExecutionJob["type"],
  action: BusinessAction,
) {
  if (type === "invoice_reminder") {
    return `Queue invoice/payment follow-up for ${action.customer}.`;
  }

  if (type === "customer_recovery") {
    return `Queue recovery response and owner follow-up for ${action.customer}.`;
  }

  if (type === "send_email") {
    return `Queue approved email draft for ${action.customer}.`;
  }

  return `Create follow-up task for ${action.customer}.`;
}

function createImpactEntry(action: BusinessAction): ImpactEntry {
  const category = impactCategoryFor(action);

  return {
    id: `impact-${Date.now()}`,
    actionId: action.id,
    actionTitle: action.title,
    category,
    customer: action.customer,
    source: action.source,
    amount: category === "time_saved" ? 0 : action.value,
    timeSavedMinutes: category === "time_saved" ? 45 : 25,
    confidence: "estimated",
    note: impactNoteFor(category, action),
    createdAt: new Date().toISOString(),
  };
}

function impactCategoryFor(action: BusinessAction): ImpactEntry["category"] {
  const reasonText = action.reasonCodes.join(" ").toLowerCase();
  const title = action.title.toLowerCase();

  if (reasonText.includes("complaint") || reasonText.includes("churn")) {
    return "protected_revenue";
  }

  if (reasonText.includes("invoice") || title.includes("invoice")) {
    return "invoice_follow_up";
  }

  if (action.value <= 0) {
    return "time_saved";
  }

  return "recovered_revenue";
}

function impactNoteFor(
  category: ImpactEntry["category"],
  action: BusinessAction,
) {
  if (category === "protected_revenue") {
    return `Approved intervention may protect ${action.customer} revenue.`;
  }

  if (category === "invoice_follow_up") {
    return `Approved follow-up moves ${action.customer} invoice recovery forward.`;
  }

  if (category === "time_saved") {
    return `Approved action reduces manual operations follow-up.`;
  }

  return `Approved action may recover revenue from ${action.customer}.`;
}

export const fileWorkspaceRepository: WorkspaceRepository = {
  checkHealth,
  read: readWorkspace,
  resolveAuthenticatedSession,
  resolveDemoSession,
  reset: resetWorkspace,
  onboard: onboardWorkspace,
  updateSettings: updateWorkspaceSettings,
  updateBillingPlan,
  readBillingState,
  updateStripeBilling,
  updateStripeBillingByCustomer,
  inviteTeamMember,
  addIngestion: addIngestionToWorkspace,
  addInboxScan: addInboxScanToWorkspace,
  upsertConnectedAccount,
  importInboxMessages,
  updateExecutionJobStatus,
  updateActionDecision: (
    businessId: string,
    actionId: string,
    status: DecisionStatus,
    actor: ApprovalActor,
  ) => updateActionDecision(businessId, actionId, status, actor),
};

function slugifyIdentity(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
