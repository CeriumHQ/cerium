/// <reference types="node" />

import { hashSecret, type AccountId } from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { exchangeAssistantToken } from "../src/assistantTokens.ts";
import { challengeForVerifier, parseToken, type OAuthError, type Tokens } from "../src/oauth.ts";

const code = { accountId: "account" as AccountId, grantId: "grant", secret: "issued-code" };
const request = {
  kind: "code",
  clientId: "registered-client",
  redirectUri: "https://assistant.example/cb",
  verifier: "v".repeat(43),
} as const;

const grant = async (sqlite: DatabaseSync, expiresAt: number) => {
  sqlite.exec(
    readFileSync(join(import.meta.dirname, "../migrations/20261029131707_assistants/migration.sql"), "utf8"),
  );
  sqlite
    .prepare(
      "INSERT INTO assistants (id, name, client_id, redirect_uri, created_at, code_hash, code_challenge, code_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      code.grantId,
      "Assistant",
      request.clientId,
      request.redirectUri,
      Date.now(),
      await hashSecret(code.secret),
      (await challengeForVerifier(request.verifier))!,
      expiresAt,
    );
  return drizzle({
    sql: {
      exec: (sql: string, ...bindings: ReadonlyArray<SQLInputValue>) => ({
        rowsWritten: sqlite.prepare(sql).run(...bindings).changes,
      }),
    },
  } as unknown as Parameters<typeof drizzle>[0]);
};

const winner = (outcomes: ReadonlyArray<Tokens | OAuthError>) => {
  expect(outcomes.filter((outcome) => "error" in outcome)).toEqual([
    expect.objectContaining({ error: "invalid_grant" }),
  ]);
  const issued = outcomes.filter((outcome) => "access_token" in outcome);
  expect(issued).toHaveLength(1);
  return issued[0]!;
};

describe("assistant token exchange", () => {
  it("consumes the code and each refresh token once and keeps the winning tokens valid", async () => {
    using sqlite = new DatabaseSync(":memory:");
    const db = await grant(sqlite, Date.now() + 60_000);
    for (const changed of [{ clientId: "other" }, { redirectUri: "other:" }, { verifier: "z".repeat(43) }]) {
      expect(await exchangeAssistantToken(db, code, { ...request, ...changed })).toMatchObject({
        error: "invalid_grant",
      });
    }
    expect(await exchangeAssistantToken(db, { ...code, secret: "other" }, request)).toMatchObject({
      error: "invalid_grant",
    });
    const redeem = () => exchangeAssistantToken(db, code, request);
    const first = winner(await Promise.all([redeem(), redeem()]));
    const refresh = parseToken("refresh", first.refresh_token)!;
    expect(await exchangeAssistantToken(db, refresh, { kind: "refresh", clientId: "other" })).toMatchObject({
      error: "invalid_grant",
    });
    expect(
      await exchangeAssistantToken(
        db,
        { ...refresh, secret: "other" },
        { kind: "refresh", clientId: undefined },
      ),
    ).toMatchObject({ error: "invalid_grant" });
    const rotate = () => exchangeAssistantToken(db, refresh, { kind: "refresh", clientId: request.clientId });
    const next = winner(await Promise.all([rotate(), rotate()]));
    expect(sqlite.prepare("SELECT code_hash, access_hash, refresh_hash FROM assistants").get()).toMatchObject(
      {
        code_hash: null,
        access_hash: await hashSecret(parseToken("access", next.access_token)!.secret),
        refresh_hash: await hashSecret(parseToken("refresh", next.refresh_token)!.secret),
      },
    );
  });

  it("leaves an expired or deleted grant without tokens", async () => {
    using sqlite = new DatabaseSync(":memory:");
    const db = await grant(sqlite, Date.now() - 1);
    expect(await exchangeAssistantToken(db, code, request)).toMatchObject({ error: "invalid_grant" });
    expect(sqlite.prepare("SELECT access_hash, refresh_hash FROM assistants").get()).toMatchObject({
      access_hash: null,
      refresh_hash: null,
    });
    sqlite.exec("DELETE FROM assistants");
    expect(await exchangeAssistantToken(db, code, request)).toMatchObject({ error: "invalid_grant" });
  });
});
