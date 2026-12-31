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
echo   KARAOKE GUITAR - GIAI DOAN 2 ^(XUAT VIDEO KARAOKE MP4^)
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
echo Keo tha file loi bai hat ^(.txt^) - DE TRONG neu muon app tu nghe va ghi loi:
set /p LYRICS_PATH=Duong dan file loi ^(khong bat buoc^): 
set LYRICS_PATH=%LYRICS_PATH:"=%

echo.
set /p SONG_TITLE=Ten bai hat ^(de trong = lay ten file^): 
set /p SONG_AUTHOR=Ten tac gia ^(khong bat buoc^): 
set /p TRANSPOSE=Doi tong ^(-6 den +6, de trong = 0^): 
if "%TRANSPOSE%"=="" set TRANSPOSE=0

echo.
echo Dang xu ly tron luong tu nhac ra video karaoke guitar... Vui long doi.
if "%LYRICS_PATH%"=="" (
    "%VENV_PY%" -m karaoke_guitar build "%AUDIO_PATH%" --title "%SONG_TITLE%" --author "%SONG_AUTHOR%" --transpose %TRANSPOSE% --confirm-rights
) else (
    "%VENV_PY%" -m karaoke_guitar build "%AUDIO_PATH%" --lyrics "%LYRICS_PATH%" --title "%SONG_TITLE%" --author "%SONG_AUTHOR%" --transpose %TRANSPOSE% --confirm-rights
)

echo.
pause
