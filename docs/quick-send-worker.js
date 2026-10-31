// TishU — a no-login clipboard between devices.
// One Cloudflare Worker serves the page and a tiny API backed by Workers KV.
// Text is encrypted in the browser with a key derived from the 6-character code,
// so the server only ever stores ciphertext under a hash of that code.

const MAX_BYTES = 200_000;          // ~140 KB of plain text after encryption + base64
const TTLS = [300, 3600, 86400];    // allowed expiries: 5 min, 1 hour, 24 hours

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(PAGE, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      });
    }

    const m = url.pathname.match(/^\/api\/clip\/([a-f0-9]{64})$/);
    if (!m) return json({ error: "not_found" }, 404);
    const id = m[1];

    if (request.method === "PUT") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
      const { data, ttl, burn } = body || {};
      if (typeof data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(data) || data.length > MAX_BYTES)
        return json({ error: "bad_data" }, 400);
      if (!TTLS.includes(ttl)) return json({ error: "bad_ttl" }, 400);
      if (await env.CLIPS.get(id) !== null) return json({ error: "taken" }, 409);
      await env.CLIPS.put(id, data, { expirationTtl: ttl, metadata: { burn: !!burn } });
      return json({ ok: true });
    }

    if (request.method === "GET") {
      const { value, metadata } = await env.CLIPS.getWithMetadata(id);
      if (value === null) return json({ error: "gone" }, 404);
      if (metadata && metadata.burn) await env.CLIPS.delete(id);
      return json({ data: value, burned: !!(metadata && metadata.burn) });
    }

    if (request.method === "DELETE") {
      await env.CLIPS.delete(id);
      return json({ ok: true });
    }

    return json({ error: "method" }, 405);
  },
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>TishU</title>
<link rel="icon" href="data:image/png;base64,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">
<link rel="apple-touch-icon" href="data:image/png;base64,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">
<style>
:root{--bg:#f6f5f2;--card:#fff;--ink:#16161a;--mute:#6b6b74;--line:#e4e2dc;--acc:#2f5bea;--acc-ink:#fff;--soft:#eef1fd;--bad:#c4372c;--good:#1f8a4c}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--card:#1b1b1f;--ink:#ececf0;--mute:#9a9aa4;--line:#2c2c32;--acc:#6f8ff5;--acc-ink:#0d0d10;--soft:#1f2433;--bad:#ef6a5f;--good:#4cc27e}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:560px;margin:0 auto;padding:28px 16px 48px}
h1{font-size:28px;letter-spacing:-.02em;margin:0;display:flex;align-items:center;gap:10px}
h1 img{width:36px;height:36px;border-radius:8px}
.sub{color:var(--mute);margin:2px 0 22px;font-size:15px}
.tabs{display:grid;grid-template-columns:1fr 1fr;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:4px;margin-bottom:16px}
.tabs button{border:0;background:none;color:var(--mute);font:inherit;font-weight:600;padding:10px;border-radius:9px;cursor:pointer}
.tabs button[aria-selected=true]{background:var(--soft);color:var(--ink)}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
textarea{width:100%;min-height:180px;resize:vertical;border:1px solid var(--line);border-radius:10px;padding:12px;background:var(--bg);color:var(--ink);font:15px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
textarea:focus,input:focus,select:focus{outline:2px solid var(--acc);outline-offset:1px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
label{color:var(--mute);font-size:14px;display:flex;align-items:center;gap:6px}
select{font:inherit;font-size:14px;padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
.btn{border:0;border-radius:10px;padding:12px 16px;font:inherit;font-weight:600;cursor:pointer;background:var(--acc);color:var(--acc-ink)}
.btn.ghost{background:none;color:var(--ink);border:1px solid var(--line)}
.btn:disabled{opacity:.5;cursor:default}
.grow{flex:1}
.code{font:700 44px/1.1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.18em;text-align:center;padding:18px 0 6px}
.hint{color:var(--mute);font-size:14px;text-align:center;margin:0}
.link{font-family:ui-monospace,monospace;font-size:14px;text-align:center;word-break:break-all;margin:6px 0 0}
#codeIn{width:100%;font:700 32px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.2em;text-align:center;text-transform:uppercase;padding:14px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
.msg{font-size:14px;margin-top:10px;min-height:1.5em}
.msg.bad{color:var(--bad)}.msg.good{color:var(--good)}
.hide{display:none}
footer{color:var(--mute);font-size:13px;margin-top:22px;text-align:center}
</style>
</head>
<body>
<main>
  <h1><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAO8klEQVR42u1ce3BUVZo/33fOvd3pd+h0EiaYkHQUHBhcZ//yP1kFcXWNvLaGGtwBZxZdEfmHKseyitGxikcg4KrlzJY7VtyFXUooy2EdVFScZS0c3qWrg7izwK676BSPkHS60/dxzrd/nHtvOhAwdMgDtr9Kde7te/v2vb/zfb/vcb7TjFWkIhWpSEUqUpGKVKQiFalIRSoyzgTG4CsBOOej/KVKKaXUdTAgow/NdaNBAICIUspIJLJixYqamhrbthEAEBkjosE+Q8SAMQb6OMAV7lYfB30hvUFE+huTqdRvP/xwx44dwQnjV3H+bObMo0eP0ujKgf0HWlpaAOCKEI+RBgWKk0wmV69evWLF44Zh5nI577sBGDEGzHv1N4NdTzX8N9Rgd6yvQ0Qln2JEpJRKJpNbt25dumSJ47rlqQ+MtOJIKRlj995776ZNm6ZOnVrI54mICzHQOLz7IBZgBIyRjwsQI0Yl5w32DCWfZaSUIopGo6/+6tVljyyTUiJieSSNI+qqpJQ16fTLL/9i129+M+WWW3p7ewGRC+49jR5P8B6PBgwXsf4H1qfBpfhokyF/GwAIgBHT6GzatOnHP/mxUgoBynZhMKKK09bW1r5+/S1TpvQVCoqIIzIARqRfgTG6IinAQL0ohRCIEfSfEJwvlWLEItHIs88++8wzzyCipqHx4sX0MCqlMjU16zdsWLpkiVIy35sXhuERpEZnoF2UYnHpbj/FsH6QoGSHStBBxHA4vGrVqo6ODs65UmqYbgtGQnEWLliwbt26lmw2n88jACKSpk0G2lAoYNsSbmYDIStFkw3gca1N/Ye8UFAq5BgKmY888ugrr7xyTdC5ZgAFilNfX7+hfcPihxZL1y0UCsIwEIAG8jEbdNfnYBh4kAYqHQ0WAAGC67qmaSqllixZsm3bNiGE67rjJVAsVZwNGzc2NTXle3sBEZEzpgIiBg8pnzwGU5PLRYAXIztQpJShUKhQKCxatGjXrl3XEJ3herHAVdXX13V2dr6+ffukhkm5XI4L7rMjAxjgawZz1XDF0fMZ51KqJQbApOuGw+Genp62trZrjs6wNKhEcRauW7+upaWlUCiQUpzzgFPBD2qIkR8Wei7Mi29KboAYA++ojw0AEWOkBlExIsbAlW4sFvvmm2/a2toOHDhwzdEZrollMpl1a9ctfXipYzuFYp/gPKBSAgDGOADzOWhwBvk2J39RjE0+OgDgShmLxU6dOtXW1vbpp58GAzYOElwAwzB+9KMlZ86c0RH95ZIg13EK+YJt2bZtW5ZlWZZtlWxZ3gE7ECt4077sIduyLCufzxPR559/1tqaHdEiAZSBDhEtXbr04Ycf7u7u7unp1kPsOI7ruMSYlC4R2ZaFnM+aNbupqamrq8uyLEMYyJEUBZpEpQnCRTzsmaHv17VFAmifZVt2MpX85JNPFi1adPr06RHVnTIB+tnPVk+sn3jqv07lcr3FYrGvr9Cby/VpsYrFvqJlFfv6iplM7by5c2fPnl1dXV0oFJRSQggGQH6EQkSBc1eKAFhp4ONlqYoAMTjNdeWE9IS9e/c+/vjjuVxupC2LlwEQY+z++++fOnVKNBJJp9PpCROqU9XJZCqVSiWSqUQiEYtGI7FYNBrvzeXee++9L//jy6pwVTabTSWTlm2jl+EDckREAP2n3/L3EQERABAQOUfOEQAApFKZ2sz777+/fPnyfD5fdgo64gDNuWdOY+NNjquEEEIIztEwDEMIwzCC51FSco7CEIlksqvr/NYt/5TJZG6++WZGVCz2McYQuU6qSNGAIIDI++u3PyLGHNdNp9M7duxYuXKlZVmjgE75AM2dO7e5pdlxHME5F5xzYRjCMEzDMAzT9MpAAIyB7Th1dXV33HFHT65nzZo1n3/++5ZsSzabVUSObWuvr7WDSmMfAB8sRkSKSElZm8l0vvYPTz31FBGNWm2wbIDmNTU2uo4jhOCcIyIXwjCEEAbywHQ4MZbP51Op1KRJDXW1tdls9vXtr7++ffuF7gutra11tbW26yipOEfPixMBAEOfmv2oiBGrrk797QsvrFmzxgs7R6tyWiZAbW1tzS0tjusi58AYAiL3WIVzDgAMwHVdx7a7us6nUtXf/e40x3UbGibNmDHjyOHDv9u//1927nSVuu22GdWpVF+xqKQEQEAgvzgEAICgiICxRCKxbv36l156CRFHE53yAVq48C+bJ0+2ikVNqFoAADlH5MhRSmlZlmUXe3pykyY1TJ82nYiUkukJE7Kt2WPHfn/+fNe+fft2795tGMb06dNj0VhfsaiUYn7VHQFIKSFEpKpq9erVr732Gud8mMWd0TSxB5saGx3HQeRBdqVdjx5hKaV0XdtxenO9mUxm+rTprpRCCCXld77TMG3atKNHjzqOc/7c+Q8+2HPo0KH6+vrm5mYOaDs2IAAwKaVhmKFQ6Kc/fXL7jh1jFSiXCdCDDz6YzWZt2w6SKEQEjoxIKSVdRyrpOE7Rsrq7uzOZ2qm33qqUMg3TNEOKUX193ZQpUw8dPqxIRaPREydOvPnmm//5hz9kW7OTJ0+WrrSsYlVVxJXOypUrd+16WwwPHRhGSlWuiS1Y2NTUVCwWvXiF6QiGMWJSKSVJStmb77Utq7u7O5lK3X777VK6hmEYpmFwYdt2Q0PDn37/+/v2fdzbm4vHE6ZpfHH8i7feeut/T59uaWluamzMFwqPPfbY3r3/JoRwxy7JKhOgeXPnNTU1OraNyBljOn8I0lGllOtKIcSZs2d2v7s7Ho/ffffdjuPo+hnnaJqm6zh1dXXf+970gwcOWVYxHA6Hw2FG7MiRw3v/da8rqaNj48GDBzkXUrpjM0c+zHqQMARy7lWFvHCXCy4QMRaP1dbVHjt2rLOz87+/+kq7OEMYpmGYZigcDofMUCQalVLOuO1PNj+/qba2rlgscuSGaU6cONF13eef33zkyBFE1Oiwq60EjDlAOs5hjHnAcC6E0K4nnU53dV3Y0N7e0dFx7uxZAEDkhmlywf1YSRimEQ6HY7GYY9ut2dbnfv7zdLrGlW44HGaMmSGzJp3WReUxL13gsJgPdHaJAKCkisfj1RMm7Ny5c9lf/+Sdd98FAOSCiBCB69yLoxDCj7gNwzDC4XA+n58yZcrmzZvr6yc6jh0KhYQQyHGcNGNguSWh/oYBXb5K19ScPHly2SPLnn766TNnz3KO5FdJpZQMmM5JdOYWbBuGEYlELMtqzWY3tLdnajLFviJHlO74KH2VDVDQS+FKGU8kIpHIL//ul/Pmz9+zZ4+OGKVUAW3oXETbmiceTDrVFVqPGm9qXLN2bSKRyOcLpmle3wAZQhARcF6XqT127Isf/GDRc889p6szl85GKVKI6AXZekPPQPN+xEKhUF+xrzWb3bz5+ZpMTV+xKIZQJIRxC1DRsmKxGDBYu27tX9x/38e/+1inYIOGc8AAweMgP5XVcaUuBAghBBfcDIXy+fzkyZPb29vT6bTjujrzurIij1OAamoy+w8cmD9/3saOjr5iUTe4XC5LAgBA1EUNRsCYXyrTUIH3CgwMw8wX8i0t2RdeeKGhoUEpxRGvMxMjIiHExg3tc+bM+ffPPtOKc2WPA37RULO7xgpLRNMTIiJH0zBzPT1NjY2v/urv6+vrpVJldD2NsQa5rvvBnj2O41xZcUoMgfp5HcCrruqaiPcPkaMQuk7CEPmFC91Tp97a2dl5002T2Lc0343fQHHITTcUGFp/sVmncIyBZm2fmFBwnk5PyLZmE4nEPffc8+ijf0O6b2aMRLByu2qvCk0E1CEl86dPdVsmoqccUioAFovFJlRXC0Mo5RdVYSzzjPIBuureDwRA9PsU/JlXYFqLlKJQ2EwlU1WRCCNSUqOjwJ8du2S67MYCyCsDEunURAFjDDggAElJAJRKJeOJBCAoqbypNxbM5uPFM/LsRgRIU7Oe5EG/mUgRi0SqEomEaZpKEUmtMv4kK5QkNWWliqX9Z+MaIL/DSm+gNh/OeTyRiEWjBEwpSf3pnd/aMjydoWsUSY4SB/lJGSoiIhWLxeKJBCIqKVlJg7ffTg9jYUxjClCQiITDVfFEPGSaui1ENy3qWXrwOhgHzOqM+coBMToGxgA45/F4PB6PA6JSkhEAen2vQOC19jLwWz2vgmiuf5JWSnCeyWTC4bDjuqAUAA4wI914xmBA57w/QXaFrJ3Gc0Vx6BIKheOJBHLuSsm12njQAAV07HdR67Y7bw6aMUVqbAPF0QAoHA4BgOs4cFFDNJR4t9JKJRAb0wR19ABSSgHA22+/ffTI0WQq5UqpdEemDgW1ZpR0unhBUwk8FwWKF9V8r38NIgLGTpw4MWv2rHfeeScWi7mu9MnFS/Mp0Bu/Z5q0CZJvhJdZancjAESMKSJEPHfu3AMPPLB165Z4PK6UIqV05YwR6TYif72TZ3IAQeBIN7KJBYaGiK7rLF78UHt7ezQaJUZKSUAWULLOLYK2KOpf5HQ9z4tdZXkEEPHJJ59c/tjycLjKMAydmg64IFFJR/5QTQnGJ0B0lfetc3rO+cu/eHnxD39o245hhlzX1Z0P3kpBfxUvANC1u5NxZ2JwmfvWfUNCiH/etm3OvXP++MdvYrGY67rk9wT7q3pKFOmG5CD6tpK2EOKjjz666667jn/5ZTQWcxw74BtP79SAJvMbBKChF3Bc1+WcHz9+fOadd/72ww/j8YTrOHoVrwdOsKB1CJcb0ZI+XnPFGWKEIqXknH/99dd/ft99W/5xSywelzL49QjyV8MMiY9HNOO/xhp0VUOpV2v39fU99FcPdXR0RKNRBiCVwpLLXPTwdF2bGF39A+hcBBFXrVr1xBNPGIYhOHelhP55HhpbHsIxX3sWuP8XX3xxwYL5tm1Hqqoc2wY2LiJFHDXndWWMtPv/9a933j1r1lf/81UsHnccJ1jASZchZrgxUg025BltIcT+/ftn3jnz4MGDqerq0h/9gcGImf4/AAQXYcT5iZMnZ82a9cYbbyBi/+LVGzhZvSrDdKXkHLu7uxcsmL9ly5aqcHg8lO7HnQStUy3NzeMhnh6PAlABZWi/eFHBoSIVqUhFKlKRilSkIhWpSEUqUpEB8n8pteYdgGJ7tgAAAABJRU5ErkJggg==" alt="">TishU</h1>
  <p class="sub">Paste on one device, open on another. No login.</p>

  <div class="tabs" role="tablist">
    <button role="tab" id="tSend" aria-selected="true">Send</button>
    <button role="tab" id="tGet" aria-selected="false">Receive</button>
  </div>

  <section id="pSend" class="card">
    <div id="sendForm">
      <textarea id="txt" placeholder="Paste text here…" autocomplete="off" spellcheck="false"></textarea>
      <div class="row">
        <label>Expires
          <select id="ttl">
            <option value="300">in 5 min</option>
            <option value="3600" selected>in 1 hour</option>
            <option value="86400">in 24 hours</option>
          </select>
        </label>
        <label><input type="checkbox" id="burn" checked> Delete once opened</label>
      </div>
      <div class="row"><button class="btn grow" id="sendBtn">Get code</button></div>
    </div>
    <div id="sendDone" class="hide">
      <div class="code" id="codeOut"></div>
      <p class="hint">Type this code on the other device</p>
      <p class="link" id="linkOut"></p>
      <div class="row">
        <button class="btn ghost grow" id="cancelBtn">Delete now</button>
        <button class="btn grow" id="againBtn">Send another</button>
      </div>
    </div>
    <div class="msg" id="sendMsg"></div>
  </section>

  <section id="pGet" class="card hide">
    <div id="getForm">
      <input id="codeIn" maxlength="6" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="CODE">
      <div class="row"><button class="btn grow" id="getBtn">Open</button></div>
    </div>
    <div id="getDone" class="hide">
      <textarea id="out" readonly></textarea>
      <div class="row">
        <button class="btn grow" id="copyBtn">Copy</button>
        <button class="btn ghost grow" id="clearBtn">Clear</button>
      </div>
    </div>
    <div class="msg" id="getMsg"></div>
  </section>

  <footer>Encrypted in your browser. Nothing is saved on this computer.</footer>
</main>

<script>
(function(){
  var ALPHA = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
  var enc = new TextEncoder(), dec = new TextDecoder();
  var $ = function(id){ return document.getElementById(id); };
  var lastCode = null;

  function newCode(){
    var out = "", buf = new Uint8Array(1);
    while (out.length < 6) {
      crypto.getRandomValues(buf);
      if (buf[0] < 248) out += ALPHA[buf[0] % 31]; // 248 = 31*8, avoids modulo bias
    }
    return out;
  }
  function hex(buf){ return Array.from(new Uint8Array(buf), function(b){ return b.toString(16).padStart(2,"0"); }).join(""); }
  function b64(u8){ var s = ""; for (var i=0;i<u8.length;i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function unb64(s){ var bin = atob(s), u8 = new Uint8Array(bin.length); for (var i=0;i<bin.length;i++) u8[i] = bin.charCodeAt(i); return u8; }

  async function idFor(code){ return hex(await crypto.subtle.digest("SHA-256", enc.encode("tishu-id:" + code))); }
  async function keyFor(code){
    var base = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({name:"PBKDF2", salt: enc.encode("tishu-key-v1"), iterations: 200000, hash:"SHA-256"},
      base, {name:"AES-GCM", length:256}, false, ["encrypt","decrypt"]);
  }
  async function seal(code, text){
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM", iv: iv}, await keyFor(code), enc.encode(text)));
    var all = new Uint8Array(12 + ct.length); all.set(iv); all.set(ct, 12);
    return b64(all);
  }
  async function open_(code, data){
    var all = unb64(data);
    var pt = await crypto.subtle.decrypt({name:"AES-GCM", iv: all.slice(0,12)}, await keyFor(code), all.slice(12));
    return dec.decode(pt);
  }

  function say(el, text, kind){ el.textContent = text; el.className = "msg" + (kind ? " " + kind : ""); }
  function tab(which){
    var send = which === "send";
    $("tSend").setAttribute("aria-selected", send); $("tGet").setAttribute("aria-selected", !send);
    $("pSend").classList.toggle("hide", !send); $("pGet").classList.toggle("hide", send);
    if (!send) setTimeout(function(){ $("codeIn").focus(); }, 0);
  }
  $("tSend").onclick = function(){ tab("send"); };
  $("tGet").onclick = function(){ tab("get"); };

  $("sendBtn").onclick = async function(){
    var text = $("txt").value, msg = $("sendMsg");
    if (!text.trim()) return say(msg, "Paste something first.", "bad");
    if (enc.encode(text).length > 140000) return say(msg, "That's too long (max ~140 KB).", "bad");
    this.disabled = true; say(msg, "Encrypting…");
    try {
      for (var tries = 0; tries < 3; tries++) {
        var code = newCode();
        var res = await fetch("/api/clip/" + await idFor(code), {
          method: "PUT", headers: {"content-type":"application/json"},
          body: JSON.stringify({ data: await seal(code, text), ttl: +$("ttl").value, burn: $("burn").checked })
        });
        if (res.status === 409) continue;
        if (!res.ok) throw new Error("save");
        lastCode = code;
        $("codeOut").textContent = code;
        $("linkOut").textContent = location.host + "/#" + code;
        $("txt").value = "";
        $("sendForm").classList.add("hide"); $("sendDone").classList.remove("hide");
        say(msg, "");
        return;
      }
      throw new Error("taken");
    } catch (e) { say(msg, "Couldn't save. Check your connection and try again.", "bad"); }
    finally { this.disabled = false; }
  };
  $("cancelBtn").onclick = async function(){
    if (lastCode) { try { await fetch("/api/clip/" + await idFor(lastCode), {method:"DELETE"}); } catch(e){} }
    reset(); say($("sendMsg"), "Deleted.", "good");
  };
  $("againBtn").onclick = function(){ reset(); say($("sendMsg"), ""); $("txt").focus(); };
  function reset(){ lastCode = null; $("sendDone").classList.add("hide"); $("sendForm").classList.remove("hide"); }

  $("codeIn").oninput = function(){
    var v = this.value.toUpperCase().split("").filter(function(c){ return ALPHA.indexOf(c) >= 0; }).join("");
    if (v !== this.value) this.value = v.slice(0,6);
  };
  $("codeIn").onkeydown = function(e){ if (e.key === "Enter") $("getBtn").click(); };

  $("getBtn").onclick = async function(){
    var code = $("codeIn").value.toUpperCase(), msg = $("getMsg");
    if (code.length !== 6) return say(msg, "Codes are 6 characters.", "bad");
    this.disabled = true; say(msg, "Opening…");
    try {
      var res = await fetch("/api/clip/" + await idFor(code), {cache:"no-store"});
      if (res.status === 404) return say(msg, "No text for that code. It may have expired or been opened already.", "bad");
      if (!res.ok) throw new Error("load");
      var body = await res.json();
      $("out").value = await open_(code, body.data);
      $("getForm").classList.add("hide"); $("getDone").classList.remove("hide");
      say(msg, body.burned ? "Deleted from the server. Copy it now." : "", body.burned ? "good" : "");
      history.replaceState(null, "", location.pathname);
    } catch (e) { say(msg, "Couldn't open that. Check the code and your connection.", "bad"); }
    finally { this.disabled = false; }
  };
  $("copyBtn").onclick = async function(){
    var out = $("out");
    try { await navigator.clipboard.writeText(out.value); }
    catch (e) { out.focus(); out.select(); document.execCommand("copy"); }
    this.textContent = "Copied"; var b = this; setTimeout(function(){ b.textContent = "Copy"; }, 1500);
  };
  $("clearBtn").onclick = function(){
    $("out").value = ""; $("codeIn").value = "";
    $("getDone").classList.add("hide"); $("getForm").classList.remove("hide");
    say($("getMsg"), "Cleared."); $("codeIn").focus();
  };

  var hash = location.hash.slice(1).toUpperCase();
  if (/^[A-Z0-9]{6}$/.test(hash)) { tab("get"); $("codeIn").value = hash; $("getBtn").click(); }
})();
</script>
</body>
</html>`;
