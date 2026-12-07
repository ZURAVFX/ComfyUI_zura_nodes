@echo off
setlocal
pushd "%~dp0"
echo SwitchX will use the default WSL distribution for Google's Colab CLI.
where wsl.exe >nul 2>nul
if errorlevel 1 goto missing_wsl
wsl.exe --exec /bin/sh -c "exit 0"
if errorlevel 1 goto missing_wsl

wsl.exe --exec /bin/sh -c "command -v colab >/dev/null || test -x ~/.local/bin/colab"
if not errorlevel 1 goto authenticate
echo Installing google-colab-cli for your WSL user...
wsl.exe --exec /bin/sh -c "if command -v uv >/dev/null; then exec uv tool install --python 3.12 google-colab-cli; fi; if test -x ~/.local/bin/uv; then exec ~/.local/bin/uv tool install --python 3.12 google-colab-cli; fi; exit 77"
if errorlevel 1 goto missing_cli

:authenticate
set "ZURA_COLAB_PY=%~dp0..\..\.venv\Scripts\python.exe"
if exist "%ZURA_COLAB_PY%" goto run_python
set "ZURA_COLAB_PY=%~dp0..\..\..\python_embeded\python.exe"
if exist "%ZURA_COLAB_PY%" goto run_python
set "ZURA_COLAB_PY=python"
:run_python
"%ZURA_COLAB_PY%" "artist_studio\colab_transport.py" setup
set "ZURA_COLAB_RESULT=%ERRORLEVEL%"
goto finish

:missing_wsl
echo Open your existing WSL Linux distribution, then run this helper again.
echo For first-time WSL setup, see https://learn.microsoft.com/windows/wsl/install
set "ZURA_COLAB_RESULT=1"
goto finish

:missing_cli
echo In WSL, install uv from https://docs.astral.sh/uv/getting-started/installation/
echo Then run: uv tool install --python 3.12 google-colab-cli
echo Run this helper again to connect your Google account.
set "ZURA_COLAB_RESULT=1"

:finish
if "%ZURA_COLAB_RESULT%"=="0" echo Open Zura SwitchX and choose Colab connection, then Check connection.
popd
pause
exit /b %ZURA_COLAB_RESULT%
