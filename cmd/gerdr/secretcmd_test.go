package main

import (
	"bytes"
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
