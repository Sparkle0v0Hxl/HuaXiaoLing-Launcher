using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("花筱灵启动器卸载入口")]
[assembly: AssemblyDescription("拉起花筱灵启动器内置卸载界面（便携版轻量入口）")]
[assembly: AssemblyCompany("HuaXiaoLing Studio")]
[assembly: AssemblyProduct("花筱灵启动器")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal static class Program
{
    private const string PrimaryExeName = "花筱灵启动器.exe";
    private const long MinMainExeBytes = 50L * 1024L * 1024L;

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string selfPath = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
            string targetExe = FindLauncherExe(baseDir, selfPath);

            if (string.IsNullOrEmpty(targetExe) || !File.Exists(targetExe))
            {
                MessageBox.Show(
                    "在当前目录下找不到花筱灵启动器主程序（花筱灵启动器.exe）。\n\n" +
                    "请确认 Uninstall.exe 与主程序位于同一文件夹内，或直接删除该文件夹完成便携版卸载（保留 data 文件夹即可保留账号与抽卡数据）。",
                    "花筱灵启动器 · 卸载入口",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return 1;
            }

            var sb = new StringBuilder("--uninstall");
            if (args != null)
            {
                foreach (string a in args)
                {
                    if (string.IsNullOrWhiteSpace(a)) continue;
                    if (string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase)) continue;
                    sb.Append(' ').Append(QuoteArg(a));
                }
            }

            var psi = new ProcessStartInfo
            {
                FileName = targetExe,
                Arguments = sb.ToString(),
                WorkingDirectory = baseDir,
                UseShellExecute = false
            };
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "拉起卸载界面失败：\n" + ex.Message,
                "花筱灵启动器 · 卸载入口",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }
    }

    private static string FindLauncherExe(string baseDir, string selfPath)
    {
        string primary = Path.Combine(baseDir, PrimaryExeName);
        if (File.Exists(primary)) return primary;

        // 兜底：若用户解压工具把中文文件名解乱码，寻找同目录下 > 50 MB 的 Electron 主程序
        string best = null;
        long bestSize = 0;
        try
        {
            foreach (string file in Directory.GetFiles(baseDir, "*.exe", SearchOption.TopDirectoryOnly))
            {
                string full = Path.GetFullPath(file);
                if (string.Equals(full, selfPath, StringComparison.OrdinalIgnoreCase)) continue;
                var info = new FileInfo(full);
                if (info.Length >= MinMainExeBytes && info.Length > bestSize)
                {
                    bestSize = info.Length;
                    best = full;
                }
            }
        }
        catch
        {
            // ignore
        }
        return best;
    }

    private static string QuoteArg(string arg)
    {
        if (arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        return "\"" + arg.Replace("\"", "\\\"") + "\"";
    }
}
