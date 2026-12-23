package work

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Files as they are, whatever is in them: ctx.fs reads text and holds it all in memory, which a video can't go through.
//
//	const f = ctx.file(path)                         → { path, name, size, type, sha256 }
//	await fetch(url, { method: "PUT", body: f })     sends the file, read as it goes
//	await fetch("file:///…")                         reads one the way a web address is read (streamed)
//
// path is absolute or relative to the panel's directory. Outside it too: ctx.exec already reads the whole disk.

func (r *runner) file(p string) map[string]any {
	if p == "" {
		r.throw(errors.New("ctx.file(path): a path is required"))
	}
	if !filepath.IsAbs(p) {
		full, _, err := r.abs(p, true)
		if err != nil {
			r.throw(err)
		}
		p = full
	}
	f, err := os.Open(p)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			err = fmt.Errorf("no such file: %s", p)
		}
		r.throw(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		r.throw(err)
	}
	if !st.Mode().IsRegular() {
		r.throw(fmt.Errorf("%s isn't a file", p))
	}
	h := sha256.New()
	if _, err := io.Copy(h, ctxReader{r.ctx, f}); err != nil {
		r.throw(err)
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if r.files == nil {
		r.files = map[string]string{}
	}
	r.files[p] = sum
	return map[string]any{"path": p, "name": filepath.Base(p), "size": st.Size(), "type": typeOf(f, p), "sha256": sum}
}

// typeOf: by the name's extension, else by the first bytes.
func typeOf(f *os.File, p string) string {
	if t := mime.TypeByExtension(strings.ToLower(filepath.Ext(p))); t != "" {
		t, _, _ = strings.Cut(t, ";")
		return t
	}
	head := make([]byte, 512)
	n, _ := f.ReadAt(head, 0)
	t, _, _ := strings.Cut(http.DetectContentType(head[:n]), ";")
	return t
}

func openFileURL(r fetchRequest) (*fetchResponse, error) {
	u, err := url.Parse(r.URL)
	if err != nil || (u.Host != "" && u.Host != "localhost") || !strings.HasPrefix(u.Path, "/") {
		return nil, fmt.Errorf("not a file address: %q", r.URL)
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		return nil, fmt.Errorf("a file can only be read (GET), not %s", r.Method)
	}
	p := u.Path
	if len(p) > 2 && p[2] == ':' { // file:///C:/…
		p = p[1:]
	}
	p = filepath.FromSlash(p)
	f, err := os.Open(p)
	if errors.Is(err, os.ErrNotExist) {
		return &fetchResponse{Status: 404, StatusText: "Not Found", URL: r.URL, Headers: map[string]string{}, Stream: http.NoBody}, nil
	}
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("%s isn't a file", p)
	}
	return &fetchResponse{Status: 200, StatusText: "OK", URL: r.URL, Stream: f,
		Headers: map[string]string{"content-type": typeOf(f, p), "content-length": fmt.Sprint(st.Size())}}, nil
}

// ctxReader stops reading when the run is stopped: hashing a long video is seconds the person may not want to wait.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}
