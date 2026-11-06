param([string]$Output = (Join-Path $PSScriptRoot 'build/BeatSaberLive-Capture.apk'))

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$android = Join-Path $env:ANDROID_HOME 'platforms/android-36/android.jar'
$tools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
$jdk = Split-Path (Get-Command javac).Source
$env:JAVA_HOME = Split-Path $jdk
$work = Join-Path $PSScriptRoot 'build'
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
New-Item -ItemType Directory -Force -Path $work,$classes,$dex | Out-Null
$sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Recurse -Filter '*.java' | Select-Object -ExpandProperty FullName)
& "$jdk/javac.exe" --release 8 -classpath $android -d $classes $sources
$compiled = @(Get-ChildItem -LiteralPath $classes -Recurse -Filter '*.class' | Select-Object -ExpandProperty FullName)
& "$tools/d8.bat" --lib $android --min-api 29 --output $dex $compiled
$unsigned = Join-Path $work 'capture-unsigned.apk'
$aligned = Join-Path $work 'capture-aligned.apk'
& "$tools/aapt2.exe" link --manifest (Join-Path $PSScriptRoot 'AndroidManifest.xml') -I $android -o $unsigned
& "$jdk/jar.exe" --update --file $unsigned -C $dex classes.dex
& "$tools/zipalign.exe" -f -p 4 $unsigned $aligned
$keyDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.android'
New-Item -ItemType Directory -Force -Path $keyDirectory | Out-Null
$keystore = Join-Path $keyDirectory 'debug.keystore'
if (!(Test-Path -LiteralPath $keystore)) {
    & "$jdk/keytool.exe" -genkeypair -keystore $keystore -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Android Debug,O=Android,C=US' -storepass android -keypass android
}
& "$tools/apksigner.bat" sign --ks $keystore --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --v4-signing-enabled false --out $Output $aligned
& "$tools/apksigner.bat" verify $Output
Get-Item -LiteralPath $Output
