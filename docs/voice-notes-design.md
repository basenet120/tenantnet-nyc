# Voice notes: a design, not built

Status: December 2026. Nothing described here exists in the code. It waits for the
maintainer's choice of a transcription service ("What has to be decided", at the end).

**Why.** Some tenants would rather speak than type, some cannot type easily, and some write a
language they read poorly. A voice note is a way to write a post or a comment by speaking.

## The risk that decides the design

The forum names units and never people. **A voice is a person.** Whoever hears a recording
may know which member of the household spoke, and a recording can be compared with another
one. Two things follow:

- A kept recording tells everyone who may open the post more than the site has ever told
  them. In a post for the whole building that includes the management rep.
- To become text, the recording has to go to whoever runs the transcription. That is a third
  party the tenant did not choose, unless it happens on the tenant's own phone.

What is stored can also be demanded by a court, as the site already says of posts.

| | Keep no audio | Keep the audio with the post |
| --- | --- | --- |
| What others learn | the text, as with any post | who in the household spoke, their age, accent, mood |
| What can be lost, leaked or subpoenaed | the text | the voice as well |
| If the transcription is wrong | the tenant corrects it before posting | the same, and a listener can check |
| As evidence | the text | stronger, and it names the speaker |
| Work | a button and one route | that, plus a store, a player, deletion rules and a text alternative for every recording |

**Recommendation: keep no audio at all.** The recording lives in the browser's memory, is
sent once to be turned into text, and is gone. What is posted is text the tenant has read and
corrected. Everything the site already does with text (visibility, translation, print views,
the audit log) then works as it is. The rest of this page describes that; keeping the audio
is outlined afterwards, in case it is wanted.

## What a tenant does

1. On the new-post form and under a post, next to the text field: **Speak instead**. The
   first time, a sentence says that the recording is sent to a named company to be turned into
   text, that it is not kept here, and that typing does the same thing.
2. **Record**, then **Stop**. The browser asks for the microphone. The time left is shown.
3. **Listen**, **Record again** or **Turn into text**. Nothing has left the phone before the
   last of these.
4. The text is put into the ordinary text field, after what is already there, and the reader
   is told that it was added and may hold mistakes. They correct it.
5. They post it as any other text. A post does not say that it was spoken.

The title is typed. (Later, perhaps: the first words of the text, offered as a title.)

## Accessibility

- It is one more way and never the only one: the text field is there, and works, throughout.
- A recording is never shown to a reader, so no audio needs a text alternative (WCAG 1.2.1).
- Buttons and never a gesture: no "hold to talk", which fails for many hands (2.5.1, 2.5.7).
- Recording, stopping, "being turned into text" and "text added" are each said in a live
  region (4.1.3). The time limit is announced before it is reached, and what was recorded up
  to it is kept (2.2.1).
- **What works today:** the microphone key of a phone's own keyboard writes into every text
  field of the site. It costs nothing, and the audio goes to the maker of the phone or stays on
  it, by that phone's settings. Which of the ten languages each phone understands was not
  checked. A sentence of help about it could be added without any of this design.

## Rules

- **Who may use it:** whoever may write a post or a comment there. The text is posted by
  the routes that exist, so the four levels and `postVisibilityWhere()` do not change.
- **What is stored:** nothing, not even that somebody spoke. No table, no file, no log line
  beyond the seconds, the language and whether it worked. Never the text or the unit.
- **Drafts and a rotated door code:** nothing to delete, because nothing is kept.
- **Limits:** 2 minutes a recording (about 0.5 MB as a browser records speech), 4 MB a
  request, 20 requests an hour for each account in `rate-limit.ts`, and a spending limit set at
  the provider.
- **Language:** the account's language is sent as a hint, and can be changed beside the
  button: a tenant may read English and speak Haitian Creole. A language the provider does
  not support is said so, and the button is not offered for it.
- **Without the provider's key** the button is not shown, the route answers 503 and the log
  says once that the feature is off, as for the vault. CI and local setups run that way.

**In outline**

| | |
| --- | --- |
| Table | none |
| Route | `POST /api/voice`: a session; `audio/webm`, `audio/mp4` or `audio/ogg`; reads the type from the bytes; passes them on; answers `{ text }`. 400, 401, 403, 413, 429, 503 |
| Library | `src/lib/transcription.ts`, the only file that knows the provider: `transcribe(bytes, language)` |
| Component | `VoiceToText`, in the post form and the comment form |
| Variable | `TRANSCRIPTION_API_KEY`, optional |
| Function | the usual Node.js one. Vercel takes request bodies up to 4.5 MB and runs one for up to 300 seconds [1] |

### If the audio were kept after all

A table `voice_notes` (post or comment, unit, `owner_since`, path, type, seconds, transcript),
and the files in a private store like the vault's, never at a public address: the photos are
public to whoever has the address, and a voice must not be. A recording is read only through a
route that asks `postVisibilityWhere()` about its post and streams the bytes. It is deleted with
its post, with a draft, with a draft that a door-code rotation deletes, and by its own unit at
any time. When a door code is rotated, the recordings of the household that left are deleted and
the text of its posts stays. The transcript is required, shown first and read by screen readers; a print view
prints the text and says that a recording exists. The management side would hear tenants' voices
in every post for the whole building: that alone is a reason not to.

## The services

Read on 21 December 2026 in the providers' own public pages. The ten languages are English,
Spanish, Chinese, Russian, Yiddish, Arabic, French, Haitian Creole, Bengali and Korean.
**Haitian Creole and Yiddish are where services fail:** eight languages are listed by nearly
all of them.

| | Haitian Creole | Yiddish | Price | What it does with the audio | From Vercel |
| --- | --- | --- | --- | --- | --- |
| **OpenAI**, `gpt-transcribe` | not confirmed: its page gives code formats and no list [2] | not confirmed | $0.0045 a minute [3] | For this endpoint: not used for training, no abuse-monitoring log, nothing stored; "zero data retention" needs approval [4] | yes: one HTTPS request, files to 25 MB [2] |
| **Amazon Transcribe** | **yes**, `ht-HT` [5] | no | $0.006 a minute in its own example for recorded files, US East [6] | **Kept and used to improve the service unless** the account sets an opt-out policy through AWS Organizations [7] | yes; a finished file goes through an S3 bucket, a stream does not |
| **Google Speech-to-Text** (V2) | not in its list [8] | not in its list | $0.016 a minute [9] | Not stored for short requests, not used unless one opts in [10] | yes |
| **Azure Speech** | only in its newer models (a preview for streaming, and "LLM Speech") [11] | not in its list | not read | not read | yes |
| **Deepgram**, Nova-3 | not in its list [12] | not in its list | $0.0043 to $0.0052 a minute, recorded [13] | Used for improvement unless each request says `mip_opt_out=true`; then kept only while it is processed [14] | yes |
| **ElevenLabs**, Scribe v3 | not in the list it prints ("90+ languages, including") [15] | not in that list | $0.20 an hour [16] | Kept by default; "zero retention" is for some enterprise customers [17] | yes |
| **Whisper**, on the tenant's phone or a server of ours | in its language list [18]; one measurement found 69 words wrong in 100 with the largest model and 97 with the small one [19] | in its language list; a version trained on Yiddish exists, without a published error rate [20] | no fee; a server costs what it costs | **Never leaves the phone, or our server** | in the browser: a download of 466 MB for the small model, 2.9 GB for the large [21]. On Vercel: no. The large model needs about 3.9 GB of memory [21], and a function has at most 4 GB [1] and no graphics card that we found documented |

- OpenAI's older `whisper-1` names both hard languages. It is withdrawn on 26 February
  2027 [22], so nothing should be built on it.
- The browser's own speech recognition (Web Speech API) is missing from some widely used
  browsers, and some send the audio to a server of theirs by default [23]. It would send
  tenants' voices to a company nobody here has an agreement with. Not used.
- The site's translation provider, Anthropic, was looked at because its key is already
  there: we found no transcription of audio in its API's documentation.

**Cost.** A building of 17 units that sends 200 recordings of one minute a month costs about
$1 to $4 a month with any service whose price is above. Price does not decide this.

**Could not be confirmed:** whether `gpt-transcribe` handles Haitian Creole or Yiddish at all,
and how well; how good any service is on older speakers, on phones, in stairwells; whether
Amazon's opt-out also covers what was sent before it was set; the terms of a business agreement
with any of them. No service was called and no recording was made.

## Recommendation

1. Build it with **no audio kept**.
2. Use **OpenAI `gpt-transcribe`**. Its documentation says, for the plain request and with
   nothing to switch on, that the audio is neither stored nor used. Google's says the same, but
   its list leaves out both hard languages, where OpenAI's older model names them. It needs one
   request and no storage of ours.
3. **Before Haitian Creole and Yiddish are offered**, have a speaker of each read ten
   sentences and count the wrong words. A language where more than about one word in five is
   wrong is not offered, and the page says so. If Haitian Creole fails there, Amazon Transcribe is the
   service that lists it, with its opt-out policy set first.
4. Yiddish may have no hosted service that is good enough. Say so to the tenants who read it
   rather than give them text they have to write again.

## What has to be decided

- Whether tenants' voices may go to a third party at all, and to which.
- Whether any recording is kept. The recommendation is that none is.
- Who tries Haitian Creole and Yiddish.

Until then nothing of this is built, and no account, key or dependency was added.

## Sources

All read on 21 December 2026.

1. [Vercel, Functions limits](https://vercel.com/docs/functions/limitations)
2. [OpenAI, Speech to text](https://developers.openai.com/api/docs/guides/speech-to-text)
3. [OpenAI, GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe)
4. [OpenAI, Data controls](https://developers.openai.com/api/docs/guides/your-data), the row `/v1/audio/transcriptions`
5. [Amazon Transcribe, Supported languages](https://docs.aws.amazon.com/transcribe/latest/dg/supported-languages.html)
6. [Amazon Transcribe, Pricing](https://aws.amazon.com/transcribe/pricing/)
7. [Amazon Transcribe, Opting out](https://docs.aws.amazon.com/transcribe/latest/dg/opt-out.html)
8. [Google Cloud, Speech-to-Text supported languages](https://docs.cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages)
9. [Google Cloud, Speech-to-Text pricing](https://cloud.google.com/speech-to-text/pricing)
10. [Google Cloud, Speech-to-Text data usage](https://docs.cloud.google.com/speech-to-text/docs/data-usage-faq)
11. [Azure Speech, Language support](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/language-support?tabs=stt)
12. [Deepgram, Models and languages](https://developers.deepgram.com/docs/models-languages-overview)
13. [Deepgram, Pricing](https://deepgram.com/pricing)
14. [Deepgram, Model Improvement Program](https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program)
15. [ElevenLabs, Speech to text](https://elevenlabs.io/docs/overview/capabilities/speech-to-text)
16. [ElevenLabs, API pricing](https://elevenlabs.io/pricing/api)
17. [ElevenLabs, Zero retention mode](https://elevenlabs.io/docs/resources/zero-retention-mode)
18. [Whisper, tokenizer.py](https://github.com/openai/whisper/blob/main/whisper/tokenizer.py)
19. [whisper-medium-ht, model card](https://huggingface.co/clementzach/whisper-medium-ht): 15 church talks, measured by the author of a competing model
20. [yi-whisper-large-v3, model card](https://huggingface.co/ivrit-ai/yi-whisper-large-v3)
21. [whisper.cpp, README](https://github.com/ggml-org/whisper.cpp)
22. [OpenAI, Deprecations](https://developers.openai.com/api/docs/deprecations)
23. [MDN, SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)
