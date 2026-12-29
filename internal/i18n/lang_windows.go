package i18n

import "golang.org/x/sys/windows"

// windowsLanguage is the display language Windows' own windows are in (zh-CN), "" when it doesn't say.
func windowsLanguage() string {
	l, err := windows.GetUserPreferredUILanguages(windows.MUI_LANGUAGE_NAME)
	if err != nil || len(l) == 0 {
		return ""
	}
	return l[0]
}
