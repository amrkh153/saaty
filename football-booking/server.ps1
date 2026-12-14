# Saaty Backend Server (PowerShell + .NET TcpListener + JSON DB)
param(
    [int]$Port = 8000
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Web.Extensions

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataFile = Join-Path $RootDir "data.json"
$Serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$Serializer.MaxJsonLength = 10485760

$OPEN_HOUR = 16
$CLOSE_HOUR = 24
$PRICE = 200
$DEPOSIT_AMOUNT = 100
$AUTO_BLOCK_THRESHOLD = 3
$MAX_USERS = 200
$MAX_BOOKINGS = 1000

# In-memory session store: token -> @{ role = "admin"|"user"; userId = "..." }
$Sessions = @{}

function Get-Hash([string]$Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes("saaty_salt_2026:" + $Text)
    $hash = $sha.ComputeHash($bytes)
    return ([BitConverter]::ToString($hash)).Replace("-", "").ToLower()
}

function New-Token {
    $bytes = New-Object byte[] 24
    $rng = [System.Security.Cryptography.RNGCryptoServiceProvider]::new()
    $rng.GetBytes($bytes)
    return ([BitConverter]::ToString($bytes)).Replace("-", "").ToLower()
}

function New-Id {
    return [Guid]::NewGuid().ToString("N").Substring(0, 12)
}

function Load-Db {
    if (-not (Test-Path $DataFile)) {
        $fresh = @{
            admin = $null
            settings = @{
                allowSelfSignup = $true
                autoBlockOnCancels = $true
            }
            users = @()
            bookings = @()
        }
        Save-Db $fresh
        return $fresh
    }
    $raw = [System.IO.File]::ReadAllText($DataFile, [System.Text.Encoding]::UTF8)
    $db = $Serializer.DeserializeObject($raw)
    if ($null -eq $db["users"]) { $db["users"] = @() }
    if ($null -eq $db["bookings"]) { $db["bookings"] = @() }
    if ($null -eq $db["settings"]) {
        $db["settings"] = @{ allowSelfSignup = $true; autoBlockOnCancels = $true }
    }
    # Ensure collections behave as ArrayList for easy add/remove
    $db["users"] = [System.Collections.ArrayList]@($db["users"])
    $db["bookings"] = [System.Collections.ArrayList]@($db["bookings"])
    return $db
}

function Save-Db($Db) {
    $plain = @{
        admin = $Db["admin"]
        settings = $Db["settings"]
        users = @($Db["users"])
        bookings = @($Db["bookings"])
    }
    $json = $Serializer.Serialize($plain)
    $tmp = "$DataFile.tmp"
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -Force $tmp $DataFile
}

$Db = Load-Db

function Is-ValidPhone([string]$Phone) {
    return $Phone -match '^01[0125][0-9]{8}$'
}

function Is-ValidDateInt([int]$DateInt) {
    $y = [Math]::Floor($DateInt / 10000)
    $m = [Math]::Floor(($DateInt / 100) % 100)
    $d = $DateInt % 100
    if ($y -lt 2026 -or $y -gt 2030 -or $m -lt 1 -or $m -gt 12) { return $false }
    $maxD = 31
    if ($m -in @(4, 6, 9, 11)) { $maxD = 30 }
    elseif ($m -eq 2) {
        if (($y % 4 -eq 0 -and $y % 100 -ne 0) -or ($y % 400 -eq 0)) { $maxD = 29 } else { $maxD = 28 }
    }
    return ($d -ge 1 -and $d -le $maxD)
}

function Find-UserByName([string]$Name) {
    $t = $Name.Trim().ToLower()
    foreach ($u in $Db["users"]) {
        if ($u["name"].ToLower() -eq $t) { return $u }
    }
    return $null
}

function Find-UserById([string]$Id) {
    foreach ($u in $Db["users"]) {
        if ($u["id"] -eq $Id) { return $u }
    }
    return $null
}

function Find-Booking([int]$DateInt, [int]$Hour) {
    for ($i = 0; $i -lt $Db["bookings"].Count; $i++) {
        $b = $Db["bookings"][$i]
        if ([int]$b["date"] -eq $DateInt -and [int]$b["hour"] -eq $Hour) {
            return $i
        }
    }
    return -1
}

function Sort-Bookings {
    $arr = @($Db["bookings"]) | Sort-Object { [int]$_["date"] }, { [int]$_["hour"] }
    $Db["bookings"] = [System.Collections.ArrayList]@($arr)
}

function Get-Session($Headers) {
    $auth = $Headers["authorization"]
    if ([string]::IsNullOrEmpty($auth)) { return $null }
    if ($auth.StartsWith("Bearer ", [StringComparison]::OrdinalIgnoreCase)) {
        $tok = $auth.Substring(7).Trim()
        if ($Sessions.ContainsKey($tok)) {
            $sess = $Sessions[$tok]
            $sess["token"] = $tok
            return $sess
        }
    }
    return $null
}

function Send-Response($Stream, [int]$StatusCode, [string]$StatusText, [string]$ContentType, [byte[]]$BodyBytes) {
    $header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
              "Content-Type: $ContentType`r`n" +
              "Content-Length: $($BodyBytes.Length)`r`n" +
              "Cache-Control: no-store`r`n" +
              "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($BodyBytes.Length -gt 0) {
        $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
    $Stream.Flush()
}

function Send-Json($Stream, [int]$StatusCode, $Obj) {
    $json = $Serializer.Serialize($Obj)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $text = if ($StatusCode -eq 200) { "OK" } elseif ($StatusCode -eq 400) { "Bad Request" } elseif ($StatusCode -eq 401) { "Unauthorized" } elseif ($StatusCode -eq 403) { "Forbidden" } elseif ($StatusCode -eq 404) { "Not Found" } else { "Error" }
    Send-Response $Stream $StatusCode $text "application/json; charset=utf-8" $bytes
}

function Read-HttpRequest($Stream) {
    $buf = New-Object byte[] 65536
    $ms = New-Object System.IO.MemoryStream
    $headerEnd = -1
    $delimiter = [byte[]]@(13, 10, 13, 10)

    while ($headerEnd -eq -1) {
        $read = $Stream.Read($buf, 0, $buf.Length)
        if ($read -le 0) { return $null }
        $ms.Write($buf, 0, $read)
        $arr = $ms.ToArray()
        for ($i = 0; $i -le $arr.Length - 4; $i++) {
            if ($arr[$i] -eq 13 -and $arr[$i+1] -eq 10 -and $arr[$i+2] -eq 13 -and $arr[$i+3] -eq 10) {
                $headerEnd = $i
                break
            }
        }
        if ($ms.Length -gt 131072) { return $null }
    }

    $allBytes = $ms.ToArray()
    $headerText = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
    $lines = $headerText -split "`r`n"
    $firstParts = $lines[0] -split " "
    if ($firstParts.Length -lt 2) { return $null }

    $method = $firstParts[0].ToUpper()
    $rawUrl = $firstParts[1]
    $headers = @{}
    for ($i = 1; $i -lt $lines.Length; $i++) {
        $colon = $lines[$i].IndexOf(":")
        if ($colon -gt 0) {
            $k = $lines[$i].Substring(0, $colon).Trim().ToLower()
            $v = $lines[$i].Substring($colon + 1).Trim()
            $headers[$k] = $v
        }
    }

    $contentLength = 0
    if ($headers.ContainsKey("content-length")) {
        [int]::TryParse($headers["content-length"], [ref]$contentLength) | Out-Null
    }

    $bodyStart = $headerEnd + 4
    $bodyStream = New-Object System.IO.MemoryStream
    $already = $allBytes.Length - $bodyStart
    if ($already -gt 0) {
        $bodyStream.Write($allBytes, $bodyStart, $already)
    }
    while ($bodyStream.Length -lt $contentLength) {
        $need = [Math]::Min($buf.Length, $contentLength - $bodyStream.Length)
        $read = $Stream.Read($buf, 0, $need)
        if ($read -le 0) { break }
        $bodyStream.Write($buf, 0, $read)
    }

    $bodyText = ""
    if ($contentLength -gt 0 -and $bodyStream.Length -gt 0) {
        $bodyText = [System.Text.Encoding]::UTF8.GetString($bodyStream.ToArray(), 0, [Math]::Min($contentLength, $bodyStream.Length))
    }

    $path = $rawUrl
    $query = @{}
    $qIdx = $rawUrl.IndexOf("?")
    if ($qIdx -ge 0) {
        $path = $rawUrl.Substring(0, $qIdx)
        $qs = $rawUrl.Substring($qIdx + 1) -split "&"
        foreach ($pair in $qs) {
            $kv = $pair -split "=", 2
            if ($kv.Length -ge 1 -and $kv[0] -ne "") {
                $val = if ($kv.Length -eq 2) { [Uri]::UnescapeDataString($kv[1]) } else { "" }
                $query[$kv[0]] = $val
            }
        }
    }

    return @{
        method = $method
        path = $path
        query = $query
        headers = $headers
        bodyText = $bodyText
    }
}

function Parse-JsonBody($Req) {
    if ([string]::IsNullOrWhiteSpace($Req["bodyText"])) { return @{} }
    return $Serializer.DeserializeObject($Req["bodyText"])
}

function Handle-Api($Req, $Stream) {
    $method = $Req["method"]
    $path = $Req["path"]
    $sess = Get-Session $Req["headers"]

    # 1) Bootstrap
    if ($method -eq "GET" -and $path -eq "/api/bootstrap") {
        $userOut = $null
        if ($null -ne $sess) {
            if ($sess["role"] -eq "admin" -and $null -ne $Db["admin"]) {
                $userOut = @{ role = "admin"; name = $Db["admin"]["name"]; phone = $Db["admin"]["phone"] }
            } elseif ($sess["role"] -eq "user") {
                $u = Find-UserById $sess["userId"]
                if ($null -ne $u -and -not [bool]$u["blocked"]) {
                    $userOut = @{ role = "user"; id = $u["id"]; name = $u["name"]; phone = $u["phone"]; cancelCount = [int]$u["cancelCount"]; blocked = [bool]$u["blocked"] }
                } else {
                    $Sessions.Remove($sess["token"])
                }
            }
        }
        Send-Json $Stream 200 @{
            needsSetup = ($null -eq $Db["admin"])
            settings = $Db["settings"]
            currentUser = $userOut
        }
        return
    }

    # 2) Initial Admin Setup
    if ($method -eq "POST" -and $path -eq "/api/setup") {
        if ($null -ne $Db["admin"]) {
            Send-Json $Stream 400 @{ error = "حساب الإدارة مُعد بالفعل." }
            return
        }
        $b = Parse-JsonBody $Req
        $name = ([string]$b["name"]).Trim()
        $phone = ([string]$b["phone"]).Trim()
        $pass = [string]$b["pass"]
        if ($name -match '\s' -or $name.Length -lt 3) { Send-Json $Stream 400 @{ error = "اسم مستخدم الإدارة يجب أن يكون 3 أحرف على الأقل بدون مسافات." }; return }
        if (-not (Is-ValidPhone $phone)) { Send-Json $Stream 400 @{ error = "رقم موبايل الإدارة غير صحيح (11 رقم يبدأ بـ 01)." }; return }
        if ($pass.Length -lt 6) { Send-Json $Stream 400 @{ error = "كلمة مرور الإدارة يجب أن تكون 6 أحرف على الأقل." }; return }

        $Db["admin"] = @{ name = $name; phone = $phone; passHash = (Get-Hash $pass) }
        Save-Db $Db
        $tok = New-Token
        $Sessions[$tok] = @{ role = "admin"; userId = "admin" }
        Send-Json $Stream 200 @{
            token = $tok
            user = @{ role = "admin"; name = $name; phone = $phone }
        }
        return
    }

    # 3) Login
    if ($method -eq "POST" -and $path -eq "/api/login") {
        if ($null -eq $Db["admin"]) { Send-Json $Stream 400 @{ error = "يرجى إعداد حساب الإدارة أولاً." }; return }
        $b = Parse-JsonBody $Req
        $name = ([string]$b["name"]).Trim()
        $passHash = Get-Hash ([string]$b["pass"])

        if ($Db["admin"]["name"].ToLower() -eq $name.ToLower()) {
            if ($Db["admin"]["passHash"] -ne $passHash) { Send-Json $Stream 401 @{ error = "اسم المستخدم أو كلمة المرور غير صحيحة." }; return }
            $tok = New-Token
            $Sessions[$tok] = @{ role = "admin"; userId = "admin" }
            Send-Json $Stream 200 @{
                token = $tok
                user = @{ role = "admin"; name = $Db["admin"]["name"]; phone = $Db["admin"]["phone"] }
            }
            return
        }

        $u = Find-UserByName $name
        if ($null -eq $u -or $u["passHash"] -ne $passHash) {
            Send-Json $Stream 401 @{ error = "اسم المستخدم أو كلمة المرور غير صحيحة." }
            return
        }
        if ([bool]$u["blocked"]) {
            Send-Json $Stream 403 @{ error = "هذا الحساب محظور بواسطة إدارة الملعب. يرجى التواصل مع صاحب الملعب." }
            return
        }

        $tok = New-Token
        $Sessions[$tok] = @{ role = "user"; userId = $u["id"] }
        Send-Json $Stream 200 @{
            token = $tok
            user = @{ role = "user"; id = $u["id"]; name = $u["name"]; phone = $u["phone"]; cancelCount = [int]$u["cancelCount"]; blocked = $false }
        }
        return
    }

    # 4) Self Signup
    if ($method -eq "POST" -and $path -eq "/api/signup") {
        if (-not [bool]$Db["settings"]["allowSelfSignup"]) { Send-Json $Stream 403 @{ error = "التسجيل الذاتي مغلق حالياً من قبل الإدارة." }; return }
        if ($Db["users"].Count -ge $MAX_USERS) { Send-Json $Stream 400 @{ error = "تم الوصول للحد الأقصى للمستخدمين." }; return }

        $b = Parse-JsonBody $Req
        $name = ([string]$b["name"]).Trim()
        $phone = ([string]$b["phone"]).Trim()
        $pass = [string]$b["pass"]

        if ($name -match '\s' -or $name.Length -lt 3) { Send-Json $Stream 400 @{ error = "اسم المستخدم يجب أن يكون 3 أحرف على الأقل بدون مسافات." }; return }
        if (($null -ne $Db["admin"] -and $Db["admin"]["name"].ToLower() -eq $name.ToLower()) -or ($null -ne (Find-UserByName $name))) {
            Send-Json $Stream 400 @{ error = "اسم المستخدم هذا غير متاح." }; return
        }
        if (-not (Is-ValidPhone $phone)) { Send-Json $Stream 400 @{ error = "رقم الموبايل غير صحيح (11 رقم يبدأ بـ 01)." }; return }
        if ($pass.Length -lt 4) { Send-Json $Stream 400 @{ error = "كلمة المرور يجب أن تكون 4 أحرف على الأقل." }; return }

        $newUser = @{
            id = (New-Id)
            name = $name
            phone = $phone
            passHash = (Get-Hash $pass)
            cancelCount = 0
            blocked = $false
        }
        [void]$Db["users"].Add($newUser)
        Save-Db $Db
        Send-Json $Stream 200 @{ ok = $true }
        return
    }

    # 5) Logout
    if ($method -eq "POST" -and $path -eq "/api/logout") {
        if ($null -ne $sess) { $Sessions.Remove($sess["token"]) }
        Send-Json $Stream 200 @{ ok = $true }
        return
    }

    # --- Protected Endpoints ---
    if ($null -eq $sess) {
        Send-Json $Stream 401 @{ error = "انتهت الجلسة، يرجى تسجيل الدخول." }
        return
    }

    # Player endpoints
    if ($sess["role"] -eq "user") {
        $me = Find-UserById $sess["userId"]
        if ($null -eq $me -or [bool]$me["blocked"]) {
            $Sessions.Remove($sess["token"])
            Send-Json $Stream 403 @{ error = "هذا الحساب محظور." }
            return
        }

        if ($method -eq "GET" -and $path -eq "/api/schedule") {
            $dateInt = 0
            if (-not [int]::TryParse([string]$Req["query"]["date"], [ref]$dateInt) -or -not (Is-ValidDateInt $dateInt)) {
                Send-Json $Stream 400 @{ error = "تاريخ غير صحيح." }; return
            }
            $slots = @()
            for ($h = $OPEN_HOUR; $h -lt $CLOSE_HOUR; $h++) {
                $idx = Find-Booking $dateInt $h
                if ($idx -eq -1) {
                    $slots += @{ hour = $h; state = "free" }
                } else {
                    $bk = $Db["bookings"][$idx]
                    if ($bk["userId"] -eq $me["id"]) {
                        $slots += @{
                            hour = $h; state = "mine"; status = $bk["status"]
                            paidAmount = [int]$bk["paidAmount"]; remainingAmount = [int]$bk["remainingAmount"]
                        }
                    } else {
                        $slots += @{ hour = $h; state = "booked"; status = $bk["status"] }
                    }
                }
            }
            Send-Json $Stream 200 @{
                date = $dateInt
                slots = $slots
                payDestinations = @{
                    wallet = $Db["admin"]["phone"]
                    instapay = ($Db["admin"]["name"] + "@instapay")
                }
            }
            return
        }

        if ($method -eq "GET" -and $path -eq "/api/my-bookings") {
            Sort-Bookings
            $mine = @()
            foreach ($bk in $Db["bookings"]) {
                if ($bk["userId"] -eq $me["id"]) { $mine += $bk }
            }
            Send-Json $Stream 200 @{
                bookings = $mine
                user = @{ name = $me["name"]; phone = $me["phone"]; cancelCount = [int]$me["cancelCount"]; blocked = [bool]$me["blocked"] }
            }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/bookings") {
            if ($Db["bookings"].Count -ge $MAX_BOOKINGS) { Send-Json $Stream 400 @{ error = "وصل النظام للحد الأقصى من الحجوزات." }; return }
            $b = Parse-JsonBody $Req
            $dateInt = [int]$b["date"]
            $hour = [int]$b["hour"]
            $payPlan = [string]$b["payPlan"]
            $payMethod = [string]$b["method"]

            if (-not (Is-ValidDateInt $dateInt) -or $hour -lt $OPEN_HOUR -or $hour -ge $CLOSE_HOUR) {
                Send-Json $Stream 400 @{ error = "التاريخ أو الساعة غير صحيحة." }; return
            }
            if ((Find-Booking $dateInt $hour) -ne -1) {
                Send-Json $Stream 400 @{ error = "عذراً، تم حجز هذه الساعة للتو." }; return
            }
            if ($payPlan -notin @("full", "deposit")) { Send-Json $Stream 400 @{ error = "خطة دفع غير صالحة." }; return }
            if ($payMethod -notin @("card", "wallet", "instapay")) { Send-Json $Stream 400 @{ error = "وسيلة دفع غير صالحة." }; return }

            $paidAmount = if ($payPlan -eq "full") { $PRICE } else { $DEPOSIT_AMOUNT }
            $remainingAmount = $PRICE - $paidAmount
            $ref = ""
            $status = "paid"

            if ($payMethod -eq "card") {
                $num = ([string]$b["cardNumber"]) -replace '\s+', ''
                $exp = ([string]$b["cardExpiry"]).Trim()
                $cvv = ([string]$b["cardCvv"]).Trim()
                if ($num -notmatch '^[0-9]{16}$') { Send-Json $Stream 400 @{ error = "رقم البطاقة يجب أن يكون 16 رقم." }; return }
                if ($exp -notmatch '^(0[1-9]|1[0-2])/[0-9]{2}$') { Send-Json $Stream 400 @{ error = "تاريخ انتهاء البطاقة غير صحيح." }; return }
                if ($cvv -notmatch '^[0-9]{3,4}$') { Send-Json $Stream 400 @{ error = "رمز CVV غير صحيح." }; return }
                $ref = "CARD-" + $num.Substring(12, 4)
                $status = if ($payPlan -eq "full") { "paid" } else { "deposit" }
            } else {
                $sender = ([string]$b["transferSender"]).Trim()
                $txn = ([string]$b["transferRef"]).Trim()
                if ($sender.Length -lt 6) { Send-Json $Stream 400 @{ error = "يرجى إدخال رقم المحفظة أو حساب المرسل." }; return }
                if ($txn.Length -lt 4) { Send-Json $Stream 400 @{ error = "يرجى إدخال رقم العملية المرجعي." }; return }
                $ref = $txn
                $status = "pending"
            }

            $newBk = @{
                id = (New-Id)
                date = $dateInt
                hour = $hour
                userId = $me["id"]
                payPlan = $payPlan
                method = $payMethod
                paidAmount = $paidAmount
                remainingAmount = $remainingAmount
                status = $status
                ref = $ref
            }
            [void]$Db["bookings"].Add($newBk)
            Sort-Bookings
            Save-Db $Db
            Send-Json $Stream 200 @{ booking = $newBk }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/bookings/cancel") {
            $b = Parse-JsonBody $Req
            $dateInt = [int]$b["date"]
            $hour = [int]$b["hour"]
            $idx = Find-Booking $dateInt $hour
            if ($idx -eq -1 -or $Db["bookings"][$idx]["userId"] -ne $me["id"]) {
                Send-Json $Stream 404 @{ error = "الحجز غير موجود." }; return
            }
            $Db["bookings"].RemoveAt($idx)
            $me["cancelCount"] = [int]$me["cancelCount"] + 1
            $autoBlocked = $false
            if ([bool]$Db["settings"]["autoBlockOnCancels"] -and [int]$me["cancelCount"] -ge $AUTO_BLOCK_THRESHOLD) {
                $me["blocked"] = $true
                $autoBlocked = $true
                $Sessions.Remove($sess["token"])
            }
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true; autoBlocked = $autoBlocked; cancelCount = [int]$me["cancelCount"] }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/account/password") {
            $b = Parse-JsonBody $Req
            $oldP = [string]$b["oldPass"]
            $newP = [string]$b["newPass"]
            if ((Get-Hash $oldP) -ne $me["passHash"]) { Send-Json $Stream 400 @{ error = "كلمة المرور الحالية غير صحيحة." }; return }
            if ($newP.Length -lt 4) { Send-Json $Stream 400 @{ error = "كلمة المرور الجديدة قصيرة جداً." }; return }
            $me["passHash"] = Get-Hash $newP
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }

        Send-Json $Stream 403 @{ error = "غير مصرح لك بهذا الإجراء." }
        return
    }

    # Admin endpoints
    if ($sess["role"] -eq "admin") {
        if ($method -eq "GET" -and $path -eq "/api/admin/overview") {
            Sort-Bookings
            $bookingsOut = @()
            foreach ($bk in $Db["bookings"]) {
                $owner = Find-UserById $bk["userId"]
                $bookingsOut += @{
                    id = $bk["id"]
                    date = [int]$bk["date"]
                    hour = [int]$bk["hour"]
                    userId = $bk["userId"]
                    userName = if ($null -ne $owner) { $owner["name"] } else { "غير معروف" }
                    userPhone = if ($null -ne $owner) { $owner["phone"] } else { "-" }
                    payPlan = $bk["payPlan"]
                    method = $bk["method"]
                    paidAmount = [int]$bk["paidAmount"]
                    remainingAmount = [int]$bk["remainingAmount"]
                    status = $bk["status"]
                    ref = $bk["ref"]
                }
            }
            $usersOut = @()
            foreach ($u in $Db["users"]) {
                $uBookings = @($Db["bookings"] | Where-Object { $_["userId"] -eq $u["id"] })
                $uPaid = 0
                foreach ($ub in $uBookings) {
                    if ($ub["status"] -ne "pending") { $uPaid += [int]$ub["paidAmount"] }
                }
                $usersOut += @{
                    id = $u["id"]
                    name = $u["name"]
                    phone = $u["phone"]
                    cancelCount = [int]$u["cancelCount"]
                    blocked = [bool]$u["blocked"]
                    bookingCount = $uBookings.Count
                    totalPaid = $uPaid
                }
            }
            Send-Json $Stream 200 @{
                bookings = $bookingsOut
                users = $usersOut
                settings = $Db["settings"]
            }
            return
        }

        if ($method -eq "GET" -and $path -eq "/api/admin/schedule") {
            $dateInt = 0
            if (-not [int]::TryParse([string]$Req["query"]["date"], [ref]$dateInt) -or -not (Is-ValidDateInt $dateInt)) {
                Send-Json $Stream 400 @{ error = "تاريخ غير صحيح." }; return
            }
            $slots = @()
            for ($h = $OPEN_HOUR; $h -lt $CLOSE_HOUR; $h++) {
                $idx = Find-Booking $dateInt $h
                if ($idx -eq -1) {
                    $slots += @{ hour = $h; state = "free" }
                } else {
                    $bk = $Db["bookings"][$idx]
                    $owner = Find-UserById $bk["userId"]
                    $slots += @{
                        hour = $h; state = "booked"; status = $bk["status"]; method = $bk["method"]
                        paidAmount = [int]$bk["paidAmount"]; remainingAmount = [int]$bk["remainingAmount"]
                        userName = if ($null -ne $owner) { $owner["name"] } else { "غير معروف" }
                        userPhone = if ($null -ne $owner) { $owner["phone"] } else { "-" }
                    }
                }
            }
            Send-Json $Stream 200 @{ date = $dateInt; slots = $slots }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/bookings/confirm") {
            $b = Parse-JsonBody $Req
            $idx = Find-Booking ([int]$b["date"]) ([int]$b["hour"])
            if ($idx -eq -1) { Send-Json $Stream 404 @{ error = "الحجز غير موجود." }; return }
            $bk = $Db["bookings"][$idx]
            if ($bk["status"] -eq "pending") {
                $bk["status"] = if ($bk["payPlan"] -eq "full") { "paid" } else { "deposit" }
            } elseif ($bk["status"] -eq "deposit") {
                $bk["paidAmount"] = $PRICE
                $bk["remainingAmount"] = 0
                $bk["status"] = "paid"
            }
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/bookings/cancel") {
            $b = Parse-JsonBody $Req
            $idx = Find-Booking ([int]$b["date"]) ([int]$b["hour"])
            if ($idx -eq -1) { Send-Json $Stream 404 @{ error = "الحجز غير موجود." }; return }
            $Db["bookings"].RemoveAt($idx)
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/users/create") {
            if ($Db["users"].Count -ge $MAX_USERS) { Send-Json $Stream 400 @{ error = "تم الوصول للحد الأقصى للعملاء." }; return }
            $b = Parse-JsonBody $Req
            $name = ([string]$b["name"]).Trim()
            $phone = ([string]$b["phone"]).Trim()
            $pass = [string]$b["pass"]
            if ($name -match '\s' -or $name.Length -lt 3) { Send-Json $Stream 400 @{ error = "اسم المستخدم يجب أن يكون 3 أحرف على الأقل بدون مسافات." }; return }
            if ($Db["admin"]["name"].ToLower() -eq $name.ToLower() -or ($null -ne (Find-UserByName $name))) {
                Send-Json $Stream 400 @{ error = "اسم المستخدم مستخدم بالفعل." }; return
            }
            if (-not (Is-ValidPhone $phone)) { Send-Json $Stream 400 @{ error = "رقم الموبايل غير صحيح." }; return }
            if ($pass.Length -lt 4) { Send-Json $Stream 400 @{ error = "كلمة المرور يجب أن تكون 4 أحرف على الأقل." }; return }
            [void]$Db["users"].Add(@{
                id = (New-Id); name = $name; phone = $phone; passHash = (Get-Hash $pass); cancelCount = 0; blocked = $false
            })
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/users/toggle-block") {
            $b = Parse-JsonBody $Req
            $u = Find-UserById ([string]$b["userId"])
            if ($null -eq $u) { Send-Json $Stream 404 @{ error = "العميل غير موجود." }; return }
            if (-not [bool]$u["blocked"]) {
                $u["blocked"] = $true
                foreach ($k in @($Sessions.Keys)) {
                    if ($Sessions[$k]["userId"] -eq $u["id"]) { $Sessions.Remove($k) }
                }
            } else {
                $u["blocked"] = $false
                $u["cancelCount"] = 0
            }
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true; blocked = [bool]$u["blocked"] }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/users/reset-password") {
            $b = Parse-JsonBody $Req
            $u = Find-UserById ([string]$b["userId"])
            $newP = [string]$b["newPass"]
            if ($null -eq $u) { Send-Json $Stream 404 @{ error = "العميل غير موجود." }; return }
            if ($newP.Length -lt 4) { Send-Json $Stream 400 @{ error = "كلمة المرور قصيرة جداً." }; return }
            $u["passHash"] = Get-Hash $newP
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/settings") {
            $b = Parse-JsonBody $Req
            if ($b.ContainsKey("allowSelfSignup")) { $Db["settings"]["allowSelfSignup"] = [bool]$b["allowSelfSignup"] }
            if ($b.ContainsKey("autoBlockOnCancels")) { $Db["settings"]["autoBlockOnCancels"] = [bool]$b["autoBlockOnCancels"] }
            Save-Db $Db
            Send-Json $Stream 200 @{ settings = $Db["settings"] }
            return
        }

        if ($method -eq "POST" -and $path -eq "/api/admin/password") {
            $b = Parse-JsonBody $Req
            $oldP = [string]$b["oldPass"]
            $newP = [string]$b["newPass"]
            if ((Get-Hash $oldP) -ne $Db["admin"]["passHash"]) { Send-Json $Stream 400 @{ error = "كلمة مرور الإدارة الحالية غير صحيحة." }; return }
            if ($newP.Length -lt 6) { Send-Json $Stream 400 @{ error = "كلمة مرور الإدارة الجديدة يجب أن تكون 6 أحرف على الأقل." }; return }
            $Db["admin"]["passHash"] = Get-Hash $newP
            Save-Db $Db
            Send-Json $Stream 200 @{ ok = $true }
            return
        }
    }

    Send-Json $Stream 404 @{ error = "المسار غير موجود." }
}

function Handle-Static($Req, $Stream) {
    $path = $Req["path"]
    if ($path -eq "/") { $path = "/index.html" }
    $map = @{
        "/index.html" = @{ file = "index.html"; type = "text/html; charset=utf-8" }
        "/style.css"  = @{ file = "style.css";  type = "text/css; charset=utf-8" }
        "/app.js"     = @{ file = "app.js";     type = "application/javascript; charset=utf-8" }
    }
    if (-not $map.ContainsKey($path)) {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
        Send-Response $Stream 404 "Not Found" "text/plain; charset=utf-8" $bytes
        return
    }
    $item = $map[$path]
    $fullPath = Join-Path $RootDir $item["file"]
    $bytes = [System.IO.File]::ReadAllBytes($fullPath)
    Send-Response $Stream 200 "OK" $item["type"] $bytes
}

$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
$Listener.Start()

$LanIps = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
    Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } |
    ForEach-Object { $_.IPAddressToString }

Write-Host "==============================================" -ForegroundColor Green
Write-Host "  Saaty Server is running!" -ForegroundColor Green
Write-Host "  Local:   http://localhost:$Port" -ForegroundColor Cyan
foreach ($ip in $LanIps) {
    Write-Host "  Network: http://${ip}:$Port" -ForegroundColor Cyan
}
Write-Host "  Database: $DataFile" -ForegroundColor DarkGray
Write-Host "  Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host "==============================================" -ForegroundColor Green

try {
    while ($true) {
        $Client = $Listener.AcceptTcpClient()
        try {
            $Client.ReceiveTimeout = 5000
            $Client.SendTimeout = 5000
            $Stream = $Client.GetStream()
            $Req = Read-HttpRequest $Stream
            if ($null -ne $Req) {
                if ($Req["path"].StartsWith("/api/")) {
                    Handle-Api $Req $Stream
                } else {
                    Handle-Static $Req $Stream
                }
            }
        } catch {
            try {
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes('{"error":"Server error"}')
                Send-Response $Stream 500 "Internal Server Error" "application/json; charset=utf-8" $errBytes
            } catch {}
        } finally {
            $Client.Close()
        }
    }
} finally {
    $Listener.Stop()
}
