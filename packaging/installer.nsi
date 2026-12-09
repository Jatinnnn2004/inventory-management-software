!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"

!ifndef APP_NAME
  !define APP_NAME "Krishna Collection"
!endif
!ifndef APP_VERSION
  !define APP_VERSION "1.0.0"
!endif
!ifndef STAGE_DIR
  !define STAGE_DIR "..\dist\stage\krishna-collection"
!endif
!ifndef OUT_EXE
  !define OUT_EXE "..\dist\KrishnaCollection-Setup-${APP_VERSION}.exe"
!endif

Name "${APP_NAME} POS v${APP_VERSION}"
OutFile "${OUT_EXE}"
InstallDir "$PROGRAMFILES64\Krishna Collection"
InstallDirRegKey HKLM "Software\KrishnaCollection" "InstallDir"
RequestExecutionLevel admin
ShowInstDetails show
ShowUninstDetails show

!ifdef ICON_PATH
  !define MUI_ICON "${ICON_PATH}"
  !define MUI_UNICON "${ICON_PATH}"
!endif

Var Dialog
Var PortEdit
Var PortValue
Var DesktopCheck
Var AutoStartCheck
Var LanCheck
Var OptDesktop
Var OptAutoStart
Var OptLan

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom OptionsPageCreate OptionsPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  StrCpy $PortValue "5050"
  StrCpy $OptDesktop "1"
  StrCpy $OptAutoStart "1"
  StrCpy $OptLan "0"

  ; Prevent downgrades against existing registry VersionMajor/Version
  ReadRegStr $0 HKLM "Software\KrishnaCollection" "Version"
  ${If} $0 != ""
    ${VersionCompare} "${APP_VERSION}" "$0" $1
    ${If} $1 == "2"
      MessageBox MB_OK|MB_ICONSTOP "Cannot downgrade from installed v$0 to v${APP_VERSION}. Use rollback in Settings or uninstall first."
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function OptionsPageCreate
  !insertmacro MUI_HEADER_TEXT "Setup Options" "Configure port, startup behaviour, shortcuts, and network access."
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 8u 140u 12u "Server Port (checked free):"
  Pop $0
  ${NSD_CreateText} 145u 6u 70u 14u "$PortValue"
  Pop $PortEdit

  ${NSD_CreateCheckbox} 0 32u 260u 12u "Create Desktop shortcut (${APP_NAME})"
  Pop $DesktopCheck
  ${NSD_SetState} $DesktopCheck ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 50u 260u 12u "Start automatically with Windows (Windows Service)"
  Pop $AutoStartCheck
  ${NSD_SetState} $AutoStartCheck ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 68u 280u 12u "Allow other devices on this network (adds Private Firewall rule)"
  Pop $LanCheck
  ${NSD_SetState} $LanCheck ${BST_UNCHECKED}

  nsDialogs::Show
FunctionEnd

Function OptionsPageLeave
  ${NSD_GetText} $PortEdit $PortValue
  ${NSD_GetState} $DesktopCheck $OptDesktop
  ${NSD_GetState} $AutoStartCheck $OptAutoStart
  ${NSD_GetState} $LanCheck $OptLan

  ; Verify chosen TCP port is free (unless owned by existing KrishnaCollection service being upgraded)
  nsExec::ExecToStack 'powershell.exe -NoProfile -Command "if (Get-NetTCPConnection -LocalPort $PortValue -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }"'
  Pop $0
  ${If} $0 != "0"
    ReadRegStr $1 HKLM "Software\KrishnaCollection" "InstallDir"
    ${If} $1 == ""
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "Port $PortValue appears to be in use. Continue anyway or choose a different port?" IDYES +2
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Install"
  SetShellVarContext all
  StrCpy $R9 "$COMMONAPPDATA\KrishnaCollection"

  ; Create ProgramData directories cleanly without overwriting existing data
  CreateDirectory "$R9"
  CreateDirectory "$R9\data"
  CreateDirectory "$R9\uploads"
  CreateDirectory "$R9\whatsapp-session"
  CreateDirectory "$R9\backups"
  CreateDirectory "$R9\logs"
  CreateDirectory "$R9\versions"

  ; Upgrade in place: stop existing service & take pre-upgrade DB backup if present
  nsExec::ExecToLog 'powershell.exe -NoProfile -Command "if (Get-Service KrishnaCollection -ErrorAction SilentlyContinue) { Stop-Service KrishnaCollection -Force -ErrorAction SilentlyContinue }"'
  ${If} ${FileExists} "$R9\data\krishna_collection.db"
    nsExec::ExecToLog 'powershell.exe -NoProfile -Command "$dt = Get-Date -Format yyyyMMdd-HHmmss; Copy-Item -LiteralPath \"$R9\data\krishna_collection.db\" -Destination \"$R9\backups\kc-pre-upgrade-$dt.db\" -Force"'
  ${EndIf}

  ; Replace application files inside Program Files
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}\*"

  ; Configure WinSW service executable and XML
  CopyFiles /SILENT "$INSTDIR\service\winsw-x64.exe" "$INSTDIR\KrishnaCollectionService.exe"
  CopyFiles /SILENT "$INSTDIR\service\KrishnaCollectionService.xml" "$INSTDIR\KrishnaCollectionService.xml"

  ; Write initial ProgramData config.json if absent (preserving existing JWT secret & settings)
  nsExec::ExecToLog 'powershell.exe -NoProfile -Command "$p = \"$R9\config.json\"; if (-not (Test-Path $p)) { $obj = @{ port = [int]$PortValue; allowLan = (\"$OptLan\" -eq \"1\"); createdAt = (Get-Date).ToString(\"o\") }; $obj | ConvertTo-Json | Set-Content $p -Encoding UTF8 }"'

  ; Install & start Windows service
  nsExec::ExecToLog '"$INSTDIR\KrishnaCollectionService.exe" uninstall'
  nsExec::ExecToLog '"$INSTDIR\KrishnaCollectionService.exe" install'
  ${If} $OptAutoStart == "1"
    nsExec::ExecToLog 'sc.exe config KrishnaCollection start= auto'
  ${Else}
    nsExec::ExecToLog 'sc.exe config KrishnaCollection start= demand'
  ${EndIf}
  nsExec::ExecToLog '"$INSTDIR\KrishnaCollectionService.exe" start'

  ; Optional Windows Firewall rule for Private network
  ${If} $OptLan == "1"
    nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Krishna Collection POS" dir=in action=allow protocol=TCP localport=$PortValue profile=private'
  ${EndIf}

  ; Desktop shortcut
  ${If} $OptDesktop == "1"
    CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\launch.vbs"' "$INSTDIR\client\logo.ico" 0
  ${EndIf}

  ; Start Menu entries
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\launch.vbs"' "$INSTDIR\client\logo.ico" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Restart service.lnk" "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\launcher\restart-service.ps1"'
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Backup now.lnk" "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\launcher\backup-now.ps1"'
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Open data folder.lnk" "explorer.exe" '"$R9"'
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Apply update.lnk" "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\launcher\apply-update.ps1"'
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk" '"$INSTDIR\Uninstall.exe"' ""

  ; Registry & uninstaller metadata
  WriteRegStr HKLM "Software\KrishnaCollection" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\KrishnaCollection" "Version" "${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\KrishnaCollection" "DisplayName" "${APP_NAME} POS"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\KrishnaCollection" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\KrishnaCollection" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  StrCpy $R9 "$COMMONAPPDATA\KrishnaCollection"

  nsExec::ExecToLog '"$INSTDIR\KrishnaCollectionService.exe" stop'
  nsExec::ExecToLog '"$INSTDIR\KrishnaCollectionService.exe" uninstall'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Krishna Collection POS"'

  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"
  RMDir /r "$INSTDIR"

  DeleteRegKey HKLM "Software\KrishnaCollection"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\KrishnaCollection"

  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Uninstall complete. Do you also want to delete shop database, uploads, and backups in $R9? (Recommended: Choose No to keep your data)" IDNO skipDataDelete
    RMDir /r "$R9"
  skipDataDelete:
SectionEnd
