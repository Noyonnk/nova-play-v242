param(
  [int]$Port = 8095,
  [int]$Workers = 12
)

[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
[System.Net.ServicePointManager]::DefaultConnectionLimit = 128
[System.Net.ServicePointManager]::Expect100Continue = $false

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$Http = New-Object System.Net.HttpListener
$Http.Prefixes.Add("http://localhost:$Port/")
$Http.Prefixes.Add("http://127.0.0.1:$Port/")
$Http.Start()
Write-Host "NOVA PLAY v158 WORKING-SOURCE-FIRST AUTO-STREAM server ($Workers parallel workers) running at http://localhost:$Port/" -ForegroundColor Red

$WorkerScript = {
  param($Http, $Root)

  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
  [System.Net.ServicePointManager]::DefaultConnectionLimit = 128
  [System.Net.ServicePointManager]::Expect100Continue = $false

  $UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

  $MimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".mjs"         = "application/javascript; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".m3u"         = "audio/x-mpegurl; charset=utf-8"
    ".m3u8"        = "application/vnd.apple.mpegurl; charset=utf-8"
    ".vtt"         = "text/vtt; charset=utf-8"
    ".png"         = "image/png"
    ".jpg"         = "image/jpeg"
    ".jpeg"        = "image/jpeg"
    ".webp"        = "image/webp"
    ".svg"         = "image/svg+xml"
    ".ico"         = "image/x-icon"
  }

  $RestrictedHeaders = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($rh in @("Connection", "Keep-Alive", "Proxy-Connection", "Host", "Content-Length", "Transfer-Encoding", "Expect", "Date", "If-Modified-Since", "Range", "Upgrade", "Content-Type")) {
    [void]$RestrictedHeaders.Add($rh)
  }

  function Invoke-FastHttpGet {
    param(
      [string]$Url,
      [string]$Referer = "",
      [string]$Origin = "",
      [hashtable]$ExtraHeaders = $null,
      [int]$TimeoutMs = 8500
    )
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = "GET"
    $req.UserAgent = $UA
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    $req.AutomaticDecompression = [System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate
    if (-not [string]::IsNullOrWhiteSpace($Referer)) {
      try { $req.Referer = $Referer } catch {}
    }
    if (-not [string]::IsNullOrWhiteSpace($Origin)) {
      try { $req.Headers["Origin"] = $Origin } catch {}
    }
    if ($ExtraHeaders) {
      foreach ($k in $ExtraHeaders.Keys) {
        $kTrim = ([string]$k).Trim()
        $val = ([string]$ExtraHeaders[$k]).Trim()
        if ([string]::IsNullOrWhiteSpace($kTrim) -or [string]::IsNullOrWhiteSpace($val)) { continue }
        if ($kTrim -ieq "Referer") { try { $req.Referer = $val } catch {} }
        elseif ($kTrim -ieq "User-Agent") { try { $req.UserAgent = $val } catch {} }
        elseif ($kTrim -ieq "Accept") { try { $req.Accept = $val } catch {} }
        elseif (-not $RestrictedHeaders.Contains($kTrim)) {
          try { $req.Headers[$kTrim] = $val } catch {}
        }
      }
    }
    $resp = $req.GetResponse()
    try {
      $ms = New-Object System.IO.MemoryStream
      $resp.GetResponseStream().CopyTo($ms)
      return @{
        StatusCode  = [int]$resp.StatusCode
        ContentType = [string]$resp.ContentType
        FinalUri    = $resp.ResponseUri.AbsoluteUri
        Bytes       = $ms.ToArray()
      }
    } finally {
      $resp.Close()
    }
  }

  function Resolve-AbsoluteUrl {
    param([string]$BaseUrl, [string]$RelOrAbs)
    $trimmed = ($RelOrAbs -replace "^\s+|\s+$", "")
    if ([string]::IsNullOrWhiteSpace($trimmed)) { return "" }
    if ($trimmed -match '^https?://') { return $trimmed }
    $baseUri = [System.Uri]$BaseUrl
    if ($trimmed.StartsWith("//")) { return "$($baseUri.Scheme):$trimmed" }
    return (New-Object System.Uri($baseUri, $trimmed)).AbsoluteUri
  }

  function Convert-M3u8ForProxy {
    param(
      [string]$M3u8Text,
      [string]$BaseUrl,
      [string]$RefererUrl,
      [string]$HeadersJson = "",
      [bool]$ProxyAllSegments = $false
    )
    $encRef = [System.Uri]::EscapeDataString($RefererUrl)
    $hdrParam = if ([string]::IsNullOrWhiteSpace($HeadersJson)) { "" } else { "&headers=$([System.Uri]::EscapeDataString($HeadersJson))" }
    $segFlag = if ($ProxyAllSegments) { "&segs=1" } else { "" }

    $cleanText = $M3u8Text.TrimStart([char]0xFEFF)
    $lines = $cleanText -split "\r?\n"
    $outLines = New-Object System.Collections.Generic.List[string]

    foreach ($line in $lines) {
      $trim = $line.Trim()
      if ([string]::IsNullOrWhiteSpace($trim)) {
        $outLines.Add("")
        continue
      }

      if ($trim.StartsWith("#")) {
        $rewrittenTag = [regex]::Replace($line, 'URI="([^"]+)"', {
          param($m)
          $rawTarget = $m.Groups[1].Value
          $absTarget = Resolve-AbsoluteUrl -BaseUrl $BaseUrl -RelOrAbs $rawTarget
          if ([string]::IsNullOrWhiteSpace($absTarget)) { return $m.Value }
          $encTarget = [System.Uri]::EscapeDataString($absTarget)
          return "URI=`"/api/hls-proxy?url=$encTarget&ref=$encRef$hdrParam$segFlag`""
        })
        $outLines.Add($rewrittenTag)
        continue
      }

      $absLineUrl = Resolve-AbsoluteUrl -BaseUrl $BaseUrl -RelOrAbs $trim
      if ([string]::IsNullOrWhiteSpace($absLineUrl)) {
        $outLines.Add($line)
        continue
      }

      # Direct CORS-enabled CDN video segments stream straight to browser at full speed
      $isDirectCorsCdnSeg = (-not $ProxyAllSegments) -and ($absLineUrl -match '(vix-content\.net/|tiktokcdn\.com/|\.workers\.dev/)') -and ($absLineUrl -notmatch '\.m3u8(\?|$)|/playlist/')
      if ($isDirectCorsCdnSeg) {
        $outLines.Add($absLineUrl)
      } else {
        $encUrl = [System.Uri]::EscapeDataString($absLineUrl)
        $outLines.Add("/api/hls-proxy?url=$encUrl&ref=$encRef$hdrParam$segFlag")
      }
    }

    return ($outLines -join "`n")
  }

  function Parse-QueryParams {
    param([System.Uri]$Uri)
    $map = @{}
    $q = $Uri.Query
    if ([string]::IsNullOrWhiteSpace($q)) { return $map }
    foreach ($pair in ($q.TrimStart('?') -split '&')) {
      if ([string]::IsNullOrWhiteSpace($pair)) { continue }
      $kv = $pair -split '=', 2
      $k = [System.Uri]::UnescapeDataString($kv[0].Replace('+', ' '))
      $v = if ($kv.Length -gt 1) { [System.Uri]::UnescapeDataString($kv[1].Replace('+', ' ')) } else { "" }
      $map[$k] = $v
    }
    return $map
  }

  while ($Http.IsListening) {
    $Ctx = $null
    try {
      $Ctx = $Http.GetContext()
    } catch {
      break
    }
    if (-not $Ctx) { continue }

    $Req = $Ctx.Request
    $Res = $Ctx.Response
    try {
      $Res.Headers.Add("Access-Control-Allow-Origin", "*")
      $Res.Headers.Add("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
      $Res.Headers.Add("Access-Control-Allow-Headers", "*")
      $Res.Headers.Add("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type")
      $Res.Headers.Add("Cache-Control", "no-store, no-cache, must-revalidate")

      if ($Req.HttpMethod -eq "OPTIONS") {
        $Res.StatusCode = 204
        $Res.ContentLength64 = 0
        continue
      }

      $RawPath = [System.Uri]::UnescapeDataString($Req.Url.AbsolutePath)
      $RawRel = $RawPath.Trim('/')

      # ==================== 1. DIRECT MULTI-AUDIO MASTER HLS RESOLVER (VIXSRC) ====================
      if ($RawRel -eq "api/vixsrc-hls") {
        $qp = Parse-QueryParams -Uri $Req.Url
        $mType = if ($qp["type"] -eq "tv") { "tv" } else { "movie" }
        $tmdbId = $qp["id"]
        $season = if ($qp["s"]) { $qp["s"] } else { "1" }
        $episode = if ($qp["e"]) { $qp["e"] } else { "1" }

        if ([string]::IsNullOrWhiteSpace($tmdbId)) {
          $Res.StatusCode = 400
          $errB = [System.Text.Encoding]::UTF8.GetBytes('{"error":"Missing tmdb id"}')
          $Res.ContentType = "application/json; charset=utf-8"
          $Res.ContentLength64 = $errB.Length
          $Res.OutputStream.Write($errB, 0, $errB.Length)
          continue
        }

        try {
          $pageUrl = if ($mType -eq "tv") { "https://vixsrc.to/tv/$tmdbId/$season/$episode" } else { "https://vixsrc.to/movie/$tmdbId" }
          $apiUrl  = if ($mType -eq "tv") { "https://vixsrc.to/api/tv/$tmdbId/$season/$episode" } else { "https://vixsrc.to/api/movie/$tmdbId" }

          $apiResp = Invoke-FastHttpGet -Url $apiUrl -Referer $pageUrl -Origin "https://vixsrc.to" -TimeoutMs 6500
          $apiJson = [System.Text.Encoding]::UTF8.GetString($apiResp.Bytes) | ConvertFrom-Json
          if (-not $apiJson -or -not $apiJson.src) {
            throw "VixSrc returned empty src"
          }

          $embedUrl = Resolve-AbsoluteUrl -BaseUrl "https://vixsrc.to/" -RelOrAbs ([string]$apiJson.src)
          $embResp = Invoke-FastHttpGet -Url $embedUrl -Referer $pageUrl -Origin "https://vixsrc.to" -TimeoutMs 6500
          $embHtml = [System.Text.Encoding]::UTF8.GetString($embResp.Bytes)

          $tok = ([regex]::Match($embHtml, "'token'\s*:\s*'([^']+)'")).Groups[1].Value
          $exp = ([regex]::Match($embHtml, "'expires'\s*:\s*'([^']+)'")).Groups[1].Value
          $basePl = ([regex]::Match($embHtml, "url\s*:\s*'([^']+)'")).Groups[1].Value
          if ([string]::IsNullOrWhiteSpace($tok) -or [string]::IsNullOrWhiteSpace($basePl)) {
            throw "Could not extract masterPlaylist token from embed"
          }

          $canFhd = $embHtml -match 'window\.canPlayFHD\s*=\s*true'
          $hParam = if ($canFhd) { "&h=1" } else { "" }
          $sep = if ($basePl.Contains("?")) { "&" } else { "?" }
          $masterUrl = "${basePl}${sep}cf=1&token=${tok}&expires=${exp}${hParam}&lang=en"

          $mResp = Invoke-FastHttpGet -Url $masterUrl -Referer $embedUrl -Origin "https://vixsrc.to" -TimeoutMs 7000
          $mText = [System.Text.Encoding]::UTF8.GetString($mResp.Bytes).TrimStart([char]0xFEFF)
          if ($mText -notmatch '#EXTM3U') {
            throw "Upstream playlist was not valid M3U8"
          }

          $rewritten = Convert-M3u8ForProxy -M3u8Text $mText -BaseUrl $mResp.FinalUri -RefererUrl $embedUrl -ProxyAllSegments $false
          $outBytes = [System.Text.Encoding]::UTF8.GetBytes($rewritten)
          $Res.StatusCode = 200
          $Res.ContentType = "application/vnd.apple.mpegurl; charset=utf-8"
          $Res.ContentLength64 = $outBytes.Length
          if ($Req.HttpMethod -ne "HEAD") {
            $Res.OutputStream.Write($outBytes, 0, $outBytes.Length)
          }
        } catch {
          $Res.StatusCode = 404
          $msg = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
          $errB = [System.Text.Encoding]::UTF8.GetBytes($msg)
          $Res.ContentType = "application/json; charset=utf-8"
          $Res.ContentLength64 = $errB.Length
          if ($Req.HttpMethod -ne "HEAD") {
            $Res.OutputStream.Write($errB, 0, $errB.Length)
          }
        }
        continue
      }

      # ==================== 2. UNIVERSAL HLS PLAYLIST / AES-KEY / SUBTITLE / SEGMENT PROXY ====================
      if ($RawRel -eq "api/hls-proxy") {
        $qp = Parse-QueryParams -Uri $Req.Url
        $targetUrl = $qp["url"]
        $refUrl = if ($qp["ref"]) { $qp["ref"] } else { "" }
        $headersJson = if ($qp["headers"]) { $qp["headers"] } else { "" }
        $proxySegs = ($qp["segs"] -eq "1")

        if ([string]::IsNullOrWhiteSpace($targetUrl) -or $targetUrl -notmatch '^https?://') {
          $Res.StatusCode = 400
          $errB = [System.Text.Encoding]::UTF8.GetBytes("Invalid target url")
          $Res.ContentType = "text/plain; charset=utf-8"
          $Res.ContentLength64 = $errB.Length
          $Res.OutputStream.Write($errB, 0, $errB.Length)
          continue
        }

        try {
          $extraHdrs = @{}
          if (-not [string]::IsNullOrWhiteSpace($headersJson)) {
            try {
              $parsedObj = $headersJson | ConvertFrom-Json
              foreach ($prop in $parsedObj.PSObject.Properties) {
                $extraHdrs[$prop.Name] = [string]$prop.Value
              }
            } catch {}
          }

          if ([string]::IsNullOrWhiteSpace($refUrl) -and $extraHdrs.ContainsKey("Referer")) {
            $refUrl = [string]$extraHdrs["Referer"]
          }

          $originUrl = ""
          if (-not [string]::IsNullOrWhiteSpace($refUrl)) {
            try {
              $ru = [System.Uri]$refUrl
              $originUrl = "$($ru.Scheme)://$($ru.Authority)"
            } catch {}
          }

          $up = Invoke-FastHttpGet -Url $targetUrl -Referer $refUrl -Origin $originUrl -ExtraHeaders $extraHdrs -TimeoutMs 10000
          $bytes = $up.Bytes
          $ct = [string]$up.ContentType

          # Robust M3U8 detection (supports UTF-8 BOM & whitespace)
          $isM3u8Payload = $false
          if ($bytes.Length -ge 7 -and $bytes.Length -lt 2097152) {
            $headProbe = [System.Text.Encoding]::UTF8.GetString($bytes, 0, [Math]::Min($bytes.Length, 64)).TrimStart([char]0xFEFF, ' ', "`t", "`r", "`n")
            if ($headProbe.StartsWith("#EXTM3U")) {
              $isM3u8Payload = $true
            }
          }

          if ($isM3u8Payload) {
            $rawM3u8 = [System.Text.Encoding]::UTF8.GetString($bytes)
            $effRef = if (-not [string]::IsNullOrWhiteSpace($refUrl)) { $refUrl } else { $up.FinalUri }
            $rewritten = Convert-M3u8ForProxy -M3u8Text $rawM3u8 -BaseUrl $up.FinalUri -RefererUrl $effRef -HeadersJson $headersJson -ProxyAllSegments $proxySegs
            $outBytes = [System.Text.Encoding]::UTF8.GetBytes($rewritten)
            $Res.StatusCode = 200
            $Res.ContentType = "application/vnd.apple.mpegurl; charset=utf-8"
            $Res.ContentLength64 = $outBytes.Length
            if ($Req.HttpMethod -ne "HEAD") {
              $Res.OutputStream.Write($outBytes, 0, $outBytes.Length)
            }
          } else {
            $Res.StatusCode = 200
            $Res.ContentType = if (-not [string]::IsNullOrWhiteSpace($ct)) { $ct } else { "application/octet-stream" }
            $Res.ContentLength64 = $bytes.Length
            if ($Req.HttpMethod -ne "HEAD") {
              $Res.OutputStream.Write($bytes, 0, $bytes.Length)
            }
          }
        } catch {
          $Res.StatusCode = 502
          $errB = [System.Text.Encoding]::UTF8.GetBytes("Upstream proxy error: $($_.Exception.Message)")
          $Res.ContentType = "text/plain; charset=utf-8"
          $Res.ContentLength64 = $errB.Length
          if ($Req.HttpMethod -ne "HEAD") {
            $Res.OutputStream.Write($errB, 0, $errB.Length)
          }
        }
        continue
      }

      # ==================== 2B. STREAMING BYTE-RANGE MEDIA PROXY (MP4 / MKV / WEBM WITH REFERER) ====================
      if ($RawRel -eq "api/media-proxy") {
        $qp = Parse-QueryParams -Uri $Req.Url
        $targetUrl = $qp["url"]
        $refUrl = if ($qp["ref"]) { $qp["ref"] } else { "" }

        if ([string]::IsNullOrWhiteSpace($targetUrl) -or $targetUrl -notmatch '^https?://') {
          $Res.StatusCode = 400
          $errB = [System.Text.Encoding]::UTF8.GetBytes("Invalid media url")
          $Res.ContentType = "text/plain; charset=utf-8"
          $Res.ContentLength64 = $errB.Length
          $Res.OutputStream.Write($errB, 0, $errB.Length)
          continue
        }

        $upResp = $null
        try {
          $upReq = [System.Net.HttpWebRequest]::Create($targetUrl)
          $upReq.Method = $Req.HttpMethod
          $upReq.UserAgent = $UA
          $upReq.Timeout = 12000
          $upReq.ReadWriteTimeout = 25000
          if (-not [string]::IsNullOrWhiteSpace($refUrl)) {
            $upReq.Referer = $refUrl
            try {
              $ru = [System.Uri]$refUrl
              $upReq.Headers["Origin"] = "$($ru.Scheme)://$($ru.Authority)"
            } catch {}
          }

          $rangeHdr = $Req.Headers["Range"]
          $maxChunk = [int64]4194304 # 4 MB chunk window for fast concurrent seeking
          if (-not [string]::IsNullOrWhiteSpace($rangeHdr) -and $rangeHdr -match 'bytes=(\d+)-(\d*)') {
            $rStart = [int64]$Matches[1]
            if (-not [string]::IsNullOrWhiteSpace($Matches[2])) {
              $rEnd = [int64]$Matches[2]
              if (($rEnd - $rStart) -gt $maxChunk) { $rEnd = $rStart + $maxChunk - 1 }
              $upReq.AddRange($rStart, $rEnd)
            } else {
              $upReq.AddRange($rStart, ($rStart + $maxChunk - 1))
            }
          } elseif ($Req.HttpMethod -eq "GET") {
            $upReq.AddRange([int64]0, ($maxChunk - 1))
          }

          $upResp = $upReq.GetResponse()
          $Res.StatusCode = [int]$upResp.StatusCode
          $upCt = [string]$upResp.ContentType
          # Preserve Matroska/WebM Content-Type so Chrome uses Matroska/WebM demuxer instead of crashing MP4 ISO-BMFF demuxer!
          if ($targetUrl -match '\.mkv(\?|$)' -or $upCt -match 'matroska') {
            $upCt = "video/x-matroska"
          } elseif ($targetUrl -match '\.webm(\?|$)' -or $upCt -match 'webm') {
            $upCt = "video/webm"
          } elseif ([string]::IsNullOrWhiteSpace($upCt) -or $upCt -match 'octet-stream') {
            $upCt = "video/mp4"
          }
          $Res.ContentType = $upCt
          $Res.Headers["Accept-Ranges"] = "bytes"
          $cr = $upResp.Headers["Content-Range"]
          if (-not [string]::IsNullOrWhiteSpace($cr)) {
            $Res.Headers["Content-Range"] = $cr
          }
          if ($upResp.ContentLength -ge 0) {
            $Res.ContentLength64 = $upResp.ContentLength
          }

          if ($Req.HttpMethod -ne "HEAD") {
            $inStream = $upResp.GetResponseStream()
            $buf = New-Object byte[] 65536
            while (($readCount = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {
              $Res.OutputStream.Write($buf, 0, $readCount)
            }
          }
        } catch {
          try { $Res.StatusCode = 502 } catch {}
        } finally {
          if ($upResp) { try { $upResp.Close() } catch {} }
        }
        continue
      }

      # ==================== 3. STATIC ASSETS & CLEAN SLUG ROUTES ====================
      $RelPath = if ([string]::IsNullOrWhiteSpace($RawRel)) { "index.html" } else { $RawRel }
      $InjectBase = $false

      if ($RawRel -match '^watch/[^/]+$') {
        $RelPath = "details.html"
        $InjectBase = $true
      } elseif ($RawRel -match '^actor/[^/]+$') {
        $RelPath = "actor.html"
        $InjectBase = $true
      } elseif ($RawRel -match '^(watch|actor)/assets/(.+)$') {
        $RelPath = "assets/$($Matches[2])"
      }

      $WinRel = $RelPath.Replace('/', '\')
      $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $WinRel))

      if ($FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -and -not (Test-Path -LiteralPath $FullPath -PathType Leaf) -and -not [System.IO.Path]::HasExtension($FullPath)) {
        $HtmlCand = "$FullPath.html"
        if (Test-Path -LiteralPath $HtmlCand -PathType Leaf) {
          $FullPath = $HtmlCand
        }
      }

      if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $FullPath -PathType Leaf)) {
        $Res.StatusCode = 404
        $Body = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
        $Res.ContentType = "text/plain; charset=utf-8"
        $Res.ContentLength64 = $Body.Length
        $Res.OutputStream.Write($Body, 0, $Body.Length)
      } else {
        $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
        $Res.StatusCode = 200
        $Res.ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }

        if ($InjectBase -and $Ext -eq ".html") {
          $HtmlText = [System.IO.File]::ReadAllText($FullPath, [System.Text.Encoding]::UTF8)
          if ($HtmlText -notmatch '<base ') {
            $HtmlText = $HtmlText -replace '<head([^>]*)>', '<head$1><base href="/">'
          }
          $Body = [System.Text.Encoding]::UTF8.GetBytes($HtmlText)
        } else {
          $Body = [System.IO.File]::ReadAllBytes($FullPath)
        }

        $Res.ContentLength64 = $Body.Length
        if ($Req.HttpMethod -ne "HEAD") {
          $Res.OutputStream.Write($Body, 0, $Body.Length)
        }
      }
    } catch {
      # Ignore client abort
    } finally {
      try { $Res.OutputStream.Close() } catch {}
    }
  }
}

$Pool = [runspacefactory]::CreateRunspacePool(4, [Math]::Max(4, $Workers))
$Pool.Open()
$Jobs = New-Object System.Collections.Generic.List[object]

try {
  for ($i = 0; $i -lt $Workers; $i++) {
    $ps = [powershell]::Create().AddScript($WorkerScript).AddArgument($Http).AddArgument($Root)
    $ps.RunspacePool = $Pool
    $handle = $ps.BeginInvoke()
    $Jobs.Add(@{ Ps = $ps; Handle = $handle })
  }

  while ($Http.IsListening) {
    Start-Sleep -Milliseconds 500
  }
} finally {
  try { $Http.Stop() } catch {}
  try { $Http.Close() } catch {}
  foreach ($j in $Jobs) {
    try { $j.Ps.Dispose() } catch {}
  }
  try { $Pool.Close(); $Pool.Dispose() } catch {}
}
