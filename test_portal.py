import http.client
import json
import tempfile
import threading
import unittest
from contextlib import closing
from http.cookies import SimpleCookie
from pathlib import Path

from portal.server import Portal
from portal.storage import database, seed, setup, utc_now


class Client:
    def __init__(self, server):
        self.server = server
        self.cookie = self.csrf = ""

    def request(self, path, body=None, origin=None):
        headers = {"Cookie":self.cookie}
        if body is not None:
            headers.update({"Content-Type":"application/json","Origin":origin or self.server.origin,"X-CSRF":self.csrf})
        with closing(http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=10)) as connection:
            connection.request("GET" if body is None else "POST",path,None if body is None else json.dumps(body),headers)
            result = connection.getresponse()
            cookie = result.getheader("Set-Cookie")
            if cookie:
                jar = SimpleCookie(cookie)
                self.cookie = "yakson_session="+jar["yakson_session"].value
            return result.status,json.loads(result.read())

    def login(self, account, password):
        status, _ = self.request("/api/login",{"id":account,"password":password})
        if status == 200:
            self.csrf = self.request("/api/me")[1]["csrf"]
        return status


class PortalTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name)/"demo.sqlite3"
        self.password = "temporary-integration-fixture"
        setup(self.db)
        seed(self.db,self.password)
        self.server = Portal(("127.0.0.1",0),self.db)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(self.server.shutdown)

    def client(self, account):
        client = Client(self.server)
        self.assertEqual(client.login(account,self.password),200)
        return client

    def test_assignment_org_and_account_boundaries(self):
        self.assertEqual(Client(self.server).request("/api/overview")[0],401)
        worker, admin, guardian = [self.client(account) for account in ("worker","admin","guardian")]
        self.assertEqual(guardian.request("/api/overview")[0],403)
        self.assertEqual(admin.request("/api/people/demo-kim")[0],403)
        self.assertEqual(worker.request("/api/people/demo-park")[0],404)
        self.assertEqual(worker.request("/api/people/demo-lee")[0],404)
        self.assertEqual(admin.request("/api/admin/assignment",{"worker":"worker2","person":"demo-kim","enabled":True})[0],404)
        self.assertEqual(admin.request("/api/admin/assignment",{"worker":"worker","person":"demo-kim","enabled":False})[0],200)
        self.assertEqual(worker.request("/api/people/demo-kim")[0],404)
        self.assertEqual(admin.request("/api/admin/account",{"worker":"worker","active":False})[0],200)
        self.assertEqual(worker.request("/api/me")[0],401)

    def test_visit_note_and_share_are_persisted_and_scoped(self):
        worker = self.client("worker")
        guardian = self.client("guardian")
        other = self.client("guardian2")
        path = "/api/people/demo-kim"
        visit = worker.request(path)[1]["visits"][0]["id"]
        self.assertEqual(worker.request("/api/notes",{"visit":visit,"body":"internal sample only"})[0],200)
        for sample in ("공유 예시 A","공유 예시 B"):
            self.assertEqual(worker.request("/api/shares",{"visit":visit,"guardian":"guardian","summary":sample})[0],200)
        saved = self.client("worker").request(path)[1]["visits"][0]
        self.assertEqual(saved["body"],"internal sample only")
        data = guardian.request("/api/family")[1]["shares"]
        self.assertEqual([x["version"] for x in data],[2,1])
        self.assertNotIn("internal sample",json.dumps(data))
        self.assertEqual(other.request("/api/family")[1]["shares"],[])
        self.assertEqual(worker.request("/api/visits/cancel",{"visit":visit})[0],200)
        self.assertEqual(worker.request("/api/notes",{"visit":visit,"body":"cancelled"})[0],409)
        with database(self.db) as conn:
            log = str([tuple(r) for r in conn.execute("SELECT * FROM audit")])
        self.assertIn("summary.share",log)
        self.assertNotIn("internal sample",log)

    def test_origin_and_session_proof_are_checked(self):
        client = self.client("worker")
        self.assertEqual(client.request("/api/logout",{},origin="https://example.com")[0],403)
        csrf,client.csrf = client.csrf,""
        self.assertEqual(client.request("/api/logout",{})[0],403)
        client.csrf = csrf
        self.assertEqual(client.request("/api/logout",{})[0],200)
        self.assertEqual(client.request("/api/me")[0],401)

    def test_mobile_retries_keep_one_record_for_each_medication(self):
        mobile, worker = self.client("mobile"),self.client("worker")
        now = utc_now().replace(microsecond=0)
        def occurrence(key, taken):
            return {"scheduleId":key,"medicationId":key,"name":key,"dueAt":now.isoformat(),"takenAt":taken}
        batch = {"checkedThrough":now.isoformat(),"occurrences":[occurrence("one",now.isoformat()),occurrence("two",None)]}
        self.assertEqual(worker.request("/api/mobile/sync",batch)[0],403)
        for _ in range(2):
            self.assertEqual(mobile.request("/api/mobile/sync",batch)[0],200)
        batch["occurrences"] = [occurrence("one",None)]
        self.assertEqual(mobile.request("/api/mobile/sync",batch)[0],200)
        rows = worker.request("/api/people/demo-kim")[1]["doses"]
        self.assertEqual([r["status"] for r in rows if r["name"]=="one"],["먹음"])
        self.assertEqual([r["status"] for r in rows if r["name"]=="two"],["예정"])

    def test_rewards_and_licensed_drug_search(self):
        from unittest.mock import patch
        admin, guardian = self.client("admin"), self.client("guardian")
        reward = {"person": "demo-kim", "score": 45}
        self.assertEqual(guardian.request("/api/admin/rewards", reward)[0], 403)
        self.assertEqual(admin.request("/api/admin/rewards", reward)[0], 200)
        first = admin.request("/api/admin")[1]["ranking"]
        self.assertEqual(first[0]["score"], 45)
        self.assertEqual(admin.request("/api/admin/rewards", reward)[0], 200)
        self.assertEqual(admin.request("/api/admin")[1]["ranking"], first)
        self.assertEqual(guardian.request("/api/admin/drugs", {"query": "예시"})[0], 403)
        with patch.dict("os.environ", {"KPIC_SEARCH_URL": ""}):
            self.assertEqual(admin.request("/api/admin/drugs", {"query": "예시"})[1]["state"], "unconfigured")
        with patch.dict("os.environ", {"KPIC_SEARCH_URL": "https://provider.example/search"}), patch("portal.drug_info.build_opener") as opener:
            opener.return_value.open.return_value.__enter__.return_value.read.return_value = json.dumps({"items":[{"name":"테스트 제품", "guidance":"테스트 안내"}]}).encode()
            result = admin.request("/api/admin/drugs", {"query":"테스트"})[1]
            self.assertEqual(result, {"state":"connected","items":[{"name":"테스트 제품","guide":"테스트 안내"}]})
