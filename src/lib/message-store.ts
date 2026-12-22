import type { KeyPair } from "./hpke";

// What a browser keeps for the account that writes messages in it: the keys, and what the
// account's owner has accepted. It is in IndexedDB, the one place in a browser that holds a
// key without any script being able to read it out. No message is kept, nor a part of one.
//
// IndexedDB is not in Node, so no test reaches this file: it reads and writes a record and
// decides nothing. What is in the record is decided in ./message-client.ts, whose tests put
// a Map in the place of this.
//
// A record is kept under a tag, which says whose it is (messageTags() in ./messages.ts): in a
// browser that several people use, each account finds its own and no other.

/** What this browser's owner has accepted of one account. A browser is written "<id> <public key>". */
export type Known = {
  /** What the site called the account then, and the role of an admin. */
  name: string | null;
  role: string | null;
  /** The browsers it has, of those that were accepted. Nothing is written while it has another. */
  keys: string[];
  /** The accepted browsers it does not have any more: what they wrote is still shown. */
  former: string[];
  /** The browsers of both sides whose safety number was compared, as far as they are still there. */
  compared: string[];
};

export type Kept = {
  /** What this browser shows the site to be told anything: 32 random bytes. */
  secret: string;
  /** The private key is a CryptoKey that cannot be extracted. */
  keys: KeyPair;
  /** This browser as the site calls it. Missing until the site has said so. */
  own?: { account: string; browser: string };
  /** By account, this one included. */
  known: Map<string, Known>;
  /** Ids of messages that were shown here. */
  seen: Set<string>;
};

export type MessageStore = {
  read: (tag: string) => Promise<Kept | undefined>;
  /** Reads, changes and writes in one step, so that two tabs cannot undo each other. Nothing returned: deleted. Gives what is there then. */
  change: (tag: string, how: (kept: Kept | undefined) => Kept | undefined) => Promise<Kept | undefined>;
};

const ACCOUNTS = "accounts";

/** Does `work` in one transaction, and gives what it left in `result` once the browser has written it down. */
function transact(mode: IDBTransactionMode, work: (accounts: IDBObjectStore, done: (result: Kept | undefined) => void) => void): Promise<Kept | undefined> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("tenantnet-messages", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(ACCOUNTS);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const close = (end: () => void) => () => {
        database.close();
        end();
      };
      const transaction = database.transaction(ACCOUNTS, mode, { durability: "strict" });
      let result: Kept | undefined;
      transaction.oncomplete = close(() => resolve(result));
      transaction.onabort = close(() => reject(transaction.error));
      work(transaction.objectStore(ACCOUNTS), (found) => (result = found));
    };
  });
}

export const messageStore: MessageStore = {
  read: (tag) =>
    transact("readonly", (accounts, done) => {
      const reading = accounts.get(tag);
      reading.onsuccess = () => done(reading.result);
    }),
  change: (tag, how) =>
    transact("readwrite", (accounts, done) => {
      const reading = accounts.get(tag);
      // An exception in here, one from put() included, undoes the transaction.
      reading.onsuccess = () => {
        const next = how(reading.result);
        if (next) accounts.put(next, tag);
        else accounts.delete(tag);
        done(next);
      };
    }),
};

// For the settings page. An admin can have messages in several buildings, so there may be
// several tags, with a secret for each.

/** The secrets kept here under `tags`: with one of them the site knows which of an account's browsers this is. */
export const secretsUnder = async (tags: string[]): Promise<string[]> => (await Promise.all(tags.map(messageStore.read))).flatMap((kept) => (kept ? [kept.secret] : []));

/** Forgets the keys kept here under `tags`. */
export async function forgetUnder(tags: string[]): Promise<void> {
  await Promise.all(tags.map((tag) => messageStore.change(tag, () => undefined)));
}
