import hashlib
import hmac
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta, timezone

SEOUL = timezone(timedelta(hours=9), "KST")


def utc_now():
    return datetime.now(UTC)


def parse_time(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("시간에 시간대가 필요해요.")
    return parsed.astimezone(UTC)


def encode_password(password):
    salt = secrets.token_bytes(16)
    result = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=2)
    return salt.hex() + ":" + result.hex()


def check_password(password, encoded):
    salt, expected = encoded.split(":")
    candidate = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=2)
    return hmac.compare_digest(candidate.hex(), expected)


SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
    password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS assignments (
    worker TEXT REFERENCES users, person TEXT REFERENCES people, PRIMARY KEY(worker, person)
);
CREATE TABLE IF NOT EXISTS family (
    guardian TEXT REFERENCES users, person TEXT REFERENCES people, PRIMARY KEY(guardian, person)
);
CREATE TABLE IF NOT EXISTS mobile_accounts (
    user TEXT PRIMARY KEY REFERENCES users, person TEXT REFERENCES people
);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users,
    csrf TEXT NOT NULL, expires TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
    person TEXT REFERENCES people, schedule TEXT, drug TEXT NOT NULL, name TEXT NOT NULL,
    PRIMARY KEY(person, schedule)
);
CREATE TABLE IF NOT EXISTS doses (
    person TEXT, schedule TEXT, due TEXT, taken TEXT, name TEXT NOT NULL,
    PRIMARY KEY(person, schedule, due),
    FOREIGN KEY(person, schedule) REFERENCES schedules(person, schedule)
);
CREATE TABLE IF NOT EXISTS sync (
    person TEXT PRIMARY KEY REFERENCES people, checked TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
    person TEXT PRIMARY KEY REFERENCES people, reviewed TEXT NOT NULL, actor TEXT NOT NULL REFERENCES users
);
CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY, person TEXT NOT NULL REFERENCES people, at TEXT NOT NULL,
    worker TEXT NOT NULL REFERENCES users, purpose TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY, visit INTEGER NOT NULL UNIQUE REFERENCES visits,
    body TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shares (
    id INTEGER PRIMARY KEY, note INTEGER NOT NULL REFERENCES notes,
    guardian TEXT NOT NULL REFERENCES users, actor TEXT NOT NULL REFERENCES users,
    summary TEXT NOT NULL, at TEXT NOT NULL, version INTEGER NOT NULL,
    UNIQUE(note, guardian, version)
);
CREATE TABLE IF NOT EXISTS reward_scores (
    person TEXT PRIMARY KEY REFERENCES people, score INTEGER NOT NULL CHECK(score >= 0), checked TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, actor TEXT NOT NULL, target TEXT NOT NULL,
    action TEXT NOT NULL, at TEXT NOT NULL, result TEXT NOT NULL
);
"""


@contextmanager
def database(path):
    conn = sqlite3.connect(path, timeout=8)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def audit(conn, actor, target, action, result="ok"):
    conn.execute(
        "INSERT INTO audit(actor,target,action,at,result) VALUES (?,?,?,?,?)",
        (actor, target, action, utc_now().isoformat(), result),
    )


def setup(path):
    with database(path) as conn:
        conn.executescript(SCHEMA)


def seed(path, password):
    encoded = encode_password(password)
    with database(path) as conn:
        if conn.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            raise ValueError("예시 계정은 비어 있는 데이터베이스에만 생성할 수 있어요.")
        conn.executemany(
            "INSERT INTO people VALUES (?,?,?)",
            [("demo-kim","demo-a","김OO"),("demo-park","demo-a","박OO"),("demo-lee","demo-b","이OO")],
        )
        users = [
            ("admin","demo-a","기관 관리자","admin"), ("worker","demo-a","담당 실무자","worker"),
            ("pharmacist","demo-a","담당 약사","pharmacist"),
            ("guardian","demo-a","보호자","guardian"), ("guardian2","demo-a","다른 보호자","guardian"),
            ("mobile","demo-a","모바일 예시","senior"), ("worker2","demo-b","다른 기관 직원","worker"),
        ]
        conn.executemany("INSERT INTO users VALUES (?,?,?,?,?,1)", [(*row, encoded) for row in users])
        conn.executemany("INSERT INTO assignments VALUES (?,?)", [
            ("worker","demo-kim"),("pharmacist","demo-park"),("worker2","demo-lee"),
        ])
        conn.executemany("INSERT INTO family VALUES (?,?)", [("guardian","demo-kim"),("guardian2","demo-kim")])
        conn.execute("INSERT INTO mobile_accounts VALUES ('mobile','demo-kim')")
        now = utc_now().replace(microsecond=0)
        for slot, name, taken in [("morning-a","예시 약 A",now-timedelta(hours=3)),("morning-b","예시 약 B",None)]:
            conn.execute("INSERT INTO schedules VALUES (?,?,?,?)", ("demo-kim",slot,slot,name))
            conn.execute("INSERT INTO doses VALUES (?,?,?,?,?)", (
                "demo-kim",slot,(now-timedelta(hours=3)).isoformat(),taken.isoformat() if taken else None,name,
            ))
        conn.execute("INSERT INTO sync VALUES (?,?)", ("demo-kim",now.isoformat()))
        conn.execute(
            "INSERT INTO visits(person,at,worker,purpose) VALUES (?,?,?,?)",
            ("demo-kim",(now+timedelta(hours=2)).isoformat(),"worker","예시 정기 방문"),
        )


def occurrence_state(due, taken, checked, now):
    if taken:
        return "먹음"
    end = parse_time(due) + timedelta(minutes=120)
    if now <= end:
        return "예정"
    if checked and parse_time(checked) >= end:
        return "놓침"
    return "기록 확인 필요"
