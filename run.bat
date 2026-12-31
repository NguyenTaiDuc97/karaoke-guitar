@echo off
chcp 65001 >nul
setlocal

cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [LOI] Ban chua chay setup.bat. Hay bam dup setup.bat de cai dat truoc.
    pause
    exit /b 1
)

set "VENV_PY=.venv\Scripts\python.exe"

echo ============================================================
echo   KARAOKE GUITAR - GIAI DOAN 1 ^(KIEM TRA NHAC ^& GUITAR^)
echo ============================================================
echo.
"%VENV_PY%" -m karaoke_guitar check
echo.
echo Keo tha file nhac ^(MP3/WAV/M4A^) vao cua so nay roi bam Enter:
set /p AUDIO_PATH=Duong dan file nhac: 
set AUDIO_PATH=%AUDIO_PATH:"=%

if "%AUDIO_PATH%"=="" (
    echo Khong co file nhac duoc chon. Thoat.
    pause
    exit /b 0
)

echo.
echo Xac nhan ban quyen: Ban co quyen su dung bai hat nay khong? ^(go CO de tiep tuc^)
set /p CONFIRM=Xac nhan ^(CO/KHONG^): 
if /I not "%CONFIRM%"=="CO" (
    echo Da dung lai vi chua xac nhan quyen su dung bai hat.
    pause
    exit /b 0
)

echo.
set /p TRANSPOSE=Doi tong ^(-6 den +6, de trong = 0^): 
if "%TRANSPOSE%"=="" set TRANSPOSE=0

echo.
echo Dang xu ly bai hat... Vui long doi.
"%VENV_PY%" -m karaoke_guitar analyze "%AUDIO_PATH%" --transpose %TRANSPOSE% --confirm-rights

echo.
pause
