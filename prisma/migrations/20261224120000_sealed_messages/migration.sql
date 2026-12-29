-- Phase B14: messages between two accounts of one building, which the server cannot read.
-- Five new, empty tables. No existing table is changed and no existing row is read or written.
-- docs/messages-threat-model.md says what each table tells whoever reads it.

-- CreateTable
CREATE TABLE "message_accounts" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "owner_since" TIMESTAMP(3),
    "membership_id" TEXT,
    "wants_email" BOOLEAN NOT NULL DEFAULT false,
    "emailed_on" DATE,

    CONSTRAINT "message_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_browsers" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "added_on" DATE NOT NULL,

    CONSTRAINT "message_browsers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sealed_messages" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "from_id" TEXT NOT NULL,
    "to_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "browser_id" TEXT NOT NULL,
    "browser_key" BYTEA NOT NULL,

    CONSTRAINT "sealed_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sealed_envelopes" (
    "id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "browser_id" TEXT NOT NULL,
    "enc" BYTEA,
    "sealed" BYTEA,

    CONSTRAINT "sealed_envelopes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_blocks" (
    "id" TEXT NOT NULL,
    "blocker_id" TEXT NOT NULL,
    "blocked_id" TEXT NOT NULL,

    CONSTRAINT "message_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "message_accounts_membership_id_key" ON "message_accounts"("membership_id");

-- CreateIndex
CREATE INDEX "message_accounts_building_id_idx" ON "message_accounts"("building_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_accounts_id_building_id_key" ON "message_accounts"("id", "building_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_accounts_unit_id_owner_since_key" ON "message_accounts"("unit_id", "owner_since");

-- CreateIndex
CREATE UNIQUE INDEX "message_browsers_secret_hash_key" ON "message_browsers"("secret_hash");

-- CreateIndex
CREATE INDEX "message_browsers_account_id_idx" ON "message_browsers"("account_id");

-- CreateIndex
CREATE INDEX "sealed_messages_from_id_to_id_idx" ON "sealed_messages"("from_id", "to_id");

-- CreateIndex
CREATE INDEX "sealed_messages_to_id_idx" ON "sealed_messages"("to_id");

-- CreateIndex
CREATE INDEX "sealed_messages_day_idx" ON "sealed_messages"("day");

-- CreateIndex
CREATE INDEX "sealed_envelopes_browser_id_idx" ON "sealed_envelopes"("browser_id");

-- CreateIndex
CREATE UNIQUE INDEX "sealed_envelopes_message_id_browser_id_key" ON "sealed_envelopes"("message_id", "browser_id");

-- CreateIndex
CREATE INDEX "message_blocks_blocked_id_idx" ON "message_blocks"("blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_blocks_blocker_id_blocked_id_key" ON "message_blocks"("blocker_id", "blocked_id");

-- AddForeignKey
ALTER TABLE "message_accounts" ADD CONSTRAINT "message_accounts_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_accounts" ADD CONSTRAINT "message_accounts_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_accounts" ADD CONSTRAINT "message_accounts_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "admin_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_browsers" ADD CONSTRAINT "message_browsers_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "message_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sealed_messages" ADD CONSTRAINT "sealed_messages_from_id_building_id_fkey" FOREIGN KEY ("from_id", "building_id") REFERENCES "message_accounts"("id", "building_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sealed_messages" ADD CONSTRAINT "sealed_messages_to_id_building_id_fkey" FOREIGN KEY ("to_id", "building_id") REFERENCES "message_accounts"("id", "building_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sealed_envelopes" ADD CONSTRAINT "sealed_envelopes_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "sealed_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sealed_envelopes" ADD CONSTRAINT "sealed_envelopes_browser_id_fkey" FOREIGN KEY ("browser_id") REFERENCES "message_browsers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_blocks" ADD CONSTRAINT "message_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "message_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_blocks" ADD CONSTRAINT "message_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "message_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Prisma has no syntax for what follows, so it exists only here (see the comments on the
-- models in schema.prisma).

-- An account is a household (a unit, and since when), or an admin's role, or the trace of a
-- role that was taken away. Never two of them.
ALTER TABLE "message_accounts" ADD CONSTRAINT "message_accounts_owner" CHECK (
  ("unit_id" IS NULL) = ("owner_since" IS NULL) AND ("unit_id" IS NULL OR "membership_id" IS NULL)
);

-- Sizes. Every message is the same number of bytes, so no row says how long a text is, and
-- nothing else can be kept in these columns by mistake. 4 is how an uncompressed point begins.
ALTER TABLE "message_browsers" ADD CONSTRAINT "message_browsers_public_key" CHECK (octet_length("public_key") = 65 AND get_byte("public_key", 0) = 4);
ALTER TABLE "message_browsers" ADD CONSTRAINT "message_browsers_secret_hash" CHECK ("secret_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "sealed_messages" ADD CONSTRAINT "sealed_messages_browser_key" CHECK (octet_length("browser_key") = 65);
-- An envelope is full or empty, and never half of one.
ALTER TABLE "sealed_envelopes" ADD CONSTRAINT "sealed_envelopes_sizes" CHECK (
  ("enc" IS NULL AND "sealed" IS NULL)
  OR ("enc" IS NOT NULL AND "sealed" IS NOT NULL AND octet_length("enc") = 65 AND octet_length("sealed") = 3088)
);

-- Nobody writes to or blocks their own account.
ALTER TABLE "sealed_messages" ADD CONSTRAINT "sealed_messages_two_accounts" CHECK ("from_id" <> "to_id");
ALTER TABLE "message_blocks" ADD CONSTRAINT "message_blocks_two_accounts" CHECK ("blocker_id" <> "blocked_id");
