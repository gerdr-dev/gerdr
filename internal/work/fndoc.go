package work

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/MoeForge/moejs/syntax"
)

// The bundle has lost the types and comments. Use the original module's byte
// ranges to keep even multiline and nested types as written. The runtime exports
// still decide what is callable if the parser can't read a file or a re-export.
func functionDocs(path string) map[string]Fn {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	src := string(b)
	m, err := syntax.ParseModule(path, src, syntax.Options{TypeScript: filepath.Ext(path) == ".ts"})
	if err != nil {
		return nil
	}
	locals := map[string]Fn{}
	for _, stmt := range m.Body {
		start, _ := stmt.Range()
		if export, ok := stmt.(*syntax.ExportDecl); ok {
			stmt = export.Decl
		}
		var name string
		var f *syntax.Function
		switch d := stmt.(type) {
		case *syntax.FuncDecl:
			name, f = d.Func.Name.Name, d.Func
		case *syntax.VarDecl:
			// A multi-declarator statement could include unrelated initializers.
			if len(d.Decls) == 1 {
				if id, ok := d.Decls[0].Target.(*syntax.Ident); ok {
					name = id.Name
					f, _ = d.Decls[0].Init.(*syntax.Function)
				}
			}
		}
		if f == nil {
			continue
		}
		var end int
		if f.Body != nil {
			end = f.Body.Pos
		} else {
			end, _ = f.ExprBody.Range()
		}
		sig := strings.TrimSpace(src[start:end])
		if f.IsArrow {
			// A concise arrow body may start with a parenthesized expression.
			if i := strings.LastIndex(sig, "=>"); i >= 0 {
				sig = strings.TrimSpace(sig[:i])
			}
		}
		locals[name] = Fn{Line: m.File.Line(start), Description: leadingJSDoc(src[:start]), Signature: strings.TrimPrefix(sig, "export ")}
	}
	docs := map[string]Fn{}
	for _, e := range m.Exports {
		docs[e.Name] = locals[e.Local]
	}
	return docs
}

func leadingJSDoc(before string) string {
	before = strings.TrimRight(before, " \r\n\t")
	if !strings.HasSuffix(before, "*/") {
		return ""
	}
	i := strings.LastIndex(before, "/**")
	if i < 0 || len(before)-i < 5 || strings.Contains(before[i+3:len(before)-2], "*/") {
		return ""
	}
	lines := strings.Split(before[i+3:len(before)-2], "\n")
	for j, line := range lines {
		lines[j] = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}
