import "./environment"; // Keep this first: it chooses the database before @/lib/db connects.
import { afterAll, beforeEach, vi } from "vitest";
import { prisma } from "@/lib/db";
import { resetDatabase } from "../helpers/database";
import { signOut } from "../helpers/session";

// next/headers only works inside a real request. Every test file gets the jar instead,
// so getSession() and the route handlers run unchanged.
vi.mock("next/headers", async () => {
  const { requestCookies } = await import("../helpers/cookies");
  return { cookies: async () => requestCookies };
});

// Every test starts anonymous, with an empty database.
beforeEach(async () => {
  signOut();
  await resetDatabase();
});

afterAll(() => prisma.$disconnect());
