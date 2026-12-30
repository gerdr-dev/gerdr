package chromeext

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/secretbox"
)

// Secrets an agent moves between pages without reading them (internal/secretbox): secret_copy takes one from a page,
// fill and type put it in for {{secret:name}}, and every action's text has them taken out. Not covered: screenshots
// (a filled-in secret is normally a password field, dots there too; the user asked to keep it at that), and other
// secrets the pages show.

// minSecret: what a page shows that is shorter is hardly the key
const minSecret = 8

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
	r := b.Secrets.Redactor()
	if err != nil {
		if s := r.Text(err.Error()); s != err.Error() {
			err = errors.New(s)
		}
		return nil, err
	}
	res.Text = r.Text(res.Text)
	return res, nil
}

func (b *Bridge) secretCopy(ctx context.Context, t *Tab, a ActArgs) (*ActResult, error) {
	if err := secretbox.CheckName(a.Name); err != nil {
		return nil, err
	}
	uses, err := secretbox.Uses(a.For)
	if err != nil {
		return nil, err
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
	if err := b.Secrets.Keep(a.Owner, a.Name, v, uses); err != nil {
		return nil, err
	}
	return &ActResult{Text: fmt.Sprintf(i18n.S("已保存，%d 个字符，可用在 %s。写 {{secret:%s}} 就是它", "Kept, %d characters, for %s. {{secret:%s}} stands for it"),
		utf8.RuneCountInString(v), strings.Join(uses, ", "), a.Name)}, nil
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
	if len(secretbox.Names(in)) == 0 {
		return t.act(ctx, action, a)
	}
	host := secretbox.Host(t.url(ctx))
	v, err := secretbox.Expand(in, func(name string) (string, error) { return b.Secrets.Get(a.Owner, name, host) })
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
