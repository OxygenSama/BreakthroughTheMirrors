using System;
using System.Security.Cryptography;
static class Vault {
 static int Main(string[] args) {
  try {
   if(args.Length!=1||(args[0]!="protect"&&args[0]!="unprotect"))return 2;
   string input=Console.In.ReadToEnd();if(input.Length>4194304)return 2;
   byte[] value=Convert.FromBase64String(input);
   byte[] result=args[0]=="protect"?ProtectedData.Protect(value,null,DataProtectionScope.CurrentUser):ProtectedData.Unprotect(value,null,DataProtectionScope.CurrentUser);
   Console.Out.Write(Convert.ToBase64String(result));return 0;
  } catch {Console.Error.Write("Local credential storage unavailable");return 1;}
 }
}
