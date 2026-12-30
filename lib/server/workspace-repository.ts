import type {
  ActionStatus,
  IngestionRecord,
  InboxMessage,
  OnboardingProfile,
  ConnectedAccount,
  TeamInvite,
  WorkspaceUser,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from "@/lib/types";

export type IngestionInsert = {
  ingestion: IngestionRecord;
  actions: WorkspaceSnapshot["actions"];
  revenueLeaks: WorkspaceSnapshot["revenueLeaks"];
  customerRisks: WorkspaceSnapshot["customerRisks"];
};
export type InboxScanInsert = IngestionInsert & {
  messageId: string;
};
export type InboxScanResult = {
  // Only the messages this call scanned, not ones another scan had already taken.
  scannedMessageIds: string[];
  workspace: WorkspaceSnapshot;
};
export type ConnectorUpdate = ConnectedAccount;
export type InboxImport = {
  account: ConnectedAccount;
  messages: InboxMessage[];
};
export type ApprovalActor = Pick<WorkspaceUser, "id">;
export type DecisionStatus = Extract<ActionStatus, "approved" | "dismissed">;
export type ExecutionStatus = Extract<
  WorkspaceSnapshot["executionJobs"][number]["status"],
  "completed" | "failed"
>;
export type AuthenticatedIdentity = {
  provider: "clerk";
  providerUserId: string;
  emailVerified: true;
  email: string;
  fullName: string;
};
export type DemoSessionOptions = {
  // Only an explicit demo login may replace an existing member's name.
  updateName?: boolean;
};
export type ResolvedSession = {
  user: WorkspaceUser;
  businessId: string;
};
export type BillingState = {
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  subscriptionStatus: string | null;
};
export type StripeBillingUpdate = {
  businessId: string;
  customerId: string;
  planId: WorkspaceSnapshot["billingPlan"]["id"];
  status: string;
  subscriptionId: string | null;
};
export type StripeCustomerBillingUpdate = Omit<
  StripeBillingUpdate,
  "businessId"
>;

export type WorkspaceRepository = {
  checkHealth(): Promise<void>;
  read(businessId: string): Promise<WorkspaceSnapshot>;
  resolveDemoSession(user: WorkspaceUser, options?: DemoSessionOptions): Promise<ResolvedSession>;
  resolveAuthenticatedSession(
    identity: AuthenticatedIdentity,
  ): Promise<ResolvedSession>;
  reset(businessId: string): Promise<WorkspaceSnapshot>;
  onboard(
    businessId: string,
    profile: OnboardingProfile,
    owner?: WorkspaceUser,
  ): Promise<WorkspaceSnapshot>;
  updateSettings(
    businessId: string,
    settings: WorkspaceSettings,
  ): Promise<WorkspaceSnapshot>;
  updateBillingPlan(
    businessId: string,
    planId: "starter" | "growth" | "pro",
  ): Promise<WorkspaceSnapshot>;
  readBillingState(businessId: string): Promise<BillingState>;
  updateStripeBilling(update: StripeBillingUpdate): Promise<void>;
  updateStripeBillingByCustomer(
    update: StripeCustomerBillingUpdate,
  ): Promise<void>;
  inviteTeamMember(
    businessId: string,
    invite: TeamInvite,
  ): Promise<WorkspaceSnapshot>;
  addIngestion(
    businessId: string,
    ingestion: IngestionInsert,
  ): Promise<WorkspaceSnapshot>;
  addInboxScan(
    businessId: string,
    scans: InboxScanInsert[],
  ): Promise<InboxScanResult>;
  upsertConnectedAccount(
    businessId: string,
    account: ConnectorUpdate,
  ): Promise<WorkspaceSnapshot>;
  importInboxMessages(
    businessId: string,
    inboxImport: InboxImport,
  ): Promise<WorkspaceSnapshot>;
  updateActionDecision(
    businessId: string,
    actionId: string,
    status: DecisionStatus,
    actor: ApprovalActor,
  ): Promise<WorkspaceSnapshot | null>;
  updateExecutionJobStatus(
    businessId: string,
    jobId: string,
    status: ExecutionStatus,
  ): Promise<WorkspaceSnapshot | null>;
};
