package uisite

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestServeCSSAndLazyRescueInPage(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "src", "pages"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"dependencies":{"react":"19","react-dom":"19","react-router":"7"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "src", "index.css"), []byte(`@import "tailwindcss"; .custom-marker { color: red; }`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "src", "pages", "index.tsx"), []byte(`export default function Home(){ return <div className="p-4">ok</div> }`), 0o644); err != nil {
		t.Fatal(err)
	}

	r := New(dir, t.TempDir(), nil)
	r.SetRescueVersion("abc123def456")

	pageRec := httptest.NewRecorder()
	r.ServePage(pageRec, httptest.NewRequest("GET", "/", nil), "nonce1")
	body := pageRec.Body.String()

	if strings.Contains(body, ".custom-marker") {
		t.Fatalf("HTML should not inline CSS body")
	}
	if !strings.Contains(body, `/_ui/style.css?v=`) {
		t.Fatalf("HTML missing external style.css reference")
	}
	if !strings.Contains(body, `window.__gerdrCSSReady`) {
		t.Fatalf("HTML missing __gerdrCSSReady gate")
	}
	if strings.Contains(body, `<script defer src="/rescue/app.js">`) {
		t.Fatalf("HTML should lazy-load rescue instead of eager script tag")
	}
	if !strings.Contains(body, `/rescue/app.js?v=abc123def456`) {
		t.Fatalf("HTML missing versioned rescue loader URL")
	}
	// Ensure importmap appears before every modulepreload.
	imIdx := strings.Index(body, `<script type="importmap"`)
	mpIdx := strings.Index(body, `<link rel="modulepreload"`)
	if imIdx < 0 || mpIdx < 0 || imIdx > mpIdx {
		t.Fatalf("importmap (%d) must precede modulepreload (%d)", imIdx, mpIdx)
	}

	b := r.ensure()
	cssRec := httptest.NewRecorder()
	r.ServeCSS(cssRec, httptest.NewRequest("GET", "/_ui/style.css?v="+b.cssVer, nil))
	if cssRec.Code != http.StatusOK {
		t.Fatalf("ServeCSS status = %d", cssRec.Code)
	}
	if !strings.Contains(cssRec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable cache-control, got %q", cssRec.Header().Get("Cache-Control"))
	}
	if !strings.Contains(cssRec.Body.String(), ".custom-marker") {
		t.Fatalf("ServeCSS body missing custom CSS")
	}

	missRec := httptest.NewRecorder()
	r.ServeCSS(missRec, httptest.NewRequest("GET", "/_ui/style.css?v=wrongver", nil))
	if missRec.Code != http.StatusNotFound {
		t.Fatalf("stale ServeCSS version status = %d, want 404", missRec.Code)
	}
}
