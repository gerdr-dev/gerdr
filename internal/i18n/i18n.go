// Package i18n picks the language of the text the backend shows people: CLI output, errors the UI displays, and the
// notices / permission options / mode descriptions it writes into sessions.
//
// It is one language for the whole process, the computer's: text the backend writes into a session log is shared by
// every device looking at it (a phone and the computer may be set differently), so it can't follow any one device.
// The UI's own texts follow each device (ui/src/lib/i18n.ts); on the computer both default to the system language.
//
// Text sits next to the code as a pair, S("中文", "English"), instead of in a key table: the backend's texts are
// scattered one-offs, and a pair keeps both in view when either is edited.
package i18n

import (
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/edition"
)

// Locale is "zh" or "en".
type Locale string

const (
	ZH Locale = "zh"
	EN Locale = "en"
)

var (
	once    sync.Once
	current Locale
)

// Current is the backend's language: GERDR_LANG if set (zh / en), else the one picked in the computer's own App
// (Settings → Language, saved by SetPicked), else the system's (macOS: the first preferred
// language; Windows: its display language; elsewhere LC_ALL / LC_MESSAGES / LANG). Chinese in any form is zh, everything else en.
//
// Under `go test` it is zh unless GERDR_LANG says otherwise, so tests that check texts don't depend on the machine's
// language.
func Current() Locale {
	once.Do(func() { current = detect() })
	return current
}

// Set overrides the language (tests, or a caller that knows better).
func Set(l Locale) {
	once.Do(func() {})
	current = l
}

func detect() Locale {
	if v := os.Getenv("GERDR_LANG"); v != "" {
		return parse(v)
	}
	if testing.Testing() {
		return ZH
	}
	if l, ok := Picked(); ok {
		return l
	}
	// macOS: launchd and the App don't set LANG, and LANG in a terminal often says en_US.UTF-8 whatever the user
	// picked in System Settings; AppleLanguages is what the system UI itself follows.
	// The user's list may be missing (never changed it), with the language only in the machine-wide preferences
	// (set at install) or in AppleLocale (region and language, e.g. zh-Hans_CN).
	if runtime.GOOS == "darwin" {
		for _, args := range [][]string{
			{"read", "-g", "AppleLanguages"},
			{"read", "/Library/Preferences/.GlobalPreferences", "AppleLanguages"},
			{"read", "-g", "AppleLocale"},
		} {
			out, err := exec.Command("defaults", args...).Output()
			if err != nil {
				continue
			}
			for _, f := range strings.FieldsFunc(string(out), func(r rune) bool { return strings.ContainsRune("(),\" \n\t", r) }) {
				return parse(f)
			}
		}
	}
	// Windows sets none of the variables below, so a Chinese one got English
	if l := windowsLanguage(); l != "" {
		return parse(l)
	}
	for _, k := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(k); v != "" && v != "C" && v != "POSIX" {
			return parse(v)
		}
	}
	return EN
}

// The language picked in the App on this computer: a file in Gerdr's directory, so every gerdr process (the server,
// the CLI agents run, a service restarted later) reads the same choice. Only the computer's own App writes it: a phone
// picks for its own screen, and the backend's text is shared by every device, so it follows the person at the
// computer (2026-12-10: the App in English, the system in Chinese, and the panels' wait lines still came in Chinese).
func pickedFile() string {
	dir := os.Getenv("GERDR_DIR")
	if dir == "" {
		if _, err := os.UserHomeDir(); err != nil {
			return ""
		}
		dir = edition.DataDir()
	}
	return dir + "/language"
}

// Picked is the language picked in the App, if one is ("" / "system" in the file: none).
func Picked() (Locale, bool) {
	f := pickedFile()
	if f == "" {
		return "", false
	}
	b, err := os.ReadFile(f)
	if err != nil {
		return "", false
	}
	switch v := strings.TrimSpace(string(b)); v {
	case "zh", "en":
		return Locale(v), true
	}
	return "", false
}

// SetPicked saves the App's pick ("zh", "en", or "system" for none) and makes it this process's language at once
// (GERDR_LANG still wins). Other processes read it when they start.
func SetPicked(v string) error {
	if v != "zh" && v != "en" {
		v = "system"
	}
	if f := pickedFile(); f != "" {
		if err := os.WriteFile(f, []byte(v+"\n"), 0o644); err != nil {
			return err
		}
	}
	if os.Getenv("GERDR_LANG") != "" {
		return nil
	}
	once.Do(func() {})
	if v == "system" {
		current = detect()
	} else {
		current = Locale(v)
	}
	return nil
}

func parse(v string) Locale {
	if strings.HasPrefix(strings.ToLower(v), "zh") {
		return ZH
	}
	return EN
}

// ForRequest is the language of the device a page request comes from, for the few texts the backend draws into the
// page itself before the UI takes over (the loading screen): the UI follows each device (ui/src/lib/i18n.ts), so a
// phone in Chinese opening a computer set to English must not see the loading screen in English. The UI's own
// choice comes first (the gerdr-lang cookie it keeps), then the browser's first language (what the UI follows when
// it has no choice yet), then the backend's.
func ForRequest(r *http.Request) Locale {
	if c, err := r.Cookie("gerdr-lang"); err == nil && (c.Value == "zh" || c.Value == "en") {
		return Locale(c.Value)
	}
	if v := strings.TrimSpace(strings.Split(r.Header.Get("Accept-Language"), ",")[0]); v != "" && v != "*" {
		return parse(v)
	}
	return Current()
}

// S returns zh or en by l. Texts name the app Gerdr; an edition's name goes in here (edition.Rename), so nobody has to
// think of it where a text is written.
func (l Locale) S(zh, en string) string {
	if l == ZH {
		return edition.Rename(zh, "zh")
	}
	return edition.Rename(en, "en")
}

// S returns zh or en by the backend's language.
func S(zh, en string) string { return Current().S(zh, en) }

// IsZH reports whether the backend's language is Chinese (for the odd case a pair of S() calls doesn't fit, like
// plurals or a table).
func IsZH() bool { return Current() == ZH }
