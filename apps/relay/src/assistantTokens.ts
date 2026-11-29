import { hashSecret, randomToken } from "@cerium/protocol";
import { and, eq, gt, type SQL } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import {
  ACCESS_TTL_S,
  challengeForVerifier,
  formatToken,
  oauthError,
  SCOPE,
  type GrantToken,
  type OAuthError,
  type Tokens,
} from "./oauth.ts";
import { assistants } from "./schema.ts";

type Exchange =
  | { kind: "code"; clientId: string; redirectUri: string | undefined; verifier: string }
  | { kind: "refresh"; clientId: string | undefined };

/** Check and consume the presented credential in the same write that installs its successors. */
export const exchangeAssistantToken = async (
  db: DrizzleSqliteDODatabase,
  presented: GrantToken,
  exchange: Exchange,
): Promise<Tokens | OAuthError> => {
  const access = { ...presented, secret: randomToken(32) };
  const refresh = { ...presented, secret: randomToken(32) };
  const [presentedHash, accessHash, refreshHash] = await Promise.all([
    hashSecret(presented.secret),
    hashSecret(access.secret),
    hashSecret(refresh.secret),
  ]);
  let credential: SQL | undefined;
  if (exchange.kind === "code") {
    const challenge = await challengeForVerifier(exchange.verifier);
    if (challenge === undefined) return oauthError("invalid_grant", "The code_verifier isn't valid.");
    credential = and(
      eq(assistants.codeHash, presentedHash),
      eq(assistants.codeChallenge, challenge),
      gt(assistants.codeExpiresAt, Date.now()),
      exchange.redirectUri === undefined ? undefined : eq(assistants.redirectUri, exchange.redirectUri),
    );
  } else {
    credential = eq(assistants.refreshHash, presentedHash);
  }
  const updated = db
    .update(assistants)
    .set({
      accessHash,
      accessExpiresAt: Date.now() + ACCESS_TTL_S * 1000,
      refreshHash,
      codeHash: null,
      codeChallenge: null,
      codeExpiresAt: null,
    })
    .where(
      and(
        eq(assistants.id, presented.grantId),
        exchange.clientId === undefined ? undefined : eq(assistants.clientId, exchange.clientId),
        credential,
      ),
    )
    .run();
  if (updated.rowsWritten === 0)
    return oauthError("invalid_grant", "That credential is invalid, expired, or was already used.");
  return {
    access_token: formatToken("access", access),
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    refresh_token: formatToken("refresh", refresh),
    scope: SCOPE,
  };
};
