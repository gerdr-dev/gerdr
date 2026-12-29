---
name: gerdr-sync
description: "Folders that stay the same on several computers through object storage, from inside Gerdr: set up an S3-compatible storage (AWS S3, Cloudflare R2, MinIO: `gerdr storage add / list / test / rm`), keep a folder synced both ways by itself (`gerdr sync add / status / now / pause / resume / rm`), look at how a panel's own sync stands, settle files changed on two computers. Use when asked to sync or back up a folder or a panel to S3 / R2 / MinIO, to have the same files on another computer, or why something didn't sync. A one-off copy to a paired computer: the gerdr skill (`gerdr host cp`, `gerdr folder`). Requires GERDR_ENV=1."
---

# Gerdr: folders synced through object storage

Only inside Gerdr (the GUI you run in). Check first; if not, say so and stop:

```bash
test "${GERDR_ENV:-}" = 1
```

The files stay ordinary files on each computer. Gerdr sends what changed and fetches what others changed, by itself,
in the background; every computer that syncs the same name in the same storage has the same files.

## A storage

The person can add one in Settings → Storage; you can too:

```bash
gerdr storage list                 # never shows the secret keys
gerdr storage add home --endpoint http://127.0.0.1:9000 --bucket gerdr --access-key KEY < secret.txt
gerdr storage add r2 --endpoint https://ACCOUNT.r2.cloudflarestorage.com --region auto --bucket gerdr --access-key KEY < secret.txt
gerdr storage add aws --endpoint https://s3.us-east-1.amazonaws.com --region us-east-1 --virtual-host --bucket B --access-key KEY < secret.txt
gerdr storage test home
```

The secret key comes on stdin, never as an argument, and you never need to see it: ask for it on a card (gerdr-secrets
skill) and hand it over by name, or send the person to Settings → Storage.

```bash
gerdr secret ask "s3=Secret key of the storage" --for cmd:gerdr
gerdr secret run --stdin s3 -- gerdr storage add home --endpoint http://127.0.0.1:9000 --bucket gerdr --access-key KEY
```

The bucket has to exist. Reading and writing are tried before it is saved, conditional
writes too (`If-Match`): a storage without them is refused, since two computers would overwrite each other through it.

## A folder

```bash
gerdr sync add ~/notes --storage home --name notes      # the same on the other computer, with its own folder
gerdr sync status                  # state, what waits (up / down), conflicts, failed, held, missing
gerdr sync now notes               # don't wait for the next look (it looks every few seconds anyway)
gerdr sync pause notes; gerdr sync resume notes
gerdr sync rm notes                # stops it; the files stay on both sides
```

Before joining a name that exists, tell the person both sides are put together. A `.gerdrignore` at the folder's top
(one pattern a line, like `.gitignore`: `/raw/`, `*.tmp`) keeps files out.

A panel syncs its own folders and is turned on in the panel; its id here is its key (`default/content`). Look at it,
pause it, hurry it here; don't `add` a panel's folders by hand.

## What needs a person

- `conflicts`: a file changed on two computers. Both are kept, the other one as `name (computer).ext`. Ask which one to
  keep (or merge them if asked to), then delete the copy: that settles it everywhere.
- `held`: a folder lost many files at once, so they were not deleted elsewhere. Ask if that was meant; yes:
  `gerdr sync now <id> --deletes`, no: put them back.
- `missing`: the folder isn't where it was (a disk not mounted, moved). Nothing in it counts as deleted.
- Deletions sync: a file you delete goes to the Trash on the other computers too.
