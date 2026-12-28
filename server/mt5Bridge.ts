import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TradeSide } from '../shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'server-data');
const CONFIG_FILE = path.join(DATA_DIR, 'mt5-bridge.json');
const ONLINE_WINDOW_MS = 15_000;
const COMMAND_TIMEOUT_MS = 15_000;

export type EaCommandAction = 'BUY' | 'SELL' | 'CLOSE';

export interface EaCommand {
  id: string;
  action: EaCommandAction;
  symbol: string;
  volume: number;
  sl: number;
  tp: number;
  ticket: number;
  targetLogin?: string;
  createdAt: number;
  status: 'pending' | 'dispatched';
}

export interface EaCommandResult {
  ok: boolean;
  ticket?: string;
  price?: number;
  message: string;
}

export interface EaHeartbeatInput {
  login?: string;
  server?: string;
  balance?: number;
  equity?: number;
  currency?: string;
  openTickets?: number;
}

export interface EaStatusSnapshot {
  online: boolean;
  lastSeenAt: number | null;
  accountLogin: string | null;
  server: string | null;
  balance: number | null;
  equity: number | null;
  currency: string | null;
  openTickets: number;
  pendingCommands: number;
  pollCount: number;
  lastLatencyMs: number | null;
  envManaged: boolean;
}

export interface EaOrderRequest {
  symbol: string;
  side: TradeSide;
  volume: number;
  stopLoss: number;
  takeProfit: number;
  accountLogin?: string;
}

interface PendingWaiter {
  cmd: EaCommand;
  resolve: (result: EaCommandResult) => void;
  timer: NodeJS.Timeout;
}

interface PersistedBridgeConfig {
  token: string;
  createdAt: number;
}

function safeTokenEquals(expected: string, candidate: string): boolean {
  if (!expected || !candidate) return false;
  const a = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const b = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function sanitizeField(val: string, maxLen = 120): string {
  return val.replace(/[\r\n|]+/g, ' ').trim().slice(0, maxLen);
}

function generateToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

class Mt5EaBridge {
  private token: string;
  private envManaged: boolean;
  private lastSeenAt: number | null = null;
  private accountLogin: string | null = null;
  private server: string | null = null;
  private balance: number | null = null;
  private equity: number | null = null;
  private currency: string | null = null;
  private openTickets = 0;
  private pollCount = 0;
  private lastLatencyMs: number | null = null;
  private waiters = new Map<string, PendingWaiter>();

  constructor() {
    const envToken = process.env.MT5_BRIDGE_TOKEN?.trim();
    if (envToken) {
      this.token = envToken;
      this.envManaged = true;
    } else {
      this.envManaged = false;
      this.token = this.loadOrCreateToken();
    }
  }

  private loadOrCreateToken(): string {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedBridgeConfig>;
        if (typeof parsed.token === 'string' && parsed.token.trim().length >= 24) {
          return parsed.token.trim();
        }
      }
    } catch {
      // regenerate below if file is unreadable
    }
    const fresh = generateToken();
    this.saveToken(fresh);
    return fresh;
  }

  private saveToken(token: string): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
      }
      const payload: PersistedBridgeConfig = { token, createdAt: Date.now() };
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
    } catch {
      // keep in memory if filesystem is read-only
    }
  }

  public getToken(): string {
    return this.token;
  }

  public isEnvManaged(): boolean {
    return this.envManaged;
  }

  public rotateToken(): { ok: boolean; token?: string; error?: string } {
    if (this.envManaged) {
      return {
        ok: false,
        error: 'MT5_BRIDGE_TOKEN is managed via server environment variables.',
      };
    }
    const fresh = generateToken();
    this.token = fresh;
    this.saveToken(fresh);
    return { ok: true, token: fresh };
  }

  public verifyRequestToken(authHeader?: string, bodyToken?: string): boolean {
    let candidate = '';
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      candidate = authHeader.slice(7).trim();
    } else if (bodyToken) {
      candidate = bodyToken.trim();
    }
    return safeTokenEquals(this.token, candidate);
  }

  public isOnline(): boolean {
    return this.lastSeenAt !== null && Date.now() - this.lastSeenAt <= ONLINE_WINDOW_MS;
  }

  public getStatus(): EaStatusSnapshot {
    let pendingCommands = 0;
    for (const w of this.waiters.values()) {
      if (w.cmd.status === 'pending') pendingCommands++;
    }
    return {
      online: this.isOnline(),
      lastSeenAt: this.lastSeenAt,
      accountLogin: this.accountLogin,
      server: this.server,
      balance: this.balance,
      equity: this.equity,
      currency: this.currency,
      openTickets: this.openTickets,
      pendingCommands,
      pollCount: this.pollCount,
      lastLatencyMs: this.lastLatencyMs,
      envManaged: this.envManaged,
    };
  }

  public recordHeartbeat(input: EaHeartbeatInput): void {
    const now = Date.now();
    this.lastSeenAt = now;
    this.pollCount += 1;
    if (input.login) this.accountLogin = sanitizeField(input.login, 40);
    if (input.server) this.server = sanitizeField(input.server, 80);
    if (typeof input.balance === 'number' && Number.isFinite(input.balance)) {
      this.balance = input.balance;
    }
    if (typeof input.equity === 'number' && Number.isFinite(input.equity)) {
      this.equity = input.equity;
    }
    if (input.currency) this.currency = sanitizeField(input.currency, 12).toUpperCase();
    if (typeof input.openTickets === 'number' && Number.isFinite(input.openTickets)) {
      this.openTickets = Math.max(0, Math.round(input.openTickets));
    }
  }

  public pullPendingCommands(accountLogin?: string): EaCommand[] {
    const cleanLogin = accountLogin?.trim();
    const out: EaCommand[] = [];
    for (const waiter of this.waiters.values()) {
      if (waiter.cmd.status !== 'pending') continue;
      if (
        waiter.cmd.targetLogin &&
        cleanLogin &&
        waiter.cmd.targetLogin !== cleanLogin
      ) {
        continue;
      }
      waiter.cmd.status = 'dispatched';
      out.push(waiter.cmd);
    }
    return out;
  }

  public formatCommandsPipe(commands: EaCommand[]): string {
    if (commands.length === 0) return 'OK';
    return commands
      .map((c) =>
        [
          'CMD',
          sanitizeField(c.id, 40),
          c.action,
          sanitizeField(c.symbol, 32),
          c.volume.toFixed(2),
          c.sl.toFixed(5),
          c.tp.toFixed(5),
          String(c.ticket),
        ].join('|'),
      )
      .join('\n');
  }

  public ackCommand(input: {
    id: string;
    ok: boolean;
    ticket?: string;
    price?: number;
    message?: string;
  }): boolean {
    const waiter = this.waiters.get(input.id);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.waiters.delete(input.id);
    this.lastLatencyMs = Math.max(0, Date.now() - waiter.cmd.createdAt);
    this.lastSeenAt = Date.now();
    waiter.resolve({
      ok: input.ok,
      ticket: input.ticket ? sanitizeField(input.ticket, 40) : undefined,
      price: typeof input.price === 'number' && Number.isFinite(input.price) && input.price > 0
        ? input.price
        : undefined,
      message: input.message ? sanitizeField(input.message, 200) : input.ok ? 'Executed by MT5 EA.' : 'MT5 EA rejected command.',
    });
    return true;
  }

  private enqueue(cmdBase: Omit<EaCommand, 'id' | 'createdAt' | 'status'>): Promise<EaCommandResult> {
    if (!this.isOnline()) {
      return Promise.resolve({
        ok: false,
        message: 'MT5 Expert Advisor is offline. Attach KestrelBridge.mq5 to an MT5 chart and enable WebRequest for this server URL.',
      });
    }
    const id = crypto.randomBytes(6).toString('hex').toUpperCase();
    const cmd: EaCommand = {
      ...cmdBase,
      id,
      createdAt: Date.now(),
      status: 'pending',
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        resolve({
          ok: false,
          message: `MT5 EA did not confirm command ${id} within ${COMMAND_TIMEOUT_MS / 1000}s.`,
        });
      }, COMMAND_TIMEOUT_MS);
      this.waiters.set(id, { cmd, resolve, timer });
    });
  }

  public enqueueOrder(req: EaOrderRequest): Promise<EaCommandResult> {
    return this.enqueue({
      action: req.side === 'LONG' ? 'BUY' : 'SELL',
      symbol: sanitizeField(req.symbol, 32),
      volume: Math.max(0.01, req.volume),
      sl: Math.max(0, req.stopLoss),
      tp: Math.max(0, req.takeProfit),
      ticket: 0,
      targetLogin: req.accountLogin?.trim() || undefined,
    });
  }

  public enqueueClose(ticket: number, accountLogin?: string): Promise<EaCommandResult> {
    if (!Number.isFinite(ticket) || ticket <= 0) {
      return Promise.resolve({ ok: false, message: 'Invalid MT5 ticket number.' });
    }
    return this.enqueue({
      action: 'CLOSE',
      symbol: '',
      volume: 0,
      sl: 0,
      tp: 0,
      ticket: Math.round(ticket),
      targetLogin: accountLogin?.trim() || undefined,
    });
  }
}

export const mt5Bridge = new Mt5EaBridge();

export function buildMql5ExpertSource(serverBaseUrl: string): string {
  const cleanUrl = serverBaseUrl
    .replace(/[\r\n"\\]+/g, '')
    .replace(/\/+$/, '')
    .trim();

  return `//+------------------------------------------------------------------+
//|                                                KestrelBridge.mq5 |
//|   Free MT5 Expert Advisor HTTP Bridge for Kestrel Desk           |
//|   Works on Windows and Linux/Wine MT5 with zero DLL dependencies |
//+------------------------------------------------------------------+
#property copyright "Kestrel Desk"
#property version   "1.00"
#property strict

#include <Trade\\Trade.mqh>

input string InpServerUrl    = "${cleanUrl}"; // Kestrel Desk Server URL
input string InpBridgeToken  = "";             // Paste Bridge Token from Brokerages tab
input int    InpPollSeconds  = 2;              // Poll interval (seconds)
input long   InpMagicNumber  = 202601;         // Magic number for Kestrel orders
input int    InpDeviationPts = 20;             // Max slippage in points

CTrade trade;
string g_lastStatus = "Starting...";

int OnInit()
{
   trade.SetExpertMagicNumber(InpMagicNumber);
   trade.SetDeviationInPoints(InpDeviationPts);
   trade.SetAsyncMode(false);

   if(StringLen(InpBridgeToken) == 0)
   {
      g_lastStatus = "Paused: paste InpBridgeToken in EA Inputs";
      Print("KestrelBridge: Set InpBridgeToken from the Brokerages tab before trading.");
   }
   else
   {
      g_lastStatus = "Connecting to " + InpServerUrl;
   }

   EventSetTimer(MathMax(InpPollSeconds, 1));
   UpdateChartComment();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}

void OnTimer()
{
   if(StringLen(InpBridgeToken) == 0)
   {
      g_lastStatus = "Missing InpBridgeToken";
      UpdateChartComment();
      return;
   }

   string url = TrimSlash(InpServerUrl) + "/api/mt5-ea/poll";
   string body = StringFormat(
      "login=%s&server=%s&balance=%.2f&equity=%.2f&currency=%s&openTickets=%d",
      UrlEncode(IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))),
      UrlEncode(AccountInfoString(ACCOUNT_SERVER)),
      AccountInfoDouble(ACCOUNT_BALANCE),
      AccountInfoDouble(ACCOUNT_EQUITY),
      UrlEncode(AccountInfoString(ACCOUNT_CURRENCY)),
      CountManagedPositions()
   );

   string response = "";
   int httpCode = HttpPostForm(url, body, response);

   if(httpCode == -1)
   {
      int err = GetLastError();
      g_lastStatus = StringFormat("WebRequest error %d (add URL in Options -> Expert Advisors)", err);
      Print("KestrelBridge: ", g_lastStatus);
      UpdateChartComment();
      return;
   }

   if(httpCode != 200)
   {
      g_lastStatus = StringFormat("Server HTTP %d (check URL & Bridge Token)", httpCode);
      UpdateChartComment();
      return;
   }

   g_lastStatus = StringFormat("Connected · %s", TimeToString(TimeLocal(), TIME_SECONDS));
   ProcessCommands(response);
   UpdateChartComment();
}

void ProcessCommands(string raw)
{
   StringReplace(raw, "\\r", "");
   string lines[];
   int count = StringSplit(raw, '\\n', lines);
   for(int i = 0; i < count; i++)
   {
      string line = lines[i];
      StringTrimLeft(line);
      StringTrimRight(line);
      if(StringFind(line, "CMD|") != 0)
         continue;

      string parts[];
      int n = StringSplit(line, '|', parts);
      if(n < 8)
         continue;

      string cmdId  = parts[1];
      string action = parts[2];
      string symbol = parts[3];
      double volume = StringToDouble(parts[4]);
      double sl     = StringToDouble(parts[5]);
      double tp     = StringToDouble(parts[6]);
      ulong  ticket = (ulong)StringToInteger(parts[7]);

      if(action == "BUY" || action == "SELL")
         ExecuteOpenOrder(cmdId, action, symbol, volume, sl, tp);
      else if(action == "CLOSE")
         ExecuteCloseOrder(cmdId, ticket);
   }
}

void ExecuteOpenOrder(string cmdId, string action, string symbol, double reqVol, double sl, double tp)
{
   if(!SymbolSelect(symbol, true))
   {
      SendAck(cmdId, false, "0", 0.0, "Symbol not found in MT5 Market Watch: " + symbol);
      return;
   }

   double volMin  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double volMax  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   double volStep = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
   if(volStep <= 0.0) volStep = 0.01;
   double vol = MathFloor(reqVol / volStep) * volStep;
   if(vol < volMin) vol = volMin;
   if(vol > volMax) vol = volMax;
   vol = NormalizeDouble(vol, 2);

   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   double normSl = (sl > 0.0) ? NormalizeDouble(sl, digits) : 0.0;
   double normTp = (tp > 0.0) ? NormalizeDouble(tp, digits) : 0.0;

   bool ok = false;
   if(action == "BUY")
      ok = trade.Buy(vol, symbol, 0.0, normSl, normTp, "Kestrel Desk");
   else
      ok = trade.Sell(vol, symbol, 0.0, normSl, normTp, "Kestrel Desk");

   if(ok)
   {
      ulong dealTicket = trade.ResultOrder();
      double fillPrice = trade.ResultPrice();
      string msg = StringFormat("Filled %s %.2f %s @ %.*f", action, vol, symbol, digits, fillPrice);
      Print("KestrelBridge: ", msg);
      SendAck(cmdId, true, IntegerToString(dealTicket), fillPrice, msg);
   }
   else
   {
      string msg = StringFormat("MT5 retcode %d: %s", trade.ResultRetcode(), trade.ResultRetcodeDescription());
      Print("KestrelBridge: Order failed - ", msg);
      SendAck(cmdId, false, "0", 0.0, msg);
   }
}

void ExecuteCloseOrder(string cmdId, ulong ticket)
{
   if(ticket == 0)
   {
      SendAck(cmdId, false, "0", 0.0, "Invalid MT5 ticket");
      return;
   }

   bool ok = trade.PositionClose(ticket);
   if(ok)
   {
      double price = trade.ResultPrice();
      SendAck(cmdId, true, IntegerToString(ticket), price, "Closed position #" + IntegerToString(ticket));
   }
   else
   {
      string msg = StringFormat("Close retcode %d: %s", trade.ResultRetcode(), trade.ResultRetcodeDescription());
      SendAck(cmdId, false, IntegerToString(ticket), 0.0, msg);
   }
}

void SendAck(string cmdId, bool ok, string ticket, double price, string message)
{
   string url = TrimSlash(InpServerUrl) + "/api/mt5-ea/ack";
   string body = StringFormat(
      "id=%s&ok=%s&ticket=%s&price=%.5f&message=%s",
      UrlEncode(cmdId),
      ok ? "1" : "0",
      UrlEncode(ticket),
      price,
      UrlEncode(message)
   );
   string ignored = "";
   HttpPostForm(url, body, ignored);
}

int HttpPostForm(string url, string body, string &outText)
{
   char post[];
   char result[];
   string headers = "Content-Type: application/x-www-form-urlencoded\\r\\n"
                  + "Authorization: Bearer " + InpBridgeToken + "\\r\\n";
   string resultHeaders = "";

   int bodyLen = StringLen(body);
   StringToCharArray(body, post, 0, bodyLen, CP_UTF8);

   ResetLastError();
   int code = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   if(code > 0 && ArraySize(result) > 0)
      outText = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return code;
}

int CountManagedPositions()
{
   int total = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      if(PositionGetTicket(i) > 0)
      {
         if(PositionGetInteger(POSITION_MAGIC) == InpMagicNumber)
            total++;
      }
   }
   return total;
}

string TrimSlash(string s)
{
   while(StringLen(s) > 0 && StringSubstr(s, StringLen(s) - 1, 1) == "/")
      s = StringSubstr(s, 0, StringLen(s) - 1);
   return s;
}

string UrlEncode(string s)
{
   string out = "";
   uchar bytes[];
   int len = StringToCharArray(s, bytes, 0, StringLen(s), CP_UTF8);
   for(int i = 0; i < len; i++)
   {
      uchar c = bytes[i];
      if((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.')
         out += CharToString(c);
      else
         out += StringFormat("%%%02X", c);
   }
   return out;
}

void UpdateChartComment()
{
   Comment(
      "Kestrel Desk MT5 Bridge\\n",
      "Status: ", g_lastStatus, "\\n",
      "Account: ", IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)),
      " (", AccountInfoString(ACCOUNT_SERVER), ")\\n",
      "Balance: ", DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2), " ",
      AccountInfoString(ACCOUNT_CURRENCY), "\\n",
      "Managed Positions: ", IntegerToString(CountManagedPositions())
   );
}
//+------------------------------------------------------------------+
`;
}
