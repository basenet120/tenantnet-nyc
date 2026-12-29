-- A session's row kept the token itself, which is what the browser's cookie holds: whoever
-- could read the table could use every session in it. From here on the row keeps the
-- SHA-256 of the token, in hex, as password_reset_tokens does, and the column says so.
--
-- This changes data: every row that exists is hashed where it is, so the sessions people
-- have go on working and nobody is signed out. No row is added or deleted. It cannot be
-- undone: a token cannot be worked back out of its hash.
--
-- The code before this migration does not fit the database after it, nor the other way
-- round: each reads and writes a column the other does not have. Apply it with the code.
--
-- All of it is one statement: it happens completely or not at all, whatever runs this file,
-- and the first line of it keeps every reader and writer out of the table until it is done.
DO $$
BEGIN
  ALTER TABLE "sessions" RENAME COLUMN "token" TO "token_hash";

  -- sha256(bytea) is built in since PostgreSQL 11. The bytes hashed are the token's UTF-8,
  -- whatever encoding the database has: what the app hashes when the cookie comes in.
  UPDATE "sessions" SET "token_hash" = encode(sha256(convert_to("token_hash", 'UTF8')), 'hex');

  ALTER INDEX "sessions_token_key" RENAME TO "sessions_token_hash_key";
END
$$;
