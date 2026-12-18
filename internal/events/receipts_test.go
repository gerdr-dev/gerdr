package events

import (
	"context"
	"testing"
	"time"
)

func TestReceipts(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	// Nobody that answers took it: nothing to wait for
	if r := s.AwaitReceipt(ctx, "x", time.Second); r.State != ReceiptNone {
		t.Fatalf("not expected: %+v", r)
	}
	// Two services took it: done once both answered
	s.Expect("a", []string{"slack", "log"})
	s.Handled("a", "slack", "", []byte(`{"ts":"1"}`))
	if r := s.AwaitReceipt(ctx, "a", 20*time.Millisecond); r.State != ReceiptTimeout {
		t.Fatalf("half answered: %+v", r)
	}
	if r := s.Receipt("a"); r.State != ReceiptPending {
		t.Fatalf("still pending after the wait: %+v", r)
	}
	go func() { time.Sleep(20 * time.Millisecond); s.Handled("a", "log", "", nil) }()
	if r := s.AwaitReceipt(ctx, "a", time.Second); r.State != ReceiptDone {
		t.Fatalf("both answered: %+v", r)
	}
	// The first error settles it; a stranger's answer and a second one change nothing
	s.Expect("b", []string{"slack", "log"})
	s.Handled("b", "mail", "", nil)
	s.Handled("b", "slack", "timed out", nil)
	s.Handled("b", "log", "", nil)
	if r := s.AwaitReceipt(ctx, "b", time.Second); r.State != ReceiptFailed || r.Error != "timed out" || r.By != "slack" {
		t.Fatalf("failed: %+v", r)
	}
	// The context's end stops a wait
	s.Expect("c", []string{"slack"})
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if r := s.AwaitReceipt(cctx, "c", time.Minute); r.State != ReceiptTimeout {
		t.Fatalf("cancelled: %+v", r)
	}
}
