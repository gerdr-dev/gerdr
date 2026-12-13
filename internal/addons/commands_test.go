package addons

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func commandHash(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func commandArchive(t *testing.T, kind string, data []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	if kind == "zip" {
		z := zip.NewWriter(&buf)
		f, err := z.Create("dir/sample")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.Write(data); err != nil {
			t.Fatal(err)
		}
		if err = z.Close(); err != nil {
			t.Fatal(err)
		}
	} else {
		gz := gzip.NewWriter(&buf)
		tr := tar.NewWriter(gz)
		if err := tr.WriteHeader(&tar.Header{Name: "dir/sample", Size: int64(len(data)), Mode: 0755}); err != nil {
			t.Fatal(err)
		}
		if _, err := tr.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := tr.Close(); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return buf.Bytes()
}

func TestCommandInstall(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fixture CLI uses /bin/sh")
	}
	for _, kind := range []string{"tar.gz", "zip"} {
		t.Run(kind, func(t *testing.T) {
			root, store, bin := t.TempDir(), t.TempDir(), t.TempDir()
			cmd := filepath.Join(bin, "sample-tool")
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			probe := func(version string) []byte {
				return []byte("#!/bin/sh\n[ \"$1\" = --version ] && [ \"$NO_UPDATE\" = 1 ] || exit 1\necho 'sample-tool " + version + "'\n")
			}
			system := func(version string) {
				t.Helper()
				if err := os.WriteFile(cmd, probe(version), 0755); err != nil {
					t.Fatal(err)
				}
			}
			data := probe("1.2.0")
			archive := commandArchive(t, kind, data)
			var hits atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1); w.Write(archive) }))
			defer server.Close()
			orig := commandClient
			commandClient = server.Client()
			defer func() { commandClient = orig }()
			platform := runtime.GOOS + "-" + runtime.GOARCH
			asset := CommandAsset{URL: server.URL + "/sample." + kind, SHA256: commandHash(archive), Member: "dir/sample", BinarySHA256: commandHash(data)}
			spec := CommandSpec{Min: "1.2.0", Before: "1.3.0", VersionEnv: map[string]string{"NO_UPDATE": "1"}, Assets: map[string]CommandAsset{platform: asset}}
			manifest := func(version string, s CommandSpec) {
				raw, err := json.Marshal(Manifest{Name: "demo", Version: version, CommandDependencies: map[string]CommandSpec{"sample-tool": s}})
				if err != nil {
					t.Fatal(err)
				}
				write(t, filepath.Join(store, "demo", "addon.json"), string(raw))
			}
			manifest("1", spec)
			m := New(root, nil)
			if _, err := m.AddStore(t.Context(), store); err != nil {
				t.Fatal(err)
			}
			if _, err := CheckDir(filepath.Join(store, "demo")); err != nil || hits.Load() != 0 {
				t.Fatal("unexpected network access", err)
			}
			system("1.2.7")
			if err := m.InstallFromStore(store, "demo", false); err != nil {
				t.Fatal(err)
			}
			resolve := func(want string, count int32) ResolvedCommand {
				t.Helper()
				got, err := m.ResolveCommand(t.Context(), "demo", "sample-tool")
				if err != nil || got.Source != want || hits.Load() != count {
					t.Fatalf("%+v: %v (requests %d)", got, err, hits.Load())
				}
				return got
			}
			if resolve("system", 0).Path != cmd {
				t.Fatal("wrong system CLI")
			}
			if err := os.Remove(cmd); err != nil {
				t.Fatal(err)
			}
			cached := resolve("download", 1)
			if cached.Version != "1.2.0" || !strings.HasPrefix(cached.Path, filepath.Join(root, "cache")) {
				t.Fatal(cached)
			}
			system("1.1.9")
			resolve("cache", 1)
			system("1.3.0")
			resolve("cache", 1)
			system("1.2.1-beta.1")
			resolve("cache", 1)
			if err := os.WriteFile(cached.Path, probe("1.2.9"), 0700); err != nil {
				t.Fatal(err)
			}
			resolve("download", 2)
			if b, err := os.ReadFile(cmd); err != nil || !bytes.Equal(b, probe("1.2.1-beta.1")) {
				t.Fatal("system command was overwritten")
			}
			if _, err := m.ResolveCommand(t.Context(), "demo", "undeclared"); err == nil {
				t.Fatal("accepted undeclared command")
			}
			// Both levels of verification have to pass before replacing an existing installation.
			for _, bad := range []CommandAsset{
				{URL: asset.URL, SHA256: strings.Repeat("0", 64), Member: asset.Member, BinarySHA256: commandHash(nil)},
				{URL: asset.URL, SHA256: asset.SHA256, Member: asset.Member, BinarySHA256: commandHash(nil)},
				{URL: asset.URL, SHA256: asset.SHA256, Member: "missing", BinarySHA256: commandHash(nil)},
			} {
				spec.Assets[platform] = bad
				manifest("2", spec)
				if err := m.InstallFromStore(store, "demo", false); err == nil {
					t.Fatal("installed invalid archive")
				}
				old, err := readManifest(filepath.Join(m.Dir(), "demo"))
				if err != nil || old.Version != "1" {
					t.Fatal("lost prior version", err)
				}
			}
			system("1.2.5")
			resolve("system", 5)
		})
	}
}

func TestCommandManifest(t *testing.T) {
	sha := strings.Repeat("a", 64)
	valid := fmt.Sprintf(`{"commandDependencies":{"demo":{"min":"1.1.0","before":"2.0.0","assets":{"linux-amd64":{"url":"https://example.org/b.zip","member":"bin/demo","sha256":"%s","binarySha256":"%s"}}}}}`, sha, sha)
	if p := CheckManifest([]byte(valid), ""); len(p) > 0 {
		t.Fatal(p)
	}
	for _, bad := range []string{
		strings.Replace(valid, "https:", "http:", 1), strings.Replace(valid, "demo", "../demo", 1),
		strings.Replace(valid, "bin/demo", "../demo", 1), strings.Replace(valid, sha, "no", 1),
		strings.Replace(valid, "1.1.0", "2.0.1", 1),
	} {
		if p := CheckManifest([]byte(bad), ""); len(p) == 0 {
			t.Fatal(bad)
		}
	}
}
