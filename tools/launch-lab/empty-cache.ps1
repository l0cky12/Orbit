# Empties Windows' memory of recently read files, to imitate the disk state after a reboot. Needs administrator rights.
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Cache {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, ref int info, int len);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll")] static extern bool LookupPrivilegeValue(string s, string n, out long l);
  [StructLayout(LayoutKind.Sequential, Pack=4)] struct TP { public int Count; public long Luid; public int Attr; }
  [DllImport("advapi32.dll")] static extern bool AdjustTokenPrivileges(IntPtr t, bool d, ref TP n, int l, IntPtr p, IntPtr r);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static bool Empty() {
    IntPtr t; OpenProcessToken(GetCurrentProcess(), 0x28, out t);
    TP p = new TP { Count = 1, Attr = 2 }; LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", out p.Luid); AdjustTokenPrivileges(t, false, ref p, 0, IntPtr.Zero, IntPtr.Zero);
    int written = 3, standby = 4;
    return NtSetSystemInformation(80, ref written, 4) == 0 && NtSetSystemInformation(80, ref standby, 4) == 0;
  }
}
'@
if (-not [Cache]::Empty()) { throw 'Windows refused to empty the file cache' }
