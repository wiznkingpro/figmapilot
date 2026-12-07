#requires -Version 5
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host ''
Write-Host '  FigmaPilot' -ForegroundColor Magenta
Write-Host '  AI navigator for Figma Desktop' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  Figma:  Plugins -> Development -> FigmaPilot -> Подключить' -ForegroundColor Gray
Write-Host '  Stop:   Ctrl+C' -ForegroundColor DarkGray
Write-Host ''

node bridge/server.js
