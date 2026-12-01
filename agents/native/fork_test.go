package native

import (
	"testing"

	"github.com/gerdr-dev/gerdr/agents/native/llm"
)

// A fork's record has the original's messages and settings, without its /rename title.
func TestStoreFork(t *testing.T) {
	st := store{dir: t.TempDir()}
	src := []entry{
		{T: "meta", Meta: &sessionMeta{Cwd: "/tmp", Model: "m", Title: "原来的名字"}},
		{T: "msg", ID: "u1", Msg: &llm.Message{Role: "user"}},
		{T: "msg", ID: "a1", Msg: &llm.Message{Role: "assistant"}},
	}
	if err := st.rewrite("old", src); err != nil {
		t.Fatal(err)
	}
	id, err := st.fork("old", "", false)
	if err != nil {
		t.Fatal(err)
	}
	es, err := st.load(id)
	if err != nil || len(es) != 3 || es[1].ID != "u1" || es[2].ID != "a1" {
		t.Fatalf("copy: %v %+v", err, es)
	}
	if m := lastMeta(es); m.Title != "" || m.Model != "m" || m.Cwd != "/tmp" {
		t.Fatalf("meta: %+v", m)
	}
	if old, _ := st.load("old"); lastMeta(old).Title != "原来的名字" {
		t.Fatal("the original changed")
	}
	if _, err := st.fork("missing", "", false); err == nil {
		t.Fatal("forked a session that was never written")
	}
	// From a reply the person picked: the copy ends before the next user message; one not there is an error
	if err := st.rewrite("two", append(src, entry{T: "msg", ID: "u2", Msg: &llm.Message{Role: "user"}}, entry{T: "msg", ID: "a2", Msg: &llm.Message{Role: "assistant"}})); err != nil {
		t.Fatal(err)
	}
	id, err = st.fork("two", "u2", true)
	if err != nil {
		t.Fatal(err)
	}
	if es, _ := st.load(id); len(es) != 3 || es[2].ID != "a1" {
		t.Fatalf("exact cut at u2: %+v", es)
	}
	if _, err := st.fork("two", "nope", true); err == nil {
		t.Fatal("exact: a message not in the record was copied whole")
	}
}
