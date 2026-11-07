$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$classes = Join-Path $PSScriptRoot 'build/test-classes'
New-Item -ItemType Directory -Force -Path $classes | Out-Null
javac --release 8 -d $classes (Join-Path $PSScriptRoot 'src/fr/beatsaber/questlive/capture/NetworkQuality.java') (Join-Path $PSScriptRoot 'test/NetworkQualityTest.java')
java -cp $classes fr.beatsaber.questlive.capture.NetworkQualityTest
