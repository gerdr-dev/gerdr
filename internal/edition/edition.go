// Package edition: a product built on Gerdr ships Gerdr's App under its own name, with its own add-on in it, by
// putting an edition.json beside the backend (docs/dev/EDITION.md). This package only reads it; what each part of
// Gerdr does with it is in that part. Without one every answer here is Gerdr's own, and nothing else changes.
//
// It imports nothing of Gerdr's: i18n asks it for the name while other packages are still being initialized.
package edition

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Env names the edition's folder. The App's core sets it from its own bundle (Adopt), and it goes on to the backend,
// the background service and the commands agents run: a downloaded backend runs from the data directory, where
// looking beside the program finds nothing.
const Env = "GERDR_EDITION"

// File, in the edition's folder.
const File = "edition.json"

type Edition struct {
	// Dir is the folder edition.json is in; paths in it are relative to that.
	Dir string `json:"-"`

	ID        string            `json:"id"`   // reverse-DNS, the App's bundle id: com.example.studio
	Name      string            `json:"name"` // what people see instead of "Gerdr"
	Publisher string            `json:"publisher,omitempty"`
	About     map[string]string `json:"about,omitempty"` // a line about it by language (zh, en)

	DataDir  string `json:"dataDir"`  // under the home directory, instead of .gerdr
	FilesDir string `json:"filesDir"` // under the home directory, instead of Gerdr (the task folders)
	Port     int    `json:"port"`     // instead of 7870
	LANPort  int    `json:"lanPort"`  // instead of 7878
	PeerPort int    `json:"peerPort,omitempty"`

	// ChildEnv is set for everything it starts (agents, terminals, the commands of its panels and add-ons), over what
	// the computer has. For a program it ships that needs telling something however it is called: an agent runs it by
	// itself, where a line in its prompt is only a request.
	ChildEnv map[string]string `json:"env,omitempty"`

	// UpdateFeed: its own update.json. Without one the App doesn't update itself: Gerdr's releases aren't its.
	UpdateFeed string `json:"updateFeed,omitempty"`

	// AddonStores instead of Gerdr's: a folder of the edition's ("./addons": kept as that, the App may move), or
	// anything `gerdr addon store add` takes.
	AddonStores []string `json:"addonStores,omitempty"`
	// AddonSeed: a folder of the edition's ("./addons") with copies of the first store's add-ons, used until that store
	// is reached: the first start needs no network then, and a new App brings the copies it was tested with.
	AddonSeed string `json:"addonSeed,omitempty"`
	// DefaultPanels: the panels it starts with, "<add-on>/<panel>", from those stores, instead of Gerdr's.
	DefaultPanels []string `json:"defaultPanels,omitempty"`
	DefaultAgent  string   `json:"defaultAgent,omitempty"`

	// Simple: what is left of the interface until the person switches the rest on (Settings → General).
	Simple *Simple `json:"simple,omitempty"`
	// BrowserExtension: let Gerdr's browser extension talk to it. That one reaches one program per computer, so an
	// edition leaves it to a Gerdr that may be there too, unless it says otherwise.
	BrowserExtension bool `json:"browserExtension,omitempty"`
}

type Simple struct {
	Rail     []string `json:"rail"`     // the panels on the rail, by key (default/studio)
	Settings []string `json:"settings"` // the pages of Settings, by id
}

var cur struct {
	once sync.Once
	mu   sync.Mutex
	e    *Edition
	err  error
}

// Current is the edition this program runs as, nil for Gerdr itself.
func Current() *Edition {
	cur.once.Do(func() { cur.e, cur.err = Load(os.Getenv(Env)) })
	cur.mu.Lock()
	defer cur.mu.Unlock()
	return cur.e
}

// Err: an edition was asked for and can't be read. The program must stop then: carrying on as Gerdr would open
// Gerdr's own data directory.
func Err() error {
	Current()
	cur.mu.Lock()
	defer cur.mu.Unlock()
	return cur.err
}

// Set replaces it (tests, and the App's core once it has found the folder).
func Set(e *Edition) {
	Current()
	cur.mu.Lock()
	defer cur.mu.Unlock()
	cur.e, cur.err = e, nil
}

// Adopt is for the App's core: the edition in the bundle's resources is the one, whatever the environment it was
// started from says (an App opened from a terminal inside another edition). For everything started from here on, too.
func Adopt(resources string) error {
	dir := filepath.Join(resources, "edition")
	if _, err := os.Stat(filepath.Join(dir, File)); err != nil {
		Set(nil)
		return os.Unsetenv(Env)
	}
	e, err := Load(dir)
	if err != nil {
		return err
	}
	Set(e)
	return os.Setenv(Env, dir)
}

var (
	idRe  = regexp.MustCompile(`^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$`)
	dirRe = regexp.MustCompile(`^\.?[\p{L}\p{N}]([\p{L}\p{N} ._-]*[\p{L}\p{N}_-])?$`) // one folder, no space or dot at its end (Windows drops those)
	envRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	refRe = regexp.MustCompile(`^[A-Za-z0-9._-]+/[A-Za-z0-9_-]+$`)
)

// Load reads an edition's folder; "" is none.
func Load(dir string) (*Edition, error) {
	if dir == "" {
		return nil, nil
	}
	if !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("%s=%s: must be an absolute path", Env, dir)
	}
	b, err := os.ReadFile(filepath.Join(dir, File))
	if err != nil {
		return nil, fmt.Errorf("read the edition: %w", err)
	}
	e := &Edition{}
	if err := json.Unmarshal(b, e); err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Join(dir, File), err)
	}
	e.Dir = filepath.Clean(dir)
	if err := e.check(); err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Join(dir, File), err)
	}
	return e, nil
}

// check: what would mix its data with Gerdr's, or with nothing's, is refused.
func (e *Edition) check() error {
	switch {
	case !idRe.MatchString(e.ID):
		return fmt.Errorf("id %q: a reverse-DNS name (com.example.studio)", e.ID)
	case strings.TrimSpace(e.Name) == "":
		return errors.New("name is missing")
	case !dirRe.MatchString(e.DataDir) || strings.EqualFold(e.DataDir, ".gerdr"):
		return fmt.Errorf("dataDir %q: a folder name of its own under the home directory", e.DataDir)
	case !dirRe.MatchString(e.FilesDir) || strings.EqualFold(e.FilesDir, "Gerdr") || strings.EqualFold(e.FilesDir, e.DataDir):
		return fmt.Errorf("filesDir %q: a folder name of its own under the home directory", e.FilesDir)
	case e.Port <= 0 || e.Port > 65535 || e.Port == 7870:
		return fmt.Errorf("port %d: a port of its own (not 7870)", e.Port)
	case e.LANPort <= 0 || e.LANPort > 65535 || e.LANPort == 7878 || e.LANPort == e.Port:
		return fmt.Errorf("lanPort %d: a port of its own (not 7878)", e.LANPort)
	}
	if e.PeerPort == 0 {
		e.PeerPort = e.LANPort + 1
	}
	for k, v := range e.ChildEnv {
		// PATH and Gerdr's own are put together by sysenv; one from here would undo that
		if up := strings.ToUpper(k); !envRe.MatchString(k) || strings.ContainsRune(v, 0) || up == "PATH" || strings.HasPrefix(up, "GERDR_") {
			return fmt.Errorf("env %q: a variable of its own (not PATH or GERDR_…)", k)
		}
	}
	for _, p := range e.DefaultPanels {
		if !refRe.MatchString(p) {
			return fmt.Errorf("defaultPanels %q: <add-on>/<panel>", p)
		}
	}
	return nil
}

// Name is the App's own: its program, its bundle, and what it is called in a language it has no other name for.
func Name() string {
	if e := Current(); e != nil {
		return e.Name
	}
	return "Gerdr"
}

// NameIn is what people see in a language ("zh", "en"): the name its own add-on gives there, else Name. The add-on's
// and not a field here, because edition.json is in the signed App: a word changed in it is a whole download for
// everyone (tools/edition/shell-id.sh), and add-ons update by themselves.
func (e *Edition) NameIn(lang string) string {
	if n := e.Names()[lang]; n != "" {
		return n
	}
	return e.Name
}

// Names: the names its add-on gives by language (addon.json i18n.<lang>.appName). Only the add-on of its first
// default panel is asked, the one the product is about: another add-on doesn't get to name the App. Read again when
// the file changes, as an update of the add-on brings a name without a restart.
func (e *Edition) Names() map[string]string {
	if len(e.DefaultPanels) == 0 {
		return nil
	}
	id, _, _ := strings.Cut(e.DefaultPanels[0], "/")
	dirs := []string{filepath.Join(dataDir(), "addons")}
	if seed := e.AddonSeed; strings.HasPrefix(seed, "./") {
		dirs = append(dirs, filepath.Join(e.Dir, filepath.FromSlash(seed[2:]))) // the first start: not installed yet
	}
	for _, d := range dirs {
		f := filepath.Join(d, id, "addon.json")
		st, err := os.Stat(f)
		if err != nil {
			continue
		}
		named.Lock()
		defer named.Unlock()
		if named.file == f && named.at.Equal(st.ModTime()) && named.size == st.Size() {
			return named.names
		}
		var m struct {
			I18n map[string]struct {
				AppName string `json:"appName"`
			} `json:"i18n"`
		}
		b, err := os.ReadFile(f)
		if err != nil || json.Unmarshal(b, &m) != nil {
			return nil
		}
		names := map[string]string{}
		for l, t := range m.I18n {
			if n := strings.TrimSpace(t.AppName); n != "" {
				names[l] = n
			}
		}
		named.file, named.at, named.size, named.names = f, st.ModTime(), st.Size(), names
		return names
	}
	return nil
}

var named struct {
	sync.Mutex
	file  string
	at    time.Time
	size  int64
	names map[string]string
}

// dataDir is the one in use: the default, or where GERDR_DIR says.
func dataDir() string {
	if d := os.Getenv("GERDR_DIR"); d != "" {
		return d
	}
	return DataDir()
}

// Rename puts the edition's name (in the text's language, "zh" or "en") where a text for people says "Gerdr", and its folders where one says ~/.gerdr or
// ~/Gerdr. Only the word on its own with its capital: the command, addresses and file names are written gerdr and stay
// what they are, and so does Gerdr Connect, a service of that name.
func Rename(s, lang string) string {
	e := Current()
	if e == nil || !strings.Contains(strings.ToLower(s), "gerdr") {
		return s
	}
	name := e.NameIn(lang)
	s = homeDir.ReplaceAllStringFunc(s, func(m string) string {
		if m == "~/.gerdr" {
			return "~/" + e.DataDir
		}
		return "~/" + e.FilesDir
	})
	// Chinese texts have a space between Gerdr and the word after it; a name that ends in Chinese has none
	last, _ := utf8.DecodeLastRuneInString(name)
	if unicode.Is(unicode.Han, last) {
		s = spaced.ReplaceAllString(s, "Gerdr\x00$1")
	}
	s = word.ReplaceAllStringFunc(s, func(m string) string {
		if m != "Gerdr" {
			return m
		}
		return name
	})
	return strings.ReplaceAll(s, "\x00", "")
}

var (
	homeDir = regexp.MustCompile(`~/(\.gerdr|Gerdr)\b`)
	// Whole words, so that GerdrPortFrames and the like are left alone; a path's /Gerdr too
	spaced = regexp.MustCompile(`\bGerdr (\p{Han})`)
	word   = regexp.MustCompile(`/Gerdr\b|\bGerdr Connect\b|\b[A-Za-z0-9_]*Gerdr[A-Za-z0-9_]*\b`)
)

// Prompt is what an agent is told about it, "" for Gerdr: everything else it reads (skills, help) says Gerdr.
func Prompt() string {
	e := Current()
	if e == nil {
		return ""
	}
	name := e.Name
	if n := e.NameIn("en"); n != name {
		name += fmt.Sprintf(" (%s in its English interface)", n)
	}
	return fmt.Sprintf("The app you run in is %s, a product built on Gerdr: that is the name the person knows, so use it when you talk about the app. "+
		"What you read here says Gerdr for the same app; the `gerdr` command and its skills keep that name, its data directory is ~/%s and its files folder ~/%s.", name, e.DataDir, e.FilesDir)
}

// DataDir is the default data directory.
func DataDir() string {
	home, _ := os.UserHomeDir()
	if e := Current(); e != nil {
		return filepath.Join(home, e.DataDir)
	}
	return filepath.Join(home, ".gerdr")
}

// FilesDir is where the folders of files people keep are.
func FilesDir() string {
	home, _ := os.UserHomeDir()
	if e := Current(); e != nil {
		return filepath.Join(home, e.FilesDir)
	}
	return filepath.Join(home, "Gerdr")
}

// Port, LANPort, PeerPort: the default ports.
func Port() int {
	if e := Current(); e != nil {
		return e.Port
	}
	return 7870
}

func LANPort() int {
	if e := Current(); e != nil {
		return e.LANPort
	}
	return 7878
}

func PeerPort() int {
	if e := Current(); e != nil {
		return e.PeerPort
	}
	return 7877
}

// ID is the App's bundle id and the background service's label.
func ID() string {
	if e := Current(); e != nil {
		return e.ID
	}
	return "io.github.zbysir.gerdr"
}

// Path is a "./…" path of the edition's as a real one; anything else as it is.
func Path(p string) string {
	if e := Current(); e != nil && strings.HasPrefix(p, "./") {
		return filepath.Join(e.Dir, filepath.FromSlash(p[2:]))
	}
	return p
}

// IconURL is the edition's icon.svg as a data URL, for the page's icon (a browser tab, a phone's home screen); "" is
// Gerdr's. In the page itself, so no route has to serve files of the bundle. The App's own icon is icon.png, put in
// when it is packed (tools/edition/pack.sh).
func IconURL() string {
	e := Current()
	if e == nil {
		return ""
	}
	b, err := os.ReadFile(filepath.Join(e.Dir, "icon.svg"))
	if err != nil {
		return ""
	}
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString(b)
}
