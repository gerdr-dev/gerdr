//go:build !windows

package portablegit

import (
	"context"
	"errors"
)

func unpack(context.Context, string, string) error { return errors.New("only on Windows") }
