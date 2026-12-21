!macro customInstall
  System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_BIN_DIR", w "$INSTDIR\bin")'
  ${if} $installMode == "all"
    System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_PATH_SCOPE", w "Machine")'
  ${else}
    System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_PATH_SCOPE", w "User")'
  ${endif}
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$$scope = $$env:INKSHINE_PATH_SCOPE; $$dir = ($$env:INKSHINE_BIN_DIR).TrimEnd([char]92); $$pathName = [string][char]80+[char]97+[char]116+[char]104; $$cur = [Environment]::GetEnvironmentVariable($$pathName, $$scope); if (-not $$cur) { $$cur = [string]::Empty }; $$parts = @($$cur -split [char]59 | Where-Object { $$_ -and $$_.TrimEnd([char]92) -ine $$dir }); $$parts += $$dir; [Environment]::SetEnvironmentVariable($$pathName, ($$parts -join [char]59), $$scope)"'
  Pop $0
!macroend

!macro customUnInstall
  System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_BIN_DIR", w "$INSTDIR\bin")'
  ${if} $installMode == "all"
    System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_PATH_SCOPE", w "Machine")'
  ${else}
    System::Call 'Kernel32::SetEnvironmentVariableW(w "INKSHINE_PATH_SCOPE", w "User")'
  ${endif}
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$$scope = $$env:INKSHINE_PATH_SCOPE; $$dir = ($$env:INKSHINE_BIN_DIR).TrimEnd([char]92); $$pathName = [string][char]80+[char]97+[char]116+[char]104; $$cur = [Environment]::GetEnvironmentVariable($$pathName, $$scope); if (-not $$cur) { exit 0 }; $$parts = @($$cur -split [char]59 | Where-Object { $$_ -and $$_.TrimEnd([char]92) -ine $$dir }); [Environment]::SetEnvironmentVariable($$pathName, ($$parts -join [char]59), $$scope)"'
  Pop $0
!macroend
