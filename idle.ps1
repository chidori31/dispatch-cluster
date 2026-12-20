$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
if ([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -ne 'Online') { Write-Output 0; exit }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class InputMeter {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Size; public uint Tick; }
 [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info p);
 public static uint Seconds() {
  var p = new Info {Size=8};
  if(!GetLastInputInfo(ref p)) return 0;
  return (unchecked((uint)Environment.TickCount)-p.Tick)/1000;
 }
}
'@
[InputMeter]::Seconds()
