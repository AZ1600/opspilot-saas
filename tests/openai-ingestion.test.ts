import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyManualInputWithProvider } from "@/lib/ai/openai-ingestion";

const classification = {
  detectedCategory: "invoice", customer: "Northline", value: 950, priority: "urgent",
  summary: "Invoice follow-up.", actionTitle: "Resend the invoice", draft: "Hi Northline,",
  reasonCodes: ["invoice"], createRevenueLeak: true, revenueIssue: "Unpaid invoice",
  nextMove: "Resend the link", createCustomerRisk: false, riskLevel: "low", riskReason: "", riskNextMove: "",
};
const request = vi.fn();

beforeEach(() => {
  vi.stubEnv("OPSPILOT_AI_PROVIDER", "openai");
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubGlobal("fetch", request);
  request.mockReset().mockResolvedValue(Response.json({ output_text: JSON.stringify(classification) }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("OpenAI classification", () => {
  it("keeps the source and an amount the message states", async () => {
    const result = await classifyManualInputWithProvider("Invoice for £950 is unpaid.", "Gmail");

    expect(result.ingestion.classifier).toBe("openai");
    expect(result.actions[0].value).toBe(950);
    expect(result.revenueLeaks[0]).toMatchObject({ source: "Gmail", value: 950 });
  });

  it("discards an amount the model invented", async () => {
    const result = await classifyManualInputWithProvider("Our invoice is unpaid.", "Gmail");

    expect(result.actions[0].value).toBe(0);
    expect(result.revenueLeaks[0].value).toBe(0);
  });

  it("falls back to the rules when the provider fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    request.mockResolvedValue(new Response("", { status: 500 }));
    const result = await classifyManualInputWithProvider("Our invoice is unpaid.", "Gmail");

    expect(result.ingestion).toMatchObject({ classifier: "rules", detectedCategory: "invoice" });
  });
});
