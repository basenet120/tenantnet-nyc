import { describe, expect, it, vi } from "vitest";
import { afterResponse } from "@/lib/after-response";

// Inside a request the work is handed to after(): notifications.test.ts shows the routes
// answering before anything is sent. Nothing in this file is inside a request.
describe("afterResponse", () => {
  it("does the work before it returns when there is no response to wait for", async () => {
    let finished = false;
    const work = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished = true;
    });

    await afterResponse(work);

    expect(work).toHaveBeenCalledTimes(1);
    expect(finished).toBe(true);
  });
});
