package secretbox

import (
	"bytes"
	"encoding/base64"
	"io"
	"strings"
	"testing"
)

const testKey = "8f742231b10e8888abcd99yyyzzz85a5"

func TestRedact(t *testing.T) {
	b := &Box{}
	uses := []string{"b.test"}
	for n, v := range map[string]string{"k": testKey, "odd": `pa"ss word+1`,
		"pem": "-----BEGIN PRIVATE KEY-----\nMIIabcdefghijklmnop\nqrstuvwxyzABCDEFGH\n-----END PRIVATE KEY-----"} {
		if err := b.Keep("s", n, v, uses); err != nil {
			t.Fatal(err)
		}
	}
	r := b.Redactor()
	for _, s := range []string{
		"x " + testKey + " y", testKey[:25] + "…", // cut off by the snapshot
		`{"v":"pa\"ss word+1"}`, "v=pa%22ss+word%2B1", "-----BEGIN PRIVATE KEY----- MIIabcdefghijklmnop qrstuvwxyzABCDEFGH",
		base64.StdEncoding.EncodeToString([]byte(testKey)),
	} {
		got := r.Text(s)
		for _, leak := range []string{testKey[:12], testKey[12:20], "ss word", "ss+word", "MIIabc", "qrstuv", base64.StdEncoding.EncodeToString([]byte(testKey))[:12]} {
			if strings.Contains(got, leak) {
				t.Errorf("%q still has %q: %q", s, leak, got)
			}
		}
	}
	if s := "commit 3f2a9c1d7e4b5a6f8091a2b3c4d5e6f708192a3b"; r.Text(s) != s {
		t.Error("what isn't held should stay")
	}
}

// However a command's output is chopped up, the secret doesn't get through and the rest does.
func TestWriter(t *testing.T) {
	r := NewRedactor(map[string]string{"k": testKey, "short": testKey[:8]})
	in := "8f7 token=" + testKey + "\n" + testKey + testKey + " " + testKey[:8] + "! 8f74223"
	want := "8f7 token=[secret:k]\n[secret:k][secret:k] [secret:short]! 8f74223"
	for size := 1; size <= len(in); size++ {
		var out bytes.Buffer
		w := r.Writer(&out)
		for i := 0; i < len(in); i += size {
			w.Write([]byte(in[i:min(i+size, len(in))]))
		}
		w.Close()
		if out.String() != want {
			t.Fatalf("in pieces of %d: %q", size, out.String())
		}
	}
	// nothing that could be a secret is held back: a prompt without a line break shows
	var out bytes.Buffer
	r.Writer(&out).Write([]byte("Continue? "))
	if out.String() != "Continue? " {
		t.Fatalf("%q", out.String())
	}
}

// Short ones are secrets too: a PIN came out of `secret run` as it was.
func TestShort(t *testing.T) {
	for _, v := range []string{"7", "4821", "33333", `a"b`} {
		var out bytes.Buffer
		w := NewRedactor(map[string]string{"pin": v}).Writer(&out)
		io.WriteString(w, "x="+v+" "+base64.StdEncoding.EncodeToString([]byte(v+"\n")))
		w.Close()
		if want := "x=[secret:pin] [secret:pin]"; out.String() != want {
			t.Errorf("%q: %q", v, out.String())
		}
	}
	b := &Box{}
	b.Keep("s", "pin", "4821", []string{"b.test"})
	b.Keep("s", "one", "1", []string{"b.test"})
	if got := b.Redactor().Text("PIN 4821, step 1 of 3"); got != "PIN [secret:pin], step 1 of 3" {
		t.Error(got)
	}
}

func TestOnlyWhereSaid(t *testing.T) {
	b := &Box{}
	uses, err := Uses([]string{"B.test", "https://c.test:8443/x", "cmd:gh"})
	if err != nil {
		t.Fatal(err)
	}
	b.Keep("s", "k", testKey, uses)
	for _, use := range []string{Host("https://b.test/env"), Host("https://c.test:8443/"), Command("/opt/bin/gh")} {
		if v, err := b.Get("s", "k", use); err != nil || v != testKey {
			t.Errorf("%s: %v", use, err)
		}
	}
	for _, c := range [][2]string{{"s", Host("https://b.test.evil.com/")}, {"s", Host("https://c.test/")}, {"s", Command("curl")}, {"other", "b.test"}} {
		if v, err := b.Get(c[0], "k", c[1]); err == nil || v != "" || strings.Contains(err.Error(), testKey) {
			t.Errorf("%v: %q %v", c, v, err)
		}
	}
	// One more place, for this one only: k2 came with the same card. All of the names or none
	b.Keep("s", "k2", testKey, uses)
	if err := b.Allow("s", []string{"k", "gone"}, []string{"cmd:sh"}); err == nil {
		t.Error("a secret that isn't held was allowed")
	}
	if _, err := b.Get("s", "k", "cmd:sh"); err == nil {
		t.Error("allowed though the call failed")
	}
	if err := b.Allow("s", []string{"k"}, []string{"cmd:sh", "cmd:gh"}); err != nil {
		t.Fatal(err)
	}
	for _, use := range []string{"cmd:sh", "cmd:gh", "b.test"} {
		if _, err := b.Get("s", "k", use); err != nil {
			t.Error(err)
		}
	}
	if _, err := b.Get("s", "k2", "cmd:sh"); err == nil {
		t.Error("the other secret got it too")
	}
	for _, bad := range [][]string{nil, {""}, {"cmd:"}, {"cmd:a b"}} {
		if _, err := Uses(bad); err == nil {
			t.Errorf("%q taken", bad)
		}
	}
}
