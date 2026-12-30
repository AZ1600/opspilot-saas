import type {
  BusinessAction,
  CustomerRisk,
  IngestionRecord,
  RevenueLeak,
} from "@/lib/types";
import type { IngestionInsert } from "@/lib/server/workspace-repository";

type Classification = IngestionRecord["detectedCategory"];

export function classifyManualInput(rawText: string): IngestionInsert {
  return classifyInput(rawText, "Manual paste");
}

export function classifyInput(
  rawText: string,
  source: IngestionRecord["source"],
): IngestionInsert {
  const text = rawText.trim();
  const lower = text.toLowerCase();
  const now = Date.now();
  const category = detectCategory(lower);
  const customer = detectCustomer(text);
  const value = detectValue(text);
  const summary = createSummary(text, category, customer);

  const ingestion: IngestionRecord = {
    id: `ingestion-${now}`,
    source,
    classifier: "rules",
    rawText: text,
    detectedCategory: category,
    summary,
    createdAt: new Date(now).toISOString(),
  };

  const action = createAction({
    category,
    customer,
    lower,
    now,
    source,
    summary,
    value,
  });

  return {
    ingestion,
    actions: [action],
    revenueLeaks: createRevenueLeaks({
      action,
      category,
      customer,
      source,
      value,
    }),
    customerRisks: createCustomerRisks({
      category,
      customer,
      lower,
      value,
    }),
  };
}

function detectCategory(lower: string): Classification {
  if (hasAny(lower, ["invoice", "overdue", "payment", "paid", "unpaid"])) {
    return "invoice";
  }

  if (hasAny(lower, ["complaint", "cancel", "unhappy", "angry", "missed", "poor service"])) {
    return "complaint";
  }

  if (hasAny(lower, ["quote", "estimate", "price", "lead", "interested", "book a clean"])) {
    return "lead";
  }

  if (hasAny(lower, ["booking", "appointment", "schedule", "tomorrow", "access"])) {
    return "booking";
  }

  return "general";
}

function detectCustomer(text: string) {
  // A named customer in the message is better evidence than the sender's address.
  const companyMatch = text.match(/\b(?:customer|client|company):\s*([^.,;\n]+)/i);
  const sender = companyMatch ? null : detectSender(text);
  if (sender) return sender;
  if (companyMatch?.[1]) {
    return companyMatch[1]
      .replace(/\s+(?:has|is|was|wants|asked|needs|sent|said|called|emailed|may|with|for)\b.*$/i, "")
      .trim();
  }

  const nameMatch = text.match(/\b([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})\b/);
  return nameMatch?.[1] ?? "Unknown customer";
}

function detectSender(text: string) {
  const sender = text.match(/\bfrom:\s*([^\n]+)/i)?.[1].trim();
  if (!sender) return null;

  const address = sender.match(/[^\s<>"]+@[^\s<>"]+/)?.[0];
  if (address) {
    const displayName = sender.split("<")[0].replaceAll('"', "").trim();
    return sender.includes("<") && displayName ? displayName : address;
  }

  return (
    sender
      .split(/[.,;]/)[0]
      .replace(/\s+(?:has|is|was|wants|asked|needs|sent|said|called|emailed|may|with|for)\b.*$/i, "")
      .trim() || null
  );
}

// Zero means the message states no amount. Never guess one: these values are
// added up into the revenue totals an owner makes decisions from.
function detectValue(text: string) {
  const amount = text.match(/[$£€]\s?(\d[\d,]*(?:\.\d{1,2})?)/)?.[1];
  return amount ? Number(amount.replaceAll(",", "")) : 0;
}

function createSummary(text: string, category: Classification, customer: string) {
  const clipped = text.length > 130 ? `${text.slice(0, 127)}...` : text;

  if (category === "lead") {
    return `${customer} appears to be a sales lead that needs follow-up. ${clipped}`;
  }

  if (category === "invoice") {
    return `${customer} has a payment or invoice issue that may affect cash flow. ${clipped}`;
  }

  if (category === "complaint") {
    return `${customer} shows a customer risk signal that needs owner attention. ${clipped}`;
  }

  if (category === "booking") {
    return `${customer} has a scheduling or access issue that could disrupt service. ${clipped}`;
  }

  return `${customer} was added as a general operations signal. ${clipped}`;
}

function createAction({
  category,
  customer,
  lower,
  now,
  source,
  summary,
  value,
}: {
  category: Classification;
  customer: string;
  lower: string;
  now: number;
  source: IngestionRecord["source"];
  summary: string;
  value: number;
}): BusinessAction {
  const urgent =
    category === "complaint" ||
    category === "invoice" ||
    hasAny(lower, ["urgent", "today", "cancel", "overdue"]);

  return {
    id: `act-ingest-${now}`,
    title: titleFor(category),
    source: "Gmail",
    customer,
    value,
    priority: urgent ? "urgent" : "normal",
    status: "pending",
    age: "new",
    summary,
    draft: draftFor(category, customer.includes("@") ? "there" : customer),
    reasonCodes: reasonCodesFor(category, urgent, source),
  };
}

function createRevenueLeaks({
  action,
  category,
  customer,
  source,
  value,
}: {
  action: BusinessAction;
  category: Classification;
  customer: string;
  source: IngestionRecord["source"];
  value: number;
}): RevenueLeak[] {
  if (!["lead", "invoice", "booking"].includes(category)) {
    return [];
  }

  return [
    {
      id: `rev-${action.id}`,
      source,
      issue: revenueIssueFor(category),
      customer,
      value,
      age: "new",
      nextMove: action.title,
    },
  ];
}

function createCustomerRisks({
  category,
  customer,
  lower,
  value,
}: {
  category: Classification;
  customer: string;
  lower: string;
  value: number;
}): CustomerRisk[] {
  if (category !== "complaint" && !hasAny(lower, ["cancel", "unhappy", "angry"])) {
    return [];
  }

  return [
    {
      id: `risk-${Date.now()}`,
      name: customer,
      level: hasAny(lower, ["cancel", "angry", "second time", "again"]) ? "high" : "medium",
      value,
      reason: "The message contained complaint or churn-risk language.",
      nextMove: "Send owner apology and offer a specific fix today.",
    },
  ];
}

function titleFor(category: Classification) {
  if (category === "lead") return "Follow up with new sales lead";
  if (category === "invoice") return "Resolve payment or invoice issue";
  if (category === "complaint") return "Escalate customer complaint";
  if (category === "booking") return "Confirm booking details";
  return "Review operations signal";
}

function draftFor(category: Classification, customer: string) {
  if (category === "lead") {
    return `Hi ${customer}, thanks for reaching out. I can help with that and send a clear quote today if you confirm the best time and service details.`;
  }

  if (category === "invoice") {
    return `Hi ${customer}, quick note on the invoice/payment item. I can resend the payment link or clarify any line item if needed.`;
  }

  if (category === "complaint") {
    return `Hi ${customer}, I am sorry this happened. I can review it today and put a specific fix in place so it does not repeat.`;
  }

  if (category === "booking") {
    return `Hi ${customer}, confirming the booking details. Could you send the preferred time and any access instructions before the visit?`;
  }

  return `Hi ${customer}, thanks for the update. I am reviewing this and will come back with the next step shortly.`;
}

function reasonCodesFor(
  category: Classification,
  urgent: boolean,
  source: IngestionRecord["source"],
) {
  return [category, urgent ? "urgent signal" : "follow-up due", source === "Manual paste" ? "manual ingestion" : "inbox message"];
}

function revenueIssueFor(category: Classification) {
  if (category === "lead") return "New lead needs follow-up";
  if (category === "invoice") return "Invoice/payment issue needs resolution";
  return "Booking may be at risk";
}

function hasAny(text: string, terms: string[]) {
  return terms.some((term) => text.includes(term));
}
