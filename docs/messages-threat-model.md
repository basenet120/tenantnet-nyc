# Messages: threat model and protocol

Phase B14. Written before the code and corrected when the code was finished. If the two
disagree, one of them has a bug: say so, do not guess which.

A message goes from one account to another inside one building. The browser that writes it
locks it for each browser that may read it, and the server stores only locked text.

**What this is not.** It is a web page. The program that locks and unlocks the messages is
sent by the server each time the page is opened. Whoever runs the site, or breaks into it,
could send a program that also copies the messages out, and nobody would be warned. An app
built for private messages does not have this weakness. The interface says so before the
first message and on a line that stays, and nothing in it calls this "end-to-end encrypted"
or compares it favorably with Signal.

Contents: [words](#words), [who takes part](#who-takes-part),
[who attacks](#who-attacks-and-what-each-can-do), [the protocol](#the-protocol),
[what a browser believes](#what-a-browser-believes),
[properties](#what-it-has-and-what-it-lacks), [what is stored](#what-the-server-stores),
[ends of things](#ends-of-things), [the page](#the-page-itself),
[what a court can be given](#what-a-court-can-be-given),
[what was left out](#what-was-left-out-on-purpose).

The code: `src/lib/hpke.ts` and `src/lib/message-crypto.ts` (the protocol),
`src/lib/message-client.ts` (what a browser believes, writes and reads), `src/lib/messages.ts`
(the server's rules and the only access to the tables), `src/app/api/messages/route.ts`,
`src/proxy.ts`.

## Words

- **Account**: a household (a unit, from the day its present door code was issued: `since`
  in `CLAUDE.md`), or an admin in the role it has in one building. Never an apartment, and
  never "the tenant rep" as a pool.
- **Browser**: one browser profile in which an account has turned messages on. It has a key
  pair of its own, and an id the server gave it. An account has at most five.
- **Secret**: 32 random bytes that a browser shows the server with every request. It says
  which browser is asking, and has no part in the encryption.
- **Envelope**: one message locked for one browser.
- **Accepted**: said of a browser of either side, meaning its id and its public key
  together. This browser goes by it. Any other one is **news**.

## Who takes part

- Any unit of a building, and any admin whose role there holds the permission `messages`:
  the built-in tenant rep, and a defined role on the tenant side. No role on the management
  side can hold it. A system admin does not hold it and takes no part, whether or not it has
  entered the building.
- A conversation is between two units, or between a unit and an admin. Not between two
  admins, and never between more than two accounts.
- Messages are off until somebody in the household turns them on, with the account's
  password. Only accounts that turned them on are listed, to the other accounts of the
  building that did the same. The page says so before it is done. **What that tells:** a
  unit on the list has registered, which a unit is told nowhere else. **What it does not:**
  anything about a unit that is not on it. It may have no account, or not want messages.
- A household can **block** an account: nothing that account writes from then on is kept for
  the household, and the account is not told. Its page and every answer it gets are as
  before, also for requests made by hand: the server stores the same rows as always and
  leaves the household's envelopes empty. A row that was missing could be found out about, by
  deleting one's own copy and handing the same message in again. What is left is that an
  empty envelope is a little less work to store, which somebody might measure. The household
  cannot write to an account it blocks. An admin cannot block: a tenant whose messages were
  dropped without a word would go on believing that the tenant rep reads them.
- For everyone else there is nothing: a management rep, any role on the management side, a
  system admin and an admin without the permission get the answer an address that leads
  nowhere gives, on the page and on the route.

## Who attacks, and what each can do

### Somebody who reads the database

A copied backup, or an operator who only looks.

- **Can see** the table under [What the server stores](#what-the-server-stores): which
  accounts turned messages on, how many browsers each has and since which day, who wrote to
  whom on which day and how often, who blocked whom, who asked for an email.
- **Cannot** read a message, or tell a short one from a long one.
- **Can** put the messages of one day in order, although no column does: PostgreSQL keeps the
  order in which rows were written (`ctid`, `xmin`), and its log files and backups can hold
  the time as well.

### Whoever runs the server, without changing the page

- **Can** do all of the above, and watch each request arrive: its time, its internet
  address, its size and what it asks for. A page that is in sight asks every 20 seconds, for
  the list and for the conversation that is open: so also who is reading what, and when.
- **Can hand out a key of its own** in place of a neighbor's, or beside it. This is the hole
  that storing only locked text leaves. What stands against it:
  - at the first contact, nothing but the **safety number**, which the two read to each
    other in person. Until they do, both trust the site to have told the truth, and the page
    says so in every conversation;
  - after that, every browser keeps to what it accepted. Another browser, on the other side
    or in its own household, is shown as news, and so is another account under a name that
    is known. Nothing is written, and nothing from there is shown, until somebody has looked
    at it and let it through.
- **Can give an account any name** at the first contact, and list a new account under a name
  that only looks like a known one. That is a first contact as well.
- **Can add a browser to a household** by writing a row. Nothing but the same news shows it.
  The password is asked for by the server, so it is no obstacle to the server.
- **Can** withhold a message, delay it, delete it, show a deleted one again until it is 32
  days old, claim that somebody turned messages off, and say it did not take a message that
  it took. None of this can be detected, except that a message always shows the time its
  writer's browser put inside it, and is shown once however often it is listed.
- **Cannot** read a message between browsers whose keys are the right ones, change one, make
  one up, show it as somebody else's, or move it to another conversation.

### Whoever can change the page's program

The operator, the hosting company, somebody with its password, a poisoned dependency, or
script injected into any page of the site.

- **Can do everything**: read what is on the screen, open everything this browser can open,
  send in the household's name, and accept a false key without showing it. The private key
  cannot be copied out by a script, but a script on the site can use it as long as a page is
  open.
- Nothing here prevents that. The strict policy on the messages page
  ([below](#the-page-itself)) makes injection into that page harder. It does nothing against
  the server itself, and it does not cover the site's other pages, which share the browser's
  storage with it.

### The hosting company

Both of the above. Its request logs also hold the time, the internet address and the path
of each request. The path is `/api/messages` for all of them: what was asked, and about
whom, is in the body, which such logs do not hold. The size of a request tells how many
browsers a message went to, and the size of an answer how many messages were read.

### A court order

See [What a court can be given](#what-a-court-can-be-given).

### The landlord

- **On the site**, nothing. A management rep is not told that messages exist: no link, no
  count, no email, and the answer an address that leads nowhere gives. Asked by hand for the
  page's data (the header `rsc: 1`), that answer has one header more, which Next.js adds
  (`x-nextjs-rewritten-path`). It says that the address is treated in a special way, and
  nothing about the building. It also takes a millisecond or two longer, because the site first
  looks up who is asking; whoever measures many requests may see that. That the site can do this is no secret in any case: the code
  is public, and so are the words of its pages. Whether anybody here uses it is not said.
- **With a door code** (a photograph of one is enough) somebody is signed in as that
  household without a password. They then see the page that offers to turn messages on, and
  no more: not whether the household uses them, not with whom, not one message. Every
  request needs the secret of a browser that was added with the password.
- **Through a tenant** who shows, copies or forwards what they were sent. No program can
  prevent that.
- **Through a court**, below.

### Another tenant

- **Can** see which units turned messages on, and how many browsers each uses, and write to
  them until it is blocked: at most 120 messages an hour, and 500 to one account of which it
  still has a copy itself.
- **Can** keep, copy and show what it was sent. It can also make up a message and say it was
  sent: a message proves its writer to the one who gets it and to nobody else
  ([below](#what-it-has-and-what-it-lacks)).
- **Can** find out, with requests made by hand, whether the other side has deleted what it was
  sent: a message is taken once, and once more when no row is left of it. Not whether it was
  read.
- **Cannot** see that two others write to each other, read them, write in somebody else's
  name to a third, or learn that it was blocked.
- Nobody can moderate messages, because nobody else can read them. The page says so.

### The tenant rep, and whoever else holds door codes or gives roles

- The tenant rep is a side like any other, and sees nothing of a conversation it is not in,
  not even that there is one.
- It holds every door code, so it can sign in as any household: see "With a door code".
- It can end a household's account by replacing the door code, which deletes that account's
  messages, and could then register the unit itself. Whoever has opened the old conversation
  is told that this is not the same account, and writes nothing before accepting it. Somebody
  who never opened it is told nothing. Only meeting whoever lives there, and comparing
  numbers, tells who the new account is.

### Somebody who shares the household or its phone

- Messages belong to the household. Whoever opens the browser that has them can read them,
  and whoever knows the password can add a browser of their own. The browsers that were
  there show it as news. The page says this before messages are turned on.
- Somebody who signs in to **another** account in the same browser sees nothing: the key is
  kept under the account it belongs to, and the server gives the locked text only to a
  session of that account.
- Signing out removes the key from the browser and the browser from the account, unless the
  person says to keep it. When a session merely runs out the key stays, and opens nothing
  without a new session of the same account.
- Browsers keep pictures of pages that were left, and show them while a finger swipes back.
  After signing out, or turning messages off, none of them shows a message, except where
  "The page itself" says so.
- Beside the key a browser keeps what it accepted: with which accounts a conversation was
  opened, and what they are called. That stays until messages are turned off there, also when
  a conversation is deleted. No message is kept.
- Whoever can copy the browser's files from the disk can copy the key: "cannot be copied by
  a script" is a promise of the browser, not of the disk.

### A household that has moved out, and the one that moves in

- Replacing the door code deletes the old account's browsers and copies. A phone it took
  along keeps a key that opens nothing, because the server answers it no more. A messages
  page that is open there is left the next time it asks, within 20 seconds if it is in sight.
- The next household starts with nothing: a new account, no conversation, no sign of one.
- The other side keeps its own copies until they are 30 days old, as with everything a
  former household wrote to others. The conversation can no longer be written to, in the
  words used for an account that turned messages off: the door code is not mentioned. Once
  the new household turns messages on it is listed as an account of its own, and the old
  conversation is marked as one with an earlier account. Whoever opened that one has to
  accept the new account before writing to it, so nobody writes to a stranger by mistake.
  The two can never be the same conversation: the account's id is part of every envelope.

### The email service

An email about a new message is off until an account asks for it, and is sent at most once a
day. It says that there is a message on the site, and nothing of who wrote it. The service
that delivers it, and whoever can open that mailbox, learn that much and when.

## The protocol

Every algorithm comes from the Web Crypto API of the browser. There is no other
cryptographic code and no dependency.

### Algorithms

Each envelope is one single-shot message of **HPKE, RFC 9180, in Auth mode** (`mode_auth`,
0x02), with the suite of that document's test vectors A.3.3:

| Part | Algorithm | Id |
| --- | --- | --- |
| KEM | DHKEM(P-256, HKDF-SHA256) | 0x0010 |
| KDF | HKDF-SHA256 | 0x0001 |
| AEAD | AES-128-GCM | 0x0001 |

- **Why HPKE.** It is a published standard for exactly this step (lock a message for one
  public key, from one known sender), it needs nothing Web Crypto lacks, and it has published
  test vectors for this mode and suite, which the tests check byte for byte.
- **Why Auth mode and not a signature.** One key pair does both jobs, and the writer is
  proved to the reader without leaving a proof for third parties: a signature on a message
  could be shown to a court or to a landlord by whoever got it.
- **What becomes of this mode.** The draft that is to replace RFC 9180
  (`draft-ietf-hpke-hpke-06`, October 2026) leaves both authenticated modes out, keeps their
  numbers reserved, and says that it "does not deprecate those modes": RFC 9180 stays the
  text to follow for them. A second draft (`draft-ms-hpke-auth-modes-01`, May 2026, expired
  since) wants to bring back only the one with a pre-shared key, because this one alone
  cannot resist a quantum computer. Neither calls it broken.
- **Why P-256 and not X25519.** Next.js 16 runs in Chrome 111, Firefox 111 and Safari 16.4.
  X25519 in Web Crypto needs Chrome 133, Firefox 130 or Safari 17 (MDN browser data,
  December 2026), so a telephone that can open the rest of the site might not be able to use
  messages. P-256 is in all of them.

### Keys

- Each browser makes one ECDH P-256 key pair with
  `generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])`. The private
  key is not extractable: no script can read it, in any form. It is kept in IndexedDB and
  never leaves the browser.
- The public key travels as its 65 bytes (uncompressed point, `raw`).
- Each browser also makes 32 random bytes, its **secret**, and sends them with every
  request. The server stores the SHA-256. It proves to the server which browser is asking,
  and has no part in the encryption.
- Whoever receives a public key, server or browser, checks that it has 65 bytes and starts
  with 0x04, and imports it with `importKey("raw", …)`, which refuses what is not a point on
  the curve. Those are the checks RFC 9180 asks for (7.1.4): the point at infinity is
  written otherwise. The group has a prime order, so there are no small subgroups to look
  for, and a shared secret cannot be the point at infinity either.

### One envelope

For a message with id `m`, from account `A` to account `B`, written in browser `s` and read
in browser `r`:

```
info = the UTF-8 bytes of these six lines, joined by one line feed (0x0A), none at the end:
         tenantnet messages v1
         m
         A
         B
         s
         r
aad  = empty
pt   = 3,072 bytes, see below
enc, ct = SealAuth(pkR = public key of r, info, aad, pt, skS = private key of s)
```

`m`, `A`, `B`, `s` and `r` are UUIDs in lowercase with hyphens, 36 characters each; anything
else is refused before it is used, so the six lines can be read in one way only.

RFC 9180 says how `SealAuth` works. Written out for this suite, with `LabeledExtract` and
`LabeledExpand` as in its section 4:

```
(skE, pkE)     = a new P-256 key pair, for this envelope only
enc            = pkE, 65 bytes
dh             = DH(skE, pkR) || DH(skS, pkR)                       64 bytes
kem_context    = enc || pkR || pkS                                  195 bytes
eae_prk        = LabeledExtract("", "eae_prk", dh)                  suite "KEM" 0010
shared_secret  = LabeledExpand(eae_prk, "shared_secret", kem_context, 32)

psk_id_hash    = LabeledExtract("", "psk_id_hash", "")              suite "HPKE" 0010 0001 0001
info_hash      = LabeledExtract("", "info_hash", info)
context        = 0x02 || psk_id_hash || info_hash
secret         = LabeledExtract(shared_secret, "secret", "")
key            = LabeledExpand(secret, "key", context, 16)
base_nonce     = LabeledExpand(secret, "base_nonce", context, 12)
ct             = AES-128-GCM(key, base_nonce, aad, pt)              3,088 bytes with its 16-byte tag
```

Web Crypto's own `HKDF` does extract and expand in one step and cannot be used for this, so
the two are built from `HMAC`, as RFC 5869 defines them. Every output is at most 32 bytes,
one block of SHA-256, so expand is one HMAC with the counter byte 0x01. An empty salt is 32
zero bytes, as RFC 5869 says.

**Why no key and nonce are ever used twice.** Every envelope has a new `skE`, so a new
shared secret, so a new `key` and `base_nonce`, and it encrypts one thing with them (HPKE
sequence number 0). Nothing counts and nothing is remembered. A repeat needs the browser's
random number generator to give the same 256-bit key twice.

**What `info` binds.** The version, the message, the direction, both accounts and both
browsers. The public keys are bound by `kem_context`. An envelope opened with any of them
different gives a different key, and AES-GCM refuses. So the server cannot show a message in
another conversation, in the other direction, under another id, or as another browser's.
RFC 9180 (5.1.3) asks for identities in `info`, against attributing a key to the wrong
person; its section 8.1 says that for single messages the context goes in `info` and need
not be repeated in `aad`.

One envelope of every message is for the browser that writes it, so that it can read its own
messages later. There `pkS` and `pkR` are the same key, and `DH(skS, pkR)` is still a value
that nobody without that private key can work out.

### What is locked

`pt` is always 3,072 bytes:

| Bytes | Content |
| --- | --- |
| 0 to 7 | The time on the writer's clock, in milliseconds since 1970, unsigned, big-endian |
| 8 and 9 | The length *n* of the text in bytes, unsigned, big-endian, 1 to 3,000 |
| 10 to 9 + *n* | The text, UTF-8 |
| the rest | Zeros |

A text has at most 1,000 characters (UTF-16 units, as a form counts them), which is at most
3,000 bytes. Every message is therefore the same size, and its size says nothing.

### Writing

1. The browser makes the message's id (`crypto.randomUUID()`) and its 3,072 bytes, the time
   included. That is done once for a text, however often the steps below are repeated.
2. It asks for the current browsers of both accounts, with their keys.
3. It stops, and the text stays in the form, if there is news on either side
   ([below](#what-a-browser-believes)), if the other account cannot be written to, or if its
   clock is more than a day away from the server's.
4. It makes one envelope for each of those browsers, its own included, so that the household
   can read what it wrote.
5. The server takes the message only if there is exactly one envelope for each current
   browser of both accounts. Otherwise it stores nothing and answers 409, and the browser
   goes back to 2, three times at most. If the other side blocked the writer, its envelopes
   are stored empty, and the answer is the same.
6. If no answer comes, the very same request is sent once more. The id is unique in the
   database, so it is stored once. If there is still no answer, the page says that the
   message may have been sent.

Each envelope holds its own copy of the text. There is no shared content key, on purpose: a
key shared by several readers would let one of them replace the text for the others.

One id and one time for a text means that a server which says it did not take a message, and
did, gains nothing: a browser shows an id once.

### Reading

A browser is told which messages of the open conversation it has an envelope of, and asks
for those it has not opened yet: 100 at a time, ten times at most. For each one it:

1. takes the id, the writer's browser with its public key, and whether the message is its
   own account's, as the row says; its own account and browser from its own storage; and the
   other account from the conversation that is open, never from the row;
2. builds `info` from these and opens the envelope with `OpenAuth`;
3. checks the 3,072 bytes: length in range, valid UTF-8, zeros after it, and a time that is
   neither more than 32 days old nor more than two days ahead;
4. shows the text if the writer's browser is accepted for the account that is said to have
   written it.

What does not open, for whatever reason, is counted: "could not be opened". What opens and
was written in a browser that is not accepted is not shown, and is counted as well. What was
opened stays in the memory of the page, by conversation and id, and is not asked for again.

The row carries the writer's public key as well as the browser's id, because the browser may
have been removed since. Neither is believed: a wrong one does not open the envelope, and a
false one that does is not accepted.

### When something changes meanwhile

- **A browser is added or removed, or an account ends, while a message is being stored.** The
  server stores a message under a lock that such changes wait for (`together` and `alone` in
  `src/lib/messages.ts`), so what it compared in step 5 is still so when the message is
  stored. Whoever adds a browser also has the row of its unit or its role locked: a door
  code that is replaced, a new password or a role taken away comes wholly before, and the
  browser is refused, or wholly after, and removes it.
- **Somebody else signs in, in another tab.** Each request names whose keys it speaks for
  (`tag`, a hash of the unit and its `since`, or of the admin's place in the building). If
  that is not who is signed in the server answers nothing else, and the page is left.
- **Two tabs of one browser.** What the browser keeps is read, changed and written in one
  transaction of IndexedDB. A tab whose keys were replaced meanwhile starts again.

## What a browser believes

A browser keeps, for every account it opened a conversation with and for its own: the name
and the role it was accepted under, the **accepted** browsers it has now, the accepted ones
it no longer has (**former**), and which ones a safety number was compared for. What the
server says is held against that, each time.

**The first time a conversation is opened**, the other account is taken as the server
describes it: its name, its browsers, and those that wrote what is already there. The page
does not ask whether that is right, because nobody could answer, and a question that is
always answered with yes teaches people to press yes. It says that the two have not compared
numbers. That is what makes up for the first contact, and nothing else does.

**After that there is news** when the other account has a browser that is not accepted, or
one that had gone and is back, or another name or role, or when a message was written in a
browser that is neither accepted nor former. Until somebody accepts it, nothing is written to
that account and nothing that browser wrote is shown. Accepting takes in what was on the
screen, and nothing that came since.

**Another account under a known name is news as a whole**, the first time it is opened. What
was accepted is kept by account, and which account is 5B is for the server to say: a new
"5B" with other keys would otherwise be a first contact, and a way around everything above.
Names are compared as they are written.

**Of its own account's browsers** a browser accepts only itself. Every other one is news in
the list and in every conversation, and stops all writing, until somebody says that it is
theirs or removes it. As long as one is news no safety number is shown either.

**Its own account and id** are noted from the first answer. An answer that names others,
that does not list this browser with its own key, or that lists the own account among the
neighbors, is refused as a whole. The last one is a trick that would otherwise work: whoever
accepts "a new browser of 5B", when 5B is their own account under a false name, has accepted
it into their own household.

**What is left.**

- What a former browser wrote stays readable. So whoever stole its key *and* controls the
  server can go on writing in its name after it was removed. Without the server it cannot.
- The name of an admin who takes no part any more is the one it was accepted under: the
  server names nobody.
- Two tabs that turn messages on at the same moment can leave a browser in the list that has
  no keys. It can be removed there like any other.
- A tab with an old answer can make an accepted browser news again. That is the safe side.
- Deleting a conversation does not undo what was accepted. Turning messages off does.

### The safety number

Sixty digits, the same on both sides, read aloud in person. For an account whose current
browsers have the public keys `k1 … kn`, sorted:

```
half      = digits(SHA-256(UTF-8("tenantnet messages number v1" LF k1 LF … LF kn)))
digits(h) = for i = 0 … 5: the 5 bytes h[5i … 5i+4] as a big-endian number, modulo 100,000,
            written with five digits
```

`k` is the public key in base64url, 87 characters; anything else is refused. The safety
number is the two halves, the lower one first.

- **Two halves, and nothing in them but keys.** Each half has 30 digits, 99.7 bits. A false
  key passes only if its half is the true one's, and the true half stands still: about 2^99
  attempts, or 2^95 if the server leaves out some browsers of a household that has five, to
  have more than one half to aim at. Whoever can change *both* things that are compared needs
  only the square root of that, about 2^50, which rented computers can do. That is why it is
  not one hash of both sides' keys, and why the ids of accounts and browsers are not in it:
  the server gives those out, after it has seen the keys.
- **What it says** if it is the same: both were told of the same keys, on both sides. It is
  shown only when nothing is left to be answered for in one's own household, so each half
  stands for browsers that their owner has looked at. The page asks both to look through
  their own list first as well.
- **A household with several browsers.** The number is the same in every browser of both
  sides, and the page says that it has to be. That is the check of one's own browsers. The
  five digits a browser is named by (of SHA-256 of `tenantnet messages browser v1`, a line
  feed, its id, a space and its key) are not: a false key with the same five is found in a
  moment. They are there to tell two browsers apart.
- Comparing accepts the other side's browsers, and never the own ones.
- The number on the screen does not change while it is open to be read. If a browser came or
  went meanwhile the page says so, and it is compared again.
- Digits only, 0 to 9, written left to right in every language, in groups of five that a
  screen reader reads digit by digit.
- The page says "compared" until either side adds a browser, and then that one was added since.

### Turning messages on in a browser

The page sends the account's password, the public key and the secret. The password is asked
for because a session is not enough: a door code gives one. Guesses share the limit of the
settings page, ten in fifteen minutes. The key is stored in the browser, and read back,
before it is sent: a browser that keeps nothing would lose every message.

An account has at most five browsers. With five already there, the person can remove all the
others at once and go on with this one: a browser that lost its storage leaves its row
behind, and nobody can see from outside which one that is.

## What it has and what it lacks

| Property | | |
| --- | --- | --- |
| Confidentiality against somebody who reads the database | Yes | HPKE; the key never leaves the browser |
| The reader knows which browser wrote | Yes | Auth mode: only somebody with `skS` or `skR` can make the envelope. That the browser is the neighbor's: only as sure as what was accepted |
| A message cannot be moved or altered | Yes | `info`, `kem_context`, AES-GCM |
| A message cannot be repeated as a new one | Yes | Its id is in `info`, and it shows its own time. The same message can be shown again, once, until it is 32 days old |
| The writer can deny it towards others | Yes | The reader could have made the same envelope (RFC 9180, 9.1.1), so it is worth what a copied text is worth. That *something* was sent, and when, is in the server's rows |
| Forward secrecy | **No** | Whoever gets a browser's private key can open every envelope made for it that they also have (RFC 9180, 9.7.4): what it was sent, and its own copy of what it wrote. Not the envelopes it made for others. Limited by the deletion after 30 days |
| Recovery after a key was stolen | **No, not by itself** | The thief reads and writes as that browser until it is removed. Removing it, or changing the password, ends that; the new keys are then accepted anew |
| Forgery towards somebody whose own key was stolen | **Possible, with the server's help** | Whoever has the key of a browser can make envelopes for it in anyone's name (key-compromise impersonation, RFC 9180, 9.1.1). The server takes a message only under the account that is signed in, so it would have to put them there |
| Noticing that a message was withheld, delayed or put in another order | **No** | Each envelope stands alone |
| Every browser of the reader got the same text | **Not shown** | The writer's browser decides what it puts in each envelope |
| Safety against a future quantum computer | **No** | P-256 is not |
| Safety against the site's own program | **No** | See the top of this page |

## What the server stores

| Table | Columns | A row | What it tells |
| --- | --- | --- | --- |
| `message_accounts` | `id`, `building_id`, `unit_id`, `owner_since`, `membership_id`, `wants_email`, `emailed_on` | A household (a unit, and since when it has had its door code) or an admin in a role; whether it wants an email, and the last day one was sent | That this account turned messages on, now or before: the row stays until the household or the role ends |
| `message_browsers` | `id`, `account_id`, `public_key`, `secret_hash`, `added_on` | One browser of an account: its public key, the SHA-256 of its secret, the day it was added | How many browsers, and since when. Not which kind, not when one was last used |
| `sealed_messages` | `id`, `building_id`, `from_id`, `to_id`, `day`, `browser_id`, `browser_key` | A random id, the two accounts, the day in New York, the browser it was written in and its public key | Who wrote to whom, on which day, how often, in which of its browsers |
| `sealed_envelopes` | `id`, `message_id`, `browser_id`, `enc`, `sealed` | The message, the browser it is locked for, 65 bytes and 3,088 bytes. Without the bytes, if the household had blocked the writer | How many browsers still hold a copy, and what a household was not given because of a block |
| `message_blocks` | `id`, `blocker_id`, `blocked_id` | Who blocked whom | That |

- No time of day, no "read", no "delivered", no "last seen", no draft, no length, no internet
  address. (PostgreSQL itself still knows the order: [above](#somebody-who-reads-the-database).)
- Order and time come from inside the messages, after they are opened. What is new to a
  browser is worked out in that browser.
- The admin log has no entry about messages: nothing says that a unit writes any.
- An account is told about others only what it needs: who has messages on, and for the
  conversation it opens, the browsers and keys of the other side. The day a browser was added
  is told to its own account only.
- No other file of the site reads these tables: not the digest, the admin pages, the print
  views or the scripts. A test fails if one starts to.

## Ends of things

| What happens | What is deleted at once | What stays |
| --- | --- | --- |
| A message is 30 days old | It is shown to nobody. Its row goes the next time anyone in any building sends a message, adds or removes a browser or deletes a conversation, at the latest with the weekly job | Copies people made |
| A side deletes a conversation | All its copies | The other side's copies. The page says so |
| A browser is removed, or signs out without asking to keep its messages | Its public key and the hash of its secret at the server, its envelopes, and in the browser everything it kept for the account | What the household's other browsers have |
| The password is changed | Every browser but the one it is changed in, as with sessions. For an admin: in every building it has a role in | That browser, if it has messages |
| The password is reset by email | Every browser of the account | Who it blocked |
| Messages are turned off everywhere | Every browser of the account, its wish for emails, and the day of the last one | That it had messages on, and who blocked whom, on either side: turning them off and on again is no way around a block, and no way to find out about one |
| A door code is replaced | The account's browsers and envelopes, and the blocks by and against it | The other side's copies, until they are 30 days old |
| A role is taken away, or no longer holds `messages` | The same. From the next request on, the admin neither reads nor writes | The same |
| A browser forgets (a private window is closed, its data is cleared, or Safari deletes what a site stored after seven days of use without a visit to it) | The key, and with it all this browser could read | A row nobody can use, until somebody removes it |

A message whose last envelope goes is deleted with it. So is the row of an account that has
ended, once nobody has a message of it or to it.

An account can have 500 messages waiting with another one, counted over those it still has a
copy of itself. Counting all of them would tell it when the other side deletes its own. So
whoever deletes them as it goes can write more, and what holds it back is the 120 messages an
hour, and the block.

An admin on the management side of the building its session is in is told nothing about
messages, whatever it is in another building. A password it changes there turns messages off
in all of its browsers, and signing out there does not offer to.

**Deleted means deleted from the live database.** The database company's own backups keep
deleted rows for as long as it is set to keep them.

The page asks the browser to keep its storage (`navigator.storage.persist()`). A browser may
refuse, and may delete it all the same.

**There is no backup of a key**, and no way to get lost messages back. A backup that a
password unlocks, on a server that could try passwords, would be weaker than none.

## The page itself

- The messages page is served with a Content-Security-Policy of its own (`src/proxy.ts`):
  only scripts that carry the request's nonce, connections to this site only, no frames, no
  plugins. Injected text cannot start a script there or send anything elsewhere. It is
  entered and left by a full page load, so that the policy is there from the start and does
  not follow the reader to pages that need a wider one.
- Its limits: inline styles are allowed, because the components use them. It is only as good
  as the server that sends it. The other pages of the site have no such policy, and a script
  injected into one of them could open this browser's key store and use it.
- The site loads no script from anywhere else and has no analytics. Fonts come from the site
  itself. No page writes a person's text into the document as HTML.
- Opened text is in the memory of the page and nowhere else: not in storage, not in an
  address, a page title, the browser's history, an error or a log. It is shown as text, and
  an address in it is not a link. It is dropped as the page is left, when another tab signs
  out and when the session ends. A text that was not sent stays in the form until then.
- **On the disk.** Browsers write down what is typed into a form, to bring a tab back after a
  crash. The form of a message asks them not to: `autocomplete="off"`, on the form, where
  Safari looks (its source says so), and on the field, where Firefox does. The profiles of
  Chrome and Firefox were searched on the disk while such a page was open and afterwards:
  nothing that was read, sent or typed was in them, and what was typed with the attributes
  taken away was. Below the browser this page has no say: a system that is short of memory
  writes some of it to the disk, and a telephone keeps a picture of the screen for its list
  of open apps.
- **Pictures of the page.** Safari keeps a picture of every page it has left, in its memory,
  and shows it while a finger swipes back or forward to that page, after signing out too.
  Chrome does the same on some Android telephones. So
  - the page is drawn empty before a link in it is followed, because Safari draws nothing more
    of a page once the next one was asked for, and whenever a browser says that the page is
    about to be left (`beforeunload`; Safari on an iPhone does not);
  - when messages end in a browser, its page takes a new step in the history. That throws
    away what was ahead: the conversation that was open before;
  - the answer that signs somebody out, and every answer after which there are no messages in
    a browser, tells Safari to drop its pictures of the whole site (`Clear-Site-Data`, from
    Safari 17 on).

  This was watched in Safari on a simulated iPhone, with that header and without it. Where the
  header does nothing, a conversation can still be seen in such a picture if it was left by
  typing another address (in Safari), or if somebody went back from the messages to an earlier
  page and signs out in another tab. What Chrome does on Android was read in its source, and
  not tried.
- Browsers are asked not to translate the messages, not to check their spelling and not to
  propose how a sentence goes on (`translate="no"`, `spellcheck="false"`,
  `writingsuggestions="false"`): some do these things by sending the text to the company that
  made them. An extension of the browser can read the page all the same.
- The site does not translate messages: the translation service would have to read them.

## What a court can be given

This part is for a lawyer to check. It says what is technically there.

- The operator can be ordered to hand over what the server stores: which accounts turned
  messages on, which wrote to each other, on which days, how many times, who blocked whom,
  and the locked text. It has nothing with which to open the text.
- The operator could technically change the page so that it copies messages from then on.
  Whether a court could order that is a question for a lawyer.
- Either side can be ordered to show its messages, or to hand over its telephone.
- Messages are deleted after 30 days. Somebody who has to keep evidence for a case, or knows
  that one is coming, may have to make copies, and must not count on the site for it.

## What was left out on purpose

- **Groups.** A group needs a protocol for who is in it.
- **A key backup or a recovery code**: above.
- **Browsers that vouch for each other** (an old browser signs a new one). It would let the
  others see that a new browser was added by the household and not by the server. It needs a
  second key and rules for what happens when the vouching browser is lost.
- **A site of its own for messages** (another subdomain), out of reach of a script injected
  into the rest of the site. It needs a domain and a deployment of its own, which is the
  maintainer's decision.
- **Forward secrecy** (the Double Ratchet). It needs state that a browser may forget at any
  time, and is not something to write by hand.
