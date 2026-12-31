package llm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Generating and editing are one JSON endpoint, and the answer is links to download.
func TestQwenImage(t *testing.T) {
	pngData := tinyPNG(t)
	b64 := base64.StdEncoding.EncodeToString(pngData)
	var got map[string]any
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/images/generations":
			got = nil
			b, _ := io.ReadAll(r.Body)
			if err := json.Unmarshal(b, &got); err != nil {
				t.Errorf("body is not JSON: %v", err)
			}
			fmt.Fprintf(w, `{"data":[{"url":"%s/a.png"},{"url":"%s/b.png"}]}`, srv.URL, srv.URL)
		case "/a.png", "/b.png":
			if r.Header.Get("Authorization") != "" {
				t.Error("the key went to the download link")
			}
			_, _ = w.Write(pngData)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	ep := Endpoint{BaseURL: srv.URL + "/v1", APIKey: "sk"}

	res, err := OpenAIImage(context.Background(), ep, "qwen-image-3.5", ImageRequest{Prompt: "a cat", Aspect: "16:9", N: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Images) != 2 || !bytes.Equal(res.Images[1].Data, pngData) {
		t.Errorf("images %d", len(res.Images))
	}
	if got["size"] != "1920x1072" || got["n"] != float64(2) {
		t.Errorf("body %v", got)
	}
	for _, k := range []string{"image", "response_format", "force_rgba", "background"} { // image: null is a 400
		if _, ok := got[k]; ok {
			t.Errorf("%s should be left out: %v", k, got)
		}
	}

	ref := Part{Type: "image", MIME: "image/jpeg", Data: b64}
	_, err = OpenAIImage(context.Background(), ep, "qwen/qwen-image-3.5", ImageRequest{Prompt: "cut it out", Images: []Part{ref, ref}, Background: "transparent"})
	if err != nil {
		t.Fatal(err)
	}
	imgs, _ := got["image"].([]any)
	if len(imgs) != 2 || imgs[0] != "data:image/png;base64,"+b64 {
		t.Errorf("image %v", imgs)
	}
	if got["force_rgba"] != true || got["size"] != "528x528" { // the reference's shape, brought up to the minimum
		t.Errorf("body %v", got)
	}
}

func TestQwenSize(t *testing.T) {
	sized := func(w, h int) []Part {
		var buf bytes.Buffer
		if err := png.Encode(&buf, image.NewGray(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		return []Part{{Type: "image", MIME: "image/png", Data: base64.StdEncoding.EncodeToString(buf.Bytes())}}
	}
	ref := sized(1000, 1000)
	for _, tc := range []struct {
		aspect, size, want string
		images             []Part
	}{
		{"", "", "", nil},
		{"", "", "1000x1000", ref},
		{"", "", "1231x1649", sized(1231, 1649)},
		{"", "", "2896x1440", sized(4000, 2000)},
		{"", "", "", []Part{{Type: "image", MIME: "image/webp", Data: "AAAA"}}},
		{"1:1", "", "1440x1440", nil},
		{"9:16", "", "1072x1920", nil},
		{"1:1", "2K", "2048x2048", nil},
		{"", "1k", "1024x1024", ref},
		{"16:9", "1536X1920", "1536x1920", nil},
	} {
		if got, err := qwenSize(ImageRequest{Aspect: tc.aspect, Size: tc.size, Images: tc.images}); err != nil || got != tc.want {
			t.Errorf("qwenSize(%q, %q) = %q %v, want %q", tc.aspect, tc.size, got, err, tc.want)
		}
	}
	if _, err := qwenSize(ImageRequest{Size: "4K"}); err == nil || !strings.Contains(err.Error(), "2K") {
		t.Errorf("4K: err %v, want the sizes there are", err)
	}
	// Within the API's limits at any ratio
	for _, a := range []string{"21:9", "8:1", "1:8", "20:1", "1:20", "7:3"} {
		for _, s := range []string{"", "1K", "2K"} {
			got, _ := qwenSize(ImageRequest{Aspect: a, Size: s})
			var w, h int
			_, _ = fmt.Sscanf(got, "%dx%d", &w, &h)
			if w*h < 512*512 || w*h > 2048*2048 || w > 8*h || h > 8*w {
				t.Errorf("%s %s = %s: out of the API's limits", a, s, got)
			}
		}
	}
}
