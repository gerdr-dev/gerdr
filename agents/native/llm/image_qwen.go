package llm

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/gif" // the formats imageSize reads a reference image's size from
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"
)

// Qwen-Image (Qwen AI Platform / Alibaba Cloud Model Studio, model qwen-image-3.5) answers on OpenAI's
// /images/generations, but is not gpt-image there
// (https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference, read 2026-12-31):
//   - editing is the same endpoint with the reference images as data URLs in an extra field, image; there is no
//     /images/edits and no multipart. An empty or null image is a 400, so it is left out without references.
//   - b64_json only goes with n = 1, so we leave the default, links (valid 24h), and download them at once.
//   - any size from 512x512 to 2048x2048 in area, not a fixed list.
//   - a transparent background is force_rgba, not background.

// qwenImage goes by the id, as a gateway may offer these models beside others (with a vendor/ prefix).
func qwenImage(model string) bool {
	m := strings.ToLower(model)
	return strings.HasPrefix(m[strings.LastIndex(m, "/")+1:], "qwen-image")
}

func qwenImageBody(model string, req ImageRequest) (map[string]any, error) {
	body := map[string]any{"model": model, "prompt": req.Prompt, "n": max(req.N, 1)}
	size, err := qwenSize(req)
	if err != nil {
		return nil, err
	}
	if size != "" {
		body["size"] = size
	}
	if len(req.Images) > 0 {
		var urls []string
		for i, p := range req.Images {
			b, err := base64.StdEncoding.DecodeString(p.Data)
			if err != nil {
				return nil, fmt.Errorf("reference image %d: %w", i+1, err)
			}
			urls = append(urls, "data:"+imageMIME(p.MIME, b)+";base64,"+p.Data)
		}
		body["image"] = urls
	}
	if strings.EqualFold(req.Background, "transparent") {
		body["force_rgba"] = true
	}
	return body, nil
}

// Areas for qwenSize. Up to 2,250,000 pixels is billed as 1K, above that as 2K at twice the price: an aspect ratio
// alone gets the largest common size still in the cheap tier (1920x1080's area).
const (
	qwenArea    = 1920 * 1080
	qwenArea1K  = 1024 * 1024
	qwenArea2K  = 2048 * 2048
	qwenAreaMin = 528 * 528 // the API's 512x512 with room for rounding down
)

// qwenSize: an explicit WxH as is; else the aspect ratio at the area asked for. 1K / 2K
// without a ratio keep the first reference image's shape, so an edit isn't squeezed. Neither: an edit keeps that
// image's size (left to itself the model enlarged a 1232x1648 one to 1722x2304, twice the price: measured
// 2026-12-31); without images "", and the model picks a size from the prompt.
func qwenSize(req ImageRequest) (string, error) {
	size := strings.ToLower(strings.TrimSpace(req.Size))
	if wxh.MatchString(size) {
		return size, nil
	}
	area := qwenArea
	switch size {
	case "":
	case "1k":
		area = qwenArea1K
	case "2k":
		area = qwenArea2K
	default:
		return "", fmt.Errorf("size %q: Qwen-Image takes 1K, 2K or WxH, up to 2048x2048 in area", req.Size)
	}
	r, ok := ratio(req.Aspect)
	if !ok {
		var w, h int
		if len(req.Images) > 0 {
			w, h = imageSize(req.Images[0])
		}
		switch {
		case w > 0:
			r = float64(w) / float64(h)
			if size == "" {
				area = min(max(w*h, qwenAreaMin), qwenArea2K)
				if area == w*h && r >= 1.0/8 && r <= 8 {
					return fmt.Sprintf("%dx%d", w, h), nil
				}
			}
		case size == "":
			return "", nil
		default:
			r = 1
		}
	}
	r = min(max(r, 1.0/8), 8) // the API's limits
	// Down to multiples of 16, so the area never goes over the tier or the maximum
	side := func(x float64) int { return int(x+1e-6) / 16 * 16 }
	w, h := side(math.Sqrt(float64(area)*r)), side(math.Sqrt(float64(area)/r))
	// rounding may have pushed an extreme ratio just past the limit
	w, h = min(w, h*8), min(h, w*8)
	return fmt.Sprintf("%dx%d", w, h), nil
}

// imageSize is an image's width and height, 0 when it can't be read (webp).
func imageSize(p Part) (int, int) {
	b, err := base64.StdEncoding.DecodeString(p.Data)
	if err != nil {
		return 0, 0
	}
	c, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || c.Width <= 0 || c.Height <= 0 {
		return 0, 0
	}
	return c.Width, c.Height
}
