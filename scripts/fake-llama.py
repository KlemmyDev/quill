#!/usr/bin/env python3
"""A stand-in for llama-server, for developing Quill without a GPU.

Speaks just enough of llama.cpp's API: /v1/models, /props and streamed
/v1/chat/completions (with reasoning_content and usage). Standard library only.

    python3 scripts/fake-llama.py            # listens on 127.0.0.1:8080
    python3 scripts/fake-llama.py --port 8081 --slots 2 --ctx 16384
"""

import argparse
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPLY = (
    "Here's a quick plan for the week:\n\n"
    "| Day | Dinner | Time |\n| --- | --- | --- |\n"
    "| Mon | Chicken tacos | 25 min |\n| Tue | Pasta with peas | 20 min |\n"
    "| Wed | Fried rice | 20 min |\n| Thu | Sheet-pan sausages | 30 min |\n| Fri | Homemade pizza | 35 min |\n\n"
    "Want a **shopping list** for these?"
)


QUIZ = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font-family:system-ui,sans-serif;background:#fdf6ee;margin:0;display:grid;place-items:center;min-height:100vh}
.card{background:#fff;border-radius:24px;padding:32px;max-width:420px;width:90%;box-shadow:0 10px 30px rgba(0,0,0,.08);text-align:center}
h1{margin:0 0 6px;font-size:28px}.word{font-size:40px;letter-spacing:.2em;margin:18px 0;color:#e07a2e}
input{font-size:22px;padding:12px;border-radius:12px;border:2px solid #eee;width:80%;text-align:center}
button{margin-top:14px;font-size:18px;padding:12px 26px;border:0;border-radius:999px;background:#1f1f1c;color:#fff}
.msg{min-height:28px;margin-top:12px;font-size:18px}
</style></head><body><div class="card"><h1>Spelling quiz</h1><div id="n"></div>
<div class="word" id="w"></div><input id="a" placeholder="Type the word" autocomplete="off"><br>
<button id="go">Check</button><div class="msg" id="m"></div></div>
<script>
const words=WORDS;let i=0,score=0;
function show(){document.getElementById('n').textContent='Word '+(i+1)+' of '+words.length;
const w=words[i];document.getElementById('w').textContent=w[0]+' _ '.repeat(w.length-1);document.getElementById('a').value='';}
document.getElementById('go').onclick=()=>{const ok=document.getElementById('a').value.trim().toLowerCase()===words[i].toLowerCase();
if(ok)score++;document.getElementById('m').textContent=ok?'Yes! 🎉':'It was '+words[i];i++;
if(i<words.length)setTimeout(show,900);else document.getElementById('w').textContent=score+' / '+words.length;};
show();
</script></body></html>"""


TEXT_TOOLS = False


SITE_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Star catcher</title><link rel="stylesheet" href="style.css"></head>
<body><h1>Star catcher</h1><p>Tap the star!</p><button id="star">&#11088;</button><p>Stars: <b id="n">0</b></p>
<p><a href="about.html">About</a></p><script src="game.js"></script></body></html>
"""
SITE_CSS = "body{font-family:system-ui;text-align:center;background:#14213d;color:#fff;padding:40px}a{color:#fca311}button{font-size:64px;background:none;border:0;cursor:pointer}\n"
SITE_JS = """let n = Number(localStorage.getItem('n') || 0);
const show = () => { document.getElementById('n').textContent = n; };
document.getElementById('star').onclick = () => { n++; localStorage.setItem('n', n); show(); };
show();
"""


def build_step(msgs, last_user, done, called, names, call, usage):
    """Build: make a small site, then a small change each time after that.
    With run_command (an app), change a file and run something."""
    if "run_command" in names:
        plan = [
            ("list_files", {}),
            ("write_file", {"path": "hello.txt", "content": f"Hello {len(msgs)}\n"}),
            ("run_command", {"command": "cat hello.txt; id -un; env | cut -d= -f1 | sort | tr '\\n' ' '"}),
        ]
    elif any(m["role"] == "assistant" for m in msgs[:last_user]):
        plan = [("edit_file", {"path": "style.css", "old_text": "#14213d", "new_text": "#5a189a"})]
    else:
        plan = [
            ("write_file", {"path": "style.css", "content": SITE_CSS}),
            ("write_file", {"path": "game.js", "content": SITE_JS}),
            ("write_file", {"path": "about.html", "content": SITE_HTML.replace("Star catcher</h1>", "About</h1>")}),
            ("write_file", {"path": "index.html", "content": SITE_HTML}),
        ]
    if len(done) < len(plan):
        time.sleep(0.4)
        return call(plan[len(done)][0], **plan[len(done)][1])
    text = "All done! Have a look, and tell me what to change next."
    if "run_command" in names:
        text += " The command said: " + (done[-1].get("content") or "")[:300]
    return {"choices": [{"message": {"role": "assistant", "content": text}}], "usage": usage}


def connector_step(req, pictures=()):
    """Chats with connectors on: look first, then ask to change something."""
    msgs = req.get("messages", [])
    last_user = max(i for i, m in enumerate(msgs) if m["role"] == "user" and not (m.get("content") or "").startswith("(Quill:"))
    done = [m for m in msgs[last_user:] if m["role"] == "tool"]
    called = [tc["function"]["name"] for m in msgs[last_user:] if m["role"] == "assistant" for tc in m.get("tool_calls") or []]
    names = [t["function"]["name"] for t in req["tools"]]
    usage = {"prompt_tokens": sum(len(m.get("content") or "") for m in msgs) // 3}

    def call(name, **args):
        return {"choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [
            {"id": f"t{len(msgs)}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}}], "usage": usage}
    if "write_file" in names:
        return build_step(msgs, last_user, done, called, names, call, usage)
    if "files__list_files" in names:
        # Folders on the chat: look around, read, search, edit, then test.
        plan = [
            ("files__list_files", {}),
            ("files__read_file", {"path": "main.py"}),
            ("files__search", {"pattern": "name", "glob": "*.py"}),
            ("files__edit_file", {"path": "main.py", "old_text": "Hello", "new_text": "Hi there"}),
            ("files__run_command", {"command": "python3 main.py"}),
        ]
        for name, args in plan:
            if name not in called:
                return call(name, **args)
        said = " / ".join((m.get("content") or "").replace("\n", " ")[:60] for m in done)
        return {"choices": [{"message": {"role": "assistant", "content": f"I changed the greeting in main.py and ran it. Steps: {said}"}}], "usage": usage}
    camera = next((n for n in names if n.endswith("__look_at_camera")), None)
    if camera and camera not in called:
        return call(camera, seconds=3)
    if camera:
        said = (done[-1].get("content") or "")[:300]
        return {"choices": [{"message": {"role": "assistant", "content": f"I was shown {len(pictures)} pictures. The camera said: {said}"}}], "usage": usage}
    look = next((n for n in names if n.endswith("__list_guests")), None)
    change = next((n for n in names if n.endswith("__shutdown_guest")), None)
    if look and look not in called:
        return call(look)
    if change and change not in called:
        return call(change, vmid=112)
    said = " / ".join((m.get("content") or "")[:80] for m in done)
    return {"choices": [{"message": {"role": "assistant", "content": f"The server is busy because **win11-test** is using nearly all its CPU. What the tools said: {said}"}}], "usage": usage}


def code_step(req):
    """Code mode: a scripted run through the tools, one step per request."""
    msgs = req.get("messages", [])
    last_user = max(i for i, m in enumerate(msgs) if m["role"] == "user")
    n = sum(1 for m in msgs[last_user:] if m["role"] == "tool")
    names = {t["function"]["name"] for t in req["tools"]}

    def call(name, **args):
        if TEXT_TOOLS:
            # Every step written as text, like llama-server without --jinja.
            body = json.dumps({"name": name, "arguments": args})
            return {"choices": [{"message": {"role": "assistant", "content": f"<tool_call>\n{body}\n</tool_call>"}}],
                    "usage": {"prompt_tokens": sum(len(m.get("content") or "") for m in msgs) // 3}}
        return {"choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [
            {"id": f"c{len(msgs)}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}}],
            "usage": {"prompt_tokens": sum(len(m.get("content") or "") for m in msgs) // 3}}
    if "propose_plan" in names:
        if n == 0:
            # Written as text, the way Qwen does without --jinja.
            return {"choices": [{"message": {"content": 'Let me look first.\n<tool_call>\n{"name": "list_files", "arguments": {}}\n</tool_call>'}}]}
        return call("propose_plan", summary="Add a --name flag so the greeting can say who it's for, then check it runs.",
                    steps=["Read main.py", "Add a --name option with argparse", "Run python3 main.py --name Emma"])
    script = [
        lambda: call("read_file", path="main.py"),
        lambda: call("edit_file", path="main.py", old_text='    print("Hello from Quill")',
                     new_text='    import argparse\n    p = argparse.ArgumentParser()\n    p.add_argument("--name", default="Quill")\n    print(f"Hello from {p.parse_args().name}")'),
        lambda: call("read_file", path=".env"),
        lambda: call("run_command", command="python3 main.py --name Emma"),
        lambda: call("finish", summary="main.py now takes --name, so the greeting can say who it's for. Running it with --name Emma prints Hello from Emma."),
    ]
    return script[min(n, len(script) - 1)]()


def handler(args):
    FAILS = {"left": args.fail_first}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, obj, code=200):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _locked(self):
            # Like llama-server --api-key: everything but /health needs the key.
            if args.api_key and self.headers.get("authorization") != f"Bearer {args.api_key}":
                self._json({"error": {"message": "Invalid API Key", "type": "authentication_error", "code": 401}}, 401)
                return True
            return False

        def do_GET(self):
            if self.path == "/health":
                self._json({"status": "ok"})
            elif self._locked():
                return
            elif self.path.startswith("/v1/models"):
                self._json({"object": "list", "data": [
                    {"id": "qwen-fake", "object": "model", "meta": {"size": 10_500_000_000, "n_params": 14_800_000_000, "n_ctx_train": 131072}},
                    {"id": "qwen-fake-small", "object": "model", "meta": {"size": 4_300_000_000, "n_params": 4_000_000_000, "n_ctx_train": 131072}},
                ]})
            elif args.props == "swap" and self.path.startswith(("/props", "/slots")):
                self._json({"error": "not found"}, 404)
            elif self.path.startswith("/props") or (args.props == "swap" and self.path.startswith("/upstream/") and self.path.endswith("/props")):
                per_slot = args.ctx // args.slots
                gen = {"params": {"n_ctx": per_slot}} if args.props == "params" else {} if args.props == "none" else {"n_ctx": per_slot}
                self._json({
                    "default_generation_settings": gen,
                    "total_slots": args.slots,
                    "chat_template": "{% if tools %}...{% endif %}",
                    **({} if args.vision == "unknown" else {"modalities": {"vision": args.vision == "yes", "audio": False}}),
                })
            else:
                self._json({"error": "not found"}, 404)

        def do_POST(self):
            if self._locked():
                return
            if not self.path.startswith("/v1/chat/completions"):
                return self._json({"error": "not found"}, 404)
            n = int(self.headers.get("content-length", 0))
            req = json.loads(self.rfile.read(n) or b"{}")
            # Pictures come as OpenAI content parts: flatten them to text and count them.
            pictures = []
            for m in req.get("messages", []):
                if isinstance(m.get("content"), list):
                    for part in m["content"]:
                        if part.get("type") == "image_url":
                            url = part["image_url"]["url"]
                            pictures.append((url.split(";")[0].removeprefix("data:"), len(url)))
                    m["content"] = " ".join(x.get("text", "") for x in m["content"] if x.get("type") == "text")
            if pictures and args.vision == "no":
                return self._json({"error": {"code": 500, "message": "image input is not supported - hint: if this is unexpected, you may need to provide the mmproj", "type": "server_error"}}, 500)
            if args.strict:
                extra = [k for k in ("cache_prompt", "chat_template_kwargs", "n_probs", "slot_id") if k in req]
                if extra:
                    return self._json({"error": {"message": f"Unrecognized request argument supplied: {extra[0]}", "type": "invalid_request_error"}}, 400)
            print("request: model=", req.get("model"), "| reasoning_effort=", req.get("reasoning_effort"), "| tools=", bool(req.get("tools")), flush=True)
            level = req.get("reasoning_effort")
            if level and args.efforts and level not in args.efforts.split(","):
                return self._json({"error": {"code": 500, "message": f"reasoning_effort '{level}' is not supported by this chat template. Supported values: {', '.join(args.efforts.split(','))}", "type": "server_error"}}, 500)
            if req.get("chat_template_kwargs") or req.get("reasoning_effort"):
                print("thinking:", req.get("chat_template_kwargs"), req.get("reasoning_effort"), "| model:", req.get("model"), "| temperature:", req.get("temperature"), flush=True)
            if req.get("tools"):
                if any("__" in t["function"]["name"] for t in req["tools"]) or not any(t["function"]["name"] == "finish" for t in req["tools"]):
                    return self._json(connector_step(req, pictures))
                return self._json(code_step(req))
            if req.get("stream") and FAILS["left"] > 0:
                FAILS["left"] -= 1
                return self._json({"error": {"message": "slot unavailable", "code": 500}}, 500)
            last = next((m["content"] for m in reversed(req.get("messages", [])) if m["role"] == "user"), "")
            system = next((m["content"] for m in req.get("messages", []) if m["role"] == "system"), "")
            if "memory notes" in system:
                # Quill asking what to remember: a dinner chat teaches one note.
                learned = "mushroom" in last.lower()
                soccer = "soccer" in last.lower()
                text = json.dumps({"actions": [{"id": None, "title": "Dinner preferences", "topic": "food",
                                                "keywords": ["dinner", "meals", "recipes", "mushrooms"],
                                                "text": "One of the kids won't eat mushrooms. Weeknight dinners under 40 minutes."}]} if learned
                                  else {"actions": [{"id": None, "title": "Soccer days", "topic": "family",
                                                     "keywords": ["soccer", "emma", "tuesday", "thursday"],
                                                     "text": "Emma has soccer practice on Tuesdays and Thursdays at 5pm."}]} if soccer
                                  else {"actions": []})
            elif "quiz" in last.lower():
                harder = "harder" in last.lower()
                text = ("Here's a spelling quiz to practise with!\n\n<artifact title=\"Spelling quiz\" type=\"html\">\n" + QUIZ.replace("WORDS", '["because","friend","people","thought","beautiful","different","Wednesday","answer"]' if harder else '["because","friend","people","thought"]') + "\n</artifact>\n\nTap Check after each word.")
            elif "dinner" in last.lower():
                text = REPLY
            elif "retire" in last.lower():
                # Tappable questions: two together, one of them pick-any.
                text = ("Happy to work that out. A couple of things first:\n\n"
                        "<ask question=\"Do you own your home?\">\n- Yes, paid off\n- Yes, with a mortgage\n- No, renting\n</ask>\n"
                        "<ask question=\"Which income will you have before 60?\" multiple>\n- Super\n- Rental property\n- Shares outside super\n- Part-time work\n</ask>")
            elif "counting game" in last.lower():
                text = "Roar! Let's make it.\n\n<ask question=\"How many dinosaurs should we count up to?\">\n- 5\n- 10\n- 20\n</ask>"
            elif "story" in last.lower():
                # A long plain answer, for testing replies that need several radio messages.
                text = ("Once upon a time a small fox lived at the edge of a pine forest. Every morning she walked to the river to watch the herons fish. "
                        "One day the river froze solid, and the herons had nothing to eat. The fox remembered a warm spring further up the valley, where the water never froze. "
                        "She led the herons there, hopping from stone to stone through the snow. It took them most of the day, and the sun was low when they arrived. "
                        "The spring was steaming and full of fish. The herons ate until they were full, then tucked their heads under their wings. "
                        "From that winter on, the herons kept watch over the fox's den, calling out whenever a hunter came near. And the fox was never alone again.")
            elif "holiday" in last.lower():
                text = "Sounds fun!\n\n<ask question=\"How long is the trip?\">\n- A weekend\n- One week\n- Two weeks or more\n</ask>"
            else:
                text = f"You said: {last}\n\nThis is the fake model talking. Everything works."
            if pictures:
                seen = ", ".join(f"{kind} ({size // 1024} KB as text)" for kind, size in pictures)
                text = f"I can see {len(pictures)} picture{'s' if len(pictures) != 1 else ''} in this chat: {seen}.\n\nYou said: {last}"
            if "choosing spots" in system:
                # Calibrating: two directions have something in them.
                n = int((re.search(r"Direction (\d+)", last) or [0, 0])[1])
                place = {2: ("table", "People gather here"), 5: ("back door", "People come in here")}.get(n)
                text = json.dumps({"worth": bool(place), "name": place and place[0], "why": place and place[1], "x": 0.75, "y": 0.5})
            elif "home security camera" in system:
                # Command Centre's patrol: suggest the first other spot it offers.
                spots = re.findall(r'^- "([^"]+)"', last, re.M)
                note = f"Two people are sitting at the table ({len(pictures)} picture)."
                text = json.dumps({"note": note, "again": 20, "next": spots[0] if spots else None, "stay": 1})
            if "Sum up this chat" in last:
                text = "- Tess is planning December school events.\n- Book Week parade is Friday 18 December."
            files = re.findall(r'<file name="([^"]+)"', last)
            if files:
                print("files sent:", files, "| words seen:", [w for w in ("Book Week", "Bake sale") if w in last], flush=True)
            if "carries on from an earlier one" in system:
                print("summary carried over:", system.split("in short:")[1].strip()[:80], flush=True)
            for marker in ("Their parents would like them to practise", "Gently steer away", "A parent asked:"):
                if marker in system:
                    print("parent says:", system[system.index(marker):].split("\n")[0][:120], flush=True)
            if "Things you remember" in system:
                print("memory block sent:", system[system.index("Things you remember"):].splitlines()[1:], flush=True)
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.end_headers()

            def send(obj):
                self.wfile.write(f"data: {json.dumps(obj)}\n\n".encode())
                self.wfile.flush()

            try:
                for piece in ["Thinking about ", "what they asked..."]:
                    send({"choices": [{"delta": {"reasoning_content": piece}}]})
                    time.sleep(args.delay)
                words = text.split(" ")
                for i, w in enumerate(words):
                    send({"choices": [{"delta": {"content": w + (" " if i < len(words) - 1 else "")}}]})
                    time.sleep(args.delay)
                send({"choices": [], "usage": {"prompt_tokens": sum(len(m.get("content") or "") for m in req.get("messages", [])) // 3, "completion_tokens": len(words)}})
                self.wfile.write(b"data: [DONE]\n\n")
            except (BrokenPipeError, ConnectionResetError):
                pass  # client stopped

    return H


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8080)
    p.add_argument("--slots", type=int, default=3)
    p.add_argument("--ctx", type=int, default=98304)
    p.add_argument("--delay", type=float, default=0.04, help="seconds between words")
    p.add_argument("--api-key", default="", help="require this key, like llama-server --api-key")
    p.add_argument("--text-tools", action="store_true", help="write every tool call as text, like llama-server without --jinja")
    p.add_argument("--fail-first", type=int, default=0, help="fail this many chat replies with a 500 first")
    p.add_argument("--props", default="default", choices=["default", "params", "none", "swap"],
                   help="where /props puts the context size (builds differ)")
    p.add_argument("--strict", action="store_true", help="refuse llama.cpp-only fields with a 400, like OpenAI's own API")
    p.add_argument("--efforts", default="", help="thinking levels the template takes, e.g. low,high,xhigh (default: any)")
    p.add_argument("--vision", default="yes", choices=["yes", "no", "unknown"],
                   help="whether /props says the model sees pictures (unknown: leaves it out, like older builds)")
    a = p.parse_args()
    TEXT_TOOLS = a.text_tools
    print(f"fake llama-server on http://127.0.0.1:{a.port}")
    ThreadingHTTPServer(("127.0.0.1", a.port), handler(a)).serve_forever()
