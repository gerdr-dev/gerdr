# Folder sync with object storage

Folders on this computer kept the same as a copy in S3-compatible storage, both ways, and so the same on every computer
that syncs with that copy. `internal/objstore` (the S3 calls), `internal/syncer` (the engine), `internal/server/syncapi.go`
(HTTP and `ctx.sync`), `cmd/gerdr/synccmd.go` (`gerdr storage`, `gerdr sync`), Settings → Storage
(`ui/src/components/StorageSettings.tsx`). Not to be confused with `gerdr folder` (`internal/folder`): one folder and one
paired computer, pulled and pushed by hand.

## Why files stay local

The other way was a file system abstraction with S3 behind it. Agents, Finder, ffmpeg and video editors need real paths; a
panel's list reads a hundred small files at once; and everything has to work offline. So panels and agents don't know about
the storage at all, and nothing in `ctx.fs` changed.

## In the storage

```
<prefix>/<name>/index.json         path → sha256, size, mtime, by whom; what was deleted; the computers
<prefix>/<name>/blobs/<ab>/<sha>   contents, by their sha256
```

- Contents never change under their name: no half-read files, a rename costs nothing, the same file twice is stored once.
- The index is the only thing two computers can fight over. It is written with `If-Match`; the loser reads it again and
  applies its change again, only where the index still has the version it last saw.
- **A storage without conditional writes is refused** (`objstore.Test`): some ignore `If-Match` and answer 200, and then
  the last writer drops the other's files from the index without anyone noticing. Tested with MinIO.
- The index has an id. A bucket emptied and filled again has another one, and then nothing missing there counts as deleted.
- Contents nothing uses are removed after 30 days, by a daily sweep.

## Deciding

Per file three things are compared: here, there, and the last version both had (`base`, in `~/.gerdr/sync/<hash>.json`).
Changed on one side goes to the other. On both: the panel's merge function if there is one and the file is text; else both
stay, the version there keeps the name and the one here becomes `name (computer).ext`, marked `copyOf` in the index so every
computer lists the conflict until the copy is deleted.

What must never happen is a deletion nobody meant:

- a root that isn't there is `missing`, not empty (a disk not mounted);
- 20 files or more and at least half of a root, or everything in it, gone at once are `held` until someone says yes;
- turning a sync off forgets what was agreed on, and moving a root forgets it for that root: "gone here" would otherwise
  mean "deleted here" for a folder that is new (it once emptied the other computer);
- a deletion from elsewhere puts the file in the Trash, and only if it is still the version that was deleted.

Files changed in the last 2 s (10 s for big ones) are still being written and wait. Files over 8 MB go in a lane of their
own, in parts that carry on after a restart, so a page's edit never waits for a video.

`.gerdr/folder.json` (an artifacts folder's identity) syncs with its folder, and `artifacts.Adopt` registers it on arrival:
`ctx.artifacts.folder` finds the folder by the same key on both computers. `.gerdr/items.jsonl` is merged by record.

Only the `.gerdrignore` at a root's top is honoured, not ones further down.

## A panel

`ctx.sync` (ctx.d.ts): the panel names its folders (`roots`), Gerdr does the rest. One sync per panel, its id the panel's
key. What only the panel knows is asked of it: how to merge its files (`merge`), where a folder made on another computer goes
(trigger `gerdr/sync.attention` → `place`). Its pages follow with `usePanelChange("sync")`.

A panel that joins has to think about what is unique only per computer: numbers it counts itself (two computers both make
n96, for two pages), absolute paths written into its files, and runtime state that belongs to one computer (sessions), which
should live outside the roots.

What a person writes in a panel is in its `user/`, away from their files in `~/Gerdr`. A panel that wants one folder for both
links it there (`ctx.fs.link`, work/fslink.go): files stay `user/notes/…` to the panel, whose page also follows what sync writes
to the real place (`Runner.PanelPath`), and its own writes are sent right away (`Runner.RealPath`).

## Secrets

The access key's secret is in `secrets.json` as `storage/<id>`, on this computer only: not in the index, never in an API
answer; the CLI reads it from stdin.

## Tests

`go test ./internal/objstore ./internal/syncer` starts a real MinIO when `minio` is installed (`miniotest`), and skips
otherwise. `TestRandom` is two computers editing at random until both and the storage agree.
