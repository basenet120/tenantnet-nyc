import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { mayMessage } from "@/lib/messages";

// Runs before the messages page and the route it asks, and before nothing else.
//
// 1. For a signed-in account that takes no part in messages (a management rep, a system
//    admin, a role without the permission) these two addresses do not exist: it gets the
//    answer of an address that leads nowhere, byte for byte what any made-up one gives. The
//    page and the route refuse as well, by themselves; only the answer would then tell.
// 2. The page gets a Content-Security-Policy of its own. It is where messages are opened, so
//    no script runs there but the site's, and nothing can be sent anywhere else. The rest of
//    the site has no such policy: docs/messages-threat-model.md, "The page itself".

export const config = { matcher: ["/messages", "/api/messages"] };

export async function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const session = await getSession();
  if (session && !mayMessage(session)) {
    headers.set("x-leads-nowhere", "1"); // next.config.ts
    return NextResponse.next({ request: { headers } });
  }
  if (request.nextUrl.pathname !== "/messages") return NextResponse.next();

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = [
    "default-src 'none'",
    // Scripts with this request's nonce, and what they load themselves. The development server needs eval.
    `script-src 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    // The components and the site's dialogs set inline styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  // Next.js reads the nonce from the request, and puts it on the scripts it writes.
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}
