#property strict
#property version   "2.00"
#property description "MRBIT | XAUUSDm / XAGUSDm M15 | Display only"

// Add this HTTPS origin to the terminal WebRequest allowlist.
// Save the read-only token as the first ASCII line of MQL5/Files/MRBIT-reader.txt.
// Keep secrets out of source, inputs, URL, objects and logs.
const string ORIGIN="https://mt5-mrbit-2026-api.onrender.com";
string prefix="";
const long BAR_MS=900000;
long locked_bar=0;
string locked_plan="";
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

// One ARGB bitmap per panel/tag. Text stays opaque over candles and lines.
const int PANEL_X=10, PANEL_Y=26, TAG_W=100, TAG_H=19;
const long FEED_TTL_MS=60000;  // MR2 expiry = quote time + TTL for a plan
const string tags[5]={"SL","ENTRY","TP1","TP2","TP3"};
int plan_side=0, panel_width=0, panel_height=0;

bool Paint(const string id,uint &pixels[],const int w,const int h,const bool right)
{
   string name=prefix+id;
   string image="::"+name;
   if(!ResourceCreate(image,pixels,w,h,0,0,w,COLOR_FORMAT_ARGB_NORMALIZE)) return false;
   if(ObjectFind(0,name)<0)
   {
      if(!ObjectCreate(0,name,OBJ_BITMAP_LABEL,0,0,0)) return false;
      ObjectSetInteger(0,name,OBJPROP_CORNER,right ? CORNER_RIGHT_UPPER : CORNER_LEFT_UPPER);
      ObjectSetInteger(0,name,OBJPROP_ANCHOR,right ? ANCHOR_RIGHT_UPPER : ANCHOR_LEFT_UPPER);
      ObjectSetInteger(0,name,OBJPROP_XDISTANCE,right ? 4 : PANEL_X);
      ObjectSetInteger(0,name,OBJPROP_YDISTANCE,right ? 0 : PANEL_Y);
      ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
      ObjectSetString(0,name,OBJPROP_TOOLTIP,"\n");
   }
   if(!ObjectSetString(0,name,OBJPROP_BMPFILE,0,image) ||
      !ObjectSetString(0,name,OBJPROP_BMPFILE,1,image)) return false;
   ObjectSetInteger(0,name,OBJPROP_XSIZE,w);
   ObjectSetInteger(0,name,OBJPROP_YSIZE,h);
   return true;
}

bool Caption(uint &pixels[],const int w,const string text,const int x,const int y,
             const int space,int size,const color ink,const bool bold=false)
{
   uint tw=0,th=0;
   do
   {
      if(!TextSetFont("Segoe UI",size,bold ? FW_BOLD : FW_NORMAL) ||
         !TextGetSize(text,tw,th)) return false;
      size--;
   } while((int)tw>space && size>=11);
   return TextOut(text,x,y,TA_LEFT|TA_TOP,pixels,w,ArraySize(pixels)/w,
                  ColorToARGB(ink),COLOR_FORMAT_ARGB_NORMALIZE);
}

int PanelWidth()
{
   return (int)MathMin(318,MathMax(220,ChartGetInteger(0,CHART_WIDTH_IN_PIXELS)-2*PANEL_X));
}

void ClearPlan()
{
   plan_side=0;
   ObjectsDeleteAll(0,prefix+"LEVEL_",0,OBJ_HLINE);
   ObjectsDeleteAll(0,prefix+"TAG_",0,OBJ_BITMAP_LABEL);
}

void Inactive(const string reason)
{
   if(plan_side!=0 || last_line=="" || reason=="STALE | drawing error") ClearPlan();
   last_line=reason;
   int w=PanelWidth();
   uint pixels[];
   ArrayResize(pixels,w*38);
   ArrayInitialize(pixels,ColorToARGB(clrBlack,216));
   string message=reason;
   if(w<280) StringReplace(message," | check allowlist","");
   if(!Caption(pixels,w,message,12,8,w-24,17,clrOrange,true) ||
      !Paint("PANEL",pixels,w,38,false)) ObjectDelete(0,prefix+"PANEL");
   ChartRedraw(0);
}

bool Level(const string tag,const double price,const color ink,const ENUM_LINE_STYLE style)
{
   string name=prefix+"LEVEL_"+tag;
   if(ObjectFind(0,name)<0 && !ObjectCreate(0,name,OBJ_HLINE,0,0,price)) return false;
   if(!ObjectSetDouble(0,name,OBJPROP_PRICE,price)) return false;
   ObjectSetInteger(0,name,OBJPROP_COLOR,ink);
   ObjectSetInteger(0,name,OBJPROP_STYLE,style);
   ObjectSetInteger(0,name,OBJPROP_BACK,true);
   ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
   ObjectSetString(0,name,OBJPROP_TEXT,"");
   string value=DoubleToString(price,_Digits);
   ObjectSetString(0,name,OBJPROP_TOOLTIP,tag+" "+value);

   uint pixels[];
   ArrayResize(pixels,TAG_W*TAG_H);
   ArrayInitialize(pixels,ColorToARGB(clrBlack,226));
   string label=(tag=="ENTRY" ? "E" : tag)+"  "+value;
   return Caption(pixels,TAG_W,label,5,1,TAG_W-10,14,ink,true) &&
          Paint("TAG_"+tag,pixels,TAG_W,TAG_H,true);
}

// Only move the tags, never the price lines. Stack in price order, then
// push back from the bottom edge if several levels share the same pixels.
void ArrangeTags()
{
   if(plan_side==0) return;
   int h=(int)ChartGetInteger(0,CHART_HEIGHT_IN_PIXELS,0);
   int w=(int)ChartGetInteger(0,CHART_WIDTH_IN_PIXELS);
   double hi=ChartGetDouble(0,CHART_PRICE_MAX,0),lo=ChartGetDouble(0,CHART_PRICE_MIN,0);
   int top[5],count=0;
   string names[5];
   for(int j=0;j<5;j++)
   {
      string tag=tags[plan_side>0 ? 4-j : j];
      string name=prefix+"TAG_"+tag;
      double price=ObjectGetDouble(0,prefix+"LEVEL_"+tag,OBJPROP_PRICE);
      if(hi<=lo || price<lo || price>hi)
      {
         ObjectSetInteger(0,name,OBJPROP_TIMEFRAMES,OBJ_NO_PERIODS);
         continue;
      }
      int y=(int)MathRound((hi-price)*(h-1)/(hi-lo))-TAG_H/2;
      int lower=(count==0 ? 0 : top[count-1]+TAG_H+1);
      top[count]=(int)MathMax(lower,y);
      names[count++]=name;
   }
   int bottom=h;
   for(int i=count-1;i>=0;i--)
   {
      int y=(int)MathMin(top[i],bottom-TAG_H);
      bool covered=w-TAG_W-4<PANEL_X+panel_width && y<PANEL_Y+panel_height && y+TAG_H>PANEL_Y;
      bool visible=y>=0 && !covered;
      if(visible) ObjectSetInteger(0,names[i],OBJPROP_YDISTANCE,y);
      ObjectSetInteger(0,names[i],OBJPROP_TIMEFRAMES,visible ? OBJ_ALL_PERIODS : OBJ_NO_PERIODS);
      bottom=y-1;
   }
}

void OnChartEvent(const int id,const long &lparam,const double &dparam,const string &sparam)
{
   if(id==CHARTEVENT_CHART_CHANGE) ArrangeTags();
}

string Ratio(const string field)
{
   if(field=="-") return "N/A";
   return DoubleToString(StringToDouble(field),2);
}

bool Panel(const string &f[],const double entry,const double sl,const double tp1,const string age)
{
   bool waiting=f[5]=="BLOCKED";
   int w=PanelWidth();
   bool narrow=w<280;
   int extra=narrow ? 22 : 0;
   int h=(waiting ? 92 : 119)+extra;
   int col=(w-24)/3;
   uint pixels[];
   ArrayResize(pixels,w*h);
   ArrayInitialize(pixels,ColorToARGB(clrBlack,216));
   if(waiting)
   {
      if(!Caption(pixels,w,"WAIT  "+f[7]+"/100",12,6,w-24,21,clrSilver,true)) return false;
   }
   else
   {
      color side=(f[6]=="BUY" ? clrSpringGreen : clrSalmon);
      int status_x=w-106;
      if(!Caption(pixels,w,f[6]+"  "+f[7]+"/100",12,6,status_x-16,21,side,true) ||
         !Caption(pixels,w,f[5],status_x,9,96,17,clrSpringGreen,true)) return false;
      string titles[3]={"ENTRY","SL","TP1"};
      double prices[3];
      prices[0]=entry; prices[1]=sl; prices[2]=tp1;
      for(int i=0;i<3;i++)
      {
         int x=12+i*col;
         if(!Caption(pixels,w,titles[i],x,39,col-4,14,clrSilver,true) ||
            !Caption(pixels,w,DoubleToString(prices[i],_Digits),x,56,col-4,18,clrWhite,true))
            return false;
      }
   }
   int rr_y=waiting ? 37 : 88;
   string rr="RR plan "+Ratio(f[13])+(narrow ? "  live " : "    live ")+Ratio(f[14]);
   if(!Caption(pixels,w,rr,12,rr_y,narrow ? w-24 : w-99,16,waiting ? clrSilver : clrLightSkyBlue,true) ||
      !Caption(pixels,w,age,narrow ? 12 : w-78,rr_y+extra,70,16,clrWhite)) return false;
   if(waiting)
   {
      string why=f[17];
      StringReplace(why,"SCORE_LOW",narrow ? "Score" : "Low score");
      StringReplace(why,"NEWS_HIGH",narrow ? "News" : "News HIGH");
      StringReplace(why,"RR_LOW","Low RR");
      StringReplace(why,"INVALID_PLAN",narrow ? "Plan" : "Invalid plan");
      StringReplace(why,","," / ");
      if(!Caption(pixels,w,why,12,63+extra,w-24,15,clrSilver,true)) return false;
   }
   panel_width=w;
   panel_height=h;
   return Paint("PANEL",pixels,w,h,false);
}

bool InBand(const double value)
{
   if(metal=="XAUUSD") return value>=500 && value<=20000;
   return metal=="XAGUSD" && value>=5 && value<=300;
}

// MR2 | metal | server UTC ms | revision | expiry UTC ms | state | side | score
//     | entry | sl | tp1 | tp2 | tp3 | planned | live | net | fomo | reasons
//     | bar UTC ms | signal ID | live price | ATR proxy | high news | END
void Display(const string body)
{
   string f[];
   if(StringSplit(body,'|',f)!=24 || f[0]!="MR2" || f[1]!=metal || f[23]!="END" ||
      !DigitsOnly(f[2]) || !DigitsOnly(f[3]) || !DigitsOnly(f[4]) || !DigitsOnly(f[18]) ||
      (f[22]!="0" && f[22]!="1"))
   { Inactive("STALE | invalid response"); return; }
   long server_ms=StringToInteger(f[2]);
   long rev=StringToInteger(f[3]);
   long expiry=StringToInteger(f[4]);
   long bar=StringToInteger(f[18]);
   long local_ms=(long)TimeGMT()*1000;
   if(bar<=0 || bar!=server_ms/BAR_MS*BAR_MS || bar!=local_ms/BAR_MS*BAR_MS ||
      f[19]!="sig-"+metal+"-"+IntegerToString(bar) || expiry-FEED_TTL_MS<bar)
   { Inactive("STALE | wrong bar / ID"); return; }
   if(rev<last_revision || rev<=0 || MathAbs((double)(server_ms-local_ms))>30000 ||
      expiry<=server_ms || expiry<=local_ms || expiry>server_ms+65000)
   { Inactive("STALE | clock / expired"); return; }
   // Age of the source snapshot, even when the same revision is polled again.
   long age_sec=(server_ms-(expiry-FEED_TTL_MS))/1000;
   string age="Age "+IntegerToString(age_sec>0 ? age_sec : 0)+"s";
   if(f[5]=="NO_DATA" || f[5]=="FLAT" || f[5]=="CLOSED")
   {
      if(f[6]!="FLAT" || f[16]!="0" || f[22]!="0" || f[21]!="-" ||
         (f[5]=="FLAT" && (bar==locked_bar || !DecimalText(f[20]) || !InBand(StringToDouble(f[20])))) ||
         (f[5]!="FLAT" && f[20]!="-"))
      { Inactive("STALE | bad idle state"); return; }
      last_revision=rev;
      Inactive(f[5]+"    "+age);
      return;
   }
   if((f[5]!="ACTIVE" && f[5]!="BLOCKED") || (f[6]!="BUY" && f[6]!="SELL") ||
      !DigitsOnly(f[7]) || StringToInteger(f[7])>100 || (f[16]!="0" && f[16]!="1") ||
      (f[5]=="ACTIVE" && (f[17]!="-" || f[16]!="0" || f[22]!="0" || StringToInteger(f[7])<65)) ||
      (f[5]=="BLOCKED" && (f[17]=="-" || StringLen(f[17])>90)))
   { Inactive("STALE | invalid state"); return; }
   for(int i=8;i<=15;i++)
   {
      if(i>=14 && f[i]=="-") continue;
      if(!DecimalText(f[i]) || (i<=12 && !InBand(StringToDouble(f[i]))) ||
         (i==13 && StringToDouble(f[i])<=0))
      { Inactive("STALE | bad price or RR"); return; }
   }
   if(!DecimalText(f[20]) || !InBand(StringToDouble(f[20])) ||
      !DecimalText(f[21]) || StringToDouble(f[21])<=0)
   { Inactive("STALE | wrong price scale"); return; }
   double entry=StringToDouble(f[8]),sl=StringToDouble(f[9]),tp1=StringToDouble(f[10]);
   double tp2=StringToDouble(f[11]),tp3=StringToDouble(f[12]);
   int side=(f[6]=="BUY" ? 1 : -1);
   if(side*(entry-sl)<=0 || side*(tp1-entry)<=0 || side*(tp2-tp1)<=0 || side*(tp3-tp2)<=0)
   { Inactive("STALE | bad levels"); return; }
   double price=StringToDouble(f[20]);
   double risk=side*(price-sl),reward=side*(tp1-price);
   if(f[5]=="ACTIVE" && (f[14]=="-" || StringToDouble(f[14])<1.6 ||
      risk<=0 || reward<=0 || reward/risk<1.6 ||
      MathAbs(reward/risk-StringToDouble(f[14]))>1e-7 ||
      side*(price-entry)>0.5*StringToDouble(f[21])+1e-8))
   { Inactive("STALE | unsafe ACTIVE"); return; }

   string fingerprint=f[6]+"|"+f[7]+"|"+f[21];
   for(int i=8;i<=13;i++) fingerprint+="|"+f[i];
   if(bar==locked_bar && fingerprint!=locked_plan)
   { Inactive("STALE | plan changed"); return; }
   locked_bar=bar;
   locked_plan=fingerprint;
   last_revision=rev;
   if(f[5]=="BLOCKED")
   {
      // A waiting plan must leave neither the previous direction nor price lines.
      if(plan_side!=0) ClearPlan();
      last_line="WAIT";
      if(!Panel(f,entry,sl,tp1,age)) { Inactive("STALE | drawing error"); return; }
      ChartRedraw(0);
      return;
   }
   string signature="plan-"+f[19];
   if(last_line!=signature)
   {
      if(!Level("ENTRY",entry,clrDodgerBlue,STYLE_SOLID) || !Level("SL",sl,clrTomato,STYLE_SOLID) ||
         !Level("TP1",tp1,clrLimeGreen,STYLE_SOLID) || !Level("TP2",tp2,clrLimeGreen,STYLE_DASH) ||
         !Level("TP3",tp3,clrLimeGreen,STYLE_DOT))
      { Inactive("STALE | drawing error"); return; }
   }
   if(!Panel(f,entry,sl,tp1,age)) { Inactive("STALE | drawing error"); return; }
   last_line=signature;
   plan_side=side;
   ArrangeTags();
   ChartRedraw(0);
}

int OnInit()
{
   // Resources are shared by terminal instances of the same program.
   prefix="MRBIT_VIEW_"+IntegerToString(ChartID())+"_";
   if(!Allowed())
   {
      Print("MRBIT Viewer requires login ending 0350, XAUUSDm or XAGUSDm, M15.");
      return INIT_FAILED;
   }
   // MT5 can reinitialize on a chart symbol change without reloading globals.
   last_revision=0;
   last_line="";
   locked_bar=0;
   locked_plan="";
   plan_side=0;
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
   if(prefix=="") return;
   ObjectsDeleteAll(0,prefix,0);
   ResourceFree("::"+prefix+"PANEL");
   for(int i=0;i<5;i++) ResourceFree("::"+prefix+"TAG_"+tags[i]);
   ChartRedraw(0);
}
