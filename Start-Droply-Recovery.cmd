@echo off
rem Launch the device identity recovery tool from the Droply checkout.
cd /d "%~dp0"
node scripts\recovery-tool.cjs
pause
