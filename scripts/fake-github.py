#!/usr/bin/env python3
"""A stand-in for GitHub, for developing Build's saving and pull requests.

Speaks the few calls Quill makes: creating and installing a GitHub App,
short-lived tokens, listing and creating repositories, and pull requests.
Repositories are bare ones in --dir. Needs git and openssl; no accounts.

    python3 scripts/fake-github.py --dir /tmp/fake-github --port 8090
    QUILL_GITHUB_API=http://127.0.0.1:8090 QUILL_GITHUB_WEB=http://127.0.0.1:8090 \\
    QUILL_GITHUB_GIT=file:///tmp/fake-github cargo run

It checks what GitHub would: that the App's signature is right, and that each
token was given the permission (and the repository) it's used for.
POST /_merge/<owner>/<repo>/<number> merges a pull request.
"""

import argparse
import base64
import json
import re
import subprocess
import tempfile
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ARGS = None
APPS, CODES, TOKENS, PULLS = {}, {}, {}, []


def sh(*a, **k):
    return subprocess.run(a, check=True, capture_output=True, **k).stdout


def unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, body=None, headers=None):
        data = json.dumps(body if body is not None else {}).encode()
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        print(self.command, self.path.split("?")[0], code, flush=True)

    def no(self, code, message):
        self.reply(code, {"message": message})

    def app(self):
        """The App a signed request comes from, if the signature is right."""
        jwt = (self.headers.get("authorization") or "").removeprefix("Bearer ")
        try:
            head, body, sig = jwt.split(".")
            app = APPS[int(json.loads(unb64(body))["iss"])]
        except Exception:
            return None
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "k").write_text(app["pem"])
            (Path(d) / "s").write_bytes(unb64(sig))
            sh("openssl", "rsa", "-in", f"{d}/k", "-pubout", "-out", f"{d}/p")
            r = subprocess.run(["openssl", "dgst", "-sha256", "-verify", f"{d}/p", "-signature", f"{d}/s"], input=f"{head}.{body}".encode(), capture_output=True)
        return app if r.returncode == 0 else None

    def token(self, need, repo=None):
        """The token used, if it may do this."""
        t = TOKENS.get((self.headers.get("authorization") or "").removeprefix("Bearer "))
        if not t or need not in t["permissions"]:
            return None
        if repo and t["repositories"] and repo not in t["repositories"]:
            return None
        return t

    def handle_any(self):
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n)
        url = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(url.query))
        p = url.path
        post = self.command == "POST"

        # Pages a person's browser visits.
        if m := re.fullmatch(r"(?:/organizations/([^/]+))?/settings/apps/new", p):
            manifest = json.loads(dict(urllib.parse.parse_qsl(raw.decode()))["manifest"])
            assert "workflows" not in manifest["default_permissions"]
            code = f"code{len(CODES)}"
            CODES[code] = (manifest, m[1])
            return self.reply(302, headers={"location": f"{manifest['redirect_url']}?code={code}&state={q['state']}"})
        if m := re.fullmatch(r"/apps/([^/]+)/installations/new", p):
            app = next(a for a in APPS.values() if a["slug"] == m[1])
            app["installed"] = True
            return self.reply(302, headers={"location": app["setup_url"]})
        if m := re.fullmatch(r"/_merge/([^/]+)/([^/]+)/(\d+)", p):
            pr = PULLS[int(m[3]) - 1]
            d = ARGS.dir / m[1] / f"{m[2]}.git"
            sh("git", "-C", str(d), "update-ref", f"refs/heads/{pr['base']}", f"refs/heads/{pr['head']}")
            sh("git", "-C", str(d), "update-ref", "-d", f"refs/heads/{pr['head']}")
            pr.update(merged=True, state="closed")
            return self.reply(200, pr)

        # The API.
        if post and (m := re.fullmatch(r"/app-manifests/([^/]+)/conversions", p)):
            manifest, org = CODES.pop(m[1])
            i = 100 + len(APPS)
            APPS[i] = {
                "id": i,
                "slug": f"quill-{i}",
                "name": manifest["name"],
                "pem": sh("openssl", "genrsa", "-traditional", "2048").decode(),
                "owner": {"login": org or "me", "type": "Organization" if org else "User"},
                "permissions": manifest["default_permissions"],
                "setup_url": manifest["setup_url"],
                "installed": False,
            }
            return self.reply(201, APPS[i])
        body = json.loads(raw) if raw else {}
        if p == "/app/installations":
            app = self.app()
            if not app:
                return self.no(401, "A JSON web token could not be decoded")
            return self.reply(200, [{"id": app["id"], "account": app["owner"]}] if app["installed"] else [])
        if post and (m := re.fullmatch(r"/app/installations/(\d+)/access_tokens", p)):
            app = self.app()
            if not app:
                return self.no(401, "A JSON web token could not be decoded")
            if any(k not in app["permissions"] for k in body.get("permissions", {})):
                return self.no(422, "The permissions requested are not granted to this installation.")
            t = f"ghs_fake{len(TOKENS)}"
            TOKENS[t] = {"permissions": body.get("permissions", app["permissions"]), "repositories": body.get("repositories"), "owner": app["owner"]["login"]}
            print("  token for", TOKENS[t], flush=True)
            return self.reply(201, {"token": t})
        if p == "/installation/repositories":
            t = self.token("metadata")
            if not t:
                return self.no(403, "Resource not accessible by integration")
            found = sorted((ARGS.dir / t["owner"]).glob("*.git"))
            return self.reply(200, {"repositories": [{"full_name": f"{t['owner']}/{d.stem}", "private": True, "default_branch": "main"} for d in found]})
        if post and (m := re.fullmatch(r"/orgs/([^/]+)/repos", p)):
            if not self.token("administration"):
                return self.no(403, "Resource not accessible by integration")
            d = ARGS.dir / m[1] / f"{body['name']}.git"
            if d.exists():
                return self.reply(422, {"message": "Repository creation failed.", "errors": [{"message": "name already exists on this account"}]})
            assert body["private"] is True
            sh("git", "init", "-q", "--bare", "-b", "main", str(d))
            return self.reply(201, {"full_name": f"{m[1]}/{body['name']}"})
        if post and (m := re.fullmatch(r"/repos/([^/]+)/([^/]+)/pulls", p)):
            if not self.token("pull_requests", m[2]):
                return self.no(403, "Resource not accessible by integration")
            PULLS.append({"number": len(PULLS) + 1, "state": "open", "merged": False, **{k: body[k] for k in ("title", "body", "head", "base")}})
            return self.reply(201, PULLS[-1])
        if m := re.fullmatch(r"/repos/([^/]+)/([^/]+)/pulls/(\d+)", p):
            if not self.token("pull_requests", m[2]):
                return self.no(403, "Resource not accessible by integration")
            return self.reply(200, PULLS[int(m[3]) - 1])
        return self.no(404, "Not Found")

    do_GET = do_POST = handle_any


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", type=Path, required=True)
    ap.add_argument("--port", type=int, default=8090)
    ARGS = ap.parse_args()
    ARGS.dir.mkdir(parents=True, exist_ok=True)
    ThreadingHTTPServer(("127.0.0.1", ARGS.port), H).serve_forever()
