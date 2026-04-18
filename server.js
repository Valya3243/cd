/**
 * CAISD DEV.to Management Panel
 * Run: node server.js
 * Open: http://localhost:3000
 */

const express  = require("express");
const https    = require("https");
const path     = require("path");
const os       = require("os");
const fs       = require("fs");
const multer   = require("multer");

const app    = express();
const PORT   = 3000;
const TARGET = "caisd";

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
const upload = multer({ storage: multer.memoryStorage() });

// ─── Cookie reader ────────────────────────────────────────────────────────────
function readDevToCookies() {
  const FF = path.join(os.homedir(), "Library", "Application Support", "Firefox", "Profiles");
  if (!fs.existsSync(FF)) return null;
  const folders = fs.readdirSync(FF).filter(f =>
    !f.startsWith(".") && fs.statSync(path.join(FF, f)).isDirectory()
  );
  for (const folder of folders) {
    try {
      const Database = require("better-sqlite3");
      const src = path.join(FF, folder, "cookies.sqlite");
      if (!fs.existsSync(src)) continue;
      const tmp = path.join(os.tmpdir(), `ck_panel_${Date.now()}.sqlite`);
      fs.copyFileSync(src, tmp);
      const db = new Database(tmp, { readonly: true });
      const rows = db.prepare(
        `SELECT name,value,host,path,expiry,isSecure,isHttpOnly,sameSite
         FROM moz_cookies WHERE host LIKE '%dev.to%'`
      ).all();
      db.close();
      try { fs.unlinkSync(tmp); } catch {}
      if (!rows.length) continue;
      const ckStr = rows.map(r => `${r.name}=${r.value}`).join("; ");
      // Quick check
      const me = apiSync("GET", "/api/users/me", ckStr);
      if (me && me.username && me.username.toLowerCase() === TARGET) {
        return { cookieStr: ckStr, user: me };
      }
    } catch {}
  }
  return null;
}

function apiSync(method, endpoint, cookieStr, payload, csrf) {
  // sync wrapper — only used at startup
  const { execSync } = require("child_process");
  try {
    const body = payload ? JSON.stringify(payload) : "";
    const headers = [
      `-H "Cookie: ${cookieStr.replace(/"/g, '\\"')}"`,
      `-H "Accept: application/json"`,
      `-H "Content-Type: application/json"`,
      csrf ? `-H "X-CSRF-Token: ${csrf}"` : "",
    ].filter(Boolean).join(" ");
    const data = body ? `--data '${body.replace(/'/g, "'\\''")}'` : "";
    const result = execSync(
      `curl -s -X ${method} https://dev.to${endpoint} ${headers} ${data}`,
      { timeout: 10000 }
    ).toString();
    return JSON.parse(result);
  } catch { return null; }
}

// ─── API helper (async) ───────────────────────────────────────────────────────
function devtoAPI(method, endpoint, cookieStr, payload, csrf = "") {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const req = https.request({
      hostname: "dev.to", path: endpoint, method,
      headers: {
        Cookie: cookieStr, "User-Agent": "Mozilla/5.0",
        Accept: "application/json", "Content-Type": "application/json",
        "X-CSRF-Token": csrf,
        ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}),
      },
    }, res => {
      let b = "";
      res.on("data", d => b += d);
      res.on("end", () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(b) }); }
        catch { resolve({ status: res.statusCode, data: b }); }
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

// ─── State ────────────────────────────────────────────────────────────────────
let SESSION = null;
let CSRF    = "";

// Load session on startup
setTimeout(() => {
  console.log("🔍 Loading Firefox session...");
  SESSION = readDevToCookies();
  if (SESSION) {
    console.log(`✅ Logged in as @${SESSION.user.username}`);
  } else {
    console.log("⚠️  No session found — open Firefox, log in to dev.to");
  }
}, 500);

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health / session status
app.get("/api/session", (req, res) => {
  res.json({ ok: !!SESSION, user: SESSION?.user || null });
});

// Reload session
app.post("/api/session/reload", (req, res) => {
  SESSION = readDevToCookies();
  res.json({ ok: !!SESSION, user: SESSION?.user || null });
});

// Get all articles
app.get("/api/articles", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  try {
    const r = await devtoAPI("GET",
      `/api/articles?username=${TARGET}&per_page=100`,
      SESSION.cookieStr
    );
    // Enrich with full data
    const articles = Array.isArray(r.data) ? r.data : [];
    res.json(articles);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get single article (full body)
app.get("/api/articles/:id", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  try {
    const r = await devtoAPI("GET", `/api/articles/${req.params.id}`, SESSION.cookieStr);
    res.json(r.data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Update article (title, tags, series, description, cover)
app.put("/api/articles/:id", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  try {
    const r = await devtoAPI("PUT", `/api/articles/${req.params.id}`,
      SESSION.cookieStr, { article: req.body }, CSRF
    );
    res.json({ status: r.status, data: r.data });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Set cover image from URL
app.post("/api/articles/:id/cover", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  const { imageUrl } = req.body;
  try {
    const r = await devtoAPI("PUT", `/api/articles/${req.params.id}`,
      SESSION.cookieStr, { article: { main_image: imageUrl } }, CSRF
    );
    res.json({ status: r.status, cover: r.data?.cover_image });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// YouTube thumbnail as cover
app.post("/api/articles/:id/cover/youtube", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  const { videoId } = req.body;
  const imageUrl = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
  try {
    const r = await devtoAPI("PUT", `/api/articles/${req.params.id}`,
      SESSION.cookieStr, { article: { main_image: imageUrl } }, CSRF
    );
    res.json({ status: r.status, cover: r.data?.cover_image });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Toggle publish/unpublish
app.post("/api/articles/:id/toggle-publish", async (req, res) => {
  if (!SESSION) return res.status(401).json({ error: "No session" });
  const { published } = req.body;
  try {
    const r = await devtoAPI("PUT", `/api/articles/${req.params.id}`,
      SESSION.cookieStr, { article: { published } }, CSRF
    );
    res.json({ status: r.status, published: r.data?.published });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Set CSRF token (sent from frontend after loading settings page)
app.post("/api/csrf", (req, res) => {
  CSRF = req.body.token || "";
  res.json({ ok: true });
});

// YouTube RSS — auto-discover video IDs
app.get("/api/youtube/videos", async (req, res) => {
  const CHANNEL_ID = "UCP8jjwn_bTPzhYBVj9TI2Sg";
  try {
    const xml = await new Promise((resolve) => {
      https.get(`https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`,
        { headers: { "User-Agent": "Mozilla/5.0" } },
        r => { let b = ""; r.on("data", d => b += d); r.on("end", () => resolve(b)); }
      ).on("error", () => resolve(""));
    });
    const videos = [];
    const re = /<entry>([\s\S]*?)<\/entry>/g;
    let m;
    while ((m = re.exec(xml)) !== null) {
      const e = m[1];
      const id    = (e.match(/<yt:videoId>([^<]+)/) || [])[1];
      const title = (e.match(/<title>([^<]+)/)       || [])[1];
      const thumb = (e.match(/media:thumbnail url="([^"]+)/) || [])[1];
      if (id && title) videos.push({
        id: id.trim(), title: title.trim(),
        thumbnail: thumb || `https://i.ytimg.com/vi/${id.trim()}/mqdefault.jpg`,
      });
    }
    res.json(videos);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`\n🚀 CAISD Panel running at http://localhost:${PORT}\n`);
});
