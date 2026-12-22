import { createRequire } from "node:module";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const requireRuntime = createRequire("/run/secrets/package.json");

export class AppError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function managedAuth() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  if (!projectId || !tenantId || !apiKey) throw unavailable();
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulator && (!projectId.startsWith("demo-leadform-") || apiKey !== "leadform-fixture-key" ||
      !/^(127\.0\.0\.1|host\.docker\.internal):\d+$/.test(emulator))) {
    throw unavailable();
  }
  const app = getApps().find(item => item.name === "leadform")
    ?? initializeApp({ projectId, credential: applicationDefault() }, "leadform");
  const auth = getAuth(app).tenantManager().authForTenant(tenantId);
  const host = "identitytoolkit.googleapis.com";
  const root = emulator ? `http://${emulator}/${host}` : `https://${host}`;
  return { emulator, tenantId, auth, apiKey, root };
}

function unavailable() {
  return new AppError("Publisher verification is temporarily unavailable. Try again in a moment.", 503);
}

async function previewOwnerEmail() {
  const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  if (!helper) throw new AppError("Publish in Neander before setting up Neander Lead Capture Forms.", 503);
  let email;
  try {
    const { requestPreviewOwner } = requireRuntime(helper);
    email = await requestPreviewOwner();
  } catch { throw unavailable(); }
  if (email === null) throw new AppError("Only the project owner can set up Neander Lead Capture Forms in Preview.", 403);
  if (typeof email !== "string" || !email.trim()) throw unavailable();
  return email;
}

async function firstPublisherEmail() {
  const address = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  if (!address) return previewOwnerEmail();
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  const url = URL.parse(address);
  if (!url || url.pathname !== "/cloud/auth/first-publisher" ||
      url.username || url.password || url.search || url.hash) throw unavailable();

  let response;
  try {
    if (mode === "app-pass") {
      const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? "");
      if (url.protocol !== "https:" || runtime?.href !== `${url.origin}/`) throw unavailable();
      const { requestFirstPublisher } = requireRuntime("./publisher.cjs");
      response = await requestFirstPublisher();
    } else if (mode === undefined && url.protocol === "http:" &&
        ["127.0.0.1", "host.docker.internal"].includes(url.hostname) && managedAuth().emulator) {
      response = await fetch(url, { method: "POST", redirect: "error",
        cache: "no-store", signal: AbortSignal.timeout(8000) });
    } else {
      throw unavailable();
    }
  } catch { throw unavailable(); }
  if (response?.status === 409) throw new AppError("The original publisher needs to verify their account in Neander.", 409);
  if (!response?.ok) throw unavailable();
  const body = await response.json().catch(() => null);
  if (typeof body?.email !== "string" || !body.email.trim()) throw unavailable();
  return body.email;
}

async function providerRequest(action, body) {
  const { root, apiKey, tenantId } = managedAuth();
  const response = await fetch(`${root}/v1/accounts:${action}?key=${encodeURIComponent(apiKey)}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, tenantId }), redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw unavailable(); });
  if (response.status >= 500) throw unavailable();
  return response;
}

export async function sendPublisherLink(email, origin) {
  if (email !== await firstPublisherEmail()) return;
  const sent = await providerRequest("sendOobCode", {
    email, requestType: "EMAIL_SIGNIN", continueUrl: new URL("/", origin).href, canHandleCodeInApp: true,
  });
  if (!sent.ok) throw unavailable();
}

export async function verifyPublisher(email, code) {
  const publisherMismatch = () => new AppError("Use the email address you published with in Neander.", 403);
  if (email !== await firstPublisherEmail()) throw publisherMismatch();
  const signedIn = await providerRequest("signInWithEmailLink", { email, oobCode: code });
  if (!signedIn.ok) throw new AppError("This sign-in link is invalid or expired. Request a new link.", 401);
  const body = await signedIn.json().catch(() => null);
  if (typeof body?.idToken !== "string") throw unavailable();
  const { auth, tenantId } = managedAuth();
  const token = await auth.verifyIdToken(body.idToken, true).catch(() => { throw unavailable(); });
  if (token.email?.toLowerCase() !== email || !token.email_verified || token.firebase.tenant !== tenantId) {
    throw publisherMismatch();
  }
  return token.uid;
}
