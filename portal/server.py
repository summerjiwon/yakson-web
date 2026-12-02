import argparse
import hashlib
import json
import os
import re
import secrets
import sqlite3
import tempfile
from collections import deque
from datetime import UTC, timedelta
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit

from .storage import SEOUL, audit, check_password, database, encode_password, parse_time, seed, setup, utc_now

ROOT = Path(__file__).resolve().parents[1]
CLINICAL = ("worker", "pharmacist")
STATIC = {
    "/portal/app.js": ("portal/app.js", "text/javascript"),
    "/portal/styles.css": ("portal/styles.css", "text/css"),
    "/styles.css": ("styles.css", "text/css"),
    "/assets/NotoSansKR.ttf": ("assets/NotoSansKR.ttf", "font/ttf"),
}
SHELL = (ROOT / "portal/index.html").read_bytes()


class Failure(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def fail(status=404, message="대상을 찾을 수 없어요."):
    raise Failure(status, message)


def row(conn, sql, args=()):
    result = conn.execute(sql, args).fetchone()
    if result is None:
        fail()
    return result


def rows(conn, sql, args=()):
    return [dict(item) for item in conn.execute(sql, args)]


def required(data, name, limit=120):
    value = data.get(name)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        fail(400, "입력한 내용을 확인해 주세요.")
    return value.strip()


def guard_role(user, allowed):
    if user["role"] not in allowed:
        fail(403, "이 화면에 접근할 권한이 없어요.")


def person_for(conn, user, person):
    guard_role(user, CLINICAL)
    return row(conn, """
        SELECT p.* FROM people p JOIN assignments a ON p.id=a.person
        WHERE p.id=? AND p.org=? AND a.worker=?
    """, (person, user["org"], user["id"]))


def worker_for(conn, org, worker, person=None):
    result = row(conn, """
        SELECT id,name,active FROM users WHERE id=? AND org=? AND role IN ('worker','pharmacist')
    """, (worker, org))
    if person is not None:
        if not result["active"]:
            fail(400, "활성 계정을 선택해 주세요.")
        row(conn, "SELECT 1 FROM assignments WHERE worker=? AND person=?", (worker, person))
    return result


def person_visits(conn, person):
    return rows(conn, """
        SELECT v.id, v.person, v.at, v.worker, u.name AS worker_name, v.purpose,
               v.cancelled, n.id AS note_id, n.body, n.updated
        FROM visits v JOIN users u ON u.id=v.worker LEFT JOIN notes n ON n.visit=v.id
        WHERE v.person=? ORDER BY v.at DESC
    """, (person,))


def visit_for(conn, user, visit):
    result = row(conn, "SELECT * FROM visits WHERE id=?", (visit,))
    person_for(conn, user, result["person"])
    return result


def available_contacts(org, person, conn):
    return {
        "workers": rows(conn, """SELECT u.id,u.name FROM users u JOIN assignments a ON a.worker=u.id
            WHERE a.person=? AND u.org=? AND u.active=1 AND u.role IN ('worker','pharmacist') ORDER BY u.name""", (person, org)),
        "guardians": rows(conn, """SELECT u.id,u.name FROM users u JOIN family f ON f.guardian=u.id
            WHERE f.person=? AND u.org=? AND u.active=1 AND u.role='guardian' ORDER BY u.name""", (person,org)),
    }


def day_bounds():
    today = utc_now().astimezone(SEOUL).replace(hour=0, minute=0, second=0, microsecond=0)
    return today.astimezone(UTC).isoformat(), (today + timedelta(days=1)).astimezone(UTC).isoformat()


def overview(conn, user):
    guard_role(user, CLINICAL)
    start, end = day_bounds()
    now = utc_now().isoformat()
    result = rows(conn, """
        WITH status AS (
            SELECT d.person,count(*) AS pending,max(d.due) AS newest_due
            FROM doses d LEFT JOIN reviews r ON r.person=d.person
            WHERE d.taken IS NULL AND d.due>=? AND d.due<?
              AND datetime(d.due,'+120 minutes') < datetime(?)
              AND (r.reviewed IS NULL OR datetime(r.reviewed)<datetime(d.due,'+120 minutes'))
            GROUP BY d.person
        )
        SELECT p.id,p.name,coalesce(s.pending,0) AS pending,
            coalesce(s.pending,0)>0 AND coalesce(datetime(z.checked)>=datetime(s.newest_due,'+120 minutes'),0) AS missed,
            (SELECT min(at) FROM visits WHERE person=p.id AND cancelled=0 AND at>=?) AS next_visit,
            (SELECT count(*) FROM visits WHERE person=p.id AND cancelled=0 AND at>=? AND at<?) AS today_visits,
            z.checked FROM people p JOIN assignments a ON a.person=p.id
            LEFT JOIN status s ON s.person=p.id LEFT JOIN sync z ON z.person=p.id
            WHERE p.org=? AND a.worker=?
            ORDER BY missed DESC,pending DESC,p.name
    """, (start,end,now,now,start,end,user["org"],user["id"]))
    audit(conn, user["id"], user["org"], "people.list")
    return {"people": result, "todayVisits": sum(item["today_visits"] for item in result)}


def admin_data(conn, user):
    guard_role(user, ("admin",))
    return {
        "ranking": rows(conn, """SELECT p.name, r.score, r.checked FROM reward_scores r JOIN people p ON p.id=r.person
                    WHERE p.org=? AND r.score>0 ORDER BY r.score DESC,r.checked,p.id LIMIT 3""", (user["org"],)),
        "staff": rows(conn, "SELECT id,name,role,active FROM users WHERE org=? AND role IN ('worker','pharmacist') ORDER BY name", (user["org"],)),
        "people": rows(conn, "SELECT id,name FROM people WHERE org=? ORDER BY name", (user["org"],)),
        "assignments": rows(conn, """SELECT a.worker,a.person FROM assignments a
            JOIN users u ON a.worker=u.id JOIN people p ON a.person=p.id WHERE u.org=? AND p.org=?""", (user["org"],user["org"])),
        "audit": rows(conn, """SELECT a.actor,a.target,a.action,a.at,a.result FROM audit a
            JOIN users u ON u.id=a.actor WHERE u.org=? ORDER BY a.id DESC LIMIT 30""", (user["org"],)),
    }


def mobile_sync(conn, user, data):
    guard_role(user, ("senior",))
    link = row(conn, "SELECT p.id FROM mobile_accounts m JOIN people p ON p.id=m.person WHERE m.user=? AND p.org=?", (user["id"],user["org"]))
    person = link["id"]
    entries = data.get("occurrences")
    if not isinstance(entries, list) or len(entries) > 150:
        fail(400, "회차 목록을 확인해 주세요.")
    through = parse_time(required(data, "checkedThrough", 50))
    now = utc_now()
    if through > now + timedelta(minutes=2):
        fail(400, "동기화 시각을 확인해 주세요.")
    for entry in entries:
        if not isinstance(entry, dict):
            fail(400)
        schedule = required(entry,"scheduleId",80)
        drug = required(entry,"medicationId",80)
        name = required(entry,"name")
        due = parse_time(required(entry,"dueAt",50))
        taken = parse_time(required(entry,"takenAt",50)) if entry.get("takenAt") is not None else None
        if taken and (taken > through or not due-timedelta(hours=1) <= taken <= due+timedelta(hours=2)):
            fail(400, "복약 기록 시간 범위를 확인해 주세요.")
        existing = conn.execute("SELECT drug FROM schedules WHERE person=? AND schedule=?", (person,schedule)).fetchone()
        if existing and existing["drug"] != drug:
            fail(409, "기존 일정과 약 정보가 일치하지 않아요.")
        conn.execute("INSERT INTO schedules VALUES (?,?,?,?) ON CONFLICT(person,schedule) DO UPDATE SET name=excluded.name", (person,schedule,drug,name))
        conn.execute("""INSERT INTO doses VALUES (?,?,?,?,?)
            ON CONFLICT(person,schedule,due) DO UPDATE SET
                taken=coalesce(doses.taken,excluded.taken),
                name=CASE WHEN doses.taken IS NULL THEN excluded.name ELSE doses.name END""",
            (person,schedule,due.isoformat(),taken.isoformat() if taken else None,name))
    conn.execute("""INSERT INTO sync VALUES (?,?) ON CONFLICT(person) DO UPDATE SET
        checked=max(sync.checked,excluded.checked)""", (person,min(now,through).isoformat()))
    audit(conn,user["id"],person,"dose.sync")
    return {"ok": True}


def dispatch(conn, user, method, path, data):
    from .storage import occurrence_state

    actor, org = user["id"],user["org"]
    if method == "POST" and path == "/api/admin/drugs":
        guard_role(user, ("admin", "pharmacist", "worker"))
        from .drug_info import lookup
        return lookup(required(data, "query", 80))
    if method == "POST" and path == "/api/admin/rewards":
        guard_role(user, ("admin",))
        person = required(data, "person", 80)
        score = data.get("score")
        if type(score) is not int or not 0 <= score <= 1000000:
            fail(400, "확인한 포인트를 정수로 입력해 주세요.")
        row(conn, "SELECT id FROM people WHERE org=? AND id=?", (org, person))
        conn.execute("INSERT INTO reward_scores VALUES (?,?,?) ON CONFLICT(person) DO UPDATE SET score=excluded.score, checked=CASE WHEN reward_scores.score=excluded.score THEN reward_scores.checked ELSE excluded.checked END", (person, score, utc_now().isoformat()))
        audit(conn, actor, person, "reward.verify")
        return {"ok": True}
    if method == "GET" and path == "/api/me":
        return {key:user[key] for key in ("id","name","role","csrf")}
    if method == "GET" and path == "/api/overview":
        return overview(conn,user)
    if method == "GET" and path == "/api/admin":
        audit(conn,actor,org,"admin.read")
        return admin_data(conn,user)
    if method == "GET" and path == "/api/family":
        guard_role(user, ("guardian",))
        result = rows(conn, """SELECT s.summary,s.at,s.version,p.name
            FROM shares s JOIN notes n ON n.id=s.note JOIN visits v ON n.visit=v.id
            JOIN people p ON p.id=v.person JOIN family f ON f.person=p.id AND f.guardian=s.guardian
            WHERE s.guardian=? AND p.org=? ORDER BY s.id DESC""", (actor,org))
        audit(conn,actor,actor,"family.read")
        return {"shares":result}
    match = re.fullmatch(r"/api/people/([a-zA-Z0-9_-]{1,80})(/review)?",path)
    if match:
        person, review = match.groups()
        p = person_for(conn,user,person)
        if method == "POST" and review:
            conn.execute("""INSERT INTO reviews VALUES (?,?,?) ON CONFLICT(person)
                DO UPDATE SET reviewed=excluded.reviewed,actor=excluded.actor""", (person,utc_now().isoformat(),actor))
            audit(conn,actor,person,"person.review")
            return {"ok":True}
        if method == "GET" and not review:
            checked = conn.execute("SELECT checked FROM sync WHERE person=?", (person,)).fetchone()
            checked = checked["checked"] if checked else None
            doses = rows(conn, """SELECT name,due,taken FROM doses
                WHERE person=? ORDER BY due DESC LIMIT 200""", (person,))
            now = utc_now()
            for dose in doses:
                dose["status"] = occurrence_state(dose["due"],dose["taken"],checked,now)
            audit(conn,actor,person,"person.read")
            return {"person":dict(p),"checked":checked,"doses":doses,"visits":person_visits(conn,person),**available_contacts(org,person,conn)}
    if method != "POST":
        fail()
    if path == "/api/mobile/sync":
        return mobile_sync(conn,user,data)
    if path == "/api/admin/account":
        guard_role(user,("admin",))
        worker = required(data,"worker",80)
        worker_for(conn,org,worker)
        active = data.get("active")
        if not isinstance(active,bool):
            fail(400)
        conn.execute("UPDATE users SET active=? WHERE id=?", (active,worker))
        if not active:
            conn.execute("DELETE FROM sessions WHERE user=?", (worker,))
        audit(conn,actor,worker,"account.enable" if active else "account.disable")
    elif path == "/api/admin/assignment":
        guard_role(user,("admin",))
        worker, person = required(data,"worker",80), required(data,"person",80)
        worker_for(conn,org,worker)
        row(conn,"SELECT id FROM people WHERE id=? AND org=?", (person,org))
        enabled = data.get("enabled")
        if not isinstance(enabled,bool):
            fail(400)
        if enabled:
            conn.execute("INSERT OR IGNORE INTO assignments VALUES (?,?)", (worker,person))
        else:
            conn.execute("DELETE FROM assignments WHERE worker=? AND person=?", (worker,person))
        audit(conn,actor,person,"assignment.add" if enabled else "assignment.remove")
    elif path == "/api/visits":
        person = required(data,"person",80)
        person_for(conn,user,person)
        worker = required(data,"worker",80)
        worker_for(conn,org,worker,person)
        at = parse_time(required(data,"at",50)).isoformat()
        purpose = required(data,"purpose",200)
        visit = data.get("id")
        if visit is None:
            conn.execute("INSERT INTO visits(person,at,worker,purpose) VALUES (?,?,?,?)", (person,at,worker,purpose))
        else:
            old = visit_for(conn,user,visit)
            if old["person"] != person or old["cancelled"]:
                fail(409, "일정을 변경할 수 없어요.")
            conn.execute("UPDATE visits SET at=?,worker=?,purpose=? WHERE id=?", (at,worker,purpose,visit))
        audit(conn,actor,person,"visit.create" if visit is None else "visit.update")
    elif path == "/api/visits/cancel":
        visit = visit_for(conn,user,data.get("visit"))
        conn.execute("UPDATE visits SET cancelled=1 WHERE id=?", (visit["id"],))
        audit(conn,actor,str(visit["id"]),"visit.cancel")
    elif path == "/api/notes":
        visit = visit_for(conn,user,data.get("visit"))
        if visit["cancelled"]:
            fail(409,"취소된 방문에는 상담을 저장할 수 없어요.")
        body = required(data,"body",4000)
        conn.execute("""INSERT INTO notes(visit,body,updated) VALUES (?,?,?)
            ON CONFLICT(visit) DO UPDATE SET body=excluded.body,updated=excluded.updated""", (visit["id"],body,utc_now().isoformat()))
        audit(conn,actor,str(visit["id"]),"note.save")
    elif path == "/api/shares":
        visit = visit_for(conn,user,data.get("visit"))
        note = row(conn,"SELECT id FROM notes WHERE visit=?", (visit["id"],))
        guard = required(data,"guardian",80)
        row(conn,"""SELECT u.id FROM users u JOIN family f ON f.guardian=u.id
            WHERE f.person=? AND u.id=? AND u.org=? AND u.role='guardian' AND u.active=1""", (visit["person"],guard,org))
        summary = required(data,"summary",2000)
        conn.execute("""INSERT INTO shares(note,guardian,actor,summary,at,version)
            SELECT ?,?,?,?,?, coalesce(max(version),0)+1 FROM shares WHERE note=? AND guardian=?""",
            (note["id"],guard,actor,summary,utc_now().isoformat(),note["id"],guard))
        audit(conn,actor,str(note["id"]),"summary.share")
    else:
        fail()
    return {"ok":True}


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


class Portal(ThreadingHTTPServer):
    def __init__(self, address, db, origin=None):
        super().__init__(address, Handler)
        self.db = db
        self.origin = origin or f"http://127.0.0.1:{self.server_port}"
        self.secure_cookie = "; Secure" if self.origin.startswith("https://") else ""
        self.attempts = deque(maxlen=30)
        self.dummy = encode_password(secrets.token_urlsafe())


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def respond(self, status, payload, media, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(payload)

    def reply(self, status, data, cookie=None):
        self.respond(status,json.dumps(data,ensure_ascii=False).encode(),"application/json; charset=utf-8",cookie)

    def session_key(self):
        jar = SimpleCookie()
        jar.load(self.headers.get("Cookie",""))
        return digest(jar["yakson_session"].value) if "yakson_session" in jar else ""

    def request_body(self):
        size = int(self.headers.get("Content-Length",0))
        if not 0 < size <= 100_000 or self.headers.get_content_type() != "application/json":
            fail(400,"요청 형식을 확인해 주세요.")
        data = json.loads(self.rfile.read(size))
        if not isinstance(data,dict):
            fail(400)
        return data

    def login(self, conn, data):
        now = monotonic()
        recent = sum(now-previous < 60 for previous in self.server.attempts)
        if recent >= 25:
            fail(429,"잠시 후 다시 로그인해 주세요.")
        ident = required(data,"id",80)
        password = required(data,"password",256)
        user = conn.execute("SELECT * FROM users WHERE id=?", (ident,)).fetchone()
        valid = check_password(password,user["password"] if user else self.server.dummy)
        if not user or not valid or not user["active"]:
            self.server.attempts.append(now)
            fail(401,"계정 또는 비밀번호를 확인해 주세요.")
        token, csrf = secrets.token_urlsafe(32),secrets.token_urlsafe(24)
        expire = utc_now()+timedelta(hours=8)
        conn.execute("DELETE FROM sessions WHERE digest=? OR expires<=?", (self.session_key(),utc_now().isoformat()))
        conn.execute("INSERT INTO sessions VALUES (?,?,?,?)", (digest(token),ident,csrf,expire.isoformat()))
        audit(conn,ident,ident,"session.login")
        return {"ok":True},f"yakson_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800" + self.server.secure_cookie

    def serve(self, method):
        path = urlsplit(self.path).path
        try:
            if self.headers.get("Host") != urlsplit(self.server.origin).netloc:
                fail(403)
            if method == "GET" and path in ("/","/admin","/admin/","/family","/family/"):
                return self.respond(200,SHELL,"text/html; charset=utf-8")
            if method == "GET" and path in STATIC:
                file, media = STATIC[path]
                return self.respond(200,(ROOT/file).read_bytes(),media)
            if not path.startswith("/api/"):
                fail()
            if method == "POST" and self.headers.get("Origin") != self.server.origin:
                fail(403,"이 사이트에서 다시 시도해 주세요.")
            data = self.request_body() if method=="POST" else {}
            cookie = None
            with database(self.server.db) as conn:
                conn.execute("BEGIN IMMEDIATE")
                if path == "/api/login" and method == "POST":
                    result, cookie = self.login(conn,data)
                else:
                    user = conn.execute("""SELECT u.id,u.org,u.name,u.role,s.csrf FROM users u
                        JOIN sessions s ON s.user=u.id WHERE s.digest=? AND s.expires>? AND u.active=1""",
                        (self.session_key(),utc_now().isoformat())).fetchone()
                    if not user:
                        fail(401,"세션이 만료됐어요. 다시 로그인해 주세요.")
                    if method == "POST" and not secrets.compare_digest(self.headers.get("X-CSRF",""),user["csrf"]):
                        fail(403,"요청을 확인할 수 없어요.")
                    if path == "/api/logout" and method == "POST":
                        conn.execute("DELETE FROM sessions WHERE digest=?", (self.session_key(),))
                        cookie = "yakson_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + self.server.secure_cookie
                        result = {"ok":True}
                    else:
                        result = dispatch(conn,user,method,path,data)
            self.reply(200,result,cookie)
        except Failure as error:
            self.reply(error.status,{"error":error.message})
        except (TypeError,ValueError,OverflowError,sqlite3.IntegrityError):
            self.reply(400,{"error":"입력한 내용을 확인해 주세요."})
        except sqlite3.OperationalError:
            self.reply(503,{"error":"저장소에 접근할 수 없어요. 다시 시도해 주세요."})

    def do_GET(self):
        self.serve("GET")

    def do_POST(self):
        self.serve("POST")


def main():
    parser = argparse.ArgumentParser(description="약손케어 관리자 웹 로컬 검증 서버")
    parser.add_argument("--port",type=int,default=8767)
    parser.add_argument("--demo-db",type=Path,help="예시 데이터를 재실행 후에도 보관할 SQLite 파일")
    parser.add_argument("--database",type=Path,help="별도로 초기화한 데이터베이스")
    args = parser.parse_args()
    if args.database:
        if args.demo_db or not args.database.is_file():
            parser.error("초기화한 데이터베이스 파일을 지정해 주세요.")
        origin = os.environ.get("YAKSON_PORTAL_ORIGIN","")
        target = urlsplit(origin)
        if target.scheme != "https" or not target.netloc or target.username or target.path or target.query or target.fragment:
            parser.error("YAKSON_PORTAL_ORIGIN에 경로가 없는 HTTPS 주소를 설정해 주세요.")
        setup(args.database)
        with Portal(("127.0.0.1",args.port),args.database,origin) as server:
            print(f"{server.origin}/admin",flush=True)
            server.serve_forever()
        return
    with tempfile.TemporaryDirectory(prefix="yakson-portal-") as temp:
        db = args.demo_db or Path(temp)/"demo.sqlite3"
        db.parent.mkdir(parents=True,exist_ok=True)
        setup(db)
        with database(db) as conn:
            empty = not conn.execute("SELECT 1 FROM users LIMIT 1").fetchone()
        if empty:
            password = secrets.token_urlsafe(14)
            seed(db,password)
        with Portal(("127.0.0.1",args.port),db) as server:
            print(f"{server.origin}/admin",flush=True)
            print("예시 로그인 ID: worker, admin, pharmacist, guardian, guardian2, mobile, worker2",flush=True)
            if empty:
                print(f"예시 계정 비밀번호: {password}",flush=True)
            else:
                print("처음 생성했을 때의 예시 계정 비밀번호를 사용하세요.",flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
