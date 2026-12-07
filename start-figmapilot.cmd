@echo off
cd /d "%~dp0"
title FigmaPilot bridge
echo.
echo   FigmaPilot - AI navigator for Figma Desktop
echo   Open: Figma - Plugins - Development - FigmaPilot - Connect
echo.
node bridge\server.js
pause
