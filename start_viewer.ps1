# PowerShell fallback for start_viewer.bat
Set-Location $PSScriptRoot
if (Get-Command python -ErrorAction SilentlyContinue) { python serve.py @args } else { py -3 serve.py @args }
