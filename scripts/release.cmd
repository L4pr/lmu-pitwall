@echo off
rem Runs release.ps1 even where PowerShell scripts are blocked by the
rem execution policy. Arguments are passed through, e.g.
rem   scripts\release.cmd -NoBump
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0release.ps1" %*
exit /b %ERRORLEVEL%
