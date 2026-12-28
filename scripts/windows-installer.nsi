Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
CRCCheck force

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "payload.nsh"

!define Product "BreakthroughTheMirrors"
!define Program "$INSTDIR\App\${Product}.exe"
!define Registration "Software\Microsoft\Windows\CurrentVersion\Uninstall\${Product}"
!define RunKey "Software\Microsoft\Windows\CurrentVersion\Run"
!define StartLink "$SMPROGRAMS\破镜\破镜.lnk"
!define DesktopLink "$DESKTOP\破镜.lnk"
!define AppIcon "${Product}\resources\app.asar.unpacked\electron\app.ico"

Name "破镜 ${ProductVersion}"
OutFile "${OutputName}"
BrandingText "破镜  ${ProductVersion}"
VIProductVersion "${ProductVersion}.0"
VIAddVersionKey /LANG=2052 "ProductName" "破镜"
VIAddVersionKey /LANG=2052 "FileDescription" "破镜安装程序"
VIAddVersionKey /LANG=2052 "CompanyName" "破镜"
VIAddVersionKey /LANG=2052 "LegalCopyright" "© 破镜"
VIAddVersionKey /LANG=2052 "FileVersion" "${ProductVersion}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${ProductVersion}"

!define MUI_ICON "${AppIcon}"
!define MUI_UNICON "${AppIcon}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装破镜 ${ProductVersion}"
!define MUI_WELCOMEPAGE_TEXT "破镜是独立开发的雨课堂第三方客户端。$\r$\n$\r$\n安装前，请先从系统托盘退出已打开的破镜。安装仅适用于当前用户，已有的登录信息和设置会保留。$\r$\n$\r$\n点击“下一步”继续。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_LICENSEPAGE_TEXT_TOP "仅限非商业用途。请阅读《破镜非商业软件许可协议 1.0》。"
!insertmacro MUI_PAGE_LICENSE "license-ui.txt"
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_COMPONENTSPAGE_SMALLDESC
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "${Program}"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "启动破镜"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载将移除安装的程序和对应快捷方式，保留当前用户的登录信息、设置和本地资料。请先从系统托盘退出破镜。"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

; Keep all operations per-user. Never stop another copy of the client.
!macro Init
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "破镜需要 64 位 Windows 10 或更高版本。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0,i 0,w "Local\${Product}.Setup")p.r0 ?e'
  Pop $1
  ${If} $0 P= 0
  ${OrIf} $1 = 183
    MessageBox MB_OK|MB_ICONSTOP "已有安装或卸载程序在运行。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!macro CheckFolder DIR FAIL
  System::Call 'kernel32::GetFileAttributesW(w "${DIR}")i.r0'
  ${If} $0 != -1
    IntOp $0 $0 & 0x410
    IntCmp $0 0x10 +1 ${FAIL} ${FAIL}
  ${EndIf}
!macroend

!macro CheckNotRunning
  System::Call 'kernel32::CreateFileW(w "${Program}",i 0x40000000,i 0,p 0,i 3,i 0,p 0)p.r0'
  ${If} $0 P= -1
    MessageBox MB_OK|MB_ICONSTOP "无法替换程序文件。请先从系统托盘退出破镜，再重试。" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
!macroend

Function .onInit
  !insertmacro Init
  ${If} $INSTDIR == ""
    ReadRegStr $INSTDIR HKCU "${Registration}" "InstallLocation"
    ${If} $INSTDIR == ""
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${Product}"
    ${EndIf}
  ${EndIf}
FunctionEnd

; The shortcut's AppUserModelID must match the Electron process for notifications.
Function CreateLink
  Pop $8
  Pop $9
  IfFileExists "$9" done
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IShellLink::SetPath} $0 '("${Program}")'
    ${IShellLink::SetWorkingDirectory} $0 '("$INSTDIR\App")'
    ${IShellLink::SetDescription} $0 '("破镜")'
    ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r1)'
    ${If} $1 P<> 0
      System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r2'
      System::Call '*(&w32 "site.pojing.desktop")p.r4'
      System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_LPWSTR},,p r4)p.r3'
      ${IPropertyStore::SetValue} $1 '($2,$3)'
      ${IPropertyStore::Commit} $1 ""
      System::Free $2
      System::Free $3
      System::Free $4
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Save} $1 '("$9",1).r2'
      ${If} $2 = 0
        WriteRegDWORD HKCU "${Registration}" "$8" 1
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  done:
FunctionEnd

Function un.RemoveLink
  Pop $8
  Pop $9
  ReadRegDWORD $2 HKCU "${Registration}" "$8"
  StrCmp $2 1 0 done
  IfFileExists "$9" 0 done
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("$9",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
        ${If} $2 = 0
        ${AndIf} $3 == "${Program}"
          ${IShellLink::GetArguments} $0 '(.r4,${NSIS_MAX_STRLEN}).r2'
          ${If} $2 = 0
          ${AndIf} $4 == ""
            Delete "$9"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  done:
FunctionEnd

Var Previous
Var Incoming
Var Backup
Section "破镜" Core
  SectionIn RO
  StrCpy $Previous 0
  StrCpy $0 $INSTDIR 2
  StrCmp $0 "\\" unsafe
  StrLen $0 $INSTDIR
  IntOp $0 $0 + ${MaxFileLength}
  IntCmp $0 230 unsafe +1 unsafe
  !insertmacro CheckFolder "$INSTDIR" unsafe
  ClearErrors
  ReadRegStr $1 HKCU "${Registration}" "InstallLocation"
  ${IfNot} ${Errors}
    StrCmp $1 "$INSTDIR" 0 unsafe
    IfFileExists "$INSTDIR\Uninstall.exe" 0 unsafe
    IfFileExists "${Program}" 0 unsafe
    IfFileExists "$INSTDIR\App\resources\portable" unsafe
    IfFileExists "$INSTDIR\App\Uninstall.exe" unsafe
    !insertmacro CheckApplication "$INSTDIR\App" unsafe
    !insertmacro CheckNotRunning
    ReadRegStr $1 HKCU "${Registration}" "DisplayVersion"
    ${VersionCompare} "$1" "${ProductVersion}" $0
    ${If} $0 = 1
      MessageBox MB_OK|MB_ICONSTOP "已安装较新版本，无法降级。" /SD IDOK
      SetErrorLevel 4
      Abort
    ${EndIf}
    StrCpy $Previous 1
  ${Else}
    ; A new installation may only use an empty directory.
    FindFirst $0 $1 "$INSTDIR\*"
    ${While} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
        FindClose $0
        MessageBox MB_OK|MB_ICONSTOP "所选文件夹不为空。请改用空文件夹，或先移出上次安装遗留的文件。" /SD IDOK
        SetErrorLevel 2
        Abort
      ${EndIf}
      FindNext $0 $1
    ${EndWhile}
    FindClose $0
  ${EndIf}
  ; Do not recycle a previous staging area. If an older version had files
  ; this one does not know, they stay in their backup without blocking repair.
  System::Call 'kernel32::GetCurrentProcessId()i.r2'
  System::Call 'kernel32::GetTickCount()i.r3'
  StrCpy $Backup "$INSTDIR\.old-$2-$3"
  StrCpy $Incoming "$INSTDIR\.new-$2-$3"
  IfFileExists "$Backup" unsafe
  IfFileExists "$Incoming" unsafe
  CreateDirectory "$INSTDIR"
  System::Call 'kernel32::CreateDirectoryW(w "$Incoming",p 0)i.r0'
  StrCmp $0 0 unsafe

  ; Keep the installed copy intact until extraction and uninstaller creation finish.
  ClearErrors
  !insertmacro ExtractApplication "$Incoming"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$Incoming\Uninstall.exe"
  IfErrors discard
  ${If} $Previous = 1
    Rename "$INSTDIR\App" "$Backup"
    IfErrors discard
    Rename "$INSTDIR\Uninstall.exe" "$Backup\Uninstall.exe"
    IfErrors restore
  ${EndIf}
  Rename "$Incoming" "$INSTDIR\App"
  IfErrors restore
  Rename "$INSTDIR\App\Uninstall.exe" "$INSTDIR\Uninstall.exe"
  IfErrors rollback

  WriteRegStr HKCU "${Registration}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${Registration}" "DisplayName" "破镜"
  WriteRegStr HKCU "${Registration}" "Publisher" "破镜"
  WriteRegStr HKCU "${Registration}" "DisplayIcon" '"${Program}",0'
  WriteRegStr HKCU "${Registration}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${Registration}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${Registration}" "NoModify" 1
  WriteRegDWORD HKCU "${Registration}" "NoRepair" 1
  WriteRegDWORD HKCU "${Registration}" "EstimatedSize" ${EstimatedSizeKiB}
  IfErrors regerror
  WriteRegStr HKCU "${Registration}" "DisplayVersion" "${ProductVersion}"
  IfErrors regerror
  ${If} $Previous = 1
    Delete "$Backup\Uninstall.exe"
    !insertmacro RemoveApplication "$Backup"
  ${EndIf}
  SetOutPath "$INSTDIR\App"
  Goto done

  regerror:
    ${If} $Previous = 0
      DeleteRegKey HKCU "${Registration}"
    ${EndIf}
    Delete "$INSTDIR\Uninstall.exe"
  rollback:
    Rename "$INSTDIR\App" "$Incoming"
  restore:
    ${If} $Previous = 1
      Rename "$Backup\Uninstall.exe" "$INSTDIR\Uninstall.exe"
      Rename "$Backup" "$INSTDIR\App"
    ${EndIf}
  discard:
    Delete "$Incoming\Uninstall.exe"
    !insertmacro RemoveApplication "$Incoming"
    MessageBox MB_OK|MB_ICONSTOP "安装未完成。请检查磁盘空间和目录权限后重试。" /SD IDOK
    SetErrorLevel 5
    Abort
  unsafe:
    MessageBox MB_OK|MB_ICONSTOP "请选择本机的空文件夹或原安装目录。请勿选择免安装版目录。" /SD IDOK
    SetErrorLevel 2
    Abort
  done:
SectionEnd

Section "创建开始菜单快捷方式" Menu
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOSTARTMENU" $1
  ${If} ${Errors}
    IfFileExists "$SMPROGRAMS\破镜" existing
    ClearErrors
    CreateDirectory "$SMPROGRAMS\破镜"
    IfErrors existing
    WriteRegDWORD HKCU "${Registration}" "CreatedMenuDirectory" 1
    existing:
    Push "${StartLink}"
    Push "CreatedMenuLink"
    Call CreateLink
  ${EndIf}
SectionEnd

Section "创建桌面快捷方式" Desktop
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NODESKTOP" $1
  ${If} ${Errors}
    Push "${DesktopLink}"
    Push "CreatedDesktopLink"
    Call CreateLink
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${Core} "安装主程序和运行所需的文件。"
  !insertmacro MUI_DESCRIPTION_TEXT ${Menu} "在当前用户的开始菜单中添加破镜。已有同名快捷方式会保留。"
  !insertmacro MUI_DESCRIPTION_TEXT ${Desktop} "在当前用户的桌面上添加破镜。已有同名快捷方式会保留。"
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function un.onInit
  !insertmacro Init
FunctionEnd

Section "Uninstall"
  ReadRegStr $1 HKCU "${Registration}" "InstallLocation"
  StrCmp $1 "$INSTDIR" 0 unsafe
  !insertmacro CheckFolder "$INSTDIR" unsafe
  !insertmacro CheckApplication "$INSTDIR\App" unsafe
  IfFileExists "$INSTDIR\App\resources\portable" unsafe
  IfFileExists "${Program}" 0 shortcuts
  !insertmacro CheckNotRunning
  shortcuts:
  Push "${DesktopLink}"
  Push "CreatedDesktopLink"
  Call un.RemoveLink
  Push "${StartLink}"
  Push "CreatedMenuLink"
  Call un.RemoveLink
  ReadRegDWORD $1 HKCU "${Registration}" "CreatedMenuDirectory"
  ${If} $1 = 1
    RMDir "$SMPROGRAMS\破镜"
  ${EndIf}
  ReadRegStr $0 HKCU "${RunKey}" "${Product}"
  ${If} $0 == '"${Program}" --autostart'
  ${OrIf} $0 == '${Program} --autostart'
    DeleteRegValue HKCU "${RunKey}" "${Product}"
  ${EndIf}
  SetOutPath "$TEMP"
  !insertmacro RemoveApplication "$INSTDIR\App"
  !insertmacro VerifyRemoval "$INSTDIR\App" locked
  DeleteRegKey HKCU "${Registration}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  locked:
    MessageBox MB_OK|MB_ICONSTOP "部分程序文件仍在使用。关闭占用程序后，请重新运行卸载程序。" /SD IDOK
    SetErrorLevel 3
    Abort
  unsafe:
    MessageBox MB_OK|MB_ICONSTOP "该目录与已登记的安装位置不符，已停止卸载。" /SD IDOK
    SetErrorLevel 2
    Abort
  done:
SectionEnd
