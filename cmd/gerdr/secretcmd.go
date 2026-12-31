package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/secretbox"
)

// gerdr secret: secrets an agent uses by name, without reading them (internal/secretbox, docs/dev/SECRETS.md).
func secretCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "secret",
		Short: i18n.S("不看值地使用密钥：请用户填（ask）、交给命令（run）", "Use secrets without seeing them: ask the user for some (ask), give them to a command (run)"),
		Long: i18n.S(`密钥按名字使用，值不进对话。来源有两个：网页上的（gerdr browser copy-secret），或者请用户在对话里的卡片上填（ask）。
用的时候写 {{secret:名字}}：网页用 gerdr browser fill，命令用 gerdr secret run。

  gerdr secret ask "slack=Slack Signing Secret" "translator=translator 的（没有可留空）?" --for console.example.com --for cmd:gh
  gerdr secret run --env GH_TOKEN=slack -- gh api user
  gerdr secret run --stdin slack -- gh auth login --with-token
  gerdr secret run -- gerdr config set llm.providers.x.apiKey '{{secret:slack}}'   # Gerdr 自己的设置，要 --for cmd:gerdr
  gerdr secret allow slack --for cmd:sh   # 已有的密钥要多用一处：用户点一下同意，不用重填

只属于这个对话，保存 12 小时，Gerdr 重启就清掉，只能用在 --for 写的网站和程序上。`,
			`Secrets are used by name, their values never in the conversation. They come from a web page (gerdr browser copy-secret) or
from the user, who fills them in on a card in the chat (ask). {{secret:name}} stands for one: on a page with gerdr browser
fill, in a command with gerdr secret run.

  gerdr secret ask "slack=Slack Signing Secret" "translator=translator's, if it has one?" --for console.example.com --for cmd:gh
  gerdr secret run --env GH_TOKEN=slack -- gh api user
  gerdr secret run --stdin slack -- gh auth login --with-token
  gerdr secret run -- gerdr config set llm.providers.x.apiKey '{{secret:slack}}'   # Gerdr's own settings; needs --for cmd:gerdr
  gerdr secret allow slack --for cmd:sh   # one more place for a secret you have: the user agrees with a click, no refilling

They belong to this conversation, are kept for 12 hours and not across a Gerdr restart, and only go to the sites and
programs in --for.`),
	}
	cmd.AddCommand(secretAskCmd(), secretAllowCmd(), secretRunCmd())
	cmd.AddCommand(&cobra.Command{
		Use: "list", Short: i18n.S("这个对话有哪些密钥（名字、能用在哪，不含值）", "This conversation's secrets (names and where they may go, no values)"), Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			list, err := heldSecrets(c)
			if err != nil {
				return err
			}
			printJSON(list)
			return nil
		},
	}, &cobra.Command{
		Use: "rm <name>", Short: i18n.S("删掉一个", "Forget one"), Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			cl := c.caller()
			return c.do("POST", "/api/secrets/remove", map[string]any{"name": a[0], "project": cl.Project, "from": cl.Session, "term": cl.Term}, nil)
		},
	})
	return cmd
}

type secretField struct {
	Name     string `json:"name"`
	Label    string `json:"label"`
	Optional bool   `json:"optional,omitempty"`
	// Held: Gerdr has it already; the card asks only whether it may go to for as well
	Held bool `json:"held,omitempty"`
}

// secretFields reads name=label arguments; a ? at the end: may be left empty.
func secretFields(args []string) ([]secretField, error) {
	var out []secretField
	seen := map[string]bool{}
	for _, a := range args {
		name, label, _ := strings.Cut(a, "=")
		f := secretField{Name: strings.TrimSpace(name), Label: strings.TrimSpace(label)}
		if l, ok := strings.CutSuffix(f.Label, "?"); ok {
			f.Label, f.Optional = strings.TrimSpace(l), true
		}
		if f.Label == "" {
			f.Label = f.Name
		}
		if err := secretbox.CheckName(f.Name); err != nil {
			return nil, err
		}
		if seen[f.Name] {
			return nil, fmt.Errorf(i18n.S("名字重复：%s", "Two called %s"), f.Name)
		}
		seen[f.Name] = true
		out = append(out, f)
	}
	return out, nil
}

// secretAskCmd prints a card (ui/src/components/chat/ToolCard.tsx draws a tool result {gerdrCard}): the person fills it
// in in the chat, and the server then tells the conversation. It doesn't wait: agents' shells time out in minutes, a
// person may take a day.
func secretAskCmd() *cobra.Command {
	var title, note string
	var uses []string
	cmd := &cobra.Command{
		Use:   "ask <name[=label]>...",
		Short: i18n.S("请用户在对话里的卡片上填密钥（可以几个），你看不到值", "Ask the user for secrets (one or several) on a card in the chat; you don't see the values"),
		Long: i18n.S(`在对话里放一张卡片，每个密钥一个密码输入框。名字=显示给用户看的说明；说明以 ? 结尾表示可以留空。
命令马上返回：说一句为什么要，然后结束这一轮；用户保存后你会收到消息，说填了哪几个。
单独运行这条命令（不要接 | && 等），否则卡片画不出来。`,
			`Puts a card in the chat with a password field for each secret. name=what the user reads; a ? at its end: may be left
empty. It returns at once: say why you need them and end your turn; once the user saves, a message tells you which were filled in.
Run it as a command of its own (no | or &&), or the card can't be drawn.`),
		Example: `  gerdr secret ask "openai=OpenAI API key" --for cmd:gerdr --title "OpenAI key for image generation"`,
		Args:    cobra.MinimumNArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			fields, err := secretFields(args)
			if err != nil {
				return err
			}
			u, err := secretbox.Uses(uses)
			if err != nil {
				return err
			}
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			self := c.selfID()
			if self == "" {
				return errors.New(i18n.S("只能在 Gerdr 的对话里用：卡片画在对话里", "Only inside a Gerdr conversation: the card is drawn in it"))
			}
			if title == "" {
				title = i18n.S("需要你填密钥", "Secrets needed from you")
			}
			printSecretCard("Shown to the user as a card with a password field for each. End your turn; a message tells you when they saved.", title, note, self, u, fields)
			return nil
		},
	}
	cmd.Flags().StringSliceVar(&uses, "for", nil, i18n.S("会用在哪：主机名，或 cmd:<程序>（可以几个），用户在卡片上看得到", "where they will go: hosts, or cmd:<program> (several allowed); the user sees it on the card"))
	cmd.Flags().StringVar(&title, "title", "", i18n.S("卡片标题", "the card's title"))
	cmd.Flags().StringVar(&note, "note", "", i18n.S("卡片正文（Markdown）：在哪能找到它、拿来做什么", "the card's text (Markdown): where to find it, what it is for"))
	_ = cmd.MarkFlagRequired("for")
	return cmd
}

func printSecretCard(tell, title, body, session string, uses []string, fields []secretField) {
	b, _ := json.Marshal(map[string]any{
		"note": tell,
		"gerdrCard": map[string]any{"title": title, "body": body, "tone": "warn", "ref": "secret-" + uuid.NewString(), "kicker": i18n.S("等你", "Needs you"),
			"secrets": map[string]any{"session": session, "for": uses, "fields": fields}},
	})
	fmt.Println(string(b))
}

// secretAllowCmd: --for is guessed before the work is done, and one too narrow used to mean the person finding and
// pasting the key again (2026-12-31).
func secretAllowCmd() *cobra.Command {
	var title, note string
	var uses []string
	cmd := &cobra.Command{
		Use:   "allow <name>...",
		Short: i18n.S("已有的密钥要多用一处：请用户在卡片上点同意，不用重填", "One more place for secrets you have: the user agrees on a card, without filling them in again"),
		Long: i18n.S(`在对话里放一张卡片，写明这些密钥还要用在哪，用户点「同意」就行。命令马上返回：说一句为什么要，然后结束这一轮，
用户同意后你会收到消息。单独运行这条命令（不要接 | && 等），否则卡片画不出来。
cmd:sh 这类能运行任何程序：在 --note 里写清楚要跑什么。`,
			`Puts a card in the chat saying where else these secrets are to go; the user agrees with a click. It returns at once: say why
and end your turn, a message tells you once they agreed. Run it as a command of its own (no | or &&), or the card can't be drawn.
cmd:sh and the like can run anything: say in --note what you will run.`),
		Example: `  gerdr secret allow openai --for cmd:sh --note "to run the test script tools/try.sh"`,
		Args:    cobra.MinimumNArgs(1),
		RunE: func(_ *cobra.Command, names []string) error {
			u, err := secretbox.Uses(uses)
			if err != nil {
				return err
			}
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			self := c.selfID()
			if self == "" {
				return errors.New(i18n.S("只能在 Gerdr 的对话里用：卡片画在对话里", "Only inside a Gerdr conversation: the card is drawn in it"))
			}
			held, err := heldSecrets(c)
			if err != nil {
				return err
			}
			var fields []secretField
			for _, n := range names {
				if !slices.ContainsFunc(held, func(i secretbox.Info) bool { return i.Name == n }) {
					return fmt.Errorf(i18n.S("这个对话没有叫 %q 的密钥：用 gerdr secret ask 请用户填", "This conversation has no secret called %q: ask for it with gerdr secret ask"), n)
				}
				fields = append(fields, secretField{Name: n, Label: n, Held: true})
			}
			if title == "" {
				title = fmt.Sprintf(i18n.S("密钥 %s 还要用在别处，同意吗？", "May the secret %s be used in one more place?"), strings.Join(names, ", "))
			}
			printSecretCard("Shown to the user as a card to agree to. End your turn; a message tells you when they did.", title, note, self, u, fields)
			return nil
		},
	}
	cmd.Flags().StringSliceVar(&uses, "for", nil, i18n.S("还要用在哪：主机名，或 cmd:<程序>（可以几个），用户在卡片上看得到", "where else they will go: hosts, or cmd:<program> (several allowed); the user sees it on the card"))
	cmd.Flags().StringVar(&title, "title", "", i18n.S("卡片标题", "the card's title"))
	cmd.Flags().StringVar(&note, "note", "", i18n.S("卡片正文（Markdown）：拿来做什么", "the card's text (Markdown): what it is for"))
	_ = cmd.MarkFlagRequired("for")
	return cmd
}

func heldSecrets(c *apiClient) ([]secretbox.Info, error) {
	cl := c.caller()
	var out struct {
		List []secretbox.Info `json:"list"`
	}
	err := c.do("GET", "/api/secrets?"+url.Values{"project": {cl.Project}, "from": {cl.Session}, "term": {cl.Term}}.Encode(), nil, &out)
	return out.List, err
}

func secretRunCmd() *cobra.Command {
	var envs []string
	var stdin string
	cmd := &cobra.Command{
		Use:   "run [--env VAR=name]... [--stdin name] -- <command> [args]",
		Short: i18n.S("运行一条命令，把密钥交给它；输出里的密钥会换成 [secret:名字]", "Run a command and give it secrets; where its output has one, [secret:name] is printed"),
		Long: i18n.S(`运行一条命令，把密钥交给它。优先用环境变量（--env，可以几个）或标准输入（--stdin）；参数里也能写 '{{secret:名字}}'，
但运行期间本机的进程列表里看得到，只在命令没有别的方式时用（gerdr 自己的命令除外，它的参数不会露出来）。
要管道、重定向时写成脚本或 sh -c（那样 --for 要写 cmd:sh）。退出码照传。
别用它把密钥写进文件或打印出来：那就等于自己看了。`,
			`Run a command and give it secrets. Prefer the environment (--env, several allowed) or stdin (--stdin); '{{secret:name}}'
in an argument works too, but shows in this computer's process list while it runs: only for a command with no other way
(gerdr's own commands are safe: their arguments don't show it).
For pipes and redirections use a script or sh -c (--for must then say cmd:sh). The exit code is passed on.
Don't use it to write a secret to a file or print it: that is reading it.`),
		Args: cobra.MinimumNArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			code, err := runWithSecrets(args, envs, stdin)
			if err != nil {
				return err
			}
			if code != 0 {
				os.Exit(code)
			}
			return nil
		},
	}
	cmd.Flags().SetInterspersed(false)
	cmd.Flags().StringArrayVar(&envs, "env", nil, i18n.S("环境变量=密钥名字，或带 {{secret:名字}} 的一段文字（可以几个）", "VAR=a secret's name, or text with {{secret:name}} in it (repeatable)"))
	cmd.Flags().StringVar(&stdin, "stdin", "", i18n.S("把这个密钥从标准输入交给命令", "give the command this secret on stdin"))
	return cmd
}

func runWithSecrets(args, envs []string, stdin string) (int, error) {
	names := secretbox.Names(strings.Join(args, "\n"))
	if len(secretbox.Names(args[0])) > 0 {
		return 0, errors.New("the program can't be a secret")
	}
	env := map[string]string{}
	for _, kv := range envs {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || k == "" || v == "" {
			return 0, fmt.Errorf("--env VAR=name, not %q", kv)
		}
		if len(secretbox.Names(v)) == 0 {
			v = "{{secret:" + v + "}}"
		}
		env[k] = v
		names = append(names, secretbox.Names(v)...)
	}
	if stdin != "" {
		names = append(names, stdin)
	}
	if len(names) == 0 {
		return 0, errors.New(i18n.S("没有用到密钥：--env、--stdin，或参数里的 {{secret:名字}}", "No secret used: --env, --stdin, or {{secret:name}} in an argument"))
	}
	c, err := newAPIClient()
	if err != nil {
		return 0, err
	}
	cl := c.caller()
	var got struct {
		Values map[string]string `json:"values"`
	}
	if err := c.do("POST", "/api/secrets/use", map[string]any{"names": names, "command": args[0], "project": cl.Project, "from": cl.Session, "term": cl.Term}, &got); err != nil {
		return 0, err
	}
	return execWithSecrets(args, env, stdin, got.Values, os.Stdout, os.Stderr)
}

// argSecretsEnv carries the values for the {{secret:name}} in the arguments of a gerdr started by `gerdr secret run`:
// Gerdr's settings take a key as an argument (config set, mcp add, addon config), and put in there it was in the
// process list while the command ran.
const argSecretsEnv = "GERDR_ARG_SECRETS"

// isSelf: this program is the one started. By file, not by name: another version may not know argSecretsEnv, and would
// save the text {{secret:name}} as the key.
func isSelf(program string) bool {
	p, err := exec.LookPath(program)
	if err != nil {
		return false
	}
	me, err := os.Executable()
	if err != nil {
		return false
	}
	a, err1 := os.Stat(p)
	b, err2 := os.Stat(me)
	return err1 == nil && err2 == nil && os.SameFile(a, b)
}

// expandOwnArgs is the other end. The variable goes at once, so nothing this process starts gets it.
func expandOwnArgs(args []string) ([]string, error) {
	raw, ok := os.LookupEnv(argSecretsEnv)
	if !ok {
		return args, nil
	}
	_ = os.Unsetenv(argSecretsEnv)
	var values map[string]string
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil, errors.New(argSecretsEnv + " is not readable") // not the error itself: it could quote the value
	}
	out := make([]string, len(args))
	for i, a := range args {
		v, err := secretbox.Expand(a, func(n string) (string, error) {
			if v, ok := values[n]; ok {
				return v, nil
			}
			return "", fmt.Errorf("no secret %q", n)
		})
		if err != nil {
			return nil, err
		}
		out[i] = v
	}
	return out, nil
}

// execWithSecrets runs args with the values in place and their traces taken out of what it prints.
func execWithSecrets(args []string, env map[string]string, stdin string, values map[string]string, stdout, stderr io.Writer) (int, error) {
	get := func(n string) (string, error) {
		if v, ok := values[n]; ok {
			return v, nil
		}
		return "", fmt.Errorf("no secret %q", n)
	}
	full := slices.Clone(args)
	self := isSelf(args[0]) // then expandOwnArgs does it over there
	for i, a := range args {
		if self {
			break
		}
		v, err := secretbox.Expand(a, get)
		if err != nil {
			return 0, err
		}
		full[i] = v
	}
	cmd := exec.Command(full[0], full[1:]...)
	cmd.Env = os.Environ()
	if self {
		b, _ := json.Marshal(values)
		cmd.Env = append(cmd.Env, argSecretsEnv+"="+string(b))
	}
	for k, t := range env {
		v, err := secretbox.Expand(t, get)
		if err != nil {
			return 0, err
		}
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	cmd.Stdin = os.Stdin
	if stdin != "" {
		cmd.Stdin = strings.NewReader(values[stdin] + "\n")
	}
	r := secretbox.NewRedactor(values)
	out, errw := r.Writer(stdout), r.Writer(stderr)
	cmd.Stdout, cmd.Stderr = out, errw
	err := cmd.Run()
	out.Close()
	errw.Close()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return max(ee.ExitCode(), 1), nil // -1: ended by a signal
	}
	if err != nil {
		return 0, errors.New(r.Text(err.Error()))
	}
	return 0, nil
}
