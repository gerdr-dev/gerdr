# Sign in with Google to use a Google AI plan (Gemini subscription) in the native agent

Looked into 2026-12-10. Put off because Google only lets apps it has approved connect, not because of code.

## Why it's blocked

- Google runs this as a pilot ("Google AI plan in other apps",
  https://aistudio.google.com/docs/google-ai-plan-in-other-apps.md): only **personal Google AI Ultra** subscribers.
  Pro, Plus, Workspace, Education, Ultra for Business and shared family members are not eligible.
- Only seven apps may connect: Amp, fx (Vercel), Hermes Agent, omp, OpenClaw, OpenCode, Pi. The FAQ says there is no
  waitlist; adding apps is at Google's discretion. Using an unlisted app, plugin or proxy may cost the user their access
  for good. The pilot ends 2027-01-09.
- Each app signs in with its **own** Google "Desktop app" OAuth client that Google approved for that app only. pi's
  source says so explicitly ("approved by Google for pi only. Forks and other apps must register their own client").
  So borrowing pi's or OpenCode's client id is not an option: it breaks Google's terms and the user's account pays.

What works today without code: run OpenCode (`opencode acp`) or Pi (`npx -y pi-acp`) as an external agent in Gerdr and
sign in with Google there.

Pick this up when Google opens the pilot to more apps (and Gerdr has an approved client) or to Pro.

## How the two reference implementations do it

- pi: earendil-works/pi#12614 "Google AI Ultra plan" (merged). Files: `packages/ai/src/auth/oauth/google-ai-ultra.ts`
  (sign-in, DPoP, refresh), `packages/ai/src/api/google-interactions.ts` (the API adapter),
  `packages/ai/src/api/google-interactions-errors.ts`, `packages/ai/catalog/providers/google-ai-ultra.ts` (models).
  The Pro follow-up #12657 was auto-closed, not merged.
- OpenCode: anomalyco/opencode#67447 (behind the `google_ai_plan` flag), #67568 (cleanup), #69435 / #69536 (the Unpaid
  Services notice at sign-in). Files: `packages/core/src/plugin/provider/google-ai-plan.ts`,
  `packages/core/src/oauth/dpop.ts`.

### Sign-in

- `https://accounts.google.com/o/oauth2/v2/auth`, PKCE S256, `state`, `nonce`, scopes
  `openid email profile https://www.googleapis.com/auth/generative-language.peruserquota`.
- Loopback redirect `http://127.0.0.1:<free port>/oauth2callback` (Desktop clients accept any port; not 0.0.0.0), plus
  pasting the final redirect URL when the browser is on another machine (Gerdr's remote / phone case). Allow ~10 min:
  the user may be buying the plan mid sign-in.
- Code exchange at `https://oauth2.googleapis.com/token` with `client_id` + `client_secret` (an installed app's secret
  is public by design) and a **DPoP** proof (RFC 9449): an ES256 P-256 key made at sign-in and stored with the
  credential; the refresh token is bound to it.
  - Header `{typ: "dpop+jwt", alg: "ES256", jwk: {kty, crv, x, y}}` — only those four jwk fields, Google rejects extra ones.
  - Payload `{jti, htm: "POST", htu: TOKEN_URL, iat, nonce?}`. Signature raw R||S (64 bytes), not DER.
  - For the code exchange `jti` must be base64url(SHA-256(code)); a random jti fails and burns the one-time code.
- Check the granted scope includes `peruserquota`, and the id_token's iss / aud / exp / nonce.
- Refresh: DPoP proof with a random jti. Retry once on `use_dpop_nonce` with the `DPoP-Nonce` response header (keep
  the latest nonce with the credential), and once on `invalid_dpop_proof` with `iat` from the response's `Date` header
  (clock skew > 10 s). `invalid_grant` / `unauthorized_client` = sign in again; the grant lasts 7 days.
- Sign-out: `POST oauth2.googleapis.com/revoke` with the refresh token (no DPoP); delete locally regardless.
- Show Google's Unpaid Services notice at sign-in (prompts and responses may be logged and reviewed):
  https://ai.google.dev/gemini-api/terms#unpaid-services. The model calls themselves use a plain Bearer token, no DPoP.

### Model calls

- `POST https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota`, `Authorization: Bearer`,
  `Accept: text/event-stream`, an app `User-Agent` (`gerdr/<version>`) and per Google's partner page an
  `x-goog-api-client: <company-product>/<version>` header.
- Interactions API, not generateContent: a new adapter next to `agents/native/llm/gemini.go`. Stateless: `store: false`,
  the whole conversation as typed steps (`user_input`, `thought` with `signature`, `function_call`, `function_result`,
  `model_output`), `system_instruction`, `tools` as `{type: "function", name, description, parameters}`,
  `generation_config.thinking_level` + `thinking_summaries: "auto"`. Stream events `step.start` / `step.delta` /
  `step.stop`, ended by `interaction.completed`; a stream closing before that is an interrupted turn.
- A function call with no signed thought before it (e.g. after switching models mid tool loop) needs a
  `thought` step with signature `skip_thought_signature_validator`.
- Fixed model list (no list endpoint): gemini-4-hydrogen, gemini-4-neon, gemini-4-carbon (Ultra only), gemini-3.5-flash-lite;
  1M context, 64K output, thinking can't be turned off on Gemini 4.
- Errors: 402 / 403 = no eligible plan (link one.google.com/ai); daily-limit 429 = show the reset time, don't retry;
  400 or zero-limit 429 for a model / feature the plan lacks = switch models, never retry; 503 / 504 = at most 2 retries.
  One monthly quota shared by all models and apps. Search grounding, image generation, TTS etc. are not on the plan.

### In Gerdr

- A provider in `llm.providers` with an OAuth kind instead of `apiKey` (credential + DPoP key in secrets.json), a
  "Sign in with Google" button in Settings → model providers, and the same from the CLI (`gerdr config` / a login
  command) and the gerdr-setup skill, per CLAUDE.md "every new feature is also for agents".
- The sign-in must also work from a phone (remote access): offer the paste-the-redirect-URL path.
