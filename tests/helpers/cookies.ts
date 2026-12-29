// Stands in for the cookies of the current request. Route handlers and getSession() read
// them through next/headers, which only works inside a real request, so the tests swap in
// this jar (see tests/setup/each-test-file.ts). It imports nothing from the app on purpose:
// the next/headers mock loads it, and the app's modules load next/headers.
const jar = new Map<string, string>();

type Cookie = { name: string; value: string };

export const requestCookies = {
  get: (name: string): Cookie | undefined => {
    const value = jar.get(name);
    return value === undefined ? undefined : { name, value };
  },
  getAll: (): Cookie[] => [...jar].map(([name, value]) => ({ name, value })),
  has: (name: string) => jar.has(name),
  /** Accepts both forms Next.js does: set(name, value) and set({ name, value, ...options }). */
  set: (...args: [cookie: Cookie] | [name: string, value: string, options?: object]) => {
    const cookie = typeof args[0] === "string" ? { name: args[0], value: args[1] as string } : args[0];
    jar.set(cookie.name, cookie.value);
  },
  delete: (name: string) => {
    jar.delete(name);
  },
  clear: () => jar.clear(),
};
