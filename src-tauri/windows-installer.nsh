; Skydocked was Orbit, and its program was orbit.exe.

; The installer closes only a running skydocked.exe. A running orbit.exe locks the files that the update replaces.
!macro NSIS_HOOK_PREINSTALL
	${If} ${FileExists} "$INSTDIR\orbit.exe"
		!insertmacro CheckIfAppIsRunning "$INSTDIR\orbit.exe" "${PRODUCTNAME}"
	${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
	; A shortcut from before the update has the old app ID, which separates its taskbar button from the window.
	${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
		!insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
	${EndIf}
	${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
		!insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
	${EndIf}

	; The app also corrects this value, but only after someone opens it.
	ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "io.github.l0cky12.Orbit"
	; The old version wrote the path with \\?\ in front of it.
	${If} $0 == '"\\?\$INSTDIR\orbit.exe" --at-login'
	${OrIf} $0 == '"$INSTDIR\orbit.exe" --at-login'
		WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "io.github.l0cky12.Orbit" '"$INSTDIR\${MAINBINARYNAME}.exe" --at-login'
	${EndIf}
!macroend
