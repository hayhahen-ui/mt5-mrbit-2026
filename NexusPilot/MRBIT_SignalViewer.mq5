#property strict
#property version   "1.00"
#property description "MRBIT | XAUUSDm / XAGUSDm M15 | Display only"

// Add this HTTPS origin to the terminal WebRequest allowlist.
// Save the read-only token as the first ASCII line of MQL5/Files/MRBIT-reader.txt.
// Keep secrets out of source, inputs, URL, objects and logs.
const string ORIGIN="https://mt5-mrbit-2026-api.onrender.com";
const string PREFIX="MRBIT_VIEW_";
const int POLL_SEC=5;
const int TIMEOUT_MS=3000;
long last_revision=0;
string last_line="";
string metal="";

bool Allowed()
{
   long login=AccountInfoInteger(ACCOUNT_LOGIN);
   return login>=10000 && login%10000==350 && _Period==PERIOD_M15 &&
          (_Symbol=="XAUUSDm" || _Symbol=="XAGUSDm");
}

string ReaderToken()
{
   int h=FileOpen("MRBIT-reader.txt",FILE_READ|FILE_TXT|FILE_ANSI|FILE_SHARE_READ);
   if(h==INVALID_HANDLE) return "";
   string value=FileReadString(h);
   FileClose(h);
   int n=StringLen(value);
   if(n<32 || n>256) return "";
   const string alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._~-";
   for(int i=0;i<n;i++)
      if(StringFind(alphabet,StringSubstr(value,i,1))<0) return "";
   return value;
}

bool DigitsOnly(const string value)
{
   int n=StringLen(value);
   if(n<1 || n>16) return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c<'0' || c>'9') return false;
   }
   return true;
}

bool DecimalText(const string value)
{
   int start=(StringSubstr(value,0,1)=="-" ? 1 : 0);
   int dot=StringFind(value,".");
   if(dot<=start || StringLen(value)-dot!=9) return false;
   return DigitsOnly(StringSubstr(value,start,dot-start)) &&
          DigitsOnly(StringSubstr(value,dot+1)) && MathIsValidNumber(StringToDouble(value));
}

void ClearPlan()
{
   ObjectsDeleteAll(0,PREFIX+"LEVEL_",0,OBJ_HLINE);
}

void Label(const int row,const string text,const color ink)
{
   string name=PREFIX+"INFO_"+IntegerToString(row);
   if(ObjectFind(0,name)<0 && !ObjectCreate(0,name,OBJ_LABEL,0,0,0)) return;
   ObjectSetInteger(0,name,OBJPROP_CORNER,CORNER_RIGHT_UPPER);
   ObjectSetInteger(0,name,OBJPROP_ANCHOR,ANCHOR_RIGHT_UPPER);
   ObjectSetInteger(0,name,OBJPROP_XDISTANCE,12);
   ObjectSetInteger(0,name,OBJPROP_YDISTANCE,22+row*19);
   ObjectSetInteger(0,name,OBJPROP_FONTSIZE,9);
   ObjectSetInteger(0,name,OBJPROP_COLOR,ink);
   ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
   ObjectSetString(0,name,OBJPROP_FONT,"Consolas");
   ObjectSetString(0,name,OBJPROP_TEXT,text);
}

void Inactive(const string reason)
{
   if(last_line==reason && reason!="STALE | drawing error") return;
   last_line=reason;
   ClearPlan();
   Label(0,"MRBIT | "+_Symbol+" M15 | VIEW ONLY",clrSilver);
   Label(1,reason,clrOrange);
   Label(2," ",clrSilver);
   Label(3," ",clrSilver);
   ChartRedraw(0);
}

bool Level(const string tag,const double price,const color ink,const ENUM_LINE_STYLE style)
{
   string name=PREFIX+"LEVEL_"+tag;
   if(ObjectFind(0,name)<0 && !ObjectCreate(0,name,OBJ_HLINE,0,0,price)) return false;
   if(!ObjectSetDouble(0,name,OBJPROP_PRICE,price)) return false;
   ObjectSetInteger(0,name,OBJPROP_COLOR,ink);
   ObjectSetInteger(0,name,OBJPROP_STYLE,style);
   ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
   ObjectSetString(0,name,OBJPROP_TEXT,"MRBIT "+tag);
   ObjectSetString(0,name,OBJPROP_TOOLTIP,tag+" "+DoubleToString(price,_Digits));
   return true;
}

string Ratio(const string field)
{
   if(field=="-") return "N/A";
   return DoubleToString(StringToDouble(field),2);
}

// MR1 | metal | server UTC ms | revision | expiry UTC ms | state | side | score
//     | entry | sl | tp1 | tp2 | tp3 | planned | live | net | fomo | reasons | END
void Display(const string body)
{
   string f[];
   if(StringSplit(body,'|',f)!=19 || f[0]!="MR1" || f[1]!=metal || f[18]!="END" ||
      !DigitsOnly(f[2]) || !DigitsOnly(f[3]) || !DigitsOnly(f[4]))
   { Inactive("STALE | invalid response"); return; }
   long server_ms=StringToInteger(f[2]);
   long rev=StringToInteger(f[3]);
   long expiry=StringToInteger(f[4]);
   long local_ms=(long)TimeGMT()*1000;
   if(rev<last_revision || rev<=0 || MathAbs((double)(server_ms-local_ms))>30000 ||
      expiry<=server_ms || expiry<=local_ms || expiry>server_ms+65000)
   { Inactive("STALE | clock / expired"); return; }
   if(f[5]=="NO_DATA" || f[5]=="FLAT" || f[5]=="CLOSED")
   {
      last_revision=rev;
      Inactive(f[5]+" | "+metal);
      return;
   }
   if((f[5]!="ACTIVE" && f[5]!="BLOCKED") || (f[6]!="BUY" && f[6]!="SELL") ||
      !DigitsOnly(f[7]) || StringToInteger(f[7])>100 || (f[16]!="0" && f[16]!="1") ||
      (f[5]=="ACTIVE" && (f[17]!="-" || f[16]!="0" || StringToInteger(f[7])<65)) ||
      (f[5]=="BLOCKED" && (f[17]=="-" || StringLen(f[17])>90)))
   { Inactive("STALE | invalid state"); return; }
   for(int i=8;i<=15;i++)
   {
      if(i>=14 && f[i]=="-") continue;
      if(!DecimalText(f[i]) || (i<14 && StringToDouble(f[i])<=0))
      { Inactive("STALE | bad price or RR"); return; }
   }
   double entry=StringToDouble(f[8]),sl=StringToDouble(f[9]),tp1=StringToDouble(f[10]);
   double tp2=StringToDouble(f[11]),tp3=StringToDouble(f[12]);
   int side=(f[6]=="BUY" ? 1 : -1);
   if(side*(entry-sl)<=0 || side*(tp1-entry)<=0 || side*(tp2-tp1)<=0 || side*(tp3-tp2)<=0)
   { Inactive("STALE | bad levels"); return; }
   last_revision=rev;
   string signature="rev-"+f[3];
   if(last_line==signature) return;
   if(!Level("ENTRY",entry,clrDodgerBlue,STYLE_SOLID) || !Level("SL",sl,clrTomato,STYLE_SOLID) ||
      !Level("TP1",tp1,clrLimeGreen,STYLE_SOLID) || !Level("TP2",tp2,clrLimeGreen,STYLE_DASH) ||
      !Level("TP3",tp3,clrLimeGreen,STYLE_DOT))
   { Inactive("STALE | drawing error"); return; }
   last_line=signature;
   color ink=(f[5]=="BLOCKED" ? clrOrange : (side>0 ? clrLimeGreen : clrTomato));
   Label(0,"MRBIT | "+_Symbol+" M15 | tick-poll | VIEW ONLY",clrSilver);
   Label(1,f[6]+" "+f[7]+" | "+f[5]+" | FOMO "+(f[16]=="1" ? "YES" : "NO"),ink);
   Label(2,"RR plan "+Ratio(f[13])+" | live "+Ratio(f[14])+" | net est "+Ratio(f[15]),clrDodgerBlue);
   Label(3,f[17],ink);
   ChartRedraw(0);
}

int OnInit()
{
   if(!Allowed())
   {
      Print("MRBIT Viewer requires login ending 0350, XAUUSDm or XAGUSDm, M15.");
      return INIT_FAILED;
   }
   metal=StringSubstr(_Symbol,0,6);
   Inactive("STALE | waiting for API");
   if(!EventSetTimer(POLL_SEC)) return INIT_FAILED;
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   if(!Allowed()) { Inactive("STALE | account / chart"); return; }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) { Inactive("STALE | disconnected"); return; }
   string token=ReaderToken();
   if(token=="") { Inactive("STALE | check MRBIT-reader.txt"); return; }
   char empty[],reply[];
   string headers="Authorization: Bearer "+token+"\r\nAccept: text/plain\r\nCache-Control: no-cache\r\n";
   string response_headers;
   string url=ORIGIN+"/api/v1/signals/latest?format=viewer&symbol="+metal;
   ResetLastError();
   int http=WebRequest("GET",url,headers,TIMEOUT_MS,empty,reply,response_headers);
   int error=GetLastError();
   if(!Allowed() || http!=200 || ArraySize(reply)==0 || ArraySize(reply)>1024)
   {
      Inactive(http<0 ? "STALE | WebRequest "+IntegerToString(error)+" | check allowlist"
                      : "STALE | HTTP "+IntegerToString(http));
      return;
   }
   Display(CharArrayToString(reply,0,ArraySize(reply),CP_UTF8));
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   ObjectsDeleteAll(0,PREFIX,0);
   ChartRedraw(0);
}
