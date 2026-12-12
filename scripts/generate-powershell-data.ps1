# 用 .NET 自身的元数据生成签名。审批不启动 PowerShell，也不反射待审脚本中的类型。
# 在仓库根目录执行 pwsh -NoProfile -File scripts/generate-powershell-data.ps1，然后审查签名差异。
$ErrorActionPreference = 'Stop'
$numbers = [byte], [sbyte], [short], [ushort], [int], [uint], [long], [ulong], [float], [double], [decimal]
$values = [string], [bool], [char], [guid], [datetime], [datetimeoffset], [timespan], [version], [semver]
$hashes = [Security.Cryptography.MD5], [Security.Cryptography.SHA1], [Security.Cryptography.SHA256], [Security.Cryptography.SHA384], [Security.Cryptography.SHA512]
$encodings = [Text.ASCIIEncoding], [Text.UTF8Encoding], [Text.UnicodeEncoding], [Text.UTF32Encoding]
$kinds = @{
    [byte[]]='bytes'; [char[]]='chars'; [string[]]='strings'; [Text.Encoding]='encoding'
    [regex]='regex'; [Text.RegularExpressions.Match]='match'; [cultureinfo]='culture'; [Security.Cryptography.HashAlgorithm]='hash'
}
foreach ($t in $values) { $kinds[$t] = $t.Name.ToLowerInvariant() }
foreach ($t in $numbers) { $kinds[$t] = 'number' }
foreach ($t in $hashes) { $kinds[$t] = 'hash' }
foreach ($t in $encodings) { $kinds[$t] = 'encoding' }

$groups = @{}
$overloads = @{}
function Test-Overlap($left, $right) {
    if ($left.Length -ne $right.Length) { return $false }
    for ($i = 0; $i -lt $left.Length; $i++) {
        $a, $b = $left[$i], $right[$i]
        if ($a -eq $b) { continue }
        # 属性标记 @ 不是实参，不能与 object 的通配签名重叠。
        if ($a -eq '@' -or $b -eq '@' -or ($a -ne '*' -and $b -ne '*')) { return $false }
    }
    return $true
}

function Add-Signature($target, $name, $operands, $result) {
    $key = "$target|$operands|$result"
    if (!$groups.ContainsKey($key)) { $groups[$key] = [Collections.Generic.HashSet[string]]::new() }
    if (!$groups[$key].Add($name.ToLowerInvariant())) { return }

    $member = "$target$name"
    $types = $operands.Split(',', [StringSplitOptions]::RemoveEmptyEntries)
    foreach ($other in $overloads[$member]) {
        if ($other.Result -ne $result -and (Test-Overlap $types $other.Types)) {
            throw "Ambiguous ${member}: ($operands) -> $result, ($($other.Types -join ',')) -> $($other.Result)"
        }
    }
    $overloads[$member] += @(@{ Types = $types; Result = $result })
}

# 只收录策略选中的类型或成员。参数必须能由普通数据绑定，不接受流、委托、指针、ref 或 out。
function Collect([type]$t, [string[]]$only, [switch]$Constructors) {
    $owner = $t.FullName.ToLowerInvariant() -replace '^system\.', ''
    $flags = [Reflection.BindingFlags]'Public,Instance,Static'
    if (!$only) { $flags = $flags -bor [Reflection.BindingFlags]::DeclaredOnly }
    $methods = $t.GetMethods($flags)
    if ($Constructors) { $methods += $t.GetConstructors() }
    foreach ($method in $methods) {
        if ($method.ContainsGenericParameters) { continue }
        $ctor = $method.IsConstructor
        $getter = $method.IsSpecialName -and $method.Name.StartsWith('get_')
        if ($method.IsSpecialName -and !$getter -and !$ctor) { continue }
        $name = if ($ctor) { 'new' } elseif ($getter) { $method.Name.Substring(4) } else { $method.Name }
        $params = $method.GetParameters()
        if (($only -and $name -notin $only) -or ($getter -and $params.Count)) { continue }
        $result = if ($ctor) { $kinds[$t] } else { $kinds[$method.ReturnType] }
        if (!$result) { continue }
        # Path 的名称计算与查询不涉及目标文件。探测文件和创建临时文件不能按名称计算处理。
        if ($t -eq [IO.Path] -and $name -in 'Exists','GetTempFileName') { continue }
        # 跳过写入调用方缓冲区的重载，以及按名称选择加密提供程序的工厂。
        if (($name -eq 'GetBytes' -and $result -ne 'bytes') -or ($name -eq 'GetChars' -and $result -ne 'chars') -or
            $name -in 'Intern','ToBase64CharArray' -or ($name -eq 'Create' -and $t -in $hashes -and $params.Count)) { continue }
        $target = if ($method.IsStatic -or $ctor) { "${owner}::" } else { "$($kinds[$t])." }
        if ($getter) { Add-Signature $target $name '@' $result; continue }
        $argsList = @()
        foreach ($p in $params) {
            if ($p.IsOptional -and !($params[$p.Position..($params.Length-1)].IsOptional -contains $false)) {
                Add-Signature $target $name ($argsList -join ',') $result
            }
            $kind = $kinds[$p.ParameterType]
            if ($p.ParameterType -eq [object]) { $kind = '*' }
            if ($p.ParameterType -eq [IFormatProvider]) { $kind = 'culture' }
            if (!$kind) { break }
            $argsList += $kind
        }
        if ($argsList.Count -eq $params.Count) { Add-Signature $target $name ($argsList -join ',') $result }
    }
    foreach ($field in $t.GetFields($flags)) {
        if ($field.IsStatic -and ($field.IsLiteral -or $field.IsInitOnly) -and $kinds[$field.FieldType] -and (!$only -or $field.Name -in $only)) {
            Add-Signature "${owner}::" $field.Name '@' $kinds[$field.FieldType]
        }
    }
}

foreach ($t in $values) { Collect $t -Constructors:($t -in [guid],[datetime],[datetimeoffset],[timespan],[version],[semver]) }
foreach ($t in $numbers + [Math], [MathF], [Convert], [BitConverter], [Net.WebUtility], [IO.Path]) { Collect $t }
Collect ([Text.Encoding]) ('ASCII BigEndianUnicode Default Latin1 Unicode UTF32 UTF8 GetBytes GetChars GetString GetByteCount GetCharCount' -split ' ')
foreach ($t in $encodings) { Collect $t @('new') -Constructors }
Collect ([regex]) ('new Escape Unescape IsMatch Match Replace Count Split ToString' -split ' ') -Constructors
Collect ([Text.RegularExpressions.Match]) ('Success Value Length Index NextMatch Result' -split ' ')
Collect ([uri]) ('EscapeDataString EscapeUriString UnescapeDataString IsHexDigit' -split ' ')
Collect ([cultureinfo]) @('InvariantCulture')
Collect ([Environment]) @('Version')
foreach ($t in $hashes) { Collect $t @('HashData','Create') }
Collect ([Security.Cryptography.HashAlgorithm]) @('ComputeHash')

# 同形的重载合并。排序后输出，生成的文件不依赖系统的成员枚举顺序。
$types = ($kinds.Values | Sort-Object -Unique | ForEach-Object { '"' + $_ + '"' }) -join ' | '
$rows = foreach ($key in $groups.Keys | Sort-Object) {
    $target, $params, $result = $key.Split('|')
    $names = ($groups[$key] | Sort-Object) -join ' '
    "`t[`"$target`", `"$params`", `"$result`", `"$names`"],"
}
$file = Join-Path $PSScriptRoot '../src/harness/tools/approval/request/powershell/data/signatures.ts'
$header = "// 由 scripts/generate-powershell-data.ps1 生成，参考 PowerShell $($PSVersionTable.PSVersion) / .NET $([Environment]::Version)。", "export type DataType = $types;", '',
    'export const typeAliases: ReadonlyMap<string, string> = new Map(['
$aliases = foreach ($entry in [psobject].Assembly.GetType('System.Management.Automation.TypeAccelerators')::Get.GetEnumerator() | Sort-Object Key) {
    $type = $entry.Value.FullName.ToLowerInvariant() -replace '^system\.', ''
    if ($kinds.ContainsKey($entry.Value) -and $entry.Key -ne $type) { "`t[`"$($entry.Key.ToLowerInvariant())`", `"$type`"]," }
}
$declaration = ']);', '', 'export const signatures: readonly [target: string, operands: string, result: DataType, members: string][] = ['
($header + $aliases + $declaration + $rows + '];' + '') -join "`n" | Set-Content -LiteralPath $file -Encoding utf8NoBOM -NoNewline
