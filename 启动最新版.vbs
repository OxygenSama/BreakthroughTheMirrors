Option Explicit
Dim shell, fso, folder, result
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
shell.Environment("PROCESS").Remove "ELECTRON_RUN_AS_NODE"
result = shell.Run("node " & Chr(34) & fso.BuildPath(folder, "electron\launch.cjs") & Chr(34), 0, True)
If result <> 0 Then
  MsgBox "Unable to launch BreakthroughTheMirrors.", 16, "BreakthroughTheMirrors"
End If
