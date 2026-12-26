"""Private, loopback-only T-Bank DEMO checkout; never deploy as a public service."""
import hashlib, hmac, html, json, os, secrets, sqlite3, urllib.request, urllib.parse, urllib.error
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path

API = "https://securepay.tinkoff.ru/v2/"
CATALOG = {"START": 2000000, "PRO": 2500000, "MENTOR": 3500000, "GROUP": 6000000, "INDIVIDUAL": 10000000}
PORT = int(os.getenv("BRITNEY_TEST_PORT", "8788"))
ORIGIN = f"http://127.0.0.1:{PORT}"
KEY = os.getenv("TBANK_DEMO_TERMINAL", "")
PASSWORD = os.getenv("TBANK_DEMO_PASSWORD", "")
BEARER = os.getenv("TBANK_DEMO_BEARER", "")
DB = Path(os.getenv("BRITNEY_TEST_DB", str(Path.home()/".britney-payment-demo.sqlite3")))
CSRF = secrets.token_urlsafe(32)

def sign(fields, password):
    values = {k: str(v).lower() if isinstance(v, bool) else str(v)
              for k,v in fields.items() if k not in ("Token","Password") and isinstance(v,(str,int,bool))}
    values["Password"] = password
    return hashlib.sha256("".join(values[k] for k in sorted(values)).encode()).hexdigest()

def config():
    if not KEY.endswith("DEMO") or not PASSWORD:
        raise RuntimeError("Only a DEMO terminal and its password are accepted")

def bank(method, fields):
    config()
    if method not in ("Init","GetState","Cancel"):
        raise ValueError("Unsupported bank method")
    data = {"TerminalKey": KEY, **fields}
    data["Token"] = sign(data, PASSWORD)
    headers = {"Content-Type":"application/json"}
    if BEARER:
        headers["Authorization"] = "Bearer " + BEARER
    request = urllib.request.Request(API+method, json.dumps(data).encode(), headers)
    # Do not send credentials to a redirected URL.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            raise RuntimeError("Unexpected API redirect")
    with urllib.request.build_opener(NoRedirect).open(request,timeout=15) as response:
        result = json.loads(response.read(65536))
    if result.get("Success") is not True:
        raise RuntimeError("Bank rejected request: " + str(result.get("ErrorCode","unknown"))[:30])
    if result.get("TerminalKey") != KEY:
        raise RuntimeError("Terminal mismatch")
    return result

def db():
    return sqlite3.connect(DB)

def setup():
    with db() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,tier TEXT NOT NULL,
          amount INTEGER NOT NULL,payment_id TEXT UNIQUE,status TEXT NOT NULL,payment_url TEXT)""")
    try: DB.chmod(0o600)
    except OSError: pass

def order_get(oid):
    with db() as c:
        c.row_factory = sqlite3.Row
        return c.execute("SELECT * FROM orders WHERE id=?",(oid,)).fetchone()

def payment_url(url):
    p=urllib.parse.urlsplit(url)
    host=p.hostname or ""
    if p.scheme!="https" or p.username or p.password or not (host in ("tbank.ru","tinkoff.ru") or host.endswith((".tbank.ru",".tinkoff.ru"))):
        raise RuntimeError("Untrusted payment URL")
    return url

def init(tier):
    amount=CATALOG[tier]
    oid="btest-"+secrets.token_hex(12)
    with db() as c:
        c.execute("INSERT INTO orders(id,tier,amount,status) VALUES(?,?,?,?)",(oid,tier,amount,"INIT_PENDING"))
    # No automatic retry on timeout: the bank might have created a payment.
    result=bank("Init",{"Amount":amount,"OrderId":oid,"Description":"BRITNEY DEMO "+tier,
                        "SuccessURL":ORIGIN+"/?order="+oid,"FailURL":ORIGIN+"/?order="+oid})
    if result.get("OrderId")!=oid or result.get("Amount")!=amount:
        raise RuntimeError("Init amount/order mismatch")
    pid=str(result["PaymentId"])
    if not pid.isdigit(): raise RuntimeError("Invalid payment identifier")
    url=payment_url(result["PaymentURL"])
    with db() as c:
        c.execute("UPDATE orders SET payment_id=?,status=?,payment_url=? WHERE id=?",
                  (pid,str(result.get("Status","NEW")),url,oid))
    return oid

def verify_state(row,result):
    if (result.get("OrderId")!=row["id"] or str(result.get("PaymentId"))!=row["payment_id"]
        or result.get("Amount")!=row["amount"]):
        raise RuntimeError("Order/payment/amount mismatch")
    status=result.get("Status")
    if not isinstance(status,str): raise RuntimeError("Missing status")
    return status

def refresh(oid):
    row=order_get(oid)
    if not row or not row["payment_id"]: raise ValueError("No known payment")
    result=bank("GetState",{"PaymentId":row["payment_id"]})
    status=verify_state(row,result)
    with db() as c: c.execute("UPDATE orders SET status=? WHERE id=?",(status,oid))
    return status

def cancel(oid):
    row=order_get(oid)
    if not row: raise ValueError("Unknown order")
    status=refresh(oid)
    if status not in ("AUTHORIZED","CONFIRMED"): raise ValueError("Not refundable")
    # Full DEMO refund only. No blind retry if the request fails.
    result=bank("Cancel",{"PaymentId":row["payment_id"],"Amount":row["amount"]})
    if str(result.get("PaymentId"))!=row["payment_id"] or result.get("OrderId")!=oid:
        raise RuntimeError("Cancel mismatch")
    return result.get("Status","CHECK_STATE")

def page(oid="", message="", tier=""):
    esc=html.escape
    options="".join(f'<option value="{t}" {"selected" if t==tier else ""}>{t} — {a//100:,} ₽</option>' for t,a in CATALOG.items())
    row=order_get(oid) if oid else None
    detail=""
    if row:
        detail=f'<p>Заказ: {esc(row["id"])} · {esc(row["tier"])} · {row["amount"]//100:,} ₽</p><p>Статус: <b>{esc(row["status"])}</b></p>'
        if row["payment_url"]:
            detail+=f'<p><a href="{esc(payment_url(row["payment_url"]),quote=True)}">Открыть тестовую форму банка</a></p>'
            for action,label in (("state","Проверить статус"),("cancel","Тестовый возврат")):
                detail+=f'<form method="post" action="/{action}"><input type="hidden" name="csrf" value="{CSRF}"><input type="hidden" name="order" value="{esc(oid)}"><button>{label}</button></form>'
    return f"""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>BRITNEY / DEMO</title><style>body{{max-width:650px;margin:40px auto;padding:20px;background:#171414;color:#fff;font:17px system-ui}}button,select{{font:inherit;padding:12px;margin:8px 0}}a{{color:#ffa8a4}}p{{line-height:1.5}}</style>
    <p><a href="/britney/?payment-demo=1">← К тестовой странице BRITNEY</a></p><h1>BRITNEY / тест оплаты</h1><p>Только тестовые карты из кабинета банка. Реальная оплата, чеки, выдача доступа и рассрочка выключены. Тестовые цены; PRO требует сверки.</p>
    <form method="post" action="/init"><input type="hidden" name="csrf" value="{CSRF}"><label>Тариф <select name="tier">{options}</select></label><br><button>Создать тестовый платёж</button></form>
    <p role="status">{esc(message)}</p>{detail}</html>"""

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send_html(self, body, code=200):
        self.send_response(code); self.send_header("Content-Type","text/html; charset=utf-8")
        self.send_header("Cache-Control","no-store"); self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer"); self.send_header("X-Frame-Options","DENY")
        self.end_headers(); self.wfile.write(body.encode())
    def valid_host(self):
        return self.headers.get("Host")==f"127.0.0.1:{PORT}"
    def do_GET(self):
        if not self.valid_host(): return self.send_html("Forbidden",403)
        u=urllib.parse.urlsplit(self.path)
        if u.path=="/britney/":
            return self.send_html((Path(__file__).resolve().parent.parent/"index.html").read_text(encoding="utf-8"))
        if u.path!="/": return self.send_html("Not found",404)
        q=urllib.parse.parse_qs(u.query)
        oid=q.get("order",[""])[0]
        return self.send_html(page(oid,tier=q.get("tier",[""])[0]))
    def do_POST(self):
        if not self.valid_host() or self.headers.get("Origin")!=ORIGIN:
            return self.send_html("Forbidden",403)
        oid=""
        try:
            n=int(self.headers.get("Content-Length","0"))
            if n<1 or n>4096: raise ValueError("Invalid length")
            form=urllib.parse.parse_qs(self.rfile.read(n).decode(),max_num_fields=6)
            if not hmac.compare_digest(form.get("csrf",[""])[0],CSRF): return self.send_html("Forbidden",403)
            oid=form.get("order",[""])[0]
            if self.path=="/init":
                oid=init(form["tier"][0]); msg="Тестовый заказ создан."
            elif self.path=="/state": msg="Статус банка: "+refresh(oid)
            elif self.path=="/cancel": msg="Ответ на тестовый возврат: "+str(cancel(oid))+". Проверьте статус."
            else: return self.send_html("Not found",404)
            return self.send_html(page(oid,msg))
        except (RuntimeError,ValueError,KeyError,urllib.error.URLError,TimeoutError):
            return self.send_html(page(oid,"Операция не подтверждена. Проверьте терминал и заказ в банке перед повтором."),400)
if __name__=="__main__":
    config(); setup()
    print("Private DEMO checkout:",ORIGIN)
    HTTPServer(("127.0.0.1",PORT),Handler).serve_forever()
