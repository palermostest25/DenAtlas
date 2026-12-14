Unicode true
RequestExecutionLevel user
Name "DenAtlas Beta"
OutFile "DenAtlas-windows-x64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\DenAtlas Beta"
SetCompressor /SOLID lzma
ShowInstDetails show
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section
  IfFileExists "$INSTDIR\*.*" 0 clean
    MessageBox MB_OK "An installation already exists. Uninstall the previous beta before continuing."
    Abort
  clean:
  SetOutPath "$INSTDIR"
  File /r "DenAtlas\*"
  File "LICENSE"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\DenAtlas Beta.lnk" "$INSTDIR\DenAtlas.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DenAtlasBeta" "DisplayName" "DenAtlas Beta"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DenAtlasBeta" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\DenAtlas Beta.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DenAtlasBeta"
  !include "remove-payload.nsh"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
