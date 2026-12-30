import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { getDatabasePool } from "@/lib/server/database";
import { postgresWorkspaceRepository } from "@/lib/server/postgres-repository";
import { scanOf } from "@/tests/helpers/ingestion";

const testDatabaseUrl = process.env.OPSPILOT_TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("Set OPSPILOT_TEST_DATABASE_URL for the local test database.");
}

const target = new URL(testDatabaseUrl);

if (
  target.protocol !== "postgresql:" ||
  target.hostname !== "127.0.0.1" ||
  target.port !== "55432" ||
  target.pathname !== "/opspilot_test" ||
  target.username !== "opspilot_test" ||
  target.password !== "opspilot_local_test" ||
  target.search !== "" ||
  target.hash !== ""
) {
  throw new Error("PostgreSQL tests require the isolated local Compose database.");
}

const fixtureBusinesses: string[] = [];
let poolStarted = false;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl);
  vi.stubEnv("DATABASE_SSL", "false");
  poolStarted = true;

  const schema = await readFile(
    new URL("../../database/schema.sql", import.meta.url),
    "utf8",
  );

  await getDatabasePool().query(schema);
});

afterEach(async () => {
  const pool = getDatabasePool();

  for (const businessId of fixtureBusinesses) {
    await pool.query("delete from approval_events where business_id = $1", [businessId]);
    await pool.query("delete from businesses where id = $1", [businessId]);
  }

  fixtureBusinesses.length = 0;
});

afterAll(async () => {
  try {
    if (poolStarted) {
      await getDatabasePool().end();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("PostgreSQL inbox scan", () => {
  it("adds each message once when two scans run at the same time", async () => {
    const businessId = `scan-test-${randomUUID()}`;
    fixtureBusinesses.push(businessId);
    const before = await postgresWorkspaceRepository.read(businessId);
    const messages = before.inboxMessages;

    const results = await Promise.all([
      postgresWorkspaceRepository.addInboxScan(businessId, messages.map((message) => scanOf(message, "first"))),
      postgresWorkspaceRepository.addInboxScan(businessId, [...messages].reverse().map((message) => scanOf(message, "second"))),
    ]);
    const after = await postgresWorkspaceRepository.read(businessId);

    expect(results.flatMap((result) => result.scannedMessageIds).sort()).toEqual(messages.map((message) => message.id).sort());
    expect(after.actions).toHaveLength(before.actions.length + messages.length);
    expect(after.ingestions).toHaveLength(messages.length);
    expect(after.inboxMessages.every((message) => message.status === "scanned")).toBe(true);
  });

  it("leaves another business's message with the same ID unscanned", async () => {
    const [ownId, otherId] = [`scan-test-${randomUUID()}`, `scan-test-${randomUUID()}`];
    fixtureBusinesses.push(ownId, otherId);
    const [message] = (await postgresWorkspaceRepository.read(ownId)).inboxMessages;
    const pool = getDatabasePool();
    await pool.query("insert into businesses (id, name, niche) values ($1, 'Other', 'Cleaning')", [otherId]);
    await pool.query(
      `insert into inbox_messages (id, business_id, sender, subject, received_label, preview, body, status, estimated_value_cents)
       select id, $2, sender, subject, received_label, preview, body, status, estimated_value_cents
       from inbox_messages where business_id = $1 and id = $3`,
      [ownId, otherId, message.id],
    );

    const result = await postgresWorkspaceRepository.addInboxScan(ownId, [scanOf(message, "first")]);
    const other = await postgresWorkspaceRepository.read(otherId);

    expect(result.scannedMessageIds).toEqual([message.id]);
    expect(other.inboxMessages.map((entry) => entry.status)).toEqual(["unscanned"]);
    expect(other.actions).toEqual([]);
  });
});
