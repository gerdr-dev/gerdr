package work

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// A panel's icon is the panel's own business: a file it ships next to its ui.json ("icon": "icon.svg", or a PNG, JPEG,
// WebP or GIF), so its author changes it without a Gerdr release and Gerdr holds no panel's artwork. It is handed to
// the UI as a data URL, like a picture the person uploads (server/icon.go), so no address has to be served for it on
// another computer or the phone.

// MaxIconBytes: an icon goes with every read of the panel list; a photo pasted as is doesn't belong there.
const MaxIconBytes = 64 << 10

var iconMIME = map[string]string{".svg": "svg+xml", ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif"}

// IsIconFile: an icon value that names a picture file, not a built-in icon.
func IsIconFile(icon string) bool {
	return !strings.HasPrefix(icon, "data:") && !strings.HasPrefix(icon, "text:") && iconMIME[strings.ToLower(filepath.Ext(icon))] != ""
}

// IconDataURL reads a picture file as an icon value, as it is.
func IconDataURL(p string) (string, error) {
	mime := iconMIME[strings.ToLower(filepath.Ext(p))]
	if mime == "" {
		return "", fmt.Errorf("%s: not an SVG, PNG, JPEG, WebP or GIF", filepath.Base(p))
	}
	fi, err := os.Stat(p)
	if err != nil {
		return "", err
	}
	if fi.Size() > MaxIconBytes {
		return "", fmt.Errorf("%s is too big for an icon: %d KB, at most %d", filepath.Base(p), fi.Size()>>10, MaxIconBytes>>10)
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

// panelIcon resolves an icon file named in the panel's ui.json (relative to it, inside ui/); any other value is
// returned as it is. One that can't be read is "": the default icon shows.
func (r *Runner) panelIcon(key, dir, icon string) string {
	if !IsIconFile(icon) {
		return icon
	}
	ui := filepath.Join(dir, "ui")
	err := errors.New("outside the panel's ui/")
	if filepath.IsLocal(filepath.FromSlash(icon)) {
		// Links resolved: a panel from someone else mustn't name a file elsewhere on this computer
		var root, p string
		if root, err = filepath.EvalSymlinks(ui); err == nil {
			if p, err = filepath.EvalSymlinks(filepath.Join(ui, filepath.FromSlash(icon))); err == nil {
				if rel, e := filepath.Rel(root, p); e != nil || !filepath.IsLocal(rel) {
					err = errors.New("outside the panel's ui/")
				} else {
					var u string
					if u, err = IconDataURL(p); err == nil {
						return u
					}
				}
			}
		}
	}
	if r.Log != nil {
		r.Log.Warn("panel: icon file", "key", key, "icon", icon, "err", err)
	}
	return ""
}
