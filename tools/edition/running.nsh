; The App closed before the installer (or the uninstaller) touches a file. Windows locks a running program, and
; installer.nsi removes the old version's folders first, so installing over an open App stopped halfway, at NSIS's own
; "Error opening file for writing", with that version already half gone.
; Closed from here, not by asking: what holds the files can be a program with no window, which nobody can close (a user
; clicked Retry for minutes). Its windows get to close first, which lets the App save and stop its agents; what is still
; there after that is ended. Only programs that run from the App's own folder.
; pack.sh calls these in front of the first line of each section.

!macro CLOSE_APP UN
Function ${UN}CloseApp
  ; in the environment, not in the command: a folder's name can have a quote in it
  System::Call 'kernel32::SetEnvironmentVariable(t "INSTALL_DIR", t "$INSTDIR\")'
  StrCpy $1 3
  close:
    ; Sysnative: the 64-bit PowerShell. The installer is a 32-bit program, and a 32-bit one gets no path for 64-bit
    ; processes, so it found nothing to close
    nsExec::Exec `"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "function own { Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$env:INSTALL_DIR, 'OrdinalIgnoreCase') -and $$_.Id -ne $$PID } }; if (@(own | Where-Object { $$_.CloseMainWindow() }).Count) { for ($$i = 0; $$i -lt 16 -and @(own).Count; $$i++) { Start-Sleep -Milliseconds 500 } }; own | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500"`
    Pop $0
    ; Opening for append is refused while a program runs, and changes nothing when it doesn't
    ClearErrors
    IfFileExists "$INSTDIR\${NAME}.exe" 0 backend
      FileOpen $0 "$INSTDIR\${NAME}.exe" a
      IfErrors held
      FileClose $0
  backend:
    IfFileExists "$INSTDIR\resources\gerdr.exe" 0 closed
      FileOpen $0 "$INSTDIR\resources\gerdr.exe" a
      IfErrors held
      FileClose $0
      Goto closed
  held: ; something else has it for a moment (a virus scanner), or it runs as another user
    IntOp $1 $1 - 1
    Sleep 1000
    IntCmp $1 0 0 0 close
    IfSilent giveup
    System::Call 'kernel32::GetUserDefaultUILanguage() i .r4'
    IntOp $4 $4 & 0x3FF ; the primary language
    IntCmp $4 4 0 english english
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${NAME} 的文件正被其他程序占用，没有改动任何文件。可以重试，或者重启电脑后再来。" IDRETRY retry IDCANCEL giveup
  english:
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Another program is using ${NAME}'s files; nothing was changed. Retry, or restart the computer and try again." IDRETRY retry IDCANCEL giveup
  retry:
    StrCpy $1 3
    Goto close
  giveup:
    SetErrorLevel 2
    Quit
  closed:
    ClearErrors
FunctionEnd
!macroend
!insertmacro CLOSE_APP ""
!insertmacro CLOSE_APP "un."
