# iPhone App: background notifications

Built, tested in the Simulator through Apple's real servers (2026-12-24), and in main, **switched off**. What is open is
**where to keep the key** that Apple takes pushes with; until a relay runs that has it, nothing could arrive.

## What there is

- **The App and the computer's side**, in main. [IOS.md](../IOS.md) "Notifications" says how it works, why each part is
  as it is and what to know about the Simulator: read that first. Off is `GERDR_PUSH = NO` in ios/Config.xcconfig: the
  App is built without push and says so to its page, so nobody is asked for the permission or shown a switch.
- **The relay** between the computers and Apple: `dialhome push`, in dialhome since v0.2.15 (docs/CONNECT.md §8 there
  has the protocol). It runs nowhere.
- **At Apple**: push is on for the App and its extension, and there is a key. No TestFlight build has push in it.

## Why the key's place matters

iOS suspends an App seconds after it leaves the screen, so the iPhone App can't poll as Android's does. Apple's push is
the only way in, and it takes only what is signed with the App maker's `.p8` key. That is one key for every user of the
App, so it can't be on their computers: a relay of ours has to hold it.

Nobody on the way can read a notice; the computer seals it with a key only it and that phone have. But whoever has the
`.p8` key and a phone's push token, which every notice brings to the relay, can put any words on that phone as Gerdr. So
the key shouldn't lie readable on a server that does other things too, like the one with the remote access relay.

1. **A Cloudflare Worker** (preferred), with the key as a Worker secret: stored encrypted, and once set nobody can read
   it back, in Wrangler or the dashboard. The free plan has 100,000 requests a day. The relay is one endpoint that
   stores nothing, so there is little to write again. Find out first:
   - whether a Worker reaches Apple, which speaks only HTTP/2. The npm package `@fivesheepco/cloudflare-apns2` does it
     with plain `fetch`; not tried here. A made-up token has to come back as `BadDeviceToken`;
   - the address. `workers.dev` doesn't open in mainland China, and computers there have to reach the relay. Keep
     `connect.gerdr.dev/connect/push` and have it pass requests on; what passes them on needs no key;
   - the limits (120 a minute for each address and each phone): `dialhome push` counts them in memory, which each
     running copy of a Worker has to itself.

   `dialhome push` is then only for people with an App of their own, or goes: two versions of one protocol drift apart.
2. **The relay's server, with the key as a Docker secret**: encrypted on its disk, but readable for root and for
   anything there that can talk to Docker. Less to build, and weaker.

Either way, make a **new key that can only push to this App**. Apple offers that ("Topic Specific") only while a key is
being made; the one there is now works for every App of the account, so revoke it then.

## Going live, in this order

1. The relay. A made-up token sent to the public address gives 410; then one real notice to a Simulator, from an App
   built with `GERDR_PUSH=YES`.
2. In main: `GERDR_PUSH = YES`, `gerdr remote notify-test` back in the help (`Hidden` in cmd/gerdr/remote.go), and what
   says that iPhones have none: README, docs/guide/remote, the gerdr-setup skill, IOS.md, CLAUDE.md, the comment in
   server/apppush.go. If the relay became a Worker, also what IOS.md and CONNECT.md say about it.
3. The TestFlight build: IOS.md "TestFlight" has the commands, and how to see that push is in the signature. Without it
   the App installs all the same and stays silent. Computers need a Gerdr that has all this, so the longer it has been
   in main by then, the more of them do.
4. The website, once that build can be installed. Its privacy policy has to name the relay and Apple.
5. On a real iPhone, which it hasn't been on: a notice with the phone locked and the App closed, and the "verify again"
   one (`reauthHours`), which can't happen in the Simulator.
