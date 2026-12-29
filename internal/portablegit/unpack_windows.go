package portablegit

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"syscall"
)

// unpack runs the build's self-extractor, which also does Git's own last steps (its post-install.bat). The command
// line is written out because the extractor reads -o"path" itself and doesn't know Go's quoting of a whole argument.
func unpack(ctx context.Context, exe, dst string) error {
	cmd := exec.CommandContext(ctx, exe)
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: fmt.Sprintf(`"%s" -y -o"%s"`, exe, dst)}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%w %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
