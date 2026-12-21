# PowerShell fallback: tries python, otherwise a built-in .NET HttpListener static server.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) { $py = Get-Command py -ErrorAction SilentlyContinue }
if ($py) { & $py.Source serve.py; exit }
$port = 8080
$mime = @{ ".html"="text/html"; ".js"="text/javascript"; ".css"="text/css"; ".json"="application/json"; ".png"="image/png"; ".webp"="image/webp"; ".jpg"="image/jpeg"; ".svg"="image/svg+xml" }
$l = New-Object System.Net.HttpListener
while ($true) { try { $l.Prefixes.Clear(); $l.Prefixes.Add("http://localhost:$port/"); $l.Start(); break } catch { $port++ } }
Write-Host "Serving $root at http://localhost:$port/  (Ctrl+C to stop)"
Start-Process "http://localhost:$port/"
while ($l.IsListening) {
  $c = $l.GetContext(); $p = $c.Request.Url.LocalPath; if ($p -eq "/") { $p = "/index.html" }
  $f = Join-Path $root ($p.TrimStart("/") -replace "/", "\")
  if ((Test-Path $f -PathType Leaf) -and ($f.StartsWith($root))) {
    $ext = [IO.Path]::GetExtension($f).ToLower(); $c.Response.ContentType = $(if ($mime[$ext]) { $mime[$ext] } else { "application/octet-stream" })
    $b = [IO.File]::ReadAllBytes($f); $c.Response.OutputStream.Write($b, 0, $b.Length)
  } else { $c.Response.StatusCode = 404 }
  $c.Response.Close()
}
