# Syncing through your own S3 storage

Panels that support it, and any folder, can be the same on all your computers through an S3-compatible storage of yours.
The files stay ordinary files on each computer; Gerdr sends changes up and brings the others' down by itself.

1. **Add the storage**: Settings → Storage → Add storage. Address, bucket (it has to exist), access key, secret key. Gerdr
   reads and writes once before saving. The secret key stays on this computer. Tested with MinIO; a storage has to
   support conditional writes (`If-Match`), and one that doesn't is refused.
2. **Turn it on**: in the panel (its Sync button), or for a folder `gerdr sync add ~/notes --storage home --name notes`.
3. **On the other computer** do both again with the same storage and the same name. What both had is put together.

- Changed on two computers at once: a panel may merge the text; otherwise both are kept, the other as `name (computer).ext`.
  Delete the one you don't want.
- Deletions sync too, into the other computers' Trash. When a folder loses many files at once, Gerdr asks first.
- A `.gerdrignore` at the folder's top keeps files out, one pattern a line (`/raw/`, `*.tmp`).
- Turning it off leaves the files on both sides.

`gerdr storage --help`, `gerdr sync --help`; agents know both.
