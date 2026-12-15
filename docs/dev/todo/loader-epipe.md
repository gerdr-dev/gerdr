# The frozen loader writes to the core's stdin with no error listener

`desktop/main.js` `send()` writes JSON lines to `gerdr shell-core`'s stdin, and `startCore` never puts an `"error"`
listener on `proc.stdin`. When the core exits first (quitting, an update, a crash) a write still in flight fails with
`EPIPE`; with no listener Node raises it as an uncaught exception and Electron shows "A JavaScript error occurred in
the main process … Error: write EPIPE" (seen 2026-12-15). `core?.stdin.writable` doesn't catch it: it is still true
right after the core is gone, and the failure arrives asynchronously.

Mitigated in the hot half: `internal/desktop/shell/main.js` `onUncaught` swallows EPIPE / ERR_STREAM_DESTROYED. That
only works once the script is loaded, and it hides the error rather than handling it at the pipe.

The fix, in the loader (changes tools/shell-id.sh's hash, so do it with the next change that needs a whole-App update
anyway, docs/dev/UPDATE.md):

- after `spawn`: `proc.stdin.on("error", (e) => log("core stdin:", e.code))`, same for `proc.stdout`;
- `send`: also check `!core.stdin.destroyed`, wrap the write in try/catch;
- `proc.on("exit")`: `proc.stdin.destroy()`.

Then `onUncaught` in shell/main.js can go.
