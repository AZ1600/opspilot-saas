import { NextRequest, NextResponse } from "next/server";
import { classifyManualInputWithProvider } from "@/lib/ai/openai-ingestion";
import { presentWorkspace, requireSession } from "@/lib/server/auth";
import { forbidden, hasPermission } from "@/lib/server/permissions";
import { getWorkspaceRepository } from "@/lib/server/repository";
import type { InboxScanInsert, IngestionInsert } from "@/lib/server/workspace-repository";

import { badRequest, readJsonObject, validateMessageIds } from "@/lib/server/request-validation";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const session = await requireSession();
  if (!hasPermission(session, "inbox:scan")) {
    return forbidden("inbox:scan");
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const validated = validateMessageIds(parsed.value);
  if (!validated.ok) {
    return badRequest(validated.error);
  }
  const messageIds = validated.value;

  const repository = getWorkspaceRepository();
  const workspace = await repository.read(session.businessId);
  const selectedMessages = workspace.inboxMessages.filter((message) =>
    messageIds.includes(message.id),
  );

  if (selectedMessages.length === 0) {
    return NextResponse.json(
      { error: "No matching inbox messages found." },
      { status: 404 },
    );
  }

  const unscanned = selectedMessages.filter(
    (message) => message.status === "unscanned",
  );
  const scans = await Promise.all(
    unscanned.map(async (message): Promise<InboxScanInsert> => {
      const classification = await classifyManualInputWithProvider(
        [
          `From: ${message.from}`,
          `Subject: ${message.subject}`,
          message.body,
        ].join("\n"),
        "Gmail",
      );
      return {
        ...uniquifyClassification(classification, message.id),
        messageId: message.id,
      };
    }),
  );
  const result =
    scans.length > 0
      ? await repository.addInboxScan(session.businessId, scans)
      : { scannedMessageIds: [], workspace };

  return NextResponse.json({
    scanned: result.scannedMessageIds.length,
    workspace: presentWorkspace(result.workspace, session),
  });
}

function uniquifyClassification(
  classification: IngestionInsert,
  messageId: string,
): IngestionInsert {
  return {
    ingestion: {
      ...classification.ingestion,
      id: `${classification.ingestion.id}-${messageId}`,
    },
    actions: classification.actions.map((action) => ({
      ...action,
      id: `${action.id}-${messageId}`,
    })),
    revenueLeaks: classification.revenueLeaks.map((leak) => ({
      ...leak,
      id: `${leak.id}-${messageId}`,
    })),
    customerRisks: classification.customerRisks.map((risk) => ({
      ...risk,
      id: `${risk.id}-${messageId}`,
    })),
  };
}
