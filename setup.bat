@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo ============================================================
echo   CAI DAT KARAOKE GUITAR (CHAY 1 LAN DUY NHAT)
echo ============================================================
echo.

cd /d "%~dp0"

:: 1. Kiem tra Python 3.11
set "PY_CMD="
py -3.11 --version >nul 2>&1
if %errorlevel%==0 (
    set "PY_CMD=py -3.11"
) else (
    python --version 2>&1 | findstr /R "Python 3\.11\." >nul
    if !errorlevel!==0 (
        set "PY_CMD=python"
    )
)

if "%PY_CMD%"=="" (
    echo [LOI] May chua cai Python 3.11.
    echo Hay tai Python 3.11 tai: https://www.python.org/downloads/release/python-3119/
    echo Luu y: Tich vao o "Add python.exe to PATH" khi cai, sau do chay lai setup.bat.
    pause
    exit /b 1
)

echo [OK] Da tim thay Python 3.11:
%PY_CMD% --version
echo.

:: 2. Tao moi truong ao rieng .venv
if not exist ".venv\Scripts\python.exe" (
    echo [1/5] Dang tao moi truong ao Python 3.11 (.venv)...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [LOI] Khong tao duoc moi truong ao .venv.
        pause
        exit /b 1
    )
) else (
    echo [1/5] Da co san moi truong ao .venv.
)

set "VENV_PY=.venv\Scripts\python.exe"
"%VENV_PY%" -m pip install --upgrade pip==24.3.1

:: 3. Kiem tra card NVIDIA GPU hay CPU
echo.
echo [2/5] Dang kiem tra card do hoa NVIDIA...
nvidia-smi >nul 2>&1
if %errorlevel%==0 (
    echo [OK] Phat hien card NVIDIA. Dang cai PyTorch + torchaudio ban GPU ^(CUDA 12.4^)...
    "%VENV_PY%" -m pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cu124
) else (
    echo [CANH BAO] Khong phat hien card NVIDIA.
    echo Ung dung se chay bang CPU ^(buoc tach nhac se cham hon, khoang vai phut/bai^).
    echo Dang cai PyTorch + torchaudio ban CPU...
    "%VENV_PY%" -m pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cpu
)
if errorlevel 1 (
    echo [LOI] Cai dat PyTorch that bai. Kiem tra ket noi mang va chay lai setup.bat.
    pause
    exit /b 1
)

:: 4. Cai cac thu vien da ghim phien ban
echo.
echo [3/5] Dang cai dat cac thu vien xu ly am thanh ^(da ghim phien ban^)...
"%VENV_PY%" -m pip install -r requirements.txt
if errorlevel 1 (
    echo [LOI] Cai dat thu vien trong requirements.txt that bai.
    pause
    exit /b 1
)

:: 5. Kiem tra FFmpeg va FluidSynth
echo.
echo [4/5] Dang kiem tra FFmpeg va FluidSynth...
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo [THIEU] Chua co FFmpeg. Dang thu cai tu dong bang winget...
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
    if errorlevel 1 (
        echo [LUU Y] Khong tu cai duoc FFmpeg. Hay tai tai https://www.gyan.dev/ffmpeg/builds/ va giai nen vao thu muc tools\ffmpeg\
    )
) else (
    echo [OK] Da co FFmpeg.
)

where fluidsynth >nul 2>&1
if errorlevel 1 (
    echo [THIEU] Chua co FluidSynth.
    echo Hay tai FluidSynth cho Windows tai: https://github.com/FluidSynth/fluidsynth/releases
    echo Giai nen vao thu muc tools\fluidsynth\ sao cho co file tools\fluidsynth\bin\fluidsynth.exe
) else (
    echo [OK] Da co FluidSynth.
)

:: 6. Tai bo tieng guitar FluidR3_GM.sf2 (giay phep MIT)
echo.
echo [5/5] Dang kiem tra bo tieng guitar FluidR3_GM.sf2 ^(giay phep MIT^)...
if not exist "soundfonts\FluidR3_GM.sf2" (
    "%VENV_PY%" scripts\download_soundfont.py
) else (
    echo [OK] Da co san soundfonts\FluidR3_GM.sf2.
)

echo.
echo ============================================================
echo   CAI DAT HOAN TAT! Bam dup run.bat de bat dau su dung.
echo ============================================================
pause
