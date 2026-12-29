# The Windows installer over a running App stops halfway

Seen on 2026-12-29 with an edition's package: running setup.exe while the App was open ended in NSIS's "Error opening
file for writing: …\\<name>.exe", after `desktop/installer.nsi` had already removed what it could of `resources` and
`locales`. The App on disk is then half of the old version, until an install goes through. Only installing by hand is
affected: the App's own update (`installApp`) waits for the App to exit before it runs the installer.

Editions have the fix: `tools/edition/running.nsh` checks first whether the App's programs can be written, and asks for
the App to be closed. Gerdr's own package needs the same two lines `tools/edition/pack.sh` adds (the `!include`, and
`Call WaitUntilClosed` at the start of the section), then without the `sed` for them there.

Put off because `installer.nsi` is part of the shell id (tools/shell-id.sh): changing it makes the next release a whole
download for everyone. Do it together with the next change that costs that anyway.
