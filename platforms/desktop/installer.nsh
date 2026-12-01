; electron-builder's NSIS include (package.json nsis.include).
;
; customCheckAppRunning replaces electron-builder's check for a running app
; before an install or uninstall.  Theirs asks PowerShell for the processes
; whose image is under $INSTDIR, and falls back to tasklist | findstr when
; PowerShell does not answer.  Wine's powershell.exe is a stub that exits 0
; whatever it is given, so there every query says "running" and the
; installer gives up as if the app could not be closed (exit 2).  This asks
; Windows itself, through the System plugin, for the same processes (an
; image under $INSTDIR: the app and its qemu), with no PowerShell to start
; or execution policy to meet.  It first asks the app's windows to close,
; as taskkill without /F does, so the app quits as it does on its own and
; removes its runs' copies of the user's flash (main.mjs, will-quit); what
; is left after 10 s is terminated, as Stop-Process does.

; _pmbUnderInstDir: $5 = 1 when process $2 runs an image under $INSTDIR ($8:
; the length of "$INSTDIR\") other than the uninstaller, whose stub can
; still be there while its copy in %TEMP% runs; uses $3 and $4
!macro _pmbUnderInstDir
  StrCpy $5 0
  ; PROCESS_QUERY_LIMITED_INFORMATION
  System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r2) p .r3'
  ${If} $3 P<> 0
    System::Call 'kernel32::QueryFullProcessImageNameW(p r3, i 0, w .r4, *i ${NSIS_MAX_STRLEN}) i .r5'
    System::Call 'kernel32::CloseHandle(p r3)'
    ${If} $5 <> 0
      StrCpy $5 0
      StrCpy $3 $4 $8
      ; StrCmp: as case-insensitive as the file system
      ${If} $3 == "$INSTDIR\"
      ${AndIf} $4 != "$INSTDIR\${UNINSTALL_FILENAME}"
        StrCpy $5 1
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; pmbAppProcesses KILL COUNT: COUNT (not one of $0-$8) = how many processes
; other than this one run under $INSTDIR; with KILL 1 they are terminated
!macro pmbAppProcesses _KILL _COUNT
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  StrCpy $6 0
  StrLen $8 "$INSTDIR\"
  System::Call 'kernel32::GetCurrentProcessId() i .r7'
  ; TH32CS_SNAPPROCESS
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r0'
  ${If} $0 P<> -1
    ; PROCESSENTRY32W, its dwSize filled in
    System::Call '*(&l4, i, i, p, i, i, i, i, i, &w260) p .r1'
    System::Call 'kernel32::Process32FirstW(p r0, p r1) i .r5'
    ${DoWhile} $5 <> 0
      System::Call '*$1(i, i, i .r2)'
      ${If} $2 <> $7
        !insertmacro _pmbUnderInstDir
        ${If} $5 == 1
          IntOp $6 $6 + 1
          ${If} ${_KILL} == 1
            ; PROCESS_TERMINATE
            System::Call 'kernel32::OpenProcess(i 0x0001, i 0, i r2) p .r3'
            ${If} $3 P<> 0
              System::Call 'kernel32::TerminateProcess(p r3, i 1)'
              System::Call 'kernel32::CloseHandle(p r3)'
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p r0, p r1) i .r5'
    ${Loop}
    System::Free $1
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  StrCpy ${_COUNT} $6
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; WM_CLOSE to each visible top-level window of a process under $INSTDIR
!macro pmbCloseAppWindows
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $8
  StrLen $8 "$INSTDIR\"
  StrCpy $0 0
  ${Do}
    System::Call 'user32::FindWindowExW(p 0, p r0, p 0, p 0) p .r0'
    ${If} $0 P= 0
      ${ExitDo}
    ${EndIf}
    System::Call 'user32::IsWindowVisible(p r0) i .r1'
    ${If} $1 <> 0
      System::Call 'user32::GetWindowThreadProcessId(p r0, *i .r2)'
      !insertmacro _pmbUnderInstDir
      ${If} $5 == 1
        System::Call 'user32::PostMessageW(p r0, i 0x10, p 0, p 0)'
      ${EndIf}
    ${EndIf}
  ${Loop}
  Pop $8
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; electron-builder's _CHECK_APP_RUNNING, step for step: an update lets the
; app quit on its own first, anything else asks (silently: OK); then the
; app is closed, terminated, and after two tries the user is asked to close
; it (silently: cancel)
!macro customCheckAppRunning
  ${If} $EXEFILE != "${APP_EXECUTABLE_FILENAME}"
    ${If} ${isUpdated}
      Sleep 300
    ${EndIf}
    !insertmacro pmbAppProcesses 0 $R0
    ${If} $R0 > 0
      ${If} ${isUpdated}
        Sleep 1000
      ${Else}
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
        Quit
      ${EndIf}
      DetailPrint "$(appClosing)"
      !insertmacro pmbCloseAppWindows
      ${For} $R1 1 20
        Sleep 500
        !insertmacro pmbAppProcesses 0 $R0
        ${If} $R0 == 0
          ${ExitFor}
        ${EndIf}
      ${Next}
      StrCpy $R1 0
      ${DoWhile} $R0 > 0
        !insertmacro pmbAppProcesses 1 $R0
        ; to ensure that files are not "in-use"
        Sleep 500
        !insertmacro pmbAppProcesses 0 $R0
        ${If} $R0 > 0
          IntOp $R1 $R1 + 1
          ${If} $R1 > 1
            MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
            Quit
            StrCpy $R1 0
          ${EndIf}
          DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
          Sleep 2000
        ${EndIf}
      ${Loop}
    ${EndIf}
  ${EndIf}
!macroend

; customUnInstall: what an app that was terminated (above, or by the user)
; left in %TEMP%: its run, probe and link directories, a run's with a copy
; of the user's flash and card.  Only those with bridge.mjs's .owner file,
; as the app's own sweepRuns; the app's processes are gone by now.
;
; Then the copy of the installer electron-builder keeps for its updater
; (%LOCALAPPDATA%\pmb887x-desktop-updater, 111 MB), which nothing uses: the
; app has no updater.  Not in an update, whose new installer may have just
; put it there.  The profile (%APPDATA%) stays, as electron-builder leaves it
!macro customUnInstall
  Push $0
  Push $1
  FindFirst $0 $1 "$TEMP\pmb887x-*"
  ${DoWhile} $1 != ""
    ${If} ${FileExists} "$TEMP\$1\.owner"
      RMDir /r "$TEMP\$1"
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
  !ifdef APP_INSTALLER_STORE_FILE
    ${IfNot} ${isUpdated}
      ; the copy is per user whatever the install's mode, as the installer wrote it
      ${If} $installMode == "all"
        SetShellVarContext current
      ${EndIf}
      ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
      ${If} $0 != ""
      ${AndIf} $0 != "$LOCALAPPDATA"
        RMDir /r "$0"
      ${EndIf}
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
    ${EndIf}
  !endif
  Pop $1
  Pop $0
!macroend
