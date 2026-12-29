package edition

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const example = `{"id":"com.example.studio","name":"Example Studio","dataDir":".example-app","filesDir":"Example","port":7901,"lanPort":7902,
"addonStores":["./addons"],"defaultPanels":["studio/studio"],"simple":{"rail":["default/studio"],"settings":["general"]}}`

func write(t *testing.T, resources, body string) string {
	t.Helper()
	dir := filepath.Join(resources, "edition")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, File), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// Without an edition everything is Gerdr's: the values the App has always had.
func TestNone(t *testing.T) {
	Set(nil)
	home, _ := os.UserHomeDir()
	if Name() != "Gerdr" || DataDir() != filepath.Join(home, ".gerdr") || FilesDir() != filepath.Join(home, "Gerdr") ||
		Port() != 7870 || LANPort() != 7878 || PeerPort() != 7877 || ID() != "io.github.zbysir.gerdr" || Prompt() != "" {
		t.Fatal("Gerdr's own defaults changed")
	}
	if s := "Gerdr keeps it in ~/.gerdr"; Rename(s) != s {
		t.Fatal(Rename(s))
	}
}

func TestRename(t *testing.T) {
	e, err := Load(write(t, t.TempDir(), example))
	if err != nil {
		t.Fatal(err)
	}
	Set(e)
	defer Set(nil)
	for in, want := range map[string]string{
		"重启 Gerdr":                         "重启 Example Studio",
		"这个Gerdr是临时的":                      "这个Example Studio是临时的",
		"Gerdr Gerdr's":                    "Example Studio Example Studio's",
		"run gerdr url, GERDR_DIR":         "run gerdr url, GERDR_DIR",
		"https://gerdr.dev/docs":           "https://gerdr.dev/docs",
		"in ~/.gerdr/logs and ~/Gerdr/x":   "in ~/.example-app/logs and ~/Example/x",
		"GerdrPortFrames/ MyGerdr":         "GerdrPortFrames/ MyGerdr",
		"Gerdr Connect: sign in with this": "Gerdr Connect: sign in with this",
	} {
		if got := Rename(in); got != want {
			t.Errorf("%q → %q, want %q", in, got, want)
		}
	}
	e.Name = "示例 桌面版"
	if got := Rename("跑 Gerdr 的电脑，Gerdr Agent"); got != "跑 示例 桌面版的电脑，示例 桌面版 Agent" {
		t.Error(got)
	}
	e.Name = "Example Studio"
	if !strings.Contains(Prompt(), "Example Studio") || PeerPort() != 7903 {
		t.Error(Prompt(), PeerPort())
	}
}

// The bundle decides, not the environment the App was opened from.
func TestAdopt(t *testing.T) {
	defer Set(nil)
	res := t.TempDir()
	dir := write(t, res, example)
	t.Setenv(Env, "/another/edition")
	if err := Adopt(res); err != nil || Name() != "Example Studio" || os.Getenv(Env) != dir {
		t.Fatal(err, Name(), os.Getenv(Env))
	}
	if Path("./addons") != filepath.Join(dir, "addons") || Path("a/b") != "a/b" {
		t.Fatal(Path("./addons"))
	}
	if err := Adopt(t.TempDir()); err != nil || Name() != "Gerdr" || os.Getenv(Env) != "" {
		t.Fatal(err, Name(), os.Getenv(Env))
	}
}

// Nothing that would share Gerdr's directories or ports is taken, and a broken file is an error, not Gerdr.
func TestCheck(t *testing.T) {
	for _, c := range [][2]string{
		{`".example-app"`, `".gerdr"`}, {`".example-app"`, `"../x"`}, {`".example-app"`, `""`}, {`".example-app"`, `".app "`}, {`"Example"`, `"gerdr"`},
		{"7901", "7870"}, {"7902", "7901"}, {`"Example Studio"`, `" "`}, {`"com.example.studio"`, `"studio"`}, {`"studio/studio"`, `"studio"`}, {`{"id"`, `{id`},
	} {
		body := strings.Replace(example, c[0], c[1], 1)
		if body == example {
			t.Fatal("nothing replaced:", c)
		}
		if e, err := Load(write(t, t.TempDir(), body)); err == nil {
			t.Errorf("%s → %s was taken: %+v", c[0], c[1], e)
		}
	}
	if _, err := Load(write(t, t.TempDir(), strings.Replace(example, `"Example"`, `"示例 桌面版"`, 1))); err != nil {
		t.Error(err)
	}
	if _, err := Load(filepath.Join(t.TempDir(), "gone")); err == nil {
		t.Error("a missing edition was taken for none")
	}
}

// PATH and GERDR_* are put together elsewhere; an edition that sets them would undo it for every agent.
func TestEnv(t *testing.T) {
	for k, ok := range map[string]bool{"STUDIO_NO_UPDATE": true, "PATH": false, "Path": false, "GERDR_DIR": false, "A=B": false, "": false} {
		_, err := Load(write(t, t.TempDir(), strings.Replace(example, "{", `{"env":{"`+k+`":"1"},`, 1)))
		if (err == nil) != ok {
			t.Errorf("env %q: %v", k, err)
		}
	}
}
