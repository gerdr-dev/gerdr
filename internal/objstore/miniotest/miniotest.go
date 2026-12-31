// Package miniotest runs a throwaway MinIO for tests: a real S3 server, since what matters here (signatures,
// conditional writes, multipart) is exactly what a fake would get wrong. Without the minio program the test is skipped.
package miniotest

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/objstore"
)

// Start gives a storage with an empty bucket, gone when the test ends.
func Start(t testing.TB) objstore.Storage {
	t.Helper()
	bin, err := exec.LookPath("minio")
	if err != nil {
		t.Skip("no minio on this computer")
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()
	dir := t.TempDir()
	// A directory in MinIO's data directory is a bucket
	if err := os.Mkdir(filepath.Join(dir, "test"), 0o755); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "server", "--quiet", "--address", addr, "--console-address", "127.0.0.1:0", dir)
	cmd.Env = append(os.Environ(), "MINIO_ROOT_USER=gerdrtest", "MINIO_ROOT_PASSWORD=gerdrtest-secret", "HOME="+dir)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	st := objstore.Storage{ID: "test", Name: "test", Endpoint: "http://" + addr, Bucket: "test", AccessKey: "gerdrtest", Secret: "gerdrtest-secret"}
	for range 100 {
		// Ask for what the tests ask for: its health page says 200 a moment before it takes a request (503)
		if _, err := objstore.New(st).List(t.Context(), ""); err == nil {
			return st
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("minio did not start")
	return objstore.Storage{}
}
