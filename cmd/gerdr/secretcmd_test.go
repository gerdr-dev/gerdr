package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// A command gets its secrets by environment, stdin and argument, and none of it comes back in what it prints.
func TestExecWithSecrets(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("sh")
	}
	vals := map[string]string{"a": "alpha-secret-value", "b": "bravo-secret-value"}
	var out, errw bytes.Buffer
	script := `read x; echo "$A,$x,$1"; echo "err $A" >&2; [ "$A" = "id:alpha-secret-value" ] && [ "$x" = bravo-secret-value ] && [ "$1" = k=alpha-secret-value ] && exit 7`
	code, err := execWithSecrets([]string{"sh", "-c", script, "sh", "k={{secret:a}}"}, map[string]string{"A": "id:{{secret:a}}"}, "b", vals, &out, &errw)
	if err != nil || code != 7 {
		t.Fatal(code, err, out.String())
	}
	if got := out.String() + errw.String(); got != "id:[secret:a],[secret:b],k=[secret:a]\nerr id:[secret:a]\n" {
		t.Fatalf("%q", got)
	}
	if _, err := execWithSecrets([]string{"/nope/{{secret:a}}"}, nil, "", vals, &out, &errw); err == nil || strings.Contains(err.Error(), "alpha") {
		t.Fatal(err)
	}
}

// Started by `secret run`, this program gets the values beside its arguments, not in them.
func TestOwnArgs(t *testing.T) {
	me, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("OWN_ARGS_CHILD") == "1" {
		raw := strings.Join(os.Args, " ")
		args, err := expandOwnArgs(os.Args)
		_, left := os.LookupEnv(argSecretsEnv)
		fmt.Println("shown:", strings.Contains(raw, "alpha-secret-value"), "got:", args[len(args)-1] == "k=alpha-secret-value", "left:", left, err)
		return
	}
	t.Setenv("OWN_ARGS_CHILD", "1")
	var out bytes.Buffer
	code, err := execWithSecrets([]string{me, "-test.run=^TestOwnArgs$", "k={{secret:a}}"}, nil, "", map[string]string{"a": "alpha-secret-value"}, &out, &out)
	if err != nil || code != 0 || !strings.Contains(out.String(), "shown: false got: true left: false <nil>") {
		t.Fatal(code, err, out.String())
	}
}

func TestSecretFields(t *testing.T) {
	f, err := secretFields([]string{"slack=Signing Secret", "t=translator's, if any?", "bare"})
	if err != nil || len(f) != 3 || f[0].Optional || !f[1].Optional || f[1].Label != "translator's, if any" || f[2].Label != "bare" {
		t.Fatalf("%+v %v", f, err)
	}
	for _, bad := range [][]string{{"a b=x"}, {"a", "a=y"}} {
		if _, err := secretFields(bad); err == nil {
			t.Errorf("%q taken", bad)
		}
	}
}

// A key for a provider that isn't there must not end up as text in config.json.
func TestKeyWithoutProvider(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("GERDR_DIR", dir)
	if err := editConfig("llm.providers.x.apiKey", "alpha-secret-value", false, false); err == nil {
		t.Error("taken")
	}
	if err := appendConfig("llm.providers", map[string]any{"id": "x", "baseUrl": "https://x.test"}); err != nil {
		t.Fatal(err)
	}
	if err := editConfig("llm.providers.x.apiKey", "alpha-secret-value", false, false); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "config.json")); err != nil || strings.Contains(string(b), "alpha") {
		t.Error("the key is in config.json", err)
	}
}
