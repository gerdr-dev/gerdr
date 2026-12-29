package objstore_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/objstore"
	"github.com/gerdr-dev/gerdr/internal/objstore/miniotest"
)

func TestClient(t *testing.T) {
	st := miniotest.Start(t)
	st.Prefix = "some/where"
	c := objstore.New(st)
	ctx := t.Context()
	if err := c.Test(ctx); err != nil {
		t.Fatal(err)
	}
	if l, err := c.List(ctx, ""); err != nil || len(l) != 0 {
		t.Fatalf("the test left something: %v %v", l, err)
	}
	bad := st
	bad.Secret = "wrong"
	var e *objstore.Error
	if err := objstore.New(bad).Test(ctx); !errors.As(err, &e) || e.Code != "SignatureDoesNotMatch" {
		t.Fatalf("wrong secret: %v", err)
	}

	// In parts, cut off after the first, then carried on
	data := make([]byte, 2*objstore.PartSize+12345)
	rand.Read(data)
	h := sha256.Sum256(data)
	sha := hex.EncodeToString(h[:])
	var id string
	cctx, cancel := context.WithCancel(ctx)
	err := c.PutParts(cctx, "big", bytes.NewReader(data), int64(len(data)), sha, "", func(s string) { id = s }, func(int64) { cancel() })
	if err == nil || id == "" {
		t.Fatalf("cut off: %v %q", err, id)
	}
	was := id
	if err := c.PutParts(ctx, "big", bytes.NewReader(data), int64(len(data)), sha, id, func(s string) {
		if s != "" && s != was {
			t.Fatal("started over")
		}
		id = s
	}, func(int64) {}); err != nil || id != "" {
		t.Fatal(err, id)
	}
	r, _, err := c.Get(ctx, "big", "", objstore.PartSize)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r)
	r.Close()
	if !bytes.Equal(b, data[objstore.PartSize:]) {
		t.Fatal("not what went up")
	}
	// Not the content it was said to be: nothing appears
	if err := c.PutParts(ctx, "other", bytes.NewReader(data), int64(len(data)), "00", "", func(string) {}, func(int64) {}); !errors.Is(err, objstore.ErrSource) {
		t.Fatal(err)
	}
	if l, _ := c.List(ctx, "other"); len(l) != 0 {
		t.Fatal("a wrong upload is there")
	}
}

func TestValidate(t *testing.T) {
	s := objstore.Storage{Endpoint: "x.example.com/", Bucket: "b", AccessKey: "k", Prefix: "/a/b/"}
	if err := s.Validate(); err != nil || s.Endpoint != "https://x.example.com" || s.Prefix != "a/b" {
		t.Fatal(err, s)
	}
	for _, bad := range []objstore.Storage{{Endpoint: "https://h/bucket", Bucket: "b", AccessKey: "k"}, {Endpoint: "h", Bucket: "a/b", AccessKey: "k"}, {Endpoint: "h", Bucket: "b", AccessKey: "k", Prefix: "中"}} {
		if bad.Validate() == nil {
			t.Fatal(bad)
		}
	}
}

func TestEndpointScheme(t *testing.T) {
	for in, want := range map[string]string{
		"127.0.0.1:9000": "http://127.0.0.1:9000", "192.168.1.5:9000": "http://192.168.1.5:9000", "localhost:9000/": "http://localhost:9000",
		"s3.us-east-1.amazonaws.com": "https://s3.us-east-1.amazonaws.com", "https://127.0.0.1:9000": "https://127.0.0.1:9000", "8.8.8.8": "https://8.8.8.8",
	} {
		s := objstore.Storage{Endpoint: in, Bucket: "b", AccessKey: "k"}
		if err := s.Validate(); err != nil || s.Endpoint != want {
			t.Errorf("%s: %s %v, want %s", in, s.Endpoint, err, want)
		}
	}
}
