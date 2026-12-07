#requires -Version 5
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$templatePath = Join-Path $root 'dsh-bundle\cordis.patch.example.yml'
$targetPath = Join-Path $root 'dsh-bundle\cordis.patch.yml'

if (-not (Test-Path $templatePath)) {
    throw "Template not found: $templatePath"
}

$node = (Get-Command node -ErrorAction Stop).Source
$nodePath = $node -replace '\\', '/'
$rootPath = $root -replace '\\', '/'
$content = Get-Content $templatePath -Raw
$content = $content.Replace('__NODE__', $nodePath).Replace('__FIGMAPILOT_ROOT__', $rootPath)
Set-Content -Path $targetPath -Value $content -Encoding UTF8

Write-Host ''
Write-Host '  FigmaPilot DSH bundle configured' -ForegroundColor Magenta
Write-Host "  Node:   $nodePath" -ForegroundColor DarkGray
Write-Host "  Folder: $rootPath" -ForegroundColor DarkGray
Write-Host ''
Write-Host '  Next: DSH -> Plugins -> Add plugin -> select the dsh-bundle folder.' -ForegroundColor Gray
Write-Host ''
