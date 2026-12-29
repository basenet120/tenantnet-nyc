import { testDatabaseUrl } from "./test-database";

// Loaded first by each-test-file.ts. @/lib/db connects to DATABASE_URL as soon as it is
// imported, so the variable has to point at the test database before anything imports it.
// Both variables are set so that asking again in this process gives the same answer.
process.env.TEST_DATABASE_URL = process.env.DATABASE_URL = testDatabaseUrl();
