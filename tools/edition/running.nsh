; Before the installer touches a file: is the App running? Windows locks a running program, and installer.nsi removes
; the old version's folders first, so installing over an open App stopped halfway, at NSIS's own "Error opening file for
; writing", with that version already half gone. The person closes it: its agents may be at work, so it is never killed
; from here. Silent is the App's own update, which waits for the App to exit; what lingers gets 30 seconds, and then the
; old version is left as it is. pack.sh calls this in front of the section's first line.

Function WaitUntilClosed
  ClearErrors
  StrCpy $1 0
  again:
    StrCpy $2 0
    ; Opening for append is refused while the program runs, and changes nothing when it doesn't
    IfFileExists "$INSTDIR\${NAME}.exe" 0 backend
      FileOpen $0 "$INSTDIR\${NAME}.exe" a
      IfErrors 0 +3
        StrCpy $2 1
        Goto backend
      FileClose $0
  backend:
    ClearErrors
    IfFileExists "$INSTDIR\resources\gerdr.exe" 0 checked
      FileOpen $0 "$INSTDIR\resources\gerdr.exe" a
      IfErrors 0 +3
        StrCpy $2 1
        Goto checked
      FileClose $0
  checked:
    ClearErrors
    StrCmp $2 0 closed
    ; Just closed: its programs take a moment to go
    IntCmp $1 0 ask
    IntOp $1 $1 - 1
    Sleep 1000
    Goto again
  ask:
    IfSilent 0 dialog
      StrCmp $3 "waited" giveup
      StrCpy $3 "waited"
      StrCpy $1 30
      Goto again
  dialog:
    System::Call 'kernel32::GetUserDefaultUILanguage() i .r4'
    IntOp $4 $4 & 0x3FF ; the primary language
    IntCmp $4 4 0 english english
      MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "${NAME} 正在运行。请先关闭它的窗口，再点「重试」继续安装。" IDRETRY retry IDCANCEL giveup
  english:
      MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "${NAME} is running. Close its window, then click Retry to go on installing." IDRETRY retry IDCANCEL giveup
  retry:
    StrCpy $1 10
    Goto again
  giveup:
    SetErrorLevel 2
    Quit
  closed:
FunctionEnd
