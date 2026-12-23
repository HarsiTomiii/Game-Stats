@echo off
title MH Wilds Timeline
cd /d "%~dp0"

rem The game is found through Steam. If the page says "not found", remove "rem " in the next line and set the folder:
rem set "MHWILDS_DIR=D:\SteamLibrary\steamapps\common\MonsterHunterWilds"

if not exist "python\python.exe" (
  echo The files are not complete. Unzip the whole zip file into a folder first, then start this file from there.
  pause
  exit /b 1
)
echo MH Wilds Timeline is running. Keep this window open while you play, it can be minimised.
echo To stop: the Quit button on the page, or close this window.
echo.
"python\python.exe" -I -X utf8 -u server.py --open %*
if errorlevel 1 pause
