import { beforeEach, expect, it, vi } from "vitest";

// tests/helpers/after-response.ts stands in for after(). This file is about that helper.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

import { afterResponseTasks, forgetAfterResponse, runAfterResponse } from "./helpers/after-response";

beforeEach(forgetAfterResponse);

it("keeps the work a route hands to after() until it is asked for, then does it in order", async () => {
  const { after } = await import("next/server");
  const done: number[] = [];

  after(() => void done.push(1));
  after(async () => void done.push(2));

  expect(afterResponseTasks()).toBe(2);
  expect(done).toEqual([]);
  await runAfterResponse();
  expect(done).toEqual([1, 2]);
  expect(afterResponseTasks()).toBe(0);
});

// A route that reads an environment variable when it is loaded is tested by loading it again
// (vi.resetModules() and a dynamic import). Its deferred work has to reach the same queue,
// or a test of what a request changed would look before the work was done, and never after.
it("is handed the work of a module loaded after vi.resetModules() as well", async () => {
  vi.resetModules();
  const { after } = await import("next/server");
  let done = false;

  after(() => void (done = true));

  expect(afterResponseTasks()).toBe(1);
  await runAfterResponse();
  expect(done).toBe(true);
});
