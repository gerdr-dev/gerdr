// Command check reads an edition's folder as the App will, for pack.sh: an edition.json that doesn't
// load is an App that doesn't open.
package main

import (
	"fmt"
	"os"

	"github.com/gerdr-dev/gerdr/internal/edition"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: check <absolute path of the edition's folder>")
		os.Exit(2)
	}
	if _, err := edition.Load(os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
