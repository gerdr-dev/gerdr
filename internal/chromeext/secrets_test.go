package chromeext

import (
	"strings"
	"testing"
)

const testKey = "8f742231b10e8888abcd99yyyzzz85a5"

func TestSecretRedaction(t *testing.T) {
	b := New(nil)
	b.keepSecret("p", "k", testKey, []string{"b.test"})
	b.keepSecret("p", "odd", `pa"ss word+1`, []string{"b.test"})
	b.keepSecret("p", "pem", "-----BEGIN PRIVATE KEY-----\nMIIabcdefghijklmnop\nqrstuvwxyzABCDEFGH\n-----END PRIVATE KEY-----", []string{"b.test"})
	r := b.redactor()
	for _, s := range []string{
		"x " + testKey + " y", testKey[:25] + "…", // cut off by the snapshot
		`{"v":"pa\"ss word+1"}`, "v=pa%22ss+word%2B1", "-----BEGIN PRIVATE KEY----- MIIabcdefghijklmnop qrstuvwxyzABCDEFGH",
	} {
		got := r.text(s)
		for _, leak := range []string{testKey[:12], testKey[12:20], "ss word", "ss+word", "MIIabc", "qrstuv"} {
			if strings.Contains(got, leak) {
				t.Errorf("%q still has %q: %q", s, leak, got)
			}
		}
	}
	if s := "an ordinary line, commit 3f2a9c1d7e4b5a6f8091a2b3c4d5e6f708192a3b"; r.text(s) != s {
		t.Error("what isn't held should stay")
	}
}

func TestSecretOnlyGoesWhereSaid(t *testing.T) {
	b := New(nil)
	b.keepSecret("p", "k", testKey, []string{hostOf("B.test"), hostOf("https://c.test:8443/x")})
	if v, used, err := b.expandSecrets("p", "a,{{secret:k}}", "https://b.test/env"); err != nil || !used || v != "a,"+testKey {
		t.Fatal(v, used, err)
	}
	if _, _, err := b.expandSecrets("p", "{{secret:k}}", "https://c.test:8443/"); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][2]string{{"p", "https://b.test.evil.com/"}, {"p", "https://c.test/"}, {"other", "https://b.test/"}} {
		if v, _, err := b.expandSecrets(c[0], "{{secret:k}}", c[1]); err == nil || strings.Contains(v+err.Error(), testKey) {
			t.Errorf("%v: %q %v", c, v, err)
		}
	}
}
