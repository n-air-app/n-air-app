param([string]$Title, [string]$Wave)
$ErrorActionPreference = 'Stop'
if ($Wave) {
  $player = New-Object System.Media.SoundPlayer $Wave
  $player.PlaySync()
  exit
}
Add-Type -AssemblyName PresentationFramework
$window = New-Object Windows.Window
$window.Title = $Title
$window.Width = 640
$window.Height = 360
$window.ResizeMode = 'NoResize'
$window.Topmost = $true
$window.Background = [Windows.Media.Brushes]::Red
$script:colorIndex = 0
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(1000)
$timer.Add_Tick({
  $script:colorIndex++
  $colors = @([Windows.Media.Brushes]::Red, [Windows.Media.Brushes]::Lime, [Windows.Media.Brushes]::Blue)
  $window.Background = $colors[$script:colorIndex % 3]
})
$timer.Start()
$window.ShowDialog() | Out-Null
$timer.Stop()
