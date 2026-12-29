package main

import (
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/objstore"
	"github.com/gerdr-dev/gerdr/internal/syncer"
)

// gerdr storage / gerdr sync: folders kept the same as a copy in S3-compatible storage (docs/dev/SYNC.md), what Settings
// → Storage does. `gerdr folder` is the other thing: one folder and one paired computer, by hand.

type syncInfo struct {
	Computer string             `json:"computer"`
	Storages []objstore.Storage `json:"storages"`
	Syncs    []syncer.Status    `json:"syncs"`
}

func (c *apiClient) syncInfo() (syncInfo, error) {
	var out syncInfo
	return out, c.do("GET", "/api/sync", nil, &out)
}

// storageID: by id or name.
func (c *apiClient) storageID(q string) (string, error) {
	in, err := c.syncInfo()
	if err != nil {
		return "", err
	}
	var hit []string
	for _, s := range in.Storages {
		if s.ID == q {
			return s.ID, nil
		}
		if s.Name == q {
			hit = append(hit, s.ID)
		}
	}
	if len(hit) != 1 {
		return "", fmt.Errorf(i18n.S("没有（或不止一个）叫 %q 的存储：gerdr storage list", "No storage (or more than one) called %q: gerdr storage list"), q)
	}
	return hit[0], nil
}

func storageCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "storage",
		Short: i18n.S("对象存储（S3 / R2 / MinIO）：面板和文件夹同步用的地方", "Object storage (S3 / R2 / MinIO): where panels and folders sync to"),
	}
	cmd.AddCommand(&cobra.Command{
		Use: "list", Short: i18n.S("列出（不显示 Secret Key）", "List them (never the secret key)"), Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			in, err := c.syncInfo()
			if err != nil {
				return err
			}
			printJSON(in.Storages)
			return nil
		},
	})
	var st objstore.Storage
	add := &cobra.Command{
		Use:   i18n.S("add <名字>", "add <name>"),
		Short: i18n.S("加一个，Secret Key 从标准输入读；先试读写再保存。同名的就是改它（不给标准输入 = 沿用原来的 Secret Key）", "Add one, its secret key read from stdin; reading and writing is tried before it is saved. An existing name is changed (nothing on stdin = keep its secret key)"),
		Example: `  gerdr storage add home --endpoint http://127.0.0.1:9000 --bucket gerdr --access-key KEY < secret.txt
  gerdr storage add r2 --endpoint https://ACCOUNT.r2.cloudflarestorage.com --region auto --bucket gerdr --access-key KEY < secret.txt
  gerdr storage add aws --endpoint https://s3.us-east-1.amazonaws.com --region us-east-1 --virtual-host --bucket B --access-key KEY < secret.txt`,
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			in, err := c.syncInfo()
			if err != nil {
				return err
			}
			st.Name = args[0]
			for _, s := range in.Storages {
				if s.Name == st.Name {
					st.ID = s.ID
				}
			}
			secret := ""
			if fi, err := os.Stdin.Stat(); err == nil && fi.Mode()&os.ModeCharDevice == 0 {
				b, _ := io.ReadAll(io.LimitReader(os.Stdin, 64<<10))
				secret = strings.TrimSpace(string(b))
			}
			if secret == "" && st.ID == "" {
				return errors.New(i18n.S("从标准输入给 Secret Key（别写在命令行里）", "Give the secret key on stdin (not on the command line)"))
			}
			var out objstore.Storage
			if err := c.do("POST", "/api/sync/storages", map[string]any{"id": st.ID, "name": st.Name, "endpoint": st.Endpoint, "region": st.Region, "bucket": st.Bucket, "prefix": st.Prefix, "virtualHost": st.VirtualHost, "accessKey": st.AccessKey, "secret": secret}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	}
	add.Flags().StringVar(&st.Endpoint, "endpoint", "", i18n.S("地址，不带存储桶", "its address, without the bucket"))
	add.Flags().StringVar(&st.Region, "region", "", "region")
	add.Flags().StringVar(&st.Bucket, "bucket", "", i18n.S("存储桶", "the bucket"))
	add.Flags().StringVar(&st.Prefix, "prefix", "", i18n.S("都放在这个目录下", "keep everything under this folder"))
	add.Flags().StringVar(&st.AccessKey, "access-key", "", "access key id")
	add.Flags().BoolVar(&st.VirtualHost, "virtual-host", false, i18n.S("存储桶写在域名里（AWS）；默认在路径里（MinIO、R2）", "the bucket in the host name (AWS); default: in the path (MinIO, R2)"))
	for _, f := range []string{"endpoint", "bucket", "access-key"} {
		_ = add.MarkFlagRequired(f)
	}
	cmd.AddCommand(add)
	one := func(use, short, method, tail string) *cobra.Command {
		return &cobra.Command{Use: use, Short: short, Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			id, err := c.storageID(args[0])
			if err != nil {
				return err
			}
			var out any
			if err := c.do(method, "/api/sync/storages/"+url.PathEscape(id)+tail, nil, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		}}
	}
	cmd.AddCommand(one("test <storage>", i18n.S("再试一次读写", "Try reading and writing again"), "POST", "/test"))
	cmd.AddCommand(one("rm <storage>", i18n.S("去掉（存储桶里的东西不动；还有同步在用时不让去掉）", "Forget it (what is in the bucket stays; refused while a sync uses it)"), "DELETE", ""))
	return cmd
}

func syncCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "sync",
		Short: i18n.S("文件夹和对象存储自动双向同步，几台电脑用同一个名字就是同一份", "Folders kept in sync with object storage, both ways and by themselves; computers using the same name share them"),
		Long: i18n.S(`文件还是本机的普通文件，改了自动传上去，别的电脑改了自动拿下来。
两台都改了同一个文件：两份都留，后到的那份叫「名字 (电脑名).扩展名」。删除也会同步，别的电脑上的进废纸篓。
一个文件夹一次少了很多文件时先不删别处的（status 里的 held），确认真要删：gerdr sync now <id> --deletes。
面板自己的同步（id 是面板的 key）在面板里开和关；这里能看、暂停、立刻同步。`,
			`The files stay ordinary files here: a change goes up by itself, another computer's comes down.
Changed on two computers: both are kept, the later one as "name (computer).ext". Deletions sync too, into the other computers' Trash.
When a folder loses many files at once they are not deleted elsewhere yet (held in status); if that was meant: gerdr sync now <id> --deletes.
A panel's own sync (its id is the panel's key) is turned on and off in the panel; here you can look at it, pause it, sync now.`),
	}
	post := func(body map[string]any) error {
		c, err := newAPIClient()
		if err != nil {
			return err
		}
		if q, ok := body["storage"].(string); ok {
			if body["storage"], err = c.storageID(q); err != nil {
				return err
			}
		}
		var out any
		if err := c.do("POST", "/api/sync", body, &out); err != nil {
			return err
		}
		printJSON(out)
		return nil
	}
	cmd.AddCommand(&cobra.Command{Use: "status [id]", Aliases: []string{"list"}, Short: i18n.S("各个同步的情况：等着传的、冲突、出错的文件", "How each one stands: what waits, conflicts, files that failed"), Args: cobra.MaximumNArgs(1), RunE: func(_ *cobra.Command, args []string) error {
		c, err := newAPIClient()
		if err != nil {
			return err
		}
		in, err := c.syncInfo()
		if err != nil {
			return err
		}
		if len(args) == 0 {
			printJSON(in.Syncs)
			return nil
		}
		for _, s := range in.Syncs {
			if s.ID == args[0] {
				printJSON(s)
				return nil
			}
		}
		return fmt.Errorf(i18n.S("没有这个同步：%s", "No such sync: %s"), args[0])
	}})
	var storage, name string
	add := &cobra.Command{Use: i18n.S("add <目录>", "add <dir>"), Short: i18n.S("开始同步一个文件夹；另一台用同样的 --name 再 add 一次", "Start syncing a folder; on the other computer add one with the same --name"), Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, args []string) error {
		dir, err := filepath.Abs(args[0])
		if err != nil {
			return err
		}
		return post(map[string]any{"op": "set", "id": name, "name": name, "storage": storage, "roots": map[string]string{"files": dir}})
	}}
	add.Flags().StringVar(&storage, "storage", "", i18n.S("哪个存储（gerdr storage list）", "which storage (gerdr storage list)"))
	add.Flags().StringVar(&name, "name", "", i18n.S("存储里的名字，字母数字；名字相同就是同一份", "its name in the storage, letters and digits; the same name is the same copy"))
	_ = add.MarkFlagRequired("storage")
	_ = add.MarkFlagRequired("name")
	cmd.AddCommand(add)
	var deletes bool
	for _, o := range []struct{ use, op, zh, en string }{
		{"now", "now", "现在就对一遍", "Compare both sides right now"},
		{"pause", "pause", "先停下", "Hold it"},
		{"resume", "resume", "接着同步", "Let it go on"},
		{"rm", "remove", "不再同步；两边的文件都留着", "Stop syncing; the files stay on both sides"},
	} {
		x := &cobra.Command{Use: o.use + " <id>", Short: i18n.S(o.zh, o.en), Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, args []string) error {
			return post(map[string]any{"op": o.op, "id": args[0], "deletes": deletes})
		}}
		if o.op == "now" {
			x.Flags().BoolVar(&deletes, "deletes", false, i18n.S("一次少了很多文件是真的删了：别处也删", "the many files gone at once were really deleted: delete them elsewhere too"))
		}
		cmd.AddCommand(x)
	}
	return cmd
}
