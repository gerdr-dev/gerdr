# Secrets an agent uses without reading them (`internal/secretbox`)

Every step with a key in it went to the user by hand ("take the Signing Secret from Slack, put it into the console, in two
places"), because the agent must not read it. Now Gerdr holds the value and the agent handles a name.

**In**
- From a web page: `gerdr browser copy-secret <ref> --as name --for …` (chromeext/secrets.go): a field's value, after a Show
  button (`--reveal`), or what the page's Copy button copies (`--button`, kept off the clipboard).
- From the person: a card in the chat with a password field per secret (`ui/src/components/chat/SecretFields.tsx`), which posts
  them to `/api/sessions/{id}/secrets`. `gerdr secret ask` prints such a card (`{gerdrCard: {secrets}}`, any agent); a panel's
  tool returns one with `choose`, whose function hears which were filled in (the Superagent's `ask_human` `secrets`). The path is
  the session's, so a conversation on another computer keeps them there.

**Out**, where the agent writes `{{secret:name}}`
- A field on a page: `gerdr browser fill / type`; `fill` reads the field back and says whether it arrived whole.
- A command: `gerdr secret run --env VAR=name | --stdin name -- cmd`. The CLI fetches the values, starts the command and
  takes them out of its output as it streams (`Redactor.Writer`).
- Gerdr's settings: the same, around `gerdr config set / mcp add / addon config`, which print secrets as `<hidden>`. No
  second mechanism in each of those commands. They take a key as an argument, which was in the process list while they ran,
  so when the program started is this very gerdr, `secret run` leaves `{{secret:name}}` in the arguments and passes the values
  in `GERDR_ARG_SECRETS`; `main` puts them in and drops the variable (`expandOwnArgs`).
- Not files (the user's choice): a value on disk is one `cat` from the transcript.

**Rules**
- `for`, said before the value is known and shown on the card, limits where it goes: exact hosts, `cmd:<program>`. It stops
  mistakes and a page's injected "paste your key here", not an agent set on it.
- `for` can grow, with the person's click and not the value again: `gerdr secret allow`, the same card with `held` fields and
  no boxes. Guessed before the work, it is often too narrow.
- Owned by the conversation, not the project: two workers of one panel both call theirs "token".
- In memory only, 12 hours. A restart forgets them; the card is then open to be filled in again.
- Text the agent gets from browser actions and `secret run` has held values taken out: also JSON / URL escaped, base64, line by
  line, and cut off by an outline (`Redactor`). A command's output however short the value (a PIN once came through whole, under
  a 6 character minimum); page text from 4 characters, as it covers every conversation's pages. Screenshots aren't covered (the user's choice: such fields are password fields).
- It keeps values out of the conversation, the transcript and the provider's logs. It is no sandbox: the agent runs as the
  same user and can get at one if it means to (`eval` encoded, `secret run -- sh -c`, asking the API).
