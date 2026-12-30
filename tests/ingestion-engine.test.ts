import { describe, expect, it } from "vitest";
import { classifyInput, classifyManualInput } from "@/lib/ai/ingestion-engine";

describe("classifyManualInput", () => {
  it("turns overdue invoice text into an urgent invoice recovery action", () => {
    const result = classifyManualInput(
      "Client: Blue Peak Dental has an overdue invoice for $2,450 and asked for the payment link today.",
    );

    expect(result.ingestion.detectedCategory).toBe("invoice");
    expect(result.actions).toHaveLength(1);
    expect(result.actions[0]).toMatchObject({
      customer: "Blue Peak Dental",
      priority: "urgent",
      title: "Resolve payment or invoice issue",
      value: 2450,
    });
    expect(result.revenueLeaks[0]).toMatchObject({
      customer: "Blue Peak Dental",
      issue: "Invoice/payment issue needs resolution",
      value: 2450,
    });
    expect(result.customerRisks).toHaveLength(0);
  });

  it("turns complaint text into a customer risk without creating a revenue leak", () => {
    const result = classifyManualInput(
      "Customer: Bright Spa is angry about a missed appointment and may cancel after poor service.",
    );

    expect(result.ingestion.detectedCategory).toBe("complaint");
    expect(result.actions[0]).toMatchObject({
      customer: "Bright Spa",
      priority: "urgent",
      title: "Escalate customer complaint",
    });
    expect(result.revenueLeaks).toHaveLength(0);
    expect(result.customerRisks[0]).toMatchObject({
      level: "high",
      name: "Bright Spa",
    });
  });
});

describe("classifyInput for inbox messages", () => {
  it.each([
    ["complaint", "The team is unhappy with the last visit."],
    ["invoice", "Please resend the overdue invoice."],
    ["lead", "We would like a quote for a deep clean."],
    ["booking", "Can we move the appointment to the morning?"],
    ["general", "Thank you for the update."],
  ])("records no value when a %s states no amount", (category, body) => {
    const result = classifyInput(`From: hello@acme.example\nSubject: Hello\n${body}`, "Gmail");

    expect(result.ingestion.detectedCategory).toBe(category);
    expect(result.actions[0].value).toBe(0);
    for (const record of [...result.revenueLeaks, ...result.customerRisks]) {
      expect(record.value).toBe(0);
    }
  });

  it("reads pound, euro and dollar amounts", () => {
    for (const amount of ["£1,250", "€1,250", "$ 1,250"]) {
      expect(classifyInput(`We need a quote. Budget is ${amount}.`, "Gmail").actions[0].value).toBe(1250);
    }
  });

  it("prefers the customer named in the message over the sender", () => {
    const result = classifyInput(
      "From: amara@brighthomes.example\nSubject: Quote\nCustomer: BrightHomes. We need a quote.",
      "Gmail",
    );

    expect(result.actions[0].customer).toBe("BrightHomes");
    expect(result.revenueLeaks[0].source).toBe("Gmail");
    expect(result.actions[0].reasonCodes).toContain("inbox message");
  });

  it("uses the sender when the message names no customer", () => {
    const named = classifyInput('From: "Jane Smith" <jane@acme.example>\nPlease send a quote.', "Gmail");
    const unnamed = classifyInput("From: jane@acme.example\nPlease send a quote.", "Gmail");

    expect(named.actions[0].customer).toBe("Jane Smith");
    expect(unnamed.actions[0].customer).toBe("jane@acme.example");
    expect(unnamed.actions[0].draft).toMatch(/^Hi there,/);
  });
});
