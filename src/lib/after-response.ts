import { after } from "next/server";

/**
 * Does `work` once the response has been sent, so the caller is not kept waiting for it.
 *
 * Work that is merely started and not awaited can be cut off on a serverless platform, which
 * may freeze the function as soon as the response goes out. `after()` keeps it alive until
 * the work settles. Where there is no response to wait for (a script, or a test that calls a
 * route handler directly) or the platform cannot defer, `after()` throws: the work is then
 * done before this returns, so it is late rather than lost.
 */
export async function afterResponse(work: () => Promise<unknown>): Promise<void> {
  try {
    after(work);
  } catch {
    await work();
  }
}
