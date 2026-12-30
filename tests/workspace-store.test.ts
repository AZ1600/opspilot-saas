import { describe, expect, it } from "vitest";
import { fileWorkspaceRepository } from "@/lib/server/workspace-store";
import type { BusinessAction } from "@/lib/types";
import { ingestionWith, scanOf } from "@/tests/helpers/ingestion";

describe("fileWorkspaceRepository", () => {
  it("preserves the authenticated owner when onboarding a workspace", async () => {
    const businessId = "test-business-auth-owner";
    const owner = {
      id: "clerk-user-123",
      businessId,
      email: "wale@example.com",
      fullName: "Wale Azeez",
      role: "owner" as const,
    };

    const workspace = await fileWorkspaceRepository.onboard(
      businessId,
      {
        businessName: "OpsPilot Test Co.",
        niche: "Operations automation",
        ownerName: "Wale Azeez",
        primaryPainPoint: "missed_leads",
      },
      owner,
    );

    expect(workspace.currentUser).toMatchObject({
      id: owner.id,
      email: owner.email,
      fullName: owner.fullName,
      role: "owner",
    });
    expect(workspace.teamMembers[0]).toMatchObject({
      id: owner.id,
      email: owner.email,
      status: "active",
    });
  });

  it("stores one record per scanned message and ignores a repeated scan", async () => {
    const businessId = "test-business-inbox-scan";
    const before = await fileWorkspaceRepository.reset(businessId);
    const messages = before.inboxMessages;

    const first = await fileWorkspaceRepository.addInboxScan(
      businessId, messages.map((message) => scanOf(message, "first")),
    );
    const second = await fileWorkspaceRepository.addInboxScan(
      businessId, messages.map((message) => scanOf(message, "second")),
    );

    expect(first.scannedMessageIds).toEqual(messages.map((message) => message.id));
    expect(first.workspace.ingestions.map((entry) => entry.rawText)).toEqual(messages.map((message) => message.body));
    expect(first.workspace.actions).toHaveLength(before.actions.length + messages.length);
    expect(second.scannedMessageIds).toEqual([]);
    expect((await fileWorkspaceRepository.read(businessId)).actions).toEqual(first.workspace.actions);
  });

  it("creates approval, impact, and execution records when an action is approved", async () => {
    const businessId = "test-business-repository";
    const initialWorkspace = await fileWorkspaceRepository.reset(businessId);

    const action: BusinessAction = {
      id: "test-action-invoice-follow-up",
      age: "new",
      customer: "Northline Dental",
      draft: "Hi Northline Dental, I can resend the invoice link today.",
      priority: "urgent",
      reasonCodes: ["invoice", "urgent signal", "manual ingestion"],
      source: "Gmail",
      status: "pending",
      summary: "Northline Dental has an overdue invoice that needs follow-up.",
      title: "Resolve payment or invoice issue",
      value: 1800,
    };

    await fileWorkspaceRepository.addIngestion(businessId, ingestionWith({
      actions: [action],
      revenueLeaks: [
        {
          id: "test-leak-invoice-follow-up",
          age: "new",
          customer: action.customer,
          issue: "Invoice/payment issue needs resolution",
          nextMove: action.title,
          source: "Manual paste",
          value: action.value,
        },
      ],
    }));

    const approved = await fileWorkspaceRepository.updateActionDecision(
      businessId,
      action.id,
      "approved",
      { id: initialWorkspace.currentUser.id },
    );

    expect(approved).not.toBeNull();
    expect(approved?.actions.find((item) => item.id === action.id)?.status).toBe(
      "approved",
    );
    expect(approved?.approvalEvents[0]).toMatchObject({
      actionId: action.id,
      actor: initialWorkspace.currentUser.fullName,
      actorId: initialWorkspace.currentUser.id,
      decision: "approved",
    });
    expect(approved?.impactEntries[0]).toMatchObject({
      actionId: action.id,
      amount: 1800,
      category: "invoice_follow_up",
      customer: "Northline Dental",
    });
    expect(approved?.executionJobs[0]).toMatchObject({
      actionId: action.id,
      customer: "Northline Dental",
      owner: initialWorkspace.currentUser.fullName,
      status: "queued",
      type: "invoice_reminder",
    });

    const completed = await fileWorkspaceRepository.updateExecutionJobStatus(
      businessId,
      approved?.executionJobs[0].id ?? "",
      "completed",
    );

    expect(completed?.executionJobs[0]).toMatchObject({
      actionId: action.id,
      status: "completed",
    });
  });
});
