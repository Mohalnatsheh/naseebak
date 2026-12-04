/**
 * Verifies Apple's signed data (JWS) with Apple's own library and the Apple root certificates in ./certs.
 * Each value is tried as Production, then Sandbox, then (local only) Xcode: the first environment whose verifier
 * accepts it wins. Production needs env APPLE_APP_ID (the numeric app id). Xcode-signed (StoreKit testing) data is
 * not signed by Apple, so it is accepted only when NODE_ENV is not "production" and APPLE_IAP_XCODE=true.
 * Callers decide what a Sandbox transaction may do (only phones on the Apple list).
 */
import fs from "node:fs";
import path from "node:path";
import {
  AutoRenewStatus,
  Environment,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
  type JWSTransactionDecodedPayload,
} from "@apple/app-store-server-library";

export const APPLE_BUNDLE_ID = "com.naseebak.naseebakApp";

const CERT_FILES = ["AppleRootCA-G3.cer", "AppleRootCA-G2.cer", "AppleIncRootCertificate.cer"];

export type AppleEnvironment = "Production" | "Sandbox" | "Xcode";

export type AppleTx = {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  bundleId: string;
  environment: AppleEnvironment;
  appAccountToken: string | null;
  purchaseDate: Date;
  expiresDate: Date | null;
  /** In the major unit of `currency` (Apple sends milli-units) */
  price: number | null;
  currency: string | null;
  revocationDate: Date | null;
};

export type AppleNotification = {
  type: string;
  subtype: string | null;
  tx: AppleTx | null;
  renewal: { autoRenewStatus: boolean; autoRenewProductId: string | null } | null;
};

/**
 * Apple's data could not be verified (bad signature, another app, an environment not allowed here). `retryable`: a
 * check failed for a passing reason (Apple's certificate status could not be fetched), so the same data may pass later.
 */
export class AppleVerifyError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
    this.name = "AppleVerifyError";
  }
}

let rootCerts: Buffer[] | null = null;
function appleRootCerts(): Buffer[] {
  rootCerts ??= CERT_FILES.map((f) => fs.readFileSync(path.join(process.cwd(), "src/lib/payments/apple/certs", f)));
  return rootCerts;
}

/** The environments tried, in order */
function environments(): AppleEnvironment[] {
  const xcode = process.env.NODE_ENV !== "production" && process.env.APPLE_IAP_XCODE === "true";
  return xcode ? ["Production", "Sandbox", "Xcode"] : ["Production", "Sandbox"];
}

const verifiers = new Map<string, SignedDataVerifier>();
/** One verifier per environment (and app id), kept: it caches checked certificate chains */
function verifierFor(env: AppleEnvironment): SignedDataVerifier {
  let appId: number | undefined;
  if (env === "Production") {
    const raw = process.env.APPLE_APP_ID?.trim();
    appId = raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
    if (appId === undefined) throw new AppleVerifyError("APPLE_APP_ID is not set (needed for Production)");
  }
  const key = `${env}:${appId ?? ""}`;
  let v = verifiers.get(key);
  if (!v) {
    const environment = { Production: Environment.PRODUCTION, Sandbox: Environment.SANDBOX, Xcode: Environment.XCODE }[env];
    v = new SignedDataVerifier(appleRootCerts(), env !== "Xcode", environment, APPLE_BUNDLE_ID, appId);
    verifiers.set(key, v);
  }
  return v;
}

const reason = (e: unknown) => (e instanceof Error ? e.message || e.name : String(e));

/** Runs `check` with each allowed environment's verifier; the first success wins, else one error naming each failure */
async function inSomeEnvironment<T>(check: (v: SignedDataVerifier, env: AppleEnvironment) => Promise<T>): Promise<T> {
  const failures: string[] = [];
  let retryable = false;
  for (const env of environments()) {
    try {
      return await check(verifierFor(env), env);
    } catch (e) {
      failures.push(`${env}: ${reason(e)}`);
      if (e instanceof VerificationException && e.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE) retryable = true;
    }
  }
  throw new AppleVerifyError("Apple data not verified (" + failures.join("; ") + ")", retryable);
}

const date = (ms: number | undefined) => (typeof ms === "number" ? new Date(ms) : null);

function toAppleTx(p: JWSTransactionDecodedPayload, env: AppleEnvironment): AppleTx {
  if (p.bundleId !== APPLE_BUNDLE_ID) throw new AppleVerifyError("transaction for another app: " + p.bundleId);
  if (p.environment !== env) throw new AppleVerifyError(`transaction environment ${p.environment}, expected ${env}`);
  if (!p.transactionId || !p.originalTransactionId || !p.productId || typeof p.purchaseDate !== "number") {
    throw new AppleVerifyError("transaction is missing its id, product or purchase date");
  }
  return {
    transactionId: p.transactionId,
    originalTransactionId: p.originalTransactionId,
    productId: p.productId,
    bundleId: p.bundleId,
    environment: env,
    appAccountToken: p.appAccountToken || null,
    purchaseDate: new Date(p.purchaseDate),
    expiresDate: date(p.expiresDate),
    price: typeof p.price === "number" ? p.price / 1000 : null,
    currency: p.currency || null,
    revocationDate: date(p.revocationDate),
  };
}

/** A signed transaction from the app (StoreKit 2 `jwsRepresentation`) */
export async function verifyAppleTransaction(jws: string): Promise<AppleTx> {
  return inSomeEnvironment(async (v, env) => toAppleTx(await v.verifyAndDecodeTransaction(jws), env));
}

/** An App Store Server Notification (V2) `signedPayload`, with its transaction and renewal info verified too */
export async function verifyAppleNotification(signedPayload: string): Promise<AppleNotification> {
  return inSomeEnvironment(async (v, env) => {
    const n = await v.verifyAndDecodeNotification(signedPayload);
    const signedTx = n.data?.signedTransactionInfo;
    const signedRenewal = n.data?.signedRenewalInfo;
    const tx = signedTx ? toAppleTx(await v.verifyAndDecodeTransaction(signedTx), env) : null;
    const r = signedRenewal ? await v.verifyAndDecodeRenewalInfo(signedRenewal) : null;
    return {
      type: n.notificationType ?? "",
      subtype: n.subtype ?? null,
      tx,
      renewal: r ? { autoRenewStatus: r.autoRenewStatus === AutoRenewStatus.ON, autoRenewProductId: r.autoRenewProductId ?? null } : null,
    };
  });
}
