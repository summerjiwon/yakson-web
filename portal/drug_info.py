"""Read a licensed medicine search feed using the operator's provider mapping."""
import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def lookup(term):
    endpoint = os.getenv("KPIC_SEARCH_URL", "")
    parsed = urlsplit(endpoint)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.fragment:
        return {"state": "unconfigured", "items": []}
    query = urlencode({os.getenv("KPIC_QUERY_PARAM", "q"): term})
    headers = {"Accept": "application/json"}
    key = os.getenv("KPIC_API_KEY")
    if key:
        headers[os.getenv("KPIC_AUTH_HEADER", "Authorization")] = os.getenv("KPIC_AUTH_PREFIX", "Bearer ") + key
    request = Request(endpoint + ("&" if parsed.query else "?") + query, headers=headers)
    try:
        with build_opener(NoRedirect()).open(request, timeout=5) as response:
            raw = response.read(1_000_001)
        if len(raw) > 1_000_000:
            raise ValueError("oversize response")
        items = json.loads(raw)
        path = os.getenv("KPIC_ITEMS_PATH", "items")
        for part in filter(None, path.split(".")):
            items = items[part]
        if not isinstance(items, list):
            raise ValueError("unexpected list")
        name_field = os.getenv("KPIC_NAME_FIELD", "name")
        guide_field = os.getenv("KPIC_GUIDE_FIELD", "guidance")
        result = []
        for item in items[:25]:
            name = item[name_field]
            guide = item.get(guide_field) or ""
            if not isinstance(name, str) or not name or not isinstance(guide, str):
                raise ValueError("unexpected medicine")
            result.append({"name": name, "guide": guide})
        return {"state": "connected", "items": result}
    except (HTTPError, URLError, OSError, ValueError, TypeError, KeyError):
        return {"state": "unavailable", "items": []}

