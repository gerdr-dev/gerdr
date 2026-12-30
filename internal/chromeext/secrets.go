package chromeext

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Secrets an agent moves without reading them (`gerdr browser copy-secret`): Gerdr takes a value from one page
// (secret_copy), keeps it in memory under a name, and types it into another where the agent wrote
// {{secret:name}} (fill, type). The agent only ever gets the name and the length, and the value is taken out of any
// text an action returns afterwards (redactor). Not covered: screenshots (a filled-in secret is normally a password
// field, dots there too; the user asked to keep it at that), and other secrets the pages show.
//
// It keeps secrets out of the conversation (and so out of the model provider's logs and the transcript); it is no
// sandbox. An agent set on reading one can (eval that returns it encoded): it drives a page that is signed in as the
// user.

type secret struct {
	value string
	hosts []string // where it may be filled in, said before it was read
	at    time.Time
}

type secretKey struct{ owner, name string }

const (
	// secretTTL: long enough to come back after a person approved something, not for good
	secretTTL = 12 * time.Hour
	// minSecret: shorter values would be taken out of ordinary text everywhere
	minSecret = 8
)

var (
	secretNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
	secretRefRE  = regexp.MustCompile(`\{\{\s*secret:([^{}\s]+)\s*\}\}`)
)

// heldSecrets: every secret that hasn't expired, whoever's (redaction covers them all).
func (b *Bridge) heldSecrets() map[string]string {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := map[string]string{}
	for k, s := range b.secrets {
		if time.Since(s.at) > secretTTL {
			delete(b.secrets, k)
			continue
		}
		out[s.value] = k.name
	}
	return out
}

func (b *Bridge) keepSecret(owner, name, value string, hosts []string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.secrets == nil {
		b.secrets = map[secretKey]secret{}
	}
	b.secrets[secretKey{owner, name}] = secret{value, hosts, time.Now()}
}

// expandSecrets puts the values in for {{secret:name}}, for a page on pageURL. used: there were any.
func (b *Bridge) expandSecrets(owner, s, pageURL string) (out string, used bool, err error) {
	host := hostOf(pageURL)
	b.heldSecrets() // drops the expired
	b.mu.Lock()
	defer b.mu.Unlock()
	out = secretRefRE.ReplaceAllStringFunc(s, func(m string) string {
		used = true
		name := secretRefRE.FindStringSubmatch(m)[1]
		sec, ok := b.secrets[secretKey{owner, name}]
		if !ok {
			err = fmt.Errorf(i18n.S("没有叫 %q 的密钥（保存 12 小时，Gerdr 重启后也会清掉）：重新 copy-secret", "No secret called %q (kept 12 hours, and not across a Gerdr restart): copy-secret it again"), name)
			return ""
		}
		for _, h := range sec.hosts {
			if h == host {
				return sec.value
			}
		}
		err = fmt.Errorf(i18n.S("密钥 %q 只能填到 %s，这个页面是 %s", "The secret %q may only go to %s; this page is %s"), name, strings.Join(sec.hosts, ", "), host)
		return ""
	})
	if err != nil {
		return "", used, err
	}
	return out, used, nil
}

// hostOf: the host (with a port when it has one) of a URL, or of what a person writes for one.
func hostOf(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return ""
	}
	return u.Host
}

// ---------- taking them out of what an agent gets ----------

// redactor finds held secrets in text.
type redactor struct{ parts []secretPart }

type secretPart struct{ text, name string }

func (b *Bridge) redactor() *redactor {
	r := &redactor{}
	for v, name := range b.heldSecrets() {
		// a page collapses line breaks, so a key of several lines is looked for line by line
		for _, line := range strings.Split(v, "\n") {
			line = strings.TrimSpace(line)
			if len(line) < minSecret {
				continue
			}
			r.parts = append(r.parts, secretPart{line, name})
			j, _ := json.Marshal(line)
			if s := string(j[1 : len(j)-1]); s != line {
				r.parts = append(r.parts, secretPart{s, name})
			}
			if s := url.QueryEscape(line); s != line {
				r.parts = append(r.parts, secretPart{s, name})
			}
		}
	}
	return r
}

func (r *redactor) text(s string) string {
	for _, p := range r.parts {
		s = cutPart(s, p)
	}
	return s
}

// cutPart takes p out of s, also where only its beginning is there: snapshot and --max cut long text off.
func cutPart(s string, p secretPart) string {
	head := p.text
	if len(head) > 16 {
		head = head[:12]
	}
	var sb strings.Builder
	for {
		i := strings.Index(s, head)
		if i < 0 {
			sb.WriteString(s)
			return sb.String()
		}
		n := len(head)
		for n < len(p.text) && i+n < len(s) && s[i+n] == p.text[n] {
			n++
		}
		sb.WriteString(s[:i] + "[secret:" + p.name + "]")
		s = s[i+n:]
	}
}

// ---------- the actions ----------

// actSecret runs an action with secrets in mind: puts them in where the agent wrote their names, and takes them out of
// the result.
func (b *Bridge) actSecret(ctx context.Context, t *Tab, action string, a ActArgs) (res *ActResult, err error) {
	switch action {
	case "secret_copy":
		res, err = b.secretCopy(ctx, t, a)
	case "fill", "type":
		res, err = b.fillSecret(ctx, t, action, a)
	default:
		res, err = t.act(ctx, action, a)
	}
	r := b.redactor()
	if err != nil {
		if s := r.text(err.Error()); s != err.Error() {
			err = errors.New(s)
		}
		return nil, err
	}
	res.Text = r.text(res.Text)
	return res, nil
}

func (b *Bridge) secretCopy(ctx context.Context, t *Tab, a ActArgs) (*ActResult, error) {
	if !secretNameRE.MatchString(a.Name) {
		return nil, errors.New(i18n.S("给密钥起个名字（--as，字母、数字、_ . -）", "Name the secret (--as: letters, digits, _ . -)"))
	}
	var hosts []string
	for _, h := range a.For {
		if h = hostOf(h); h != "" {
			hosts = append(hosts, h)
		}
	}
	if len(hosts) == 0 {
		return nil, errors.New(i18n.S("要先说明它会填到哪个网站（--for 主机名，可以几个）", "Say first which site it will go to (--for <host>, several allowed)"))
	}
	if a.Target == "" || strings.Contains(a.Target, ",") {
		return nil, errors.New(i18n.S("要 snapshot 里的 ref", "needs a ref from snapshot"))
	}
	if a.Reveal != "" {
		if _, err := t.click(ctx, ActArgs{Target: a.Reveal}); err != nil {
			return nil, err
		}
	}
	var v string
	deadline := time.Now().Add(5 * time.Second)
	if a.ByButton {
		if err := t.page(ctx, nil, "catchCopy"); err != nil {
			return nil, err
		}
		_, err := t.click(ctx, ActArgs{Target: a.Target})
		for err == nil && v == "" && time.Now().Before(deadline) {
			if err = t.page(ctx, &v, "copied"); v == "" {
				time.Sleep(100 * time.Millisecond)
			}
		}
		_ = t.page(context.WithoutCancel(ctx), nil, "endCopy")
		if err != nil {
			return nil, err
		}
		if v == "" {
			return nil, errors.New(i18n.S("点了按钮，但页面没有复制任何东西", "The button was clicked, but the page copied nothing"))
		}
	} else {
		for {
			if err := t.page(ctx, &v, "value", a.Target); err != nil {
				return nil, err
			}
			// after a reveal the value may take a request to arrive
			if a.Reveal == "" || !masked(v) || time.Now().After(deadline) {
				break
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	v = strings.TrimSpace(v)
	switch {
	case masked(v):
		return nil, errors.New(i18n.S("那里现在是空的或者打着码（••••）：用 --reveal 指定「显示」按钮，或用 --button 点页面的「复制」按钮", "It is empty or masked there (••••): give the Show button with --reveal, or use the page's Copy button with --button"))
	case len(v) < minSecret:
		return nil, fmt.Errorf(i18n.S("只有 %d 个字符，太短，不像密钥", "Only %d characters: too short for a secret"), utf8.RuneCountInString(v))
	case !strings.HasPrefix(v, "-----BEGIN") && strings.ContainsAny(v, " \t\n"):
		return nil, errors.New(i18n.S("那个元素里不只有密钥（有空格或换行）：选更里面、只含密钥的那个", "That element holds more than the secret (there are spaces or line breaks): take the one inside with only the secret"))
	}
	b.keepSecret(a.Owner, a.Name, v, hosts)
	return &ActResult{Text: fmt.Sprintf(i18n.S("已保存，%d 个字符。在 %s 上用 fill <ref> '{{secret:%s}}' 填入", "Kept, %d characters. Put it in on %s with fill <ref> '{{secret:%s}}'"),
		utf8.RuneCountInString(v), strings.Join(hosts, ", "), a.Name)}, nil
}

// masked: nothing there, or dots in place of the value.
func masked(v string) bool {
	return strings.TrimSpace(v) == "" || strings.ContainsAny(v, "•●∙⦁＊") || strings.Contains(v, "***") || strings.Trim(v, "xX.*·-") == ""
}

func (b *Bridge) fillSecret(ctx context.Context, t *Tab, action string, a ActArgs) (*ActResult, error) {
	in := a.Text
	if action == "fill" {
		in = ""
		if a.Value != nil {
			in = *a.Value
		}
	}
	if !secretRefRE.MatchString(in) {
		return t.act(ctx, action, a)
	}
	v, _, err := b.expandSecrets(a.Owner, in, t.url(ctx))
	if err != nil {
		return nil, err
	}
	if action == "type" {
		a.Text = v
		return t.act(ctx, action, a)
	}
	var p struct{ Kind string }
	if err := t.page(ctx, &p, "prepare", a.Target); err != nil {
		return nil, err
	}
	if p.Kind != "text" {
		return nil, errors.New(i18n.S("密钥只能填到文本输入框", "A secret only goes into a text field"))
	}
	a.Value = &v
	res, err := t.act(ctx, action, a)
	if err != nil {
		return nil, err
	}
	// the agent can't look whether it arrived whole, so this does
	var got string
	if err := t.page(ctx, &got, "value", a.Target); err != nil {
		return nil, err
	}
	if strings.TrimSpace(got) != strings.TrimSpace(v) {
		return nil, fmt.Errorf(i18n.S("填进去的和密钥不一致：输入框里是 %d 个字符，应为 %d 个", "The field doesn't hold what was filled in: %d characters there, %d expected"), utf8.RuneCountInString(got), utf8.RuneCountInString(v))
	}
	res.Text += fmt.Sprintf(i18n.S("（%d 个字符，已核对和密钥一致）", " (%d characters, checked: the same as the secret)"), utf8.RuneCountInString(v))
	return res, nil
}
