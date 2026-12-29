package native

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math/rand/v2"
	"reflect"
	"testing"

	"github.com/gerdr-dev/gerdr/agents/native/llm"
)

func noisyPNG(alpha uint8) []byte {
	rand := rand.New(rand.NewPCG(1, 2))
	img := image.NewNRGBA(image.Rect(0, 0, 400, 300))
	for i := range img.Pix {
		img.Pix[i] = uint8(rand.IntN(256))
	}
	for y := range 300 {
		for x := range 400 {
			c := img.NRGBAAt(x, y)
			img.SetNRGBA(x, y, color.NRGBA{c.R, c.G, c.B, alpha})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestToolImageIsJPEGWhereSmaller(t *testing.T) {
	a := &Agent{opt: Options{Images: ImageLimits{ToolJPEG: 80}}}
	data := noisyPNG(255)
	p := a.toolImage("image/png", data)
	got, _ := base64.StdEncoding.DecodeString(p.Data)
	if _, f, err := image.DecodeConfig(bytes.NewReader(got)); p.MIME != "image/jpeg" || f != "jpeg" || err != nil || len(got) >= len(data) {
		t.Fatalf("%s %s %d of %d bytes %v", p.MIME, f, len(got), len(data), err)
	}
	b64 := func(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
	if see := a.toolImageB64("image/png", b64(noisyPNG(100))); see.MIME != "image/png" || see.Data != b64(noisyPNG(100)) {
		t.Fatal("a transparent image must stay as it is")
	}
	if own := a.imagePart("image/png", data); own.Data != b64(data) {
		t.Fatal("the person's image must stay as it is")
	}
	if off := (&Agent{}).toolImage("image/png", data); off.Data != b64(data) {
		t.Fatal("no limits must pass the image through")
	}
}

func TestOldToolImagesAreLeftOut(t *testing.T) {
	img := func(i int) llm.Part { return llm.Part{Type: "image", MIME: "image/png", Data: fmt.Sprint(i)} }
	ms := []llm.Message{{Role: "user", Content: []llm.Part{llm.TextPart("like this"), img(-1)}}}
	was, changes := []llm.Message(nil), 0
	for n := 1; n <= 40; n++ {
		ms = append(ms, llm.Message{Role: "assistant", Text: "look"},
			llm.Message{Role: "tool", Content: []llm.Part{llm.TextPart("shot"), img(n)}})
		full := fmt.Sprint(ms)
		out := dropOldImages(ms, 8)
		if fmt.Sprint(ms) != full {
			t.Fatal("the stored conversation changed")
		}
		if len(out) != len(ms) || out[0].Content[1].Data != "-1" {
			t.Fatal("messages or the person's image went missing")
		}
		sent := 0
		for _, m := range out {
			sent += toolImages(m)
		}
		if want := min(n, 8+n%8); sent != want {
			t.Fatalf("%d of %d images sent, want %d", sent, n, want)
		}
		if last := out[len(out)-1].Content[1]; last.Data != fmt.Sprint(n) {
			t.Fatalf("the latest image must be there: %+v", last)
		}
		if was != nil && !reflect.DeepEqual(out[:len(was)], was) {
			changes++
		}
		was = out
	}
	if changes != 4 { // at 16, 24, 32, 40: not at every new image
		t.Fatalf("the sent history changed %d times", changes)
	}
	if out := dropOldImages(ms, 0); !reflect.DeepEqual(out, ms) {
		t.Fatal("0 keeps all")
	}
}
