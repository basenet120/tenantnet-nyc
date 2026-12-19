import type { Mock } from "vitest";

// The Resend client is mocked in each test file that sends email (vi.mock is per file):
//
//   const { send, sendBatch } = vi.hoisted(() => ({ send: vi.fn(), sendBatch: vi.fn() }));
//   vi.mock("resend", () => ({ Resend: class { emails = { send }; batch = { send: sendBatch }; } }));
//
// These helpers read what those two mocks were handed.

export type SentEmail = { from: string; to: string | string[]; subject: string; html: string };

/** What Resend answers when it takes an email, and when it takes a batch. */
export const ACCEPTED = { data: { id: "email-id" }, error: null };
export const BATCH_ACCEPTED = { data: { data: [] }, error: null };
/** What Resend answers when it refuses: it returns the error, it does not throw. */
export const REFUSED = { data: null, error: { name: "validation_error", statusCode: 422, message: "The domain is not verified" } };

/** Makes the mocked client accept everything. The mocks are reset before every test, so call it in beforeEach. */
export function acceptEmail(send: Mock, sendBatch: Mock) {
  send.mockResolvedValue(ACCEPTED);
  sendBatch.mockResolvedValue(BATCH_ACCEPTED);
}

/** Every email handed to the mocked client, whether on its own or in a batch. */
export function sentEmails(send: Mock, sendBatch: Mock): SentEmail[] {
  return [...send.mock.calls.map(([email]) => email as SentEmail), ...sendBatch.mock.calls.flatMap(([emails]) => emails as SentEmail[])];
}

/** The addresses of every link in an email. */
export function linksIn(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
}
