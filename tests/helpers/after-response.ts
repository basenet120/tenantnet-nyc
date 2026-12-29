// Stands in for after() from next/server, which only works inside a real request. A route
// hands it work to do once the response has been sent; here the work waits until the test
// asks for it, so a test can look at what was true when the response went out.
//
// A test file that calls such a route starts with:
//
//   vi.mock("next/server", async (original) => ({
//     ...(await original<typeof import("next/server")>()),
//     after: (await import("./helpers/after-response")).after,
//   }));
//
// and empties the queue before each test: beforeEach(forgetAfterResponse).
//
// The queue is kept on globalThis, not in this module. After vi.resetModules() a route that
// is loaded again gets a new copy of this file, and work it handed to that copy's after()
// would wait in a queue the test never runs: a test that looks for what a request changed
// would then find nothing, and pass. Each test file has its own globalThis.
const shared = globalThis as { afterResponseQueue?: (() => unknown)[] };
const waiting = (shared.afterResponseQueue ??= []);

export function after(task: () => unknown) {
  waiting.push(task);
}

/** How much work is waiting for the response to be sent. */
export const afterResponseTasks = () => waiting.length;

/** Does the waiting work, as Next.js does once the response has been sent. */
export async function runAfterResponse() {
  while (waiting.length > 0) await waiting.shift()!();
}

/** Drops work left over from an earlier test. */
export function forgetAfterResponse() {
  waiting.length = 0;
}
