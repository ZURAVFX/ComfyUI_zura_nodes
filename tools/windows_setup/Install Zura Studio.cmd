@echo off
setlocal DisableDelayedExpansion
title Zura Studio setup
set "ZURA_SETUP_ROOT=%~dp0"
set "ZURA_SETUP_FOLDER=%~1"
echo Zura Studio setup
echo.
echo Close ComfyUI. Choose your trusted ComfyUI folder or its Windows portable folder.
echo.
if not exist "%~dp0setup\install_studio.py" (
  echo Extract the entire ZIP first, then open Install Zura Studio again.
  pause
  exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -Command ^
  "$ErrorActionPreference='Stop'; $root=$env:ZURA_SETUP_FOLDER;" ^
  "if (-not $root) { Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Choose your ComfyUI or ComfyUI_windows_portable folder'; $d.ShowNewFolderButton=$false; if ($d.ShowDialog() -ne 'OK') { exit 0 }; $root=$d.SelectedPath };" ^
  "$root=(Get-Item -LiteralPath $root).FullName; if (Test-Path -LiteralPath (Join-Path $root 'ComfyUI\main.py')) { $root=Join-Path $root 'ComfyUI' };" ^
  "if (-not (Test-Path -LiteralPath (Join-Path $root 'custom_nodes') -PathType Container) -or -not (Test-Path -LiteralPath (Join-Path $root 'main.py') -PathType Leaf)) { throw 'Choose the folder containing main.py and custom_nodes. For a separate Desktop data folder use Manager.' };" ^
  "$paths=@('.venv\Scripts\python.exe','venv\Scripts\python.exe','..\python_embeded\python.exe','..\python_embedded\python.exe');" ^
  "$found=@($paths | ForEach-Object { Join-Path $root $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf });" ^
  "if ($found.Count -eq 0) { throw 'No ComfyUI Python found. Use Manager or the manual instructions in the installation guide.' };" ^
  "if ($found.Count -ne 1) { throw 'Multiple Python environments found. Use Manager inside the ComfyUI instance you open.' };" ^
  "$exe=(Get-Item -LiteralPath $found[0]).FullName; $setup=Join-Path $env:ZURA_SETUP_ROOT 'setup\install_studio.py';" ^
  "Write-Host ('ComfyUI Python: '+$exe); if ($env:ZURA_CHECK_ONLY -eq '1') { & $exe -I -B $setup $root --check } else { & $exe -I -B $setup $root }; exit $LASTEXITCODE"
set "result=%errorlevel%"
echo.
pause
exit /b %result%
