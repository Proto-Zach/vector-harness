using System;
using System.Diagnostics;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;

// A short-lived Windows accessibility client. Only an explicitly selected
// editor or calculator is inspected. No global keyboard or mouse injection.
class Desktop {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string[] Apps = {"notepad","calculatorapp","calculator","mspaint","paint","wordpad"};
    public class Request {
        public string op { get; set; }
        public string window { get; set; }
        public string control { get; set; }
        public string value { get; set; }
    }
    static bool Allowed(Process p) {
        try {
            if (!Apps.Contains(p.ProcessName.ToLowerInvariant()) || p.MainWindowHandle == IntPtr.Zero) return false;
            string exe=p.MainModule.FileName;
            return new []{Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86}
                .Any(folder=>{var dir=Environment.GetFolderPath(folder);return dir.Length>2 && exe.StartsWith(dir+"\\",StringComparison.OrdinalIgnoreCase);});
        } catch {return false;}
    }
    static string Key(Process p) {
        return p.Id+"-"+p.StartTime.ToFileTimeUtc()+"-"+p.MainWindowHandle.ToInt64();
    }
    static object Run(Request req) {
        var apps=Process.GetProcesses().Where(Allowed).ToList();
        if(req.op=="windows")return apps.Select(p=>new {id=Key(p),title=p.MainWindowTitle,app=p.ProcessName}).ToArray();
        var target=apps.FirstOrDefault(p=>Key(p)==req.window);
        if(target==null) throw new Exception("Select an open supported app window again.");
        var root=AutomationElement.FromHandle(target.MainWindowHandle);
        var controls=new List<object>();
        var lines=new List<string>();
        var all=root.FindAll(TreeScope.Descendants,Condition.TrueCondition);
        for(int i=0;i<Math.Min(450,all.Count);i++){
            var el=all[i];
            var info=el.Current;
            if(info.IsPassword || info.IsOffscreen || !info.IsEnabled || info.ProcessId!=target.Id)continue;
            string label=(info.Name??"").Trim();
            if(label.Length>100)label=label.Substring(0,100);
            if(info.ControlType==ControlType.Text && label!="" && lines.Count<50)lines.Add(label);
            if(req.op=="inspect" && (info.ControlType==ControlType.Document || info.ControlType==ControlType.Edit)){
                object text;
                if(el.TryGetCurrentPattern(TextPattern.Pattern,out text))lines.Add(((TextPattern)text).DocumentRange.GetText(2500));
            }
            object pattern;
            string op="";
            if(info.ControlType==ControlType.Button && label!="" && el.TryGetCurrentPattern(InvokePattern.Pattern,out pattern))op="press";
            else if((info.ControlType==ControlType.Edit||info.ControlType==ControlType.Document) &&
                el.TryGetCurrentPattern(ValuePattern.Pattern,out pattern) && !((ValuePattern)pattern).Current.IsReadOnly)op="replace";
            else continue;
            string key=string.Join(".",el.GetRuntimeId())+"|"+op+"|"+label;
            if(req.op==op && req.control==key){
                if(op=="press")((InvokePattern)pattern).Invoke();
                else ((ValuePattern)pattern).SetValue(req.value);
                return new {text="Action requested. Inspect again to verify."};
            }
            controls.Add(new {id=key,op=op,label=label==""?info.ControlType.ProgrammaticName:label});
        }
        if(req.op!="inspect")throw new Exception("Control changed or unavailable. Inspect again.");
        return new {text=string.Join("\n",lines),controls=controls};
    }
    [MTAThread]
    static void Main(){
        Console.InputEncoding=new UTF8Encoding(false);
        Console.OutputEncoding=new UTF8Encoding(false);
        try{Console.Write(Json.Serialize(Run(Json.Deserialize<Request>(Console.In.ReadToEnd()))));}
        catch(Exception ex){Console.Write(Json.Serialize(new {error=ex.Message}));}
    }
}
