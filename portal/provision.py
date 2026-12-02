"""Initialize a deployment database and its identities from a trusted terminal."""

import argparse
import getpass
import re
from pathlib import Path

from .storage import database, encode_password, setup


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("database", type=Path)
    parser.add_argument("resource", choices=("account", "person", "guardian-link", "mobile-link"))
    parser.add_argument("org")
    parser.add_argument("id")
    parser.add_argument("name_or_person")
    parser.add_argument("--role", choices=("admin", "worker", "pharmacist", "guardian", "senior"))
    args = parser.parse_args()
    if not all(re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", item) for item in (args.org,args.id)):
        parser.error("기관과 계정·어르신 ID는 영문, 숫자, 하이픈, 밑줄로 입력하세요.")
    if not 1 <= len(args.name_or_person.strip()) <= 120:
        parser.error("이름 또는 연결할 어르신 ID를 입력하세요.")
    secret = None
    if args.resource == "account":
        if args.role is None:
            parser.error("계정에는 --role이 필요해요.")
        password = getpass.getpass("새 계정 비밀번호: ")
        if not 14 <= len(password) <= 256 or password != password.strip() or password != getpass.getpass("다시 입력: "):
            parser.error("비밀번호는 앞뒤 공백 없이 14~256자로 입력하고 확인해 주세요.")
        secret = encode_password(password)
    args.database.parent.mkdir(parents=True,exist_ok=True)
    setup(args.database)
    with database(args.database) as conn:
        if args.resource == "account":
            conn.execute("INSERT INTO users VALUES (?,?,?,?,?,1)", (args.id,args.org,args.name_or_person,args.role,secret))
        elif args.resource == "person":
            conn.execute("INSERT INTO people VALUES (?,?,?)", (args.id,args.org,args.name_or_person))
        else:
            role = "guardian" if args.resource == "guardian-link" else "senior"
            user = conn.execute("SELECT id FROM users WHERE id=? AND org=? AND role=?", (args.id,args.org,role)).fetchone()
            person = conn.execute("SELECT id FROM people WHERE id=? AND org=?", (args.name_or_person,args.org)).fetchone()
            if not user or not person:
                parser.error("같은 기관의 적절한 계정과 어르신 ID를 확인해 주세요.")
            if role == "guardian":
                conn.execute("INSERT OR IGNORE INTO family VALUES (?,?)",(args.id,args.name_or_person))
            else:
                conn.execute("INSERT INTO mobile_accounts VALUES (?,?)",(args.id,args.name_or_person))
    print("등록을 완료했어요.")


if __name__ == "__main__":
    main()
