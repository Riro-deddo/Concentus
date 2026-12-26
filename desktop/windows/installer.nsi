; NSIS 3 Unicode, invoked by the desktop packager with VERSION, PAYLOAD and OUTPUT.
; The application profile lives outside the installation tree and is never removed.
Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS all
SetCompressor /SOLID lzma
SetCompressorDictSize 32

; Sign the generated uninstaller before it is embedded in the installer.
!ifdef SIGNTOOL
  !uninstfinalize '"${SIGNTOOL}" sign /sha1 ${SIGNCERT} /fd SHA256 /tr ${TIMESTAMP} /td SHA256 "%1"' = 0
!endif

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "Sections.nsh"
!include "WinVer.nsh"
!include "Win\COM.nsh"
!include "x64.nsh"

!define ROOT "$LOCALAPPDATA\Programs\Concentus"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\Concentus"
!define PROJECT "https://github.com/Riro-deddo/Concentus"

Name "Concentus"
OutFile "${OUTPUT}"
InstallDir "${ROOT}"
BrandingText "Concentus ${VERSION}  ·  Riro-deddo + RS0077"
ShowInstDetails nevershow
ShowUninstDetails nevershow

!define MUI_ICON "${PAYLOAD}\Concentus.ico"
!define MUI_UNICON "${PAYLOAD}\Concentus.ico"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_COMPONENTSPAGE_TEXT_TOP "$(InstallAbout)"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Concentus.exe"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(RemoveAbout)"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString InstallAbout ${LANG_ENGLISH} "Install Concentus for your Windows account. Open it from the Start menu or add a shortcut to your desktop."
LangString InstallAbout ${LANG_SIMPCHINESE} "为当前 Windows 用户安装 Concentus。安装后可从开始菜单打开，也可以在桌面创建快捷方式。"
LangString DesktopLink ${LANG_ENGLISH} "Create a desktop shortcut"
LangString DesktopLink ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString RemoveAbout ${LANG_ENGLISH} "Remove Concentus and its shortcuts? Your local history, presets and settings will be kept."
LangString RemoveAbout ${LANG_SIMPCHINESE} "卸载 Concentus 并移除快捷方式？本机历史记录、常用组合和设置将保留。"
LangString Unsupported ${LANG_ENGLISH} "Concentus requires Windows 10 or later on an x64 PC."
LangString Unsupported ${LANG_SIMPCHINESE} "Concentus 需要运行 Windows 10 或更高版本的 x64 电脑。"
LangString CloseClient ${LANG_ENGLISH} "Wait for active tasks to finish, close Concentus and try again."
LangString CloseClient ${LANG_SIMPCHINESE} "请等待正在执行的任务结束，关闭 Concentus 后再重试。"
LangString UpgradeFailed ${LANG_ENGLISH} "Could not remove the previous installation. Close Concentus and try again."
LangString UpgradeFailed ${LANG_SIMPCHINESE} "无法移除之前的版本。请关闭 Concentus 后重试。"

VIProductVersion "${VERSION}.0"
!macro VersionInfo lang description
  VIAddVersionKey /LANG=${lang} "ProductName" "Concentus"
  VIAddVersionKey /LANG=${lang} "CompanyName" "Riro-deddo"
  VIAddVersionKey /LANG=${lang} "Comments" "Developed by Riro-deddo and RS0077"
  VIAddVersionKey /LANG=${lang} "FileDescription" "${description}"
  VIAddVersionKey /LANG=${lang} "ProductVersion" "${VERSION}"
  VIAddVersionKey /LANG=${lang} "FileVersion" "${VERSION}.0"
  VIAddVersionKey /LANG=${lang} "LegalCopyright" "Copyright © Riro-deddo"
!macroend
!insertmacro VersionInfo ${LANG_ENGLISH} "Concentus Setup"
!insertmacro VersionInfo ${LANG_SIMPCHINESE} "Concentus 安装程序"

; Reserve the same name as the client only while replacing its files.
; Silent operations fail immediately if another instance holds it.
Var clientLock
Var skipStart
!macro LockClient
  retryLock:
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Concentus.Desktop") p.r0 ?e'
    Pop $1
    ${If} $0 P= 0
    ${OrIf} $1 = 183
      ${If} $0 P<> 0
        System::Call 'kernel32::CloseHandle(p r0)'
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseClient)" /SD IDCANCEL IDRETRY retryLock
      SetErrorLevel 2
      Abort
    ${EndIf}
    StrCpy $clientLock $0
!macroend
!macro UnlockClient
  StrCpy $0 $clientLock
  System::Call 'kernel32::CloseHandle(p r0)'
!macroend

; An ownership flag can outlive the original link. Read the stored path
; without resolving, searching for or starting the target. Any failure,
; custom icon, launch arguments or alternate target leave the link intact.
; Input $5 = shortcut path. Output $6 = 1 for a standard link.
!macro CheckShortcut prefix
Function ${prefix}CheckShortcut
  StrCpy $6 0
  System::Call 'kernel32::GetFileAttributesW(w r5) i.r2'
  IntOp $2 $2 & 0x411 ; reparse point, directory, read-only or failed lookup
  ${If} $2 <> 0
    Return
  ${EndIf}
  System::Call 'ole32::CoInitializeEx(p 0, i 2) i.r7'
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P= 0
    Goto done
  ${EndIf}
  ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
  ${If} $1 P= 0
    Goto releaseLink
  ${EndIf}
  ${IPersistFile::Load} $1 '(r5,${STGM_READ}).r2'
  ${IUnknown::Release} $1 ""
  StrCmp $2 0 0 releaseLink
  ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
  StrCmp $2 0 0 releaseLink
  StrCmp $3 "$INSTDIR\Concentus.exe" 0 releaseLink
  ${IShellLink::GetArguments} $0 '(.r3,${NSIS_MAX_STRLEN}).r2'
  StrCmp $2 0 0 releaseLink
  StrCmp $3 "" 0 releaseLink
  ${IShellLink::GetIconLocation} $0 '(.r3,${NSIS_MAX_STRLEN},.r4).r2'
  StrCmp $2 0 0 releaseLink
  StrCmp $4 0 0 releaseLink
  ${If} $3 == ""
  ${OrIf} $3 == "$INSTDIR\Concentus.ico"
  ${OrIf} $3 == "$INSTDIR\Concentus.exe"
    StrCpy $6 1
  ${EndIf}
  releaseLink:
  ${IUnknown::Release} $0 ""
  done:
  ${If} $7 = 0
  ${OrIf} $7 = 1
    System::Call 'ole32::CoUninitialize()'
  ${EndIf}
FunctionEnd
!macroend
!insertmacro CheckShortcut ""
!insertmacro CheckShortcut "un."

!macro RetireShortcut folder key prefix
  ReadRegDWORD $0 HKCU "${ARP}" "${key}"
  ${If} $0 = 1
    StrCpy $5 "${folder}\Concentus.lnk"
    Call ${prefix}CheckShortcut
    !if "${prefix}" == "un."
      ${If} $6 = 1
        Delete "$5"
      ${EndIf}
    !else
      ; Older uninstallers check only this flag. Do not let them delete
      ; a shortcut that no longer belongs to this installation.
      ${If} $6 <> 1
        ClearErrors
        WriteRegDWORD HKCU "${ARP}" "${key}" 0
        ${If} ${Errors}
          SetErrorLevel 2
          Abort
        ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
!macroend

; Do not overwrite a pre-existing, unrelated shortcut.
!macro Shortcut folder key
  ${IfNot} ${FileExists} "${folder}\Concentus.lnk"
    ClearErrors
    CreateShortCut "${folder}\Concentus.lnk" "$INSTDIR\Concentus.exe" "" "$INSTDIR\Concentus.ico" 0
    ${IfNot} ${Errors}
      WriteRegDWORD HKCU "${ARP}" "${key}" 1
      System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x2005, w "${folder}\Concentus.lnk", p 0)'
    ${EndIf}
  ${EndIf}
!macroend

Section "Concentus ${VERSION}" MainSection
  SectionIn RO
  ; The previous uninstaller knows its own hashed assets. Use only the
  ; registered per-user installation, never a command read from the registry.
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
  ${AndIf} ${FileExists} "$INSTDIR\Uninstall.exe"
    retryUpgrade:
    !insertmacro RetireShortcut "$DESKTOP" "DesktopShortcut" ""
    !insertmacro RetireShortcut "$SMPROGRAMS" "StartMenuShortcut" ""
    ClearErrors
    ExecWait '"$INSTDIR\Uninstall.exe" /S _?=$INSTDIR' $1
    ${If} ${Errors}
    ${OrIf} $1 != 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(UpgradeFailed)" /SD IDCANCEL IDRETRY retryUpgrade
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${EndIf}

  !insertmacro LockClient
  SetOutPath "$INSTDIR"
  File "${PAYLOAD}\Concentus.exe"
  File "${PAYLOAD}\Concentus.ico"
  File "${PAYLOAD}\Microsoft.Web.WebView2.Core.dll"
  File "${PAYLOAD}\Microsoft.Web.WebView2.WinForms.dll"
  File "${PAYLOAD}\WebView2Loader.dll"
  File "${PAYLOAD}\LICENSE"
  File "${PAYLOAD}\THIRD_PARTY_NOTICES.md"
  SetOutPath "$INSTDIR\ThirdParty"
  File /r "${PAYLOAD}\ThirdParty\*"
  SetOutPath "$INSTDIR\runtime"
  File /r "${PAYLOAD}\runtime\*"
  SetOutPath "$INSTDIR\app"
  File /r "${PAYLOAD}\app\*"

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${ARP}" "DisplayName" "Concentus"
  WriteRegStr HKCU "${ARP}" "Publisher" "Riro-deddo"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\Concentus.exe,0"
  WriteRegStr HKCU "${ARP}" "URLInfoAbout" "${PROJECT}"
  WriteRegStr HKCU "${ARP}" "URLUpdateInfo" "${PROJECT}/releases/latest"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  SectionGetSize ${MainSection} $0
  WriteRegDWORD HKCU "${ARP}" "EstimatedSize" $0
  ${If} $skipStart != 1
    !insertmacro Shortcut "$SMPROGRAMS" "StartMenuShortcut"
  ${EndIf}
SectionEnd

Section "$(DesktopLink)" DesktopSection
  !insertmacro Shortcut "$DESKTOP" "DesktopShortcut"
SectionEnd

Section -Finish
  !insertmacro UnlockClient
SectionEnd

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONSTOP "$(Unsupported)" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "${ROOT}"
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
    ; Remember user deletions before a possible uninstall. An in-app
    ; update has already moved Uninstall.exe but retains this registration.
    ${IfNot} ${FileExists} "$DESKTOP\Concentus.lnk"
      !insertmacro UnselectSection ${DesktopSection}
    ${EndIf}
    ${IfNot} ${FileExists} "$SMPROGRAMS\Concentus.lnk"
      StrCpy $skipStart 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "${ROOT}"
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $0 != "$INSTDIR"
    SetErrorLevel 2
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
  !insertmacro LockClient
  SetOutPath "$TEMP"
  !insertmacro RetireShortcut "$DESKTOP" "DesktopShortcut" "un."
  !insertmacro RetireShortcut "$SMPROGRAMS" "StartMenuShortcut" "un."

  ; The packager generates exact Delete and non-recursive RMDir commands
  ; for the three subdirectories. The user's own files remain untouched.
  !include /CHARSET=UTF8 "${PAYLOAD}.uninstall.nsh"
  Delete "$INSTDIR\Concentus.exe"
  Delete "$INSTDIR\Concentus.ico"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\THIRD_PARTY_NOTICES.md"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${ARP}"
  !insertmacro UnlockClient
SectionEnd
