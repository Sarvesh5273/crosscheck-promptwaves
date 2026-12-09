"""Optional offline production proof: python3 scripts/prove-public-workers.py

Requires a completed npm run build, Node, openssl, redis-server and redis-cli.
Never builds, seeds a spend ledger, or loads the project's .env files. Both
workers run one staged copy of the build. Only the check log is retained.
"""

import hashlib
import hmac
import http.client
import json
import os
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
from contextlib import ExitStack
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
API = "/api/public/research"
HOST = "127.0.0.1"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def stage_build(app):
    source = ROOT / ".next"
    require((source / "BUILD_ID").is_file(), "Missing completed production build (.next/BUILD_ID).")
    build = app / ".next"
    build.mkdir(parents=True)
    # Only production artifacts; no .env*, local receipts, private inputs,
    # build caches or dev server. next start uses app as its project directory.
    for item in source.iterdir():
        if item.name in {"server", "static"}:
            shutil.copytree(item, build / item.name)
        elif item.is_file() and (item.suffix == ".json" or item.name in {"BUILD_ID", "required-server-files.js"}):
            shutil.copyfile(item, build / item.name)
    require((build / "server/app/api/public/research").is_dir(), "Build does not contain the public research route.")
    shutil.copyfile(ROOT / "package.json", app / "package.json")
    (app / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
    (app / "app").mkdir()
    return (build / "BUILD_ID").read_text().strip()


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def launch(stack, command, cwd, env):
    process = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    stack.callback(stop, process)
    return process


def redis_command(command, tmp, env):
    # Send the last argument through stdin so a JSON response being committed
    # never hits an OS argv length limit or appears in a process listing.
    args = ["redis-cli", "-s", "r.sock", "--json"]
    if len(command) == 1:
        args.append(command[0])
        payload = b""
    else:
        args.extend(["-x", *map(str, command[:-1])])
        payload = str(command[-1]).encode()
    result = subprocess.run(args, cwd=tmp, env=env, input=payload,
                            capture_output=True, timeout=5, check=False)
    require(result.returncode == 0, "Disposable Redis is unavailable.")
    return json.loads(result.stdout)


def start_bridge(stack, tmp, env, token):
    cert, key = tmp / "loopback.crt", tmp / "loopback.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=Crosscheck loopback proof", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", str(key), "-out", str(cert)],
                   env=env, cwd=tmp, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

    class Rest(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Neither request bodies, headers nor receipts belong in the proof log.

        def do_POST(self):
            if self.path != "/" or not hmac.compare_digest(self.headers.get("Authorization", ""), f"Bearer {token}"):
                self.send_error(403)
                return
            try:
                size = int(self.headers["Content-Length"])
                require(0 < size < 2 * 1024 * 1024, "Invalid command size.")
                args = json.loads(self.rfile.read(size))
                require(isinstance(args, list) and args[0] == "EVAL", "Expected EVAL.")
                result = redis_command(args, tmp, env)
                code, reply = 200, {"result": result}
            except (IndexError, KeyError, OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError):
                code, reply = 503, {"error": "local command unavailable"}
            payload = json.dumps(reply, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer((HOST, 0), Rest)
    stack.callback(server.server_close)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    stack.callback(thread.join)
    stack.callback(server.shutdown)
    return {"UPSTASH_REDIS_REST_URL": f"https://{HOST}:{server.server_port}",
            "UPSTASH_REDIS_REST_TOKEN": token, "NODE_EXTRA_CA_CERTS": str(cert)}


def request(port, path, data=None, cookie=None, timeout=15):
    conn = http.client.HTTPConnection(HOST, port, timeout=timeout)
    headers = {"Origin": f"http://{HOST}:{port}"}
    if cookie:
        headers["Cookie"] = cookie
    try:
        payload = None
        if data is not None:
            payload = json.dumps(data).encode()
            headers["Content-Type"] = "application/json"
        conn.request("POST" if data is not None else "GET", path, payload, headers)
        response = conn.getresponse()
        return response.status, response.headers, response.read()
    finally:
        conn.close()


def start_worker(stack, app, env):
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]
    cli = app / "node_modules/next/dist/bin/next"
    worker = launch(stack, ["node", str(cli), "start", "--hostname", HOST, "--port", str(port)], app, env)
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        require(worker.poll() is None, "next start exited before serving /filings.")
        try:
            status, _, body = request(port, "/filings", timeout=3)
            if status == 200 and b"Revenue from operations" in body:
                return worker, port
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    raise RuntimeError("Production worker did not serve the filing reader before timeout.")


def run(log):
    for program in ("node", "redis-cli", "redis-server", "openssl"):
        require(shutil.which(program), f"Missing optional proof prerequisite: {program}.")
    with TemporaryDirectory(prefix="cc-workers-") as folder, ExitStack() as stack:
        tmp = Path(folder)
        app = tmp / "app"
        build_id = stage_build(app)
        log(f"Staged production build {build_id}.")
        # Whitelist, rather than subtracting known provider variables. No
        # inherited NODE_OPTIONS, proxy, token, developer HOME or project dotenv.
        env = {"PATH": os.environ["PATH"], "HOME": folder, "TMPDIR": folder, "LANG": "C"}
        worker_env = {**env, "NODE_ENV": "production", "NEXT_TELEMETRY_DISABLED": "1",
                      "CROSSCHECK_DEPLOYMENT_SCOPE": "public", "CROSSCHECK_PUBLIC_INFERENCE": "disabled",
                      "CROSSCHECK_PUBLIC_RECEIPT_KEY": secrets.token_hex(32)}
        redis = launch(stack, ["redis-server", "--port", "0", "--unixsocket", "r.sock", "--unixsocketperm", "700",
                               "--save", "", "--appendonly", "no", "--dir", folder], tmp, env)
        deadline = time.monotonic() + 5
        while not (tmp / "r.sock").exists() and time.monotonic() < deadline:
            require(redis.poll() is None, "Disposable Redis failed to start.")
            time.sleep(0.02)
        require(redis_command(["PING"], tmp, env) == "PONG", "Redis failed readiness check.")
        shared = {**worker_env, **start_bridge(stack, tmp, env, secrets.token_hex(32))}
        worker_a, a = start_worker(stack, app, shared)
        worker_b, b = start_worker(stack, app, shared)
        log(f"Same build, two live Next production workers: A pid={worker_a.pid} port={a}; B pid={worker_b.pid} port={b}.")

        def api(port, name, expected, data=None, cookie=None, path=API):
            code, headers, body = request(port, path, data, cookie)
            require(code == expected, f"{name}: expected HTTP {expected}, got {code}.")
            log(f"{name}: HTTP {code}.")
            return headers, json.loads(body)

        def open_browser(port, name):
            headers, view = api(port, name, 200)
            cookie = headers.get("Set-Cookie", "").split(";")[0]
            require(cookie.startswith("crosscheck_public_browser="), "No browser cookie issued.")
            require(view.get("revision") == 0 and view.get("token") and view.get("receiptId"), "No opening receipt.")
            return cookie, view

        cookie, opening = open_browser(a, "Open on A")
        other, _ = open_browser(b, "Independent browser on B")
        require(cookie != other, "Browsers must have independent identifiers.")
        shock = {"op": "shock", "token": opening["token"], "text": "Hypothetical: demand falls by 5%.",
                 "format": "text", "hypothetical": True}
        _, child = api(b, "Mutate A's receipt on B", 200, shock, cookie)
        require(child["revision"] == 1 and child["sessionId"] == opening["sessionId"]
                and child["receiptId"] != opening["receiptId"] and child["token"] != opening["token"]
                and child["history"][-1]["parentReceiptId"] == opening["receiptId"], "Invalid parent/child receipt chain.")
        _, replay = api(a, "Replay the same parent and operation on A", 200, shock, cookie)
        require(replay == child, "Replay did not return the original complete response.")
        log("Exact receipt, token and complete JSON matched across workers.")
        api(a, "Cross-browser receipt rejected", 409, {"op": "restore", "token": child["token"]}, other)
        api(b, "Stale parent cannot branch", 409, {**shock, "text": "A different hypothetical claim."}, cookie)
        _, result = api(a, "Request council with inference disabled", 200, {"op": "council", "token": child["token"]}, cookie)
        council = result["council"]
        require(council["status"] == "unavailable" and "no model call" in council["message"].lower()
                and not council.get("result"), "Disabled inference appeared to produce model output.")
        # Check actual Redis state. A replay must not have consumed a third mutation.
        session = hashlib.sha256(opening["sessionId"].encode()).hexdigest()
        require(redis_command(["HGET", f"crosscheck:{{public-sessions}}:v1:run:{session}", "ops"], tmp, env) == "2",
                "Redis did not record exactly one shock and one council operation.")
        require(redis_command(["EXISTS", "crosscheck:{hosted-councils}:v1"], tmp, env) == 0, "Unexpected spend ledger.")
        log("Disabled council reported no model call; Redis counted two mutations and no spend ledger.")
        api(a, "Private desk locked", 403, path="/api/desk")
        api(b, "Private analysis locked", 403, {"operation": "restore", "deskToken": child["token"]},
            cookie, path="/api/analysis")

        stop(redis)
        api(a, "Redis outage fails closed", 503)
        code, _, body = request(a, "/filings")
        require(code == 200 and b"Revenue from operations" in body, "Filing reader failed during Redis outage.")
        log("Independent /filings reader during Redis outage: HTTP 200 with filing table.")
        stop(worker_b)
        _, no_store = start_worker(stack, app, worker_env)
        api(no_store, "Restarted worker with Redis settings omitted fails closed", 503)
        log("Independent /filings reader with no Redis settings: HTTP 200 with filing table.")


if __name__ == "__main__":
    # Normal interrupt/unwind closes only processes and files created by this run.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    logs = ROOT / ".local/public-worker-proof"
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = logs / f"{stamp}.log"
    with path.open("x", encoding="utf-8") as output:
        def report(line):
            print(line, flush=True)
            print(line, file=output, flush=True)

        print(f"Proof log: {path.relative_to(ROOT)}", flush=True)
        try:
            run(report)
        except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
            report(f"FAIL: {error}")
            sys.exit(1)
        report("PASS: local production multi-worker proof; temporary services and TLS material removed.")
