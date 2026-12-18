@echo off
chcp 65001 >nul
title VSL Video Generator
cd /d "%~dp0"

echo ================================
echo   VSL Video Generator
echo ================================
echo.

where python >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Python not found. Install from https://www.python.org/downloads/  ("Add to PATH" にチェック)
    pause
    exit /b 1
)
echo [OK] Python

where ffmpeg >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] ffmpeg not found. Put ffmpeg.exe and ffprobe.exe in C:\Windows
    pause
    exit /b 1
)
echo [OK] ffmpeg

python -c "import faster_whisper, pykakasi, fal_client, anthropic, PIL" >nul 2>nul
if %errorlevel% neq 0 (
    echo [SETUP] Installing Python packages (first time only)...
    python -m pip install -q -r video_system\scripts\vsl\requirements.txt
)
echo [OK] Python packages

if exist ".env.vsl" (
    for /f "usebackq tokens=1,* delims==" %%a in (".env.vsl") do set "%%a=%%b"
    echo [OK] .env.vsl
) else (
    echo.
    echo ==== First-time setup: API keys (leave empty to run in mock mode) ====
    set /p FAL_KEY=fal.ai key (FAL_KEY):
    set /p ANTHROPIC_API_KEY=Anthropic key (ANTHROPIC_API_KEY):
    (
        echo FAL_KEY=%FAL_KEY%
        echo ANTHROPIC_API_KEY=%ANTHROPIC_API_KEY%
    ) > .env.vsl
    echo [OK] saved to .env.vsl
)

echo.
echo Projects (video_system\projects\):
set i=0
for /d %%d in (video_system\projects\*) do (
    if exist "%%d\vsl.json" (
        set /a i+=1
        call echo   %%i%% ^) %%~nxd
        call set "PROJ_%%i%%=%%d"
    )
)
set /p SEL=Select number:
call set "PROJ=%%PROJ_%SEL%%%"
if "%PROJ%"=="" (
    echo [ERROR] invalid number
    pause
    exit /b 1
)
set CFG=%PROJ%\vsl.json

for %%e in (wav mp3 m4a) do (
    if exist "%PROJ%\assets\voice.%%e" (
        python -c "import json,sys;p=sys.argv[1];c=json.load(open(p,encoding='utf-8'));c['voice']='assets/voice.%%e';json.dump(c,open(p,'w',encoding='utf-8'),ensure_ascii=False,indent=2)" "%CFG%"
    )
)

echo.
echo   1^) Run everything (plan - align - assets - render)
echo   2^) Dry run with placeholder assets (no API cost)
echo   3^) Re-render only (after fixing telop / SE / BGM)
echo   4^) Re-generate assets (after editing vsl_script.json)
set /p MODE=Select number:
if "%MODE%"=="1" set ARGS=all
if "%MODE%"=="2" set ARGS=all --mock --preview
if "%MODE%"=="3" set ARGS=render
if "%MODE%"=="4" set ARGS=assets
if "%ARGS%"=="" (
    echo [ERROR] invalid number
    pause
    exit /b 1
)

echo.
echo Running: python video_system\scripts\vsl\vsl.py %CFG% %ARGS%
echo ================================
python video_system\scripts\vsl\vsl.py "%CFG%" %ARGS%
echo ================================
if %errorlevel% equ 0 (
    echo [DONE] See %PROJ%\output and %PROJ%\edit_package
    start "" "%PROJ%\output"
) else (
    echo [ERROR] Stopped with an error. Send the last 20 lines of this window to the owner.
)
pause
