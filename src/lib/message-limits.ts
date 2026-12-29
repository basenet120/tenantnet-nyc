// The sizes and numbers of the messages. Imports nothing, so the browser and the server read
// the same ones. Why each is what it is: docs/messages-threat-model.md. Who may do what is
// in ./messages.ts.

/**
 * The one address of the messages. A plain <a> leads to it, never a <Link>: the page has a
 * policy of its own (src/proxy.ts), which a browser applies when it loads a whole page.
 */
export const MESSAGES_PATH = "/messages";

/** The one address the page asks. What is asked is in the body: a path would be in the hosting company's logs. */
export const MESSAGES_API = "/api/messages";

export const MESSAGE_LIMITS = {
  /** The longest text, in characters as a form counts them. At most three bytes each. */
  text: 1000,
  textBytes: 3000,
  /** What is encrypted, whatever the text: every message has this size. */
  plaintextBytes: 3072,
  /** The browsers one account may have. */
  browsers: 5,
  /** After this many days a message is shown to nobody, and is deleted. */
  days: 30,
  /** The messages one account may have waiting with another, whatever the rate limit let through. */
  waiting: 500,
  /** How many envelopes one answer carries. The browser asks again for the rest. */
  perAnswer: 100,
};
