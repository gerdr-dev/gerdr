// Package iconfile reads icons that are files of whoever they belong to: a panel's ("icon": "icon.svg" in its ui.json,
// or a PNG, JPEG, WebP or GIF), an add-on's agent's. Their author changes them without a Gerdr release and Gerdr holds
// nobody's artwork. They are handed to the UI as data URLs, like a picture the person uploads (server/icon.go), so no
// address has to be served for them on another computer or the phone. An SVG painted in currentColor is drawn in the
// text colour, like Gerdr's line icons (ui/src/components/ImageIcon.tsx).
package iconfile

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// MaxBytes: an icon goes with every read of the panel list; a photo pasted as is doesn't belong there.
const MaxBytes = 64 << 10

var mimes = map[string]string{".svg": "svg+xml", ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif"}

// Is: an icon value that names a picture file, not a built-in icon.
func Is(icon string) bool {
	return !strings.HasPrefix(icon, "data:") && !strings.HasPrefix(icon, "text:") && mimes[strings.ToLower(filepath.Ext(icon))] != ""
}

// DataURL reads a picture file as an icon value, as it is.
func DataURL(p string) (string, error) {
	mime := mimes[strings.ToLower(filepath.Ext(p))]
	if mime == "" {
		return "", fmt.Errorf("%s: not an SVG, PNG, JPEG, WebP or GIF", filepath.Base(p))
	}
	fi, err := os.Stat(p)
	if err != nil {
		return "", err
	}
	if fi.Size() > MaxBytes {
		return "", fmt.Errorf("%s is too big for an icon: %d KB, at most %d", filepath.Base(p), fi.Size()>>10, MaxBytes>>10)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return "", err
	}
	if mime == "svg+xml" && !bytes.Contains(b, []byte("http://www.w3.org/2000/svg")) {
		// An <img> draws nothing for one without it
		return "", errors.New(filepath.Base(p) + `: an <svg> needs xmlns="http://www.w3.org/2000/svg"`)
	}
	return "data:image/" + mime + ";base64," + base64.StdEncoding.EncodeToString(b), nil
}

// Resolve returns the icon value for icon, the file it names in root; any other value as it is. Links are followed: what
// someone else wrote mustn't name a file elsewhere on this computer.
func Resolve(root, icon string) (string, error) {
	if !Is(icon) {
		return icon, nil
	}
	outside := fmt.Errorf("%s: outside %s", icon, filepath.Base(root))
	rel := filepath.FromSlash(icon)
	if !filepath.IsLocal(rel) {
		return "", outside
	}
	p, err := filepath.EvalSymlinks(filepath.Join(root, rel))
	if err != nil {
		return "", err
	}
	if root, err = filepath.EvalSymlinks(root); err != nil {
		return "", err
	}
	if in, err := filepath.Rel(root, p); err != nil || !filepath.IsLocal(in) {
		return "", outside
	}
	return DataURL(p)
}
