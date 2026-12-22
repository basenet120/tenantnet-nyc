import { notFound } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";
import { afterResponse } from "@/lib/after-response";
import { getSession, type SessionData } from "@/lib/auth";
import { PUBLIC_KEY_BYTES, importPublicKey, type Bytes } from "@/lib/hpke";
import { SEALED_BYTES, fromBase64url, isMessageId } from "@/lib/message-crypto";
import { MESSAGE_LIMITS } from "@/lib/message-limits";
import { addBrowser, afterMessage, askerOf, deleteConversation, isSecret, look, mayMessage, messageTag, removeBrowser, setBlocked, setEmail, take, type Asker, type HandedIn } from "@/lib/messages";
import { dropPictures } from "@/lib/page-pictures";
import { limitPasswordGuesses } from "@/lib/passwords";
import { callerKey, enforceRateLimitFor, type RateLimitResult } from "@/lib/rate-limit";

// Everything the messages page asks goes through this one address and method, with what it
// asks in the body. The address of a request is in the logs of whoever hosts the site: there
// it says that somebody has messages open, and not what they did or with whom.
//
// The building and the account are the session's, the browser is the one whose secret comes
// with the request, and an account a request names is looked for among those that exist for
// it (src/lib/messages.ts). What is refused says why with a code, `reason`, which the page
// words in the reader's language; `error` is English and says nothing more.

const HOUR = 60 * 60 * 1000;
const LIMITS = {
  /** Looking, which is how keys are asked for: a page does it three times a minute, and once more for new messages. */
  look: { limit: 600, windowMs: 15 * 60 * 1000 },
  send: { limit: 120, windowMs: HOUR },
  add: { limit: 10, windowMs: HOUR },
  change: { limit: 60, windowMs: HOUR },
};

type Body = Record<string, unknown>;
type Session = NonNullable<SessionData>;

const refuse = (status: number, reason: string, error: string, headers?: Record<string, string>) => NextResponse.json({ error, reason }, { status, headers });

const badInput = () => refuse(400, "input", "Invalid request");
const noSuchAccount = () => refuse(404, "account", "Not found");
const tooMany = ({ retryAfterSeconds }: RateLimitResult) => refuse(429, "later", "Too many requests. Please try again later.", { "Retry-After": String(retryAfterSeconds) });
const done = (headers?: Record<string, string>) => NextResponse.json({ ok: true }, { headers });

/**
 * The kind of failure and nothing else. An error from the database can quote the row it failed
 * on, and what was asked here is nobody's to read in a log.
 */
function logFailure(error: unknown): void {
  const { code, name } = error as { code?: unknown; name?: unknown };
  console.error("[messages] A request failed:", String(code ?? name ?? "unknown error"));
}

/** The 65 bytes of a public key, if they are one: a point on the curve. */
async function publicKeyIn(value: unknown): Promise<Bytes | null> {
  const bytes = fromBase64url(value, PUBLIC_KEY_BYTES);
  if (!bytes) return null;
  return importPublicKey(crypto.subtle, bytes).then(
    () => bytes,
    () => null,
  );
}

async function messageIn(body: Body): Promise<HandedIn | null> {
  const { id, to, envelopes } = body;
  if (!isMessageId(id) || !isMessageId(to)) return null;
  if (!Array.isArray(envelopes) || envelopes.length === 0 || envelopes.length > 2 * MESSAGE_LIMITS.browsers) return null;

  const read: HandedIn["envelopes"] = [];
  for (const envelope of envelopes as (Body | null)[]) {
    const sealed = fromBase64url(envelope?.sealed, SEALED_BYTES);
    const enc = sealed && (await publicKeyIn(envelope?.enc));
    if (!enc || !isMessageId(envelope?.browser)) return null;
    read.push({ browser: envelope.browser, enc, sealed });
  }
  return new Set(read.map(({ browser }) => browser)).size === read.length ? { id, to, envelopes: read } : null;
}

export async function POST(request: NextRequest) {
  // Goes with every answer that ends messages in this browser.
  const ending = dropPictures(request);
  const session = await getSession();
  if (!session) return refuse(401, "session", "Unauthorized", ending);
  // For anyone who takes no part this address does not exist. src/proxy.ts has answered them
  // already, with the very answer of an address that leads nowhere.
  if (!mayMessage(session)) notFound();

  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== "object" || Array.isArray(body)) return badInput();

  try {
    return await answer(session, body as Body, ending);
  } catch (error) {
    logFailure(error);
    return refuse(500, "failed", "Something went wrong");
  }
}

async function answer(session: Session, body: Body, ending: Record<string, string>): Promise<NextResponse> {
  const { action, secret } = body;
  const kind = action === "look" || action === "send" || action === "add" ? action : "change";
  const over = enforceRateLimitFor(callerKey(session), `messages:${kind}`, LIMITS[kind]);
  if (over) return tooMany(over);
  // A page that was opened for another account, or in another building: somebody signed in
  // since, in another tab. It must not take the answer for one about its own keys.
  if (body.tag !== (await messageTag(session))) return refuse(409, "session", "Another account is signed in", ending);
  if (action === "add") return add(session, body);

  if (!isSecret(secret)) return badInput();
  const me = await askerOf(session, secret);
  // Whether the account has messages in another browser is not said here.
  if (!me) return refuse(403, "browser", "Messages are not turned on in this browser", ending);
  if (action === "look") return give(me, body);
  if (action === "send") return send(me, body);
  return change(me, body, ending);
}

/** Turns messages on in the browser that asks. */
async function add(session: Session, { password, key, secret, replace = false }: Body): Promise<NextResponse> {
  const publicKey = await publicKeyIn(key);
  if (!publicKey || !isSecret(secret) || typeof replace !== "boolean") return badInput();
  if (typeof password !== "string" || !password || password.length > 1024) return badInput();

  const over = limitPasswordGuesses(session);
  if (over) return tooMany(over);
  const added = await addBrowser(session, password, { key: publicKey, secret, replace });
  if (added === "password") return refuse(403, "password", "The password is incorrect");
  if (added === "changed") return refuse(409, "changed", "The account has changed. Please try again.");
  if (added === "crowded") return refuse(409, "crowded", `Messages are already turned on in ${MESSAGE_LIMITS.browsers} browsers`);
  return NextResponse.json(added);
}

/** What the page shows. */
async function give(me: Asker, { with: other, want = [] }: Body): Promise<NextResponse> {
  if (other !== undefined && !isMessageId(other)) return badInput();
  if (!Array.isArray(want) || want.length > MESSAGE_LIMITS.perAnswer || !want.every(isMessageId)) return badInput();
  const seen = await look(me, other, want);
  return seen ? NextResponse.json(seen) : noSuchAccount();
}

async function send(me: Asker, body: Body): Promise<NextResponse> {
  const message = await messageIn(body);
  if (!message) return badInput();
  const outcome = await take(me, message);
  if (outcome === null) return noSuchAccount();
  if (outcome !== "stored") return refuse(409, outcome, "The message was not sent");
  await afterResponse(() => afterMessage(message.id).catch(logFailure));
  return done();
}

/** What an account does with its own side: a conversation, a block, a browser, the email. */
async function change(me: Asker, { action, account, on, browser }: Body, ending: Record<string, string>): Promise<NextResponse> {
  switch (action) {
    case "delete":
      if (!isMessageId(account)) return badInput();
      return (await deleteConversation(me, account)) ? done() : noSuchAccount();
    case "block":
      // A tenant rep who drops what a tenant writes, without a word, would leave the tenant to
      // believe that it was read. Only a household can.
      if (!isMessageId(account) || typeof on !== "boolean" || !me.household) return badInput();
      return (await setBlocked(me, account, on)) ? done() : noSuchAccount();
    case "remove":
      if (browser !== "all" && !isMessageId(browser)) return badInput();
      return (await removeBrowser(me, browser)) ? done(ending) : noSuchAccount();
    case "email":
      if (typeof on !== "boolean") return badInput();
      await setEmail(me, on);
      return done();
    default:
      return badInput();
  }
}
