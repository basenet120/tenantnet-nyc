# Messages: threat model and protocol

Phase B14. Written before the code, and corrected as the code was written. If the two
disagree, one of them has a bug: say so, do not guess which.

A message goes from one account to another inside one building. The browser that writes it
locks it for each browser that may read it, and the server stores only locked text.

**What this is not.** It is a web page. The program that locks and unlocks the messages is
sent by the server each time the page is opened. Whoever runs the site, or breaks into it,
could send a program that also copies the messages out, and nobody would be warned. An app
built for private messages does not have this weakness. The interface says so before the
first message and on a line that stays, and nothing in it calls this "end-to-end encrypted"
or compares it favourably with Signal.

Contents: [words](#words), [who takes part](#who-takes-part),
[who attacks](#who-attacks-and-what-each-can-do), [the protocol](#the-protocol),
[properties](#what-it-has-and-what-it-lacks), [what the server stores](#what-the-server-stores),
[ends of things](#ends-of-things), [the page](#the-page-itself),
[what a court can be given](#what-a-court-can-be-given), [what was left out](#what-was-left-out-on-purpose).

## Words

- **Account**: a household (a unit, from the day its present door code was issued: `since`
  in `CLAUDE.md`), or an admin in the role it has in one building. Never an apartment, and
  never "the tenant rep" as a pool.
- **Browser**: one browser profile in which an account has turned messages on. The code
  calls it a device. It has a key pair of its own. An account has at most five.
- **Envelope**: one message locked for one browser.
- **Accepted key**: a browser's public key that this browser was told of and that the
  person using it has let through.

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
- For everyone else there is nothing: a management rep, any role on the management side, a
  system admin and an admin without the permission get the answer an address that leads
  nowhere gives, on the page and on the route.

## Who attacks, and what each can do

### Somebody who reads the database

A copied backup, or an operator who only looks.

- **Can see** the table under [What the server stores](#what-the-server-stores): which
  accounts turned messages on, how many browsers each has and since which day, who wrote to
  whom on which day and how often, who blocked whom, who asked for an email.
- **Cannot** read a message, tell a short one from a long one, or see at what time of the
  day one was sent. The rows of one day carry no order. The database's own files and logs do
  keep one, for somebody who has those and not only the rows.

### Whoever runs the server, without changing the page

- **Can** do all of the above, and watch each request arrive: its time, its internet address
  and its size.
- **Can hand out a key of its own** in place of a neighbour's, or beside it. This is the hole
  that storing only locked text leaves. What stands against it:
  - at the first contact, nothing but the **safety number**, which the two read to each
    other in person. Until they do, both trust the site to have told the truth, and the page
    says so;
  - after that, every browser keeps the keys it accepted. A key it has not accepted, the
    other side's or its own household's, stops it from sending and from opening until
    somebody looks at it and lets it through.
- **Can add a browser to a household** by writing a row. Nothing but the same warning shows
  it. The password is asked for by the server, so it is no obstacle to the server.
- **Can** withhold a message, delay it, delete it, show a deleted one again until it is 31
  days old, and lie about who has messages on. None of this can be detected, except that a
  message always shows the time its writer's browser put inside it.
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
whom, is in the body, which is not logged. The size of a request tells how many browsers a
message went to, and the size of an answer how many messages were read.

### A court order

See [What a court can be given](#what-a-court-can-be-given).

### The landlord

- **On the site**, nothing. A management rep is not told that messages exist: no link, no
  count, no email, and the 404 of an address that leads nowhere.
- **With a door code** (a photograph of one is enough) somebody is signed in as that
  household without a password. They then see the page that offers to turn messages on, and
  no more: not whether the household uses them, not with whom, not one message. Every
  request needs the credential of a browser that was added with the password.
- **Through a tenant** who shows, copies or forwards what they were sent. No program can
  prevent that.
- **Through a court**, below.

### Another tenant

- **Can** see which units turned messages on and how many browsers each uses, and write to
  them. A household can block one account: from then on nothing it writes is kept for them,
  and it is not told. Its own page looks as before.
- **Can** keep, copy and show what it was sent. It can also make up a message and say it was
  sent: a message proves its writer to the one who gets it and to nobody else
  ([below](#what-it-has-and-what-it-lacks)).
- **Cannot** see that two others write to each other, read them, or write in somebody else's
  name to a third.
- Nobody can moderate messages, because nobody else can read them. The page says so.

### The tenant rep, and whoever else holds door codes or gives roles

- The tenant rep is a side like any other, and sees nothing of a conversation it is not in,
  not even that there is one.
- It holds every door code, so it can sign in as any household: see "With a door code".
- It can end a household's account by replacing the door code, which deletes that account's
  messages, and could then register the unit itself. Others would see a new account under
  the same unit, with keys nobody has accepted. Only the safety number tells who is there.

### Somebody who shares the household or its phone

- Messages belong to the household. Whoever opens the browser that has them can read them,
  and whoever knows the password can add a browser of their own. The browsers that were
  there are warned. The page says this before messages are turned on.
- Somebody who signs in to **another** account in the same browser sees nothing: the key is
  kept under the account it belongs to, and the server gives the locked text only to a
  session of that account.
- Signing out removes the key from the browser and the browser from the account, unless the
  person says to keep it. When a session merely runs out the key stays, and opens nothing
  without a new session of the same account.
- Whoever can copy the browser's files from the disk can copy the key: "cannot be copied by
  a script" is a promise of the browser, not of the disk.

### A household that has moved out, and the one that moves in

- Replacing the door code deletes the old account's browsers and copies. A phone it took
  along keeps a key that opens nothing, because the server answers it no more. Text that is
  on its screen at that moment stays there until the page is closed.
- The next household starts with nothing: a new account, no conversation, no sign of one.
- The other side keeps its own copies until they are 30 days old, as with everything a
  former household wrote to others. The conversation can no longer be written to, in the
  words used for an account that turned messages off: the door code is not mentioned. Once
  the new household turns messages on it is listed as an account of its own, and the old
  conversation is marked as one with an earlier account.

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
- **The standard is moving away from this mode.** The draft that is to replace RFC 9180
  (`draft-ietf-hpke-hpke-04`, July 2026) leaves the Auth modes out. Another draft
  (`draft-ms-hpke-auth-modes-01`, May 2026), which wants a variant of them back, does not
  restore this one, because it cannot resist a quantum computer. Neither calls it broken.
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
- Each browser also makes 32 random bytes, its **credential**, and sends them with every
  request. The server stores the SHA-256. It proves to the server which browser is asking,
  and has no part in the encryption.
- Whoever receives a public key, server or browser, checks that it has 65 bytes and imports
  it with `importKey("raw", …)`, which refuses what is not a point on the curve. Those are
  the checks RFC 9180 asks for (7.1.4): the point at infinity has another length, and the
  group has a prime order, so there are no small subgroups to look for.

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

1. The browser asks for the current browsers of both accounts, with their keys.
2. If one of them, on either side, is not a key it has accepted, it stops and shows it. The
   text stays in the field.
3. It makes the message's id (`crypto.randomUUID()`) and one envelope for each of those
   browsers, its own included, so that the household can read what it wrote.
4. The server takes the message only if there is exactly one envelope for each current
   browser of both accounts. Otherwise it answers 409, stores nothing, and the browser
   starts again at 1.

Each envelope holds its own copy of the text. There is no shared content key, on purpose: a
key shared by several readers would let one of them replace the text for the others.

The id is unique in the database. A request that is sent twice because the connection broke
stores one message.

### Reading

The browser takes its own account and browser from its own storage and the other account from
the conversation that is open, never from the row. For each envelope it:

1. finds the writer's browser and key, as named by the row, among the keys it has accepted
   for the account that wrote it, and otherwise does not open it;
2. builds `info` itself and opens the envelope with `OpenAuth`;
3. checks the 3,072 bytes: length in range, valid UTF-8, zeros after it, and a time that is
   neither more than 32 days old nor more than two days ahead.

Whatever fails is shown as "cannot be opened", with nothing about why.

The row carries the writer's public key as well as the browser's id, because the browser may
have been removed since. A message from a browser that is no longer the other account's says
so: the safety number does not cover it.

### Accepting a key

Nothing is locked for, and nothing is opened from, a key this browser has not accepted. The
browser remembers, for each account, the name it was shown under, the keys it accepted (a
browser's id and its public key together) and which of those were compared. It stops and asks:

- at the first contact with an account;
- when an account it knows has a browser or a key it does not know, or another name;
- when its own household has a browser it does not know. That one stops every conversation.

There is no expiry and no "accept everything".

### The safety number

Sixty digits, the same on both sides, read aloud in person. For an account with id `A` and
the current browsers `(d1, k1) … (dn, kn)` sorted by id:

```
half(A) = digits(SHA-256(UTF-8("tenantnet messages number v1" LF A LF d1 SP k1 LF … dn SP kn)))
digits(h) = for i = 0 … 5: the 5 bytes h[5i … 5i+4] as a big-endian number, modulo 100,000,
            written with five digits
```

`k` is the public key in base64url. The safety number is the half of the account whose id
sorts first, followed by the other half.

- Each half has 30 digits, 99.7 bits. To pass, a false key has to give the same half as the
  true one, which takes about 2^99 attempts. It is two halves and not one hash of
  everything, because with one hash an attacker who makes keys for both sides could look for
  any pair that matches, which takes only the square root of that.
- A person's own browsers are checked in the same way: each shows the household's own half.
- A browser is named by five digits so that a person can tell two of them apart. That is a
  name and not a check: a key with the same five digits is found in a moment.
- Digits only, 0 to 9, written left to right in every language, in groups of five that a
  screen reader reads digit by digit.

### Turning messages on in a browser

The page sends the account's password, the public key and the credential. The password is
asked for because a session is not enough: a door code gives one. Guesses share the limit of
the settings page, ten in fifteen minutes.

With five browsers already there, the person can remove all the others at once and go on with
this one: a browser that lost its storage leaves its row behind, and nobody can see from
outside which one that is.

## What it has and what it lacks

| Property | | |
| --- | --- | --- |
| Confidentiality against somebody who reads the database | Yes | HPKE; the key never leaves the browser |
| The reader knows which browser wrote | Yes | Auth mode: only somebody with `skS` or `skR` can make the envelope. That the browser is the neighbour's: only as sure as the accepted key |
| A message cannot be moved or altered | Yes | `info`, `kem_context`, AES-GCM |
| A message cannot be repeated as a new one | Yes | Its id is in `info`, and it shows its own time. The same message can be shown again until it is 31 days old |
| The writer can deny it towards others | Yes | The reader could have made the same envelope (RFC 9180, 9.1.1). It is worth what a copied text is worth |
| Forward secrecy | **No** | Whoever gets a browser's private key can open every envelope made for it that they also have (RFC 9180, 9.7.4). Limited by the deletion after 30 days. Stealing the *writer's* key does not open what it wrote |
| Recovery after a key was stolen | **No, not by itself** | The thief reads and writes as that browser until it is removed. Removing it, or changing the password, ends that; the new keys are then accepted anew |
| Forgery towards somebody whose own key was stolen | **Possible** | The thief can write to that browser in anyone's name (key-compromise impersonation, RFC 9180, 9.1.1) |
| Noticing that a message was withheld, delayed or put in another order | **No** | Each envelope stands alone |
| Every browser of the reader got the same text | **Not shown** | The writer's browser decides what it puts in each envelope |
| Safety against a future quantum computer | **No** | P-256 is not |
| Safety against the site's own program | **No** | See the top of this page |

## What the server stores

| Table | Columns | A row | What it tells |
| --- | --- | --- | --- |
| `message_accounts` | `id`, `building_id`, `unit_id`, `owner_since`, `membership_id`, `wants_email`, `emailed_on` | A household (a unit, and since when it has had its door code) or an admin in a role; whether it wants an email, and the last day one was sent | That this account turned messages on |
| `message_browsers` | `id`, `account_id`, `public_key`, `secret_hash`, `added_on` | One browser of an account: its public key, the SHA-256 of its secret, the day it was added | How many browsers, and since when. Not which kind, not when one was last used |
| `sealed_messages` | `id`, `building_id`, `from_id`, `to_id`, `day`, `browser_id`, `browser_key` | A random id, the two accounts, the day in New York, the browser it was written in and its public key | Who wrote to whom, on which day, how often, in which of its browsers |
| `sealed_envelopes` | `id`, `message_id`, `browser_id`, `enc`, `sealed` | The message, the browser it is locked for, 65 bytes and 3,088 bytes | How many browsers still hold a copy |
| `message_blocks` | `id`, `blocker_id`, `blocked_id` | Who blocked whom | That |

- No time of day, no order within a day, no "read", no "delivered", no "last seen", no
  draft, no length, no internet address.
- Order and time come from inside the messages, after they are opened.
- What is new to a browser is worked out in that browser.
- The admin log has no entry about messages: nothing says that a unit writes any.
- The public keys, the days and the counts are given to the accounts that need them: the
  other browsers' keys to whoever may write to them, the days to the account itself only.

## Ends of things

| What happens | What is deleted at once | What stays |
| --- | --- | --- |
| A message is 30 days old | It is shown to nobody. Its row goes the next time anyone in any building uses messages, at the latest with the weekly job | Copies people made |
| A side deletes a conversation | All its copies | The other side's copies. The page says so |
| A browser is removed, or signs out | Its key at the server, its credential, its envelopes | What the household's other browsers have |
| The password is changed | Every browser but the one it is changed in, as with sessions | That browser, if it has messages |
| The password is reset by email | Every browser of the account | Who it blocked |
| Messages are turned off | Every browser of the account | Who it blocked, so that turning them on again does not let them back |
| A door code is replaced | The account's browsers, envelopes and blocks | The other side's copies, until they are 30 days old |
| A role is taken away, or no longer holds `messages` | The same. From the next request on, the admin neither reads nor writes | The same |
| A browser forgets (a private window is closed, its data is cleared, or Safari deletes what a site stored after seven days of use without a visit to it) | The key, and with it all this browser could read | A row nobody can use, until somebody removes it |

A message whose last envelope goes is deleted with it.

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
  address, a page title, an error or a log. It is shown as text, and an address in it is not
  a link. It is dropped when the page is left, when another tab signs out and when the
  session ends.
- Messages are not translated: the translation service would have to read them.

## What a court can be given

This part is for a lawyer to check. It says what is technically there.

- The operator can be ordered to hand over what the server stores: which accounts wrote to
  each other, on which days, how many times, and the locked text. It has nothing with which
  to open the text.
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
