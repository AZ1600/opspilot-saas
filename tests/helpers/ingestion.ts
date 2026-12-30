import { classifyInput } from "@/lib/ai/ingestion-engine";
import type { InboxScanInsert, IngestionInsert } from "@/lib/server/workspace-repository";
import type { InboxMessage } from "@/lib/types";

export function ingestionWith(
  records: Partial<Omit<IngestionInsert, "ingestion">>,
): IngestionInsert {
  return {
    ingestion: {
      id: "ingestion-fixture",
      source: "Manual paste",
      classifier: "rules",
      rawText: "Test fixture input.",
      detectedCategory: "general",
      summary: "Test fixture input.",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    actions: [],
    revenueLeaks: [],
    customerRisks: [],
    ...records,
  };
}

export function scanOf(message: InboxMessage, attempt: string): InboxScanInsert {
  const result = classifyInput(message.body, "Gmail");
  const withId = <T extends { id: string }>(record: T) => ({
    ...record,
    id: `${record.id}-${message.id}-${attempt}`,
  });
  return {
    messageId: message.id,
    ingestion: withId(result.ingestion),
    actions: result.actions.map(withId),
    revenueLeaks: result.revenueLeaks.map(withId),
    customerRisks: result.customerRisks.map(withId),
  };
}
