/* Filament – Seitenleisten-App für Home Assistant (Spulenlager, Barcode-Etiketten, Verbrauch). */
"use strict";

/* ---------- Code 128 (B, bzw. C für reine Ziffernfolgen gerader Länge) ---------- */
const C128 = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232","2331112",
];

function code128(text) {
  let codes;
  if (/^(\d\d)+$/.test(text)) {
    codes = [105];
    for (let i = 0; i < text.length; i += 2) codes.push(parseInt(text.substr(i, 2), 10));
  } else {
    codes = [104];
    for (const ch of text) {
      const c = ch.charCodeAt(0);
      if (c < 32 || c > 126) return null; // nicht darstellbar
      codes.push(c - 32);
    }
  }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103, 106);
  return codes.map((c) => C128[c]).join("");
}

function barcodeSvg(text) {
  const pattern = code128(text);
  if (!pattern) return "";
  const quiet = 10;
  let x = quiet;
  let rects = "";
  [...pattern].forEach((w, i) => {
    w = +w;
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="60"/>`;
    x += w;
  });
  const width = x + quiet;
  return `<svg viewBox="0 0 ${width} 60" preserveAspectRatio="none" class="barcode" role="img" aria-label="Barcode ${esc(text)}"><rect width="${width}" height="60" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

/* ---------- QR-Code (Byte-Modus, Fehlerkorrektur M, Version 1–40) ---------- */
/* ---------- Scanner (Kamera live oder Foto) ---------- */
const SCAN_BASE = "/filament_static/scanner";
let zxingReady = null;
function loadZxing(version) {
  if (!zxingReady)
    zxingReady = new Promise((resolve, reject) => {
      if (window.ZXingWASM) return resolve(window.ZXingWASM);
      const s = document.createElement("script");
      s.src = `${SCAN_BASE}/zxing-reader.js?v=${version}`;
      s.onload = () => {
        window.ZXingWASM.setZXingModuleOverrides({
          locateFile: (p, prefix) => (p.endsWith(".wasm") ? `${SCAN_BASE}/zxing_reader.wasm?v=${version}` : prefix + p),
        });
        resolve(window.ZXingWASM);
      };
      s.onerror = () => { zxingReady = null; reject(new Error("Scanner konnte nicht geladen werden")); };
      document.head.appendChild(s);
    });
  return zxingReady;
}
async function decodeImage(input, version) {
  const z = await loadZxing(version);
  const res = await z.readBarcodes(input, { tryHarder: true, maxNumberOfSymbols: 1 });
  const hit = res.find((r) => r.isValid && r.text);
  return hit ? { text: hit.text, type: /QR|Aztec|DataMatrix|PDF417|Maxi/i.test(hit.format) ? "qr" : "barcode" } : null;
}
const canLiveScan = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

/* ---------- Helfer ---------- */
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtG = (g) => (g === null || g === undefined ? "–" : `${Math.round(g).toLocaleString("de-DE")} g`);
const fmtDT = (iso) => (iso ? new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const pct = (s) => (s.initial_weight ? Math.max(0, Math.min(100, Math.round(((s.remaining || 0) / s.initial_weight) * 100))) : 0);
const MATERIALS = ["PLA", "PLA+", "PLA Matte", "PLA Silk", "PLA-CF", "PETG", "PETG-CF", "ABS", "ASA", "TPU", "PA", "PA-CF", "PC", "PVA", "HIPS"];
const DENS = { "PLA": 1.24, "PLA+": 1.24, "PLA-CF": 1.29, "SILK": 1.24, "PETG": 1.27, "PETG-CF": 1.3, "PET": 1.27, "ABS": 1.04, "ASA": 1.07, "TPU": 1.21, "PA": 1.14, "PA-CF": 1.2, "PC": 1.2, "PVA": 1.23, "HIPS": 1.04 };
const densityFor = (m) => {
  const k = String(m || "").trim().toUpperCase().replace(/ /g, "-");
  if (DENS[k]) return DENS[k];
  const hit = Object.keys(DENS).find((n) => k.startsWith(n));
  return hit ? DENS[hit] : 1.24;
};
const gramsFromMm = (mm, d = 1.75, rho = 1.24) => (mm * Math.PI * (d / 2) ** 2 * rho) / 1000;
const hexRgb = (h) => {
  const m = /^#?([0-9a-f]{6})/i.exec(h || "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const colorDist = (a, b) => {
  const x = hexRgb(a), y = hexRgb(b);
  return x && y ? Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) : 999;
};
const photoUrl = (s) => `/api/filament/foto/${encodeURIComponent(s.id)}/${encodeURIComponent(s.photo)}.jpg`;
/* Farbpunkt; mit einer Spule statt einer Farbe zeigt er ihr Foto, falls vorhanden. */
const swatch = (c, size = 36) => {
  if (c && typeof c === "object") {
    if (c.photo) return `<span class="sw ph" style="--c:${esc(c.color || "#888")};width:${size}px;height:${size}px;background-image:url('${photoUrl(c)}')"></span>`;
    c = c.color;
  }
  return `<span class="sw" style="--c:${esc(c || "#888")};width:${size}px;height:${size}px"></span>`;
};
const spoolTitle = (s) => [s.material, s.vendor, s.product, s.name].filter(Boolean).join(" · ");
let CATALOG = null;
const loadCatalog = (v) => CATALOG || (CATALOG = fetch(`/filament_static/catalog.json?v=${encodeURIComponent(v || "")}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));

/* ---------- G-Code / 3MF auslesen (im Browser, die Datei verlässt das Gerät nicht) ---------- */
function parseGcodeText(text) {
  const grab = (re) => { const m = re.exec(text); return m ? m[1].trim() : null; };
  const nums = (s) => (s ? s.split(/[,;]/).map((x) => parseFloat(x)).filter((x) => !Number.isNaN(x)) : []);
  const list = (s) => (s ? s.split(";").map((x) => x.trim().replace(/^"|"$/g, "")) : []);
  let grams = nums(grab(/^;\s*filament used \[g\]\s*=\s*(.+)$/m));
  const mm = nums(grab(/^;\s*filament used \[mm\]\s*=\s*(.+)$/m));
  const types = list(grab(/^;\s*filament_type\s*=\s*(.+)$/m));
  const colors = list(grab(/^;\s*(?:filament_colou?r|extruder_colou?r)\s*=\s*(.+)$/m));
  const dens = nums(grab(/^;\s*filament_density\s*=\s*(.+)$/m));
  const diam = nums(grab(/^;\s*filament_diameter\s*=\s*(.+)$/m));
  if (!grams.length) {
    const total = grab(/^;\s*total filament (?:weight|used) \[g\]\s*[:=]\s*([\d.]+)/m) || grab(/^;\s*Filament weight\s*[:=]\s*\[?([\d.]+)/mi);
    if (total) grams = [parseFloat(total)];
  }
  if (!grams.length && mm.length) grams = mm.map((l, i) => gramsFromMm(l, diam[i] || 1.75, dens[i] || densityFor(types[i])));
  if (!grams.length) {
    const m = grab(/^;\s*Filament used:\s*([\d.]+)\s*m/mi); // Cura / ältere Creality-Slicer
    if (m) grams = [gramsFromMm(parseFloat(m) * 1000, diam[0] || 1.75, dens[0] || densityFor(types[0]))];
  }
  return grams
    .map((g, i) => ({ index: i, grams: g, mm: mm[i] || null, type: types[i] || types[0] || null, color: colors[i] || null }))
    .filter((f) => f.grams > 0.05);
}

async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Keine gültige 3MF-Datei");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = {};
  for (let n = 0; n < count; n++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    entries[name] = { method, csize, off };
    p += 46 + nlen + xlen + clen;
  }
  const read = async (name) => {
    const e = entries[name];
    if (!e) return null;
    const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
    const data = buf.subarray(start, start + e.csize);
    if (e.method === 0) return new TextDecoder().decode(data);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  };
  return { names: Object.keys(entries), read };
}

async function parseSlicedFile(file) {
  if (/\.3mf$/i.test(file.name)) {
    const zip = await readZip(file);
    const info = await zip.read("Metadata/slice_info.config");
    if (info) {
      const doc = new DOMParser().parseFromString(info, "application/xml");
      const fil = [...doc.querySelectorAll("plate filament")].map((f, i) => ({
        index: parseInt(f.getAttribute("id") || i + 1, 10) - 1,
        grams: parseFloat(f.getAttribute("used_g") || "0"),
        mm: parseFloat(f.getAttribute("used_m") || "0") * 1000 || null,
        type: f.getAttribute("type"),
        color: f.getAttribute("color"),
      }));
      const merged = {};
      for (const f of fil) {
        if (merged[f.index]) { merged[f.index].grams += f.grams; merged[f.index].mm = (merged[f.index].mm || 0) + (f.mm || 0); }
        else merged[f.index] = { ...f };
      }
      const out = Object.values(merged).filter((f) => f.grams > 0.05);
      if (out.length) return out;
    }
    const g = zip.names.find((n) => /\.gcode$/i.test(n));
    if (g) return parseGcodeText(await zip.read(g));
    throw new Error("Keine Verbrauchsdaten in der 3MF-Datei (nur geslicte Dateien enthalten sie)");
  }
  const head = await file.slice(0, 1024 * 1024).text();
  const tail = file.size > 1024 * 1024 ? await file.slice(Math.max(0, file.size - 1024 * 1024)).text() : "";
  return parseGcodeText(head + "\n" + tail);
}

/* ---------- Etiketten ---------- */
function labelHtml(s) {
  return `<div class="lbl"><div class="top"><span class="sw" style="background:${esc(s.color || "#fff")}"></span>
    <div class="txt"><b>${esc(s.code)}</b><span>${esc(s.material || "")} ${esc(s.vendor || "")}</span><span>${esc(s.name || "")}</span></div></div>
    ${barcodeSvg(s.code)}</div>`;
}
function blankLabelHtml(code) {
  return `<div class="lbl blank"><div class="top"><div class="txt"><b>${esc(code)}</b><span>${code.startsWith("BOX") ? "Filamentbox" : "Filament"}</span></div></div>${barcodeSvg(code)}</div>`;
}
const labelCode = (n) => `FIL-${String(n).padStart(4, "0")}`;
// Avery Zweckform L7159: A4, 3 × 8 Etiketten 63,5 × 33,9 mm, Rand oben 12,9 mm, Spaltenabstand 2,5 mm.
const L7159 = { cols: 3, rows: 8, w: 63.5, h: 33.9, top: 12.9, gap: 2.5 };
// spools: Spulen-Objekte oder Etikett-Codes (Strings) für leere Vordruck-Etiketten.
function printLabels(spools, format, skip = 0) {
  const one = (s) => (typeof s === "string" ? blankLabelHtml(s) : labelHtml(s));
  const single = format === "single";
  const L = L7159;
  const side = (210 - L.cols * L.w - (L.cols - 1) * L.gap) / 2;
  const css = single
    ? "@page{size:50mm 30mm;margin:0}body{margin:0}.lbl{width:50mm;height:30mm;page-break-after:always;padding:2mm 3mm;box-sizing:border-box}"
    : `@page{size:210mm 297mm;margin:0}body{margin:0}
       .sheet{width:210mm;height:297mm;box-sizing:border-box;padding:${L.top}mm 0 0 ${side}mm;display:grid;grid-template-columns:repeat(${L.cols},${L.w}mm);grid-auto-rows:${L.h}mm;column-gap:${L.gap}mm;page-break-after:always;overflow:hidden}
       .sheet:last-child{page-break-after:auto}
       .lbl{padding:3mm 4mm;box-sizing:border-box;overflow:hidden}`;
  let bodyHtml;
  if (single) bodyHtml = spools.map(one).join("");
  else {
    const per = L.cols * L.rows;
    const cells = [...Array(Math.max(0, Math.min(per - 1, skip))).fill('<div class="lbl"></div>'), ...spools.map(one)];
    const sheets = [];
    for (let i = 0; i < cells.length; i += per) sheets.push(`<div class="sheet">${cells.slice(i, i + per).join("")}</div>`);
    bodyHtml = sheets.join("");
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Etiketten</title><style>
    ${css}
    *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{font-family:Arial,Helvetica,sans-serif;color:#000}
    .lbl{display:flex;flex-direction:column;justify-content:space-between}
    .top{display:flex;gap:2mm;align-items:center}
    .sw{width:6mm;height:6mm;border:0.3mm solid #000;border-radius:50%;flex:none}
    .txt{display:flex;flex-direction:column;line-height:1.1;font-size:${single ? "2.6mm" : "3mm"};min-width:0}
    .txt b{font-size:${single ? "3.6mm" : "4.2mm"};letter-spacing:.03em}
    .blank .txt b{font-size:${single ? "5mm" : "6mm"}}
    .txt span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .barcode{width:100%;height:${single ? "11mm" : "13mm"};display:block}
  </style></head><body>${bodyHtml}</body></html>`;
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  frame.contentDocument.open();
  frame.contentDocument.write(html);
  frame.contentDocument.close();
  setTimeout(() => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000);
  }, 300);
}

const STYLE = `
[hidden]{display:none!important}
:host{display:block;min-height:100vh;background:var(--primary-background-color);color:var(--primary-text-color);font-family:var(--paper-font-body1_-_font-family,Roboto,system-ui,sans-serif)}
header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:4px;height:56px;padding:0 8px 0 12px;background:var(--app-header-background-color,var(--primary-color));color:var(--app-header-text-color,#fff)}
header h1{flex:1;margin:0 0 0 4px;font-size:20px;font-weight:400}
header button{color:inherit}
button{font:inherit;cursor:pointer;border:none;background:none;color:var(--primary-color);padding:8px 12px;border-radius:8px}
button:disabled{opacity:.5;cursor:default}
button.icon{padding:8px;display:inline-flex}
button.primary{background:var(--primary-color);color:var(--text-primary-color,#fff)}
button.outline{border:1px solid var(--divider-color)}
button.danger{color:var(--error-color,#db4437)}
nav{position:sticky;top:56px;z-index:1;display:flex;background:var(--app-header-background-color,var(--primary-color));color:var(--app-header-text-color,#fff);padding:0 8px;overflow-x:auto}
nav button{color:inherit;opacity:.75;border-radius:0;border-bottom:3px solid transparent;padding:10px 14px;white-space:nowrap}
nav button.on{opacity:1;border-bottom-color:currentColor}
main{max-width:980px;margin:0 auto;padding:12px 16px 96px}
.search{display:flex;gap:8px;margin-bottom:10px}
.search input{flex:1;min-width:0;box-sizing:border-box;font:inherit;padding:10px 14px;border-radius:24px;border:1px solid var(--divider-color);background:var(--card-background-color);color:var(--primary-text-color)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.chip{border:1px solid var(--divider-color);border-radius:16px;padding:4px 12px;color:var(--primary-text-color)}
.chip.on{background:var(--primary-color);border-color:var(--primary-color);color:var(--text-primary-color,#fff)}
h2{font-size:14px;font-weight:500;color:var(--secondary-text-color);margin:18px 4px 8px;text-transform:uppercase;letter-spacing:.04em;display:flex;align-items:center;gap:8px}
h2 small{text-transform:none;letter-spacing:0;font-weight:400}
.list{display:flex;flex-direction:column;gap:8px}
.item{display:flex;align-items:center;gap:12px;width:100%;text-align:left;background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:12px;padding:10px 14px;color:var(--primary-text-color);box-sizing:border-box}
.item .main{flex:1;min-width:0}
.item .t{font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item .sub{font-size:13px;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item .amount{font-size:16px;font-weight:500;white-space:nowrap;text-align:right}
.item .amount small{display:block;font-size:12px;font-weight:400;color:var(--secondary-text-color)}
.item.low{border-color:rgba(255,166,0,.7);background:rgba(255,166,0,.10)}
.item.arch{opacity:.6}
.sw{display:inline-block;flex:none;border-radius:50%;background:var(--c);border:1px solid rgba(127,127,127,.6);box-shadow:inset 0 0 0 3px rgba(255,255,255,.25)}
.sw.ph{background-size:cover;background-position:center;box-shadow:none}
.bar{height:6px;border-radius:3px;background:var(--divider-color);overflow:hidden;margin-top:6px}
.bar i{display:block;height:100%;background:var(--success-color,#43a047)}
.bar.low i{background:var(--warning-color,#ffa600)}
.bar.empty i{background:var(--error-color,#db4437)}
.boxes{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;margin-bottom:14px}
.box{display:flex;flex-direction:column;gap:8px;text-align:left;background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:12px;padding:10px 12px;color:var(--primary-text-color)}
.box.over{border-color:rgba(255,166,0,.7)}
.box .bh{display:flex;justify-content:space-between;align-items:baseline}.box .bh span{color:var(--secondary-text-color);font-size:13px}
.box .dots{display:flex;gap:6px;flex-wrap:wrap}.box .sub{font-size:12px;color:var(--secondary-text-color)}
.freeplace{display:inline-block;width:26px;height:26px;box-sizing:border-box;border-radius:50%;border:2px dashed var(--divider-color)}
.away{opacity:.35;display:inline-flex}
.printers{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.card{background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:12px;padding:12px}
.card h3{margin:0 0 8px;font-size:18px;font-weight:500;display:flex;align-items:center;gap:8px}
.card h3 .st{font-size:12px;font-weight:400;color:var(--secondary-text-color);margin-left:auto}
.slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}
.slot{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;border:1px solid var(--divider-color);border-radius:10px;padding:8px;color:var(--primary-text-color);background:var(--primary-background-color);min-height:92px}
.slot .lab{font-size:12px;color:var(--secondary-text-color)}
.slot .nm{font-size:14px;line-height:1.2;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.slot .g{font-size:15px;font-weight:500}
.slot.emptyslot{border-style:dashed;justify-content:center;align-items:center;color:var(--secondary-text-color)}
.slot .row1{display:flex;align-items:center;gap:6px;width:100%}
.slot .bar{width:100%}
.fab{position:fixed;right:20px;bottom:20px;border-radius:16px;padding:16px 20px;box-shadow:0 3px 8px rgba(0,0,0,.3)}
.empty{text-align:center;color:var(--secondary-text-color);padding:32px 0}
.notice{background:rgba(255,166,0,.14);border:1px solid rgba(255,166,0,.6);border-radius:10px;padding:10px 12px;margin:8px 0;font-size:14px}
.notice.info{background:rgba(3,169,244,.10);border-color:rgba(3,169,244,.5)}
dialog{border:none;border-radius:16px;padding:0;width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 24px);background:var(--card-background-color);color:var(--primary-text-color)}
dialog::backdrop{background:rgba(0,0,0,.5)}
.dlg{padding:20px}
.dlg h3{margin:0 0 4px;font-size:22px;font-weight:400;display:flex;align-items:center;gap:12px}
.dlg .meta{color:var(--secondary-text-color);margin-bottom:12px}
.big{font-size:30px;font-weight:500;margin:10px 0 0}
.big small{font-size:15px;font-weight:400;color:var(--secondary-text-color)}
.codebox{background:#fff;border-radius:8px;padding:10px 12px 6px;margin:12px 0;text-align:center;color:#000}
.barcode{width:100%;height:64px;display:block}
.codetext{font-family:monospace;letter-spacing:.1em;margin-top:4px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 12px;margin:12px 0}
dt{color:var(--secondary-text-color)}dd{margin:0;word-break:break-word}
.actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:16px}
.actions.left{justify-content:flex-start}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
.grid2 button{border:1px solid var(--divider-color);text-align:center}
form label,.lbl2{display:block;margin:10px 0 0;font-size:13px;color:var(--secondary-text-color)}
input,textarea,select{box-sizing:border-box;width:100%;font:inherit;padding:10px;border-radius:8px;border:1px solid var(--divider-color);background:var(--primary-background-color);color:var(--primary-text-color)}
input[type=color]{padding:2px;height:44px}
input[type=checkbox]{width:auto}
.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
.colorrow{display:grid;grid-template-columns:56px 1fr;gap:8px}
.hist{font-size:14px;color:var(--secondary-text-color);margin:0;padding-left:18px}
.hist li{margin:2px 0}
.codeinput{display:flex;gap:6px;align-items:center}
.codeinput input{flex:1;min-width:0}
.scanbtn{border:1px solid var(--divider-color);border-radius:8px;padding:8px}
.videobox{position:relative;background:#000;border-radius:12px;overflow:hidden;aspect-ratio:4/3;margin:12px 0}
.videobox video{width:100%;height:100%;object-fit:cover;display:block}
.videobox .frame{position:absolute;inset:30% 8%;border:3px solid rgba(255,255,255,.85);border-radius:12px;box-shadow:0 0 0 999px rgba(0,0,0,.25)}
.videobox .frame.round{inset:10% auto;left:50%;aspect-ratio:1;transform:translateX(-50%);border-radius:50%}
.fillrow{margin:8px 0}.fillrow .cfslist{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.notice.fill{margin:8px 0}
.photorow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sw.nophoto{display:inline-flex;align-items:center;justify-content:center;background:var(--secondary-background-color,#eee);color:var(--secondary-text-color);box-shadow:none}
.scanmsg{color:var(--secondary-text-color);min-height:1.4em}
.videobox{cursor:crosshair;touch-action:manipulation}
.videobox .focusring{position:absolute;width:64px;height:64px;margin:-32px 0 0 -32px;border:2px solid #ffd54f;border-radius:50%;pointer-events:none;opacity:0}
.videobox .focusring.go{animation:fring 1.2s ease-out}
@keyframes fring{0%{transform:scale(1.6);opacity:1}40%{transform:scale(1);opacity:1}100%{transform:scale(1);opacity:0}}
.scanctl{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:flex-end;margin:-4px 0 8px}
.scanctl label{display:flex;flex-direction:column;gap:2px;font-size:13px;color:var(--secondary-text-color);flex:1 1 140px;margin:0}
.scanctl .val{color:var(--primary-text-color)}
.scanctl .ends{display:flex;justify-content:space-between;font-size:11px}
.scanctl select{font:inherit;padding:6px;border-radius:8px;border:1px solid var(--divider-color);background:var(--primary-background-color);color:var(--primary-text-color)}
.scanctl input[type=range]{width:100%;margin:4px 0;padding:0;border:0;background:none}
.scanctl .focusctl{display:flex;gap:8px;align-items:center;flex:1 1 200px}
.scanctl button.small{padding:6px 10px;font-size:13px;border:1px solid var(--divider-color)}
.scanctl button.torch.on{background:#ffd54f;color:#000}
.hint{font-size:12px;color:var(--secondary-text-color);margin-top:4px}
.seg{display:flex;gap:6px;margin:4px 0 10px}.seg button{flex:1;border:1px solid var(--divider-color);color:var(--primary-text-color)}.seg button.on{background:var(--primary-color);border-color:var(--primary-color);color:var(--text-primary-color,#fff)}
.err{color:var(--error-color,#db4437);margin-top:8px}
.job .use{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:13px;border:1px solid var(--divider-color);border-radius:14px;padding:2px 10px 2px 4px;color:var(--primary-text-color);background:var(--primary-background-color)}
.pill.open{border-color:rgba(255,166,0,.8);background:rgba(255,166,0,.12)}
.pick{display:flex;flex-direction:column;gap:6px;max-height:50vh;overflow:auto;margin-top:8px}
.pick .item{padding:8px 10px}
.gfil{border:1px solid var(--divider-color);border-radius:10px;padding:10px;margin-top:10px}
.gfil .hd{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.drop{display:block;cursor:pointer;border:2px dashed var(--divider-color);border-radius:12px;padding:28px;text-align:center;color:var(--secondary-text-color)}
.drop.over{border-color:var(--primary-color);color:var(--primary-color)}
.scaleval{font-size:28px;font-weight:500;text-align:center;margin:10px 0}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#323232;color:#fff;padding:10px 18px;border-radius:8px;z-index:10;box-shadow:0 3px 8px rgba(0,0,0,.3)}
@media (max-width:520px){.row3{grid-template-columns:1fr 1fr}.slots{grid-template-columns:repeat(2,1fr)}}
`;

const ICON = {
  scan: '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M4 6h2v12H4zm3 0h1v12H7zm2 0h3v12H9zm4 0h1v12h-1zm3 0h2v12h-2zm3 0h1v12h-1zM2 2h5v2H4v3H2zm15 0h5v5h-2V4h-3zM2 17h2v3h3v2H2zm18 3v-3h2v5h-5v-2z"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M20 11v2H8l5.5 5.5-1.42 1.42L4.16 12l7.92-7.92L13.5 5.5 8 11h12Z"/></svg>',
  label: '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M5.5 7A1.5 1.5 0 1 0 5.5 4a1.5 1.5 0 0 0 0 3m15.91 4.58-9-9A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7c0 .55.22 1.05.59 1.41l9 9c.36.36.86.59 1.41.59s1.05-.23 1.41-.59l7-7c.37-.36.59-.86.59-1.41s-.23-1.06-.59-1.42Z"/></svg>',
};

class FilamentPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.d = { spools: [], printers: [], jobs: [], options: {} };
    this.tab = localStorage.getItem("filament-tab") || "drucker";
    this.query = "";
    this.filter = "alle";
    this.loaded = false;
    this._keybuf = "";
    this._keyt = 0;
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._start();
    else this._updateScale();
  }
  get hass() { return this._hass; }
  set narrow(v) { this._narrow = v; this._renderHeader(); }

  async _start() {
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><header></header><nav></nav><main></main>
      <button class="primary fab" id="add">+ Spule</button><dialog class="main"></dialog><dialog class="scan"></dialog>`;
    this._renderHeader();
    // Kein Formular darf je nativ abgeschickt werden (das lädt die Seite neu und verwirft die Eingabe).
    this.shadowRoot.addEventListener("submit", (e) => e.preventDefault(), true);
    this.shadowRoot.getElementById("add").onclick = () => this._edit(null);
    this.shadowRoot.querySelector("main").addEventListener("click", (e) => this._onMainClick(e));
    this._log(`Start ${location.pathname}${location.search} · ${navigator.userAgent}`);
    if (!window.__filamentDiag) {
      window.__filamentDiag = true;
      const panel = () => document.querySelector("home-assistant")?.shadowRoot ? this : this;
      window.addEventListener("error", (e) => panel()._log(`JS-Fehler: ${e.message} @${e.lineno}`));
      window.addEventListener("unhandledrejection", (e) => panel()._log(`Promise-Fehler: ${e.reason?.message || e.reason}`));
      window.addEventListener("pagehide", () => panel()._log("Seite wird verlassen/neu geladen"));
      window.addEventListener("beforeunload", () => panel()._log("beforeunload"));
    }
    this._onKey = (e) => this._keyScan(e);
    window.addEventListener("keydown", this._onKey, true);
    try {
      await this._load();
      this._unsub = await this.hass.connection.subscribeMessage(() => this._load(), { type: "filament/subscribe" });
    } catch (e) {
      this.shadowRoot.querySelector("main").innerHTML = `<div class="empty">Filament ist nicht eingerichtet: ${esc(e.message || e)}</div>`;
      return;
    }
    const code = new URLSearchParams(location.search).get("spule");
    if (code) this._openByCode(code);
  }

  disconnectedCallback() {
    this._log("Panel entfernt");
    if (this._unsub) this._unsub();
    this._unsub = null;
    window.removeEventListener("keydown", this._onKey, true);
    this._hass = null;
  }

  _renderHeader() {
    const h = this.shadowRoot.querySelector("header");
    if (!h) return;
    const back = new URLSearchParams(location.search).get("back");
    this._back = back && back.startsWith("/") && !back.startsWith("//") ? back : null;
    const left = this._back
      ? `<button class="icon" id="back" aria-label="Zurück">${ICON.back}</button>`
      : this._narrow ? '<button class="icon" id="menu" aria-label="Menü">☰</button>' : "";
    h.innerHTML = `${left}<h1>Filament</h1><button class="icon" id="labels" title="Etiketten drucken" aria-label="Etiketten drucken">${ICON.label}</button><button class="icon" id="scanbtn" title="Spule scannen" aria-label="Spule scannen">${ICON.scan}</button>`;
    h.querySelector("#menu")?.addEventListener("click", () => this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true })));
    h.querySelector("#back")?.addEventListener("click", () => {
      history.pushState(null, "", this._back);
      window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
    });
    h.querySelector("#scanbtn").onclick = () => this._scan((hit) => this._openByCode(hit.text));
    h.querySelector("#labels").onclick = () => this._labelDialog();
  }

  _renderNav() {
    const n = this.shadowRoot.querySelector("nav");
    const open = this._openUsage().length;
    const tabs = [["drucker", "Drucker"], ["lager", "Lager"], ["verlauf", `Verlauf${open ? ` (${open})` : ""}`], ["gcode", "G-Code"]];
    n.innerHTML = tabs.map(([k, t]) => `<button data-tab="${k}" class="${this.tab === k ? "on" : ""}">${esc(t)}</button>`).join("");
    n.querySelectorAll("button").forEach((b) => (b.onclick = () => {
      this.tab = b.dataset.tab;
      localStorage.setItem("filament-tab", this.tab);
      this._render();
    }));
  }

  async _load() {
    this.d = await this.hass.callWS({ type: "filament/data" });
    this.loaded = true;
    this._render();
    if (this._refresh) this._refresh();
  }

  _toast(t) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = t;
    this.shadowRoot.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  _log(text) {
    try { this.hass?.connection?.sendMessage({ type: "filament/log", message: `${PANEL_VERSION} ${text}` }); } catch (e) { /* egal */ }
  }
  async _ws(msg) {
    try {
      return await this.hass.callWS(msg);
    } catch (e) {
      this._toast(e.message || String(e));
      throw e;
    }
  }

  /* ---------- Daten-Helfer ---------- */
  spool(id) { return this.d.spools.find((s) => s.id === id); }
  locLabel(loc) {
    if (!loc || loc === "regal") return "Regal";
    if (loc.startsWith("box:")) return `Box ${loc.slice(4)}`;
    const [pk, sk] = loc.split(":");
    const p = this.d.printers.find((x) => x.key === pk);
    const s = p?.slots.find((x) => x.key === sk);
    return p ? `${p.name} · ${s ? s.label : sk}` : loc;
  }
  boxes() { return Array.from({ length: this.d.options.boxes || 0 }, (_, i) => i + 1); }
  backLabel(s) { return s.home ? this.locLabel(s.home) : "Regal"; }
  isLow(s) { return !s.archived && (s.remaining || 0) < (this.d.options.low || 0); }
  _openUsage() {
    const out = [];
    for (const j of this.d.jobs) for (const u of j.usage || []) if (!u.spool && u.mm > 0) out.push({ job: j, use: u });
    return out;
  }
  _printerState(p) {
    const st = p.status && this.hass.states[p.status];
    return st ? st.state : "";
  }

  /* ---------- Ansicht ---------- */
  _render() {
    if (!this.loaded) return;
    this._renderNav();
    const main = this.shadowRoot.querySelector("main");
    this.shadowRoot.getElementById("add").hidden = this.tab !== "lager" && this.tab !== "drucker";
    main.innerHTML = { drucker: () => this._viewPrinters(), lager: () => this._viewStock(), verlauf: () => this._viewJobs(), gcode: () => this._viewGcode() }[this.tab]();
    if (this.tab === "lager") {
      const inp = main.querySelector(".search input");
      inp.addEventListener("input", (e) => { this.query = e.target.value; this._renderStockList(); });
      main.querySelectorAll("[data-box]").forEach((b) => (b.onclick = () => this._boxDialog(parseInt(b.dataset.box, 10))));
      this._renderStockList();
    }
    if (this.tab === "gcode") this._wireGcode();
  }

  _slotTile(p, slot) {
    const s = this.d.spools.find((x) => x.location === slot.location);
    if (!s) return `<button class="slot emptyslot" data-slot="${esc(slot.location)}"><span class="lab">${esc(slot.label)}</span><span>+ Spule</span></button>`;
    const cls = s.remaining <= 0 ? "empty" : this.isLow(s) ? "low" : "";
    return `<button class="slot" data-slot="${esc(slot.location)}"><span class="lab">${esc(slot.label)} · ${esc(s.code)}</span>
      <span class="row1">${swatch(s, 22)}<span class="nm">${esc([s.material, s.name].filter(Boolean).join(" "))}</span></span>
      <span class="g">${fmtG(s.remaining)}</span><span class="bar ${cls}"><i style="width:${pct(s)}%"></i></span></button>`;
  }

  _viewPrinters() {
    if (!this.d.printers.length)
      return `<div class="empty">Keine Drucker gefunden. Drucker der Integration „Creality“ (ha_creality_ws) werden automatisch erkannt.<br>Spulen lassen sich trotzdem im Lager führen und per G-Code abbuchen.</div>`;
    const open = this._openUsage();
    const warn = open.length ? `<div class="notice">${open.length} Verbrauch ohne Spule (Slot war leer). <button data-go="verlauf">Jetzt zuordnen</button></div>` : "";
    const auto = this.d.options.auto ? "" : `<div class="notice info">Automatische Abbuchung ist aus. Verbrauch per G-Code oder von Hand buchen.</div>`;
    return warn + auto + `<div class="printers">${this.d.printers.map((p) => {
      const st = this._printerState(p);
      const de = { printing: "druckt", paused: "pausiert", idle: "bereit", completed: "fertig", stopped: "abgebrochen", error: "Fehler", unavailable: "aus", off: "aus" }[st] || st;
      return `<div class="card"><h3>${esc(p.name)}<span class="st">${esc(de)}</span></h3><div class="slots">${p.slots.map((s) => this._slotTile(p, s)).join("")}</div></div>`;
    }).join("")}</div>`;
  }

  _viewStock() {
    const f = [["alle", "Alle"], ["drucker", "Im Drucker"], ["regal", this.boxes().length ? "Ohne Box" : "Regal"], ["knapp", "Fast leer"], ["archiv", "Archiv"]];
    const size = this.d.options.box_size || 6;
    const boxes = this.boxes().map((n) => {
      const loc = `box:${n}`;
      const inBox = this.d.spools.filter((s) => !s.archived && s.location === loc);
      const out = this.d.spools.filter((s) => !s.archived && s.home === loc && s.location !== loc && s.location !== "regal");
      const dots = inBox.map((s) => swatch(s, 26)).concat(out.map((s) => `<span class="away" title="im Drucker">${swatch(s, 26)}</span>`));
      while (dots.length < size) dots.push('<span class="freeplace"></span>');
      const kg = inBox.reduce((a, s) => a + (s.remaining || 0), 0) / 1000;
      return `<button class="box ${inBox.length > size ? "over" : ""}" data-box="${n}"><span class="bh"><b>Box ${n}</b><span>${inBox.length}/${size}</span></span>
        <span class="dots">${dots.join("")}</span>
        <span class="sub">${inBox.length ? `${kg.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg · ${esc([...new Set(inBox.map((s) => s.material).filter(Boolean))].join(", "))}` : "leer"}${out.length ? ` · ${out.length} im Drucker` : ""}</span></button>`;
    }).join("");
    return `${boxes ? `<div class="boxes">${boxes}</div>` : ""}<div class="search"><input type="search" placeholder="Suchen: FIL-0007, Material, Farbe, Hersteller …" value="${esc(this.query)}" autocomplete="off"></div>
      <div class="chips">${f.map(([k, t]) => `<button class="chip ${this.filter === k ? "on" : ""}" data-filter="${k}">${t}</button>`).join("")}</div>
      <div id="stocksum"></div><div class="list" id="stock"></div>`;
  }

  _renderStockList() {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    let list = this.d.spools.filter((s) => {
      if (this.filter === "archiv") { if (!s.archived) return false; }
      else if (s.archived) return false;
      if (this.filter === "drucker" && (s.location === "regal" || s.location.startsWith("box:"))) return false;
      if (this.filter === "regal" && s.location !== "regal") return false;
      if (this.filter === "knapp" && !this.isLow(s)) return false;
      if (!words.length) return true;
      const hay = [s.code, s.id, s.material, s.vendor, s.product, s.name, s.color, s.note, s.barcode, this.locLabel(s.location)].filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    list.sort((a, b) => (a.material || "").localeCompare(b.material || "") || (a.name || "").localeCompare(b.name || "") || a.id.localeCompare(b.id));
    const total = list.reduce((a, s) => a + (s.remaining || 0), 0);
    this.shadowRoot.getElementById("stocksum").innerHTML = list.length ? `<div class="hint" style="margin:0 4px 8px">${list.length} Spulen · ${(total / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg</div>` : "";
    this.shadowRoot.getElementById("stock").innerHTML = list.length
      ? list.map((s) => this._spoolRow(s, "open")).join("")
      : `<div class="empty">${this.d.spools.length ? "Nichts gefunden." : "Noch keine Spulen. Unten rechts „+ Spule“."}</div>`;
  }

  _spoolRow(s, action, extra = "") {
    const cls = s.archived ? "arch" : this.isLow(s) ? "low" : "";
    return `<button class="item ${cls}" data-${action}="${esc(s.id)}" ${extra}>${swatch(s)}
      <div class="main"><div class="t">${esc(spoolTitle(s))}</div><div class="sub">${esc(s.code)} · ${esc(this.locLabel(s.location))}</div></div>
      <div class="amount">${fmtG(s.remaining)}<small>${pct(s)} %</small></div></button>`;
  }

  _viewJobs() {
    const jobs = [...this.d.jobs].reverse().filter((j) => (j.usage || []).length);
    if (!jobs.length) return `<div class="empty">Noch keine Druckaufträge erfasst.</div>`;
    return `<div class="list">${jobs.map((j) => {
      const total = (j.usage || []).reduce((a, u) => a + (u.grams || 0), 0);
      const p = this.d.printers.find((x) => x.key === j.printer);
      const src = j.source === "gcode" ? "G-Code" : p ? p.name : j.printer;
      const st = { "läuft": "läuft", completed: "fertig", stopped: "abgebrochen", error: "Fehler", gebucht: "gebucht" }[j.status] || j.status;
      const uses = (j.usage || []).map((u) => {
        const s = u.spool && this.spool(u.spool);
        if (!u.spool) return `<button class="pill open" data-assign="${esc(j.id)}" data-aslot="${esc(u.slot)}">⚠ ${esc(this._slotName(j.printer, u.slot))}: ${(u.mm / 1000).toFixed(1)} m ohne Spule → zuordnen</button>`;
        return `<button class="pill" data-open="${esc(u.spool)}">${swatch(s, 18)}${esc(s ? s.code : "gelöscht")} · ${u.grams.toFixed(1)} g</button>`;
      }).join("");
      return `<div class="item job" style="display:block"><div style="display:flex;gap:8px;align-items:baseline"><div class="t" style="flex:1">${esc(j.file || "Druck")}</div><b>${total.toFixed(1)} g</b></div>
        <div class="sub">${esc(src)} · ${esc(fmtDT(j.start))} · ${esc(st)}${j.mm ? ` · ${(j.mm / 1000).toFixed(1)} m` : ""}</div><div class="use">${uses}</div></div>`;
    }).join("")}</div>`;
  }
  _slotName(pk, sk) {
    const p = this.d.printers.find((x) => x.key === pk);
    return p?.slots.find((x) => x.key === sk)?.label || sk;
  }

  _viewGcode() {
    const auto = this.d.options.auto;
    return `${auto ? `<div class="notice info">Drucke auf ${esc(this.d.printers.map((p) => p.name).join(" und ") || "den Druckern")} werden schon automatisch abgebucht. G-Code hier nur für Drucke nutzen, die nicht erfasst wurden (z. B. anderer Drucker), sonst zählt es doppelt.</div>` : ""}
      <label class="drop" id="drop"><input type="file" accept=".gcode,.gco,.g,.3mf,.bgcode" hidden><div><b>G-Code oder 3MF auswählen</b><br>oder hierher ziehen</div><div class="hint">Die Datei wird nur im Browser gelesen (Kopf- und Endbereich), nicht hochgeladen.</div></label>
      <div id="gres"></div>`;
  }

  _wireGcode() {
    const drop = this.shadowRoot.getElementById("drop");
    const inp = drop.querySelector("input");
    inp.onchange = () => inp.files[0] && this._gcodeFile(inp.files[0]);
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) this._gcodeFile(e.dataTransfer.files[0]); });
    if (this._gcode) this._renderGcode();
  }

  async _gcodeFile(file) {
    const res = this.shadowRoot.getElementById("gres");
    res.innerHTML = `<div class="empty">Lese ${esc(file.name)} …</div>`;
    try {
      const fil = await parseSlicedFile(file);
      if (!fil.length) throw new Error("Keine Verbrauchsangabe gefunden. Unterstützt: OrcaSlicer, Creality Print, Bambu Studio, PrusaSlicer, Cura.");
      const used = new Set();
      const active = this.d.spools.filter((s) => !s.archived);
      for (const f of fil) {
        const cand = active
          .filter((s) => !used.has(s.id))
          .map((s) => ({ s, score: (f.type && s.material && s.material.toUpperCase().startsWith(String(f.type).toUpperCase().split(/[ -]/)[0]) ? 0 : 500) + colorDist(f.color, s.color) + (s.location === "regal" ? 50 : 0) }))
          .sort((a, b) => a.score - b.score)[0];
        f.spool = cand && cand.score < 600 ? cand.s.id : "";
        if (f.spool) used.add(f.spool);
      }
      this._gcode = { file: file.name, fil };
      this._renderGcode();
    } catch (e) {
      res.innerHTML = `<div class="err">${esc(e.message || e)}</div>`;
    }
  }

  _renderGcode() {
    const res = this.shadowRoot.getElementById("gres");
    if (!res || !this._gcode) return;
    const g = this._gcode;
    const opts = (sel) => `<option value="">– keine Spule –</option>` + this.d.spools.filter((s) => !s.archived)
      .map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? "selected" : ""}>${esc(s.code)} · ${esc(spoolTitle(s))} (${fmtG(s.remaining)})</option>`).join("");
    const total = g.fil.reduce((a, f) => a + f.grams, 0);
    res.innerHTML = `<h2>${esc(g.file)} <small>${total.toFixed(1)} g</small></h2>
      ${g.fil.map((f, i) => `<div class="gfil"><div class="hd">${swatch(f.color, 22)}<b>Filament ${f.index + 1}</b><span class="hint" style="margin:0">${esc(f.type || "")} ${esc(f.color || "")}</span><span style="margin-left:auto"><input type="number" step="0.1" min="0" data-gg="${i}" value="${f.grams.toFixed(1)}" style="width:90px;padding:6px"> g</span></div>
        <select data-gs="${i}">${opts(f.spool)}</select></div>`).join("")}
      <div class="actions"><button data-a="gclear">Verwerfen</button><button class="primary" data-a="gbook">Abbuchen</button></div>`;
    res.querySelectorAll("[data-gs]").forEach((el) => (el.onchange = () => (g.fil[+el.dataset.gs].spool = el.value)));
    res.querySelectorAll("[data-gg]").forEach((el) => (el.oninput = () => (g.fil[+el.dataset.gg].grams = parseFloat(el.value) || 0)));
    res.querySelector("[data-a=gclear]").onclick = () => { this._gcode = null; res.innerHTML = ""; };
    res.querySelector("[data-a=gbook]").onclick = async () => {
      const parts = g.fil.filter((f) => f.spool && f.grams > 0).map((f) => ({ spool: f.spool, grams: f.grams, slot: `filament_${f.index + 1}` }));
      if (!parts.length) return this._toast("Bitte mindestens einer Spule zuordnen");
      await this._ws({ type: "filament/book_gcode", file: g.file, parts });
      this._toast(`${parts.reduce((a, p) => a + p.grams, 0).toFixed(1)} g abgebucht`);
      this._gcode = null;
      res.innerHTML = "";
    };
  }

  _onMainClick(e) {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.open) this._detail(t.dataset.open);
    else if (t.dataset.slot) this._slotDialog(t.dataset.slot);
    else if (t.dataset.filter) { this.filter = t.dataset.filter; this._render(); }
    else if (t.dataset.go) { this.tab = t.dataset.go; this._render(); }
    else if (t.dataset.assign) this._assignUsage(t.dataset.assign, t.dataset.aslot);
  }

  /* ---------- Dialoge ---------- */
  _dlg(html, refresh) {
    const d = this.shadowRoot.querySelector("dialog.main");
    d.innerHTML = `<div class="dlg">${html}</div>`;
    d.querySelectorAll("form").forEach((f) => f.setAttribute("action", "javascript:void(0)"));
    d.onclose = () => { this._refresh = null; };
    d.oncancel = () => this._log("Dialog per Zurück/Esc abgebrochen");
    if (!d.open) d.showModal();
    this._refresh = refresh || null;
    return d;
  }
  _close() {
    const d = this.shadowRoot.querySelector("dialog.main");
    this._refresh = null;
    if (d.open) d.close();
  }

  _detail(id) {
    const s = this.spool(id);
    if (!s) return this._close();
    const hist = [...(s.history || [])].reverse().slice(0, 12).map((h) => {
      const k = { druck: "Druck", gcode: "G-Code", manuell: "Von Hand", gewogen: "Gewogen", korrektur: "Korrektur" }[h.kind] || h.kind;
      const g = h.grams > 0 ? `−${h.grams.toFixed(1)} g` : h.grams < 0 ? `+${(-h.grams).toFixed(1)} g` : "±0 g";
      return `<li>${esc(fmtDT(h.ts))} · ${esc(k)} ${g}${h.file ? ` · ${esc(h.file)}` : ""}${h.note ? ` · ${esc(h.note)}` : ""}</li>`;
    }).join("");
    const cls = s.remaining <= 0 ? "empty" : this.isLow(s) ? "low" : "";
    const d = this._dlg(`<h3>${swatch(s, 40)}<span>${esc(spoolTitle(s))}</span></h3>
      <div class="meta">${esc(s.code)} · ${esc(this.locLabel(s.location))}${s.archived ? " · archiviert" : ""}</div>
      <div class="big">${fmtG(s.remaining)} <small>von ${fmtG(s.initial_weight)} · ${pct(s)} %</small></div>
      <div class="bar ${cls}"><i style="width:${pct(s)}%"></i></div>
      <div class="grid2">
        <button data-a="put">${s.location === "regal" || s.location.startsWith("box:") ? "In Drucker einlegen" : "Anderer Slot"}</button>
        <button data-a="shelf">${this.boxes().length ? (s.home && s.location !== s.home ? `Zurück in ${esc(this.locLabel(s.home))}` : "Einlagern") : "Ins Regal"}</button>
        <button data-a="weigh">Wiegen</button>
        <button data-a="use">Verbrauch buchen</button>
        <button data-a="label">Etikett drucken</button>
        <button data-a="edit">Bearbeiten</button>
      </div>
      <dl>
        ${s.vendor ? `<dt>Hersteller</dt><dd>${esc(s.vendor)}</dd>` : ""}
        <dt>Durchmesser</dt><dd>${esc(s.diameter)} mm · Dichte ${esc(s.density)} g/cm³</dd>
        <dt>Leergewicht</dt><dd>${s.spool_weight != null ? fmtG(s.spool_weight) : "– (zum Wiegen nötig)"}</dd>
        ${s.price != null ? `<dt>Preis</dt><dd>${s.price.toLocaleString("de-DE", { style: "currency", currency: "EUR" })}${s.initial_weight ? ` · ${(s.price / s.initial_weight * 1000).toLocaleString("de-DE", { style: "currency", currency: "EUR" })}/kg` : ""}</dd>` : ""}
        ${s.barcode ? `<dt>Herstellercode</dt><dd>${esc(s.barcode)}</dd>` : ""}
        ${s.purchased ? `<dt>Gekauft</dt><dd>${esc(s.purchased)}</dd>` : ""}
        ${s.last_used ? `<dt>Zuletzt benutzt</dt><dd>${esc(fmtDT(s.last_used))}</dd>` : ""}
        ${s.note ? `<dt>Notiz</dt><dd>${esc(s.note)}</dd>` : ""}
      </dl>
      ${hist ? `<div class="lbl2">Verlauf</div><ul class="hist">${hist}</ul>` : ""}
      <div class="actions"><button data-a="arch">${s.archived ? "Wiederherstellen" : "Leer / archivieren"}</button><button class="danger" data-a="del">Löschen</button><button class="primary" data-a="close">Schließen</button></div>`,
      () => this._detail(id));
    const on = (a, f) => (d.querySelector(`[data-a=${a}]`).onclick = f);
    on("close", () => this._close());
    on("put", () => this._putDialog(s.id));
    on("shelf", async () => {
      if (!this.boxes().length) { await this._ws({ type: "filament/assign", spool: s.id, location: "regal" }); return this._toast("Ins Regal gelegt"); }
      if (s.home && s.location !== s.home) { await this._ws({ type: "filament/assign", spool: s.id, location: s.home }); return this._toast(`${s.code} → ${this.locLabel(s.home)}`); }
      this._storeDialog(s.id);
    });
    on("weigh", () => this._weighDialog(s.id));
    on("use", () => this._useDialog(s.id));
    on("label", () => this._labelDialog([s.id]));
    on("edit", () => this._edit(s.id));
    on("arch", async () => { await this._ws({ type: "filament/save", spool: s.id, archived: !s.archived }); });
    on("del", async () => {
      if (!confirm(`Spule ${s.code} endgültig löschen? Der Verlauf geht verloren. „Leer / archivieren“ behält ihn.`)) return;
      await this._ws({ type: "filament/remove", spool: s.id });
      this._close();
    });
  }

  _putDialog(id) {
    const s = this.spool(id);
    const rows = this.d.printers.map((p) => `<div class="lbl2">${esc(p.name)}</div><div class="slots">${p.slots.map((sl) => {
      const cur = this.d.spools.find((x) => x.location === sl.location);
      return `<button class="slot ${cur ? "" : "emptyslot"}" data-loc="${esc(sl.location)}"><span class="lab">${esc(sl.label)}</span>${cur ? `<span class="row1">${swatch(cur, 18)}<span class="nm">${esc(cur.code)}</span></span><span class="hint">geht zurück: ${esc(this.backLabel(cur))}</span>` : "<span>frei</span>"}</button>`;
    }).join("")}</div>`).join("");
    const d = this._dlg(`<h3>${swatch(s, 32)}${esc(s.code)} einlegen</h3>${rows || '<div class="empty">Keine Drucker erkannt.</div>'}
      <div class="actions"><button data-a="back">Zurück</button></div>`);
    d.querySelectorAll("[data-loc]").forEach((b) => (b.onclick = async () => {
      await this._ws({ type: "filament/assign", spool: id, location: b.dataset.loc });
      this._toast(`${s.code} → ${this.locLabel(b.dataset.loc)}`);
      this._detail(id);
    }));
    d.querySelector("[data-a=back]").onclick = () => this._detail(id);
  }

  _storeDialog(id) {
    const s = this.spool(id);
    const size = this.d.options.box_size || 6;
    const d = this._dlg(`<h3>${swatch(s, 32)}${esc(s.code)} einlagern</h3>
      <div class="slots">${this.boxes().map((n) => {
        const c = this.d.spools.filter((x) => !x.archived && x.location === `box:${n}`).length;
        return `<button class="slot ${c ? "" : "emptyslot"}" data-loc="box:${n}"><span class="lab">Box ${n}</span><span>${c}/${size}${c >= size ? " · voll" : ""}</span></button>`;
      }).join("")}<button class="slot emptyslot" data-loc="regal"><span class="lab">Ohne Box</span><span>Regal</span></button></div>
      <div class="actions"><button data-a="back">Zurück</button></div>`);
    d.querySelectorAll("[data-loc]").forEach((b) => (b.onclick = async () => {
      await this._ws({ type: "filament/assign", spool: id, location: b.dataset.loc });
      this._toast(`${s.code} → ${this.locLabel(b.dataset.loc)}`);
      this._detail(id);
    }));
    d.querySelector("[data-a=back]").onclick = () => this._detail(id);
  }

  _boxDialog(n) {
    const loc = `box:${n}`;
    const size = this.d.options.box_size || 6;
    const inBox = this.d.spools.filter((s) => !s.archived && s.location === loc);
    const away = this.d.spools.filter((s) => !s.archived && s.home === loc && s.location !== loc && s.location !== "regal");
    const loose = this.d.spools.filter((s) => !s.archived && s.location === "regal");
    const d = this._dlg(`<h3>Box ${n} <small class="meta">${inBox.length}/${size}</small></h3>
      <div class="pick">${inBox.map((s) => this._spoolRow(s, "open")).join("") || '<div class="hint">Box ist leer.</div>'}</div>
      ${away.length ? `<div class="lbl2">Gehören hierher, gerade im Drucker</div><div class="pick">${away.map((s) => this._spoolRow(s, "open")).join("")}</div>` : ""}
      <div class="actions left"><button class="primary" data-a="scan">${ICON.scan}&nbsp;Spule einlagern</button><button class="outline" data-a="new">Neue Spule</button><button class="outline" data-a="label">Box-Etikett</button></div>
      ${loose.length ? `<div class="lbl2">Spulen ohne Box</div><div class="pick" id="loose">${loose.map((s) => this._spoolRow(s, "put")).join("")}</div>` : ""}
      <div class="actions"><button data-a="close">Schließen</button></div>`, () => this._boxDialog(n));
    const put = async (sid) => {
      await this._ws({ type: "filament/assign", spool: sid, location: loc });
      this._toast(`${this.spool(sid)?.code || sid} → Box ${n}`);
      this._boxDialog(n);
    };
    d.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => this._detail(b.dataset.open)));
    d.querySelectorAll("[data-put]").forEach((b) => (b.onclick = () => put(b.dataset.put)));
    d.querySelector("[data-a=scan]").onclick = () => this._scan(async (hit) => {
      const s = this._findCode(hit.text);
      if (!s) return this._unknownCode(hit.text, loc);
      await put(s.id);
    });
    d.querySelector("[data-a=new]").onclick = () => this._edit(null, { location: loc });
    d.querySelector("[data-a=label]").onclick = () => {
      const fmt = localStorage.getItem("filament-labelfmt") || "l7159";
      printLabels([`BOX-${n}`], fmt, 0);
    };
    d.querySelector("[data-a=close]").onclick = () => this._close();
  }

  _slotDialog(loc) {
    const cur = this.d.spools.find((x) => x.location === loc);
    const shelf = this.d.spools.filter((s) => !s.archived && (s.location === "regal" || s.location.startsWith("box:")));
    const d = this._dlg(`<h3>${esc(this.locLabel(loc))}</h3>
      ${cur ? `<div class="lbl2">Eingelegt</div><div class="pick">${this._spoolRow(cur, "open")}</div>` : `<div class="meta">Slot ist leer.</div>`}
      <div class="actions left"><button class="primary" data-a="scan">${ICON.scan}&nbsp;Spule scannen</button>${cur ? '<button class="outline" data-a="out">Herausnehmen</button>' : ""}<button class="outline" data-a="new">Neue Spule</button></div>
      <div class="lbl2">Oder aus dem Lager wählen</div>
      <input type="search" placeholder="Suchen …" data-a="q">
      <div class="pick" id="pick"></div>
      <div class="actions"><button data-a="close">Schließen</button></div>`, () => this._slotDialog(loc));
    const pick = d.querySelector("#pick");
    const draw = (q = "") => {
      const w = q.toLowerCase().split(/\s+/).filter(Boolean);
      const list = shelf.filter((s) => w.every((x) => [s.code, s.material, s.vendor, s.name].filter(Boolean).join(" ").toLowerCase().includes(x)));
      pick.innerHTML = list.length ? list.map((s) => this._spoolRow(s, "put")).join("") : `<div class="hint">Keine Spule im Lager.</div>`;
    };
    draw();
    d.querySelector("[data-a=q]").oninput = (e) => draw(e.target.value);
    const put = async (sid) => {
      await this._ws({ type: "filament/assign", spool: sid, location: loc });
      this._toast(`${this.spool(sid)?.code || sid} → ${this.locLabel(loc)}`);
      this._close();
    };
    pick.onclick = (e) => { const b = e.target.closest("[data-put]"); if (b) put(b.dataset.put); };
    d.querySelector(".pick")?.addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) this._detail(b.dataset.open); });
    d.querySelector("[data-a=scan]").onclick = () => this._scan(async (hit) => {
      const s = this._findCode(hit.text);
      if (!s) return this._unknownCode(hit.text, loc);
      await put(s.id);
    });
    d.querySelector("[data-a=out]")?.addEventListener("click", async () => { await this._ws({ type: "filament/assign", spool: null, location: loc }); this._close(); });
    d.querySelector("[data-a=new]").onclick = () => this._edit(null, { location: loc });
    d.querySelector("[data-a=close]").onclick = () => this._close();
  }

  _scaleValue() {
    const e = this.d.options.scale;
    const st = e && this.hass.states[e];
    if (!st || ["unavailable", "unknown"].includes(st.state)) return null;
    const v = parseFloat(st.state);
    return Number.isNaN(v) ? null : v;
  }
  _updateScale() {
    const el = this.shadowRoot?.querySelector("[data-scale]");
    if (!el) return;
    const v = this._scaleValue();
    el.textContent = v === null ? "Waage: kein Wert" : `${Math.round(v)} g`;
    const s = this.spool(el.dataset.scale);
    const net = this.shadowRoot.querySelector("[data-net]");
    if (net && s && s.spool_weight != null && v !== null) net.textContent = `= ${Math.max(0, Math.round(v - s.spool_weight))} g Filament`;
  }

  _weighDialog(id) {
    const s = this.spool(id);
    const hasScale = !!this.d.options.scale;
    const d = this._dlg(`<h3>${swatch(s, 32)}${esc(s.code)} wiegen</h3>
      ${s.spool_weight == null ? `<div class="notice">Leergewicht der Spule fehlt. Trag es ein (z. B. von einer leeren Spule gleicher Marke).</div>` : ""}
      <form>
        <label>Leergewicht der Spule (g)</label><input name="spool_weight" type="number" step="1" min="0" value="${s.spool_weight ?? ""}" required>
        ${hasScale ? `<div class="scaleval" data-scale="${esc(s.id)}"></div><div class="hint" style="text-align:center" data-net></div>` : `<div class="hint">Keine Waage eingestellt (Einstellungen → Geräte & Dienste → Filament → Konfigurieren). Gewicht von Hand eintragen.</div>`}
        <label>Gesamtgewicht mit Spule (g)${hasScale ? " – leer lassen für Wert der Waage" : ""}</label><input name="gross" type="number" step="1" min="0">
        <div class="actions"><button type="button" data-a="back">Zurück</button><button class="primary" type="submit">Übernehmen</button></div>
      </form>`);
    this._updateScale();
    d.querySelector("[name=spool_weight]").oninput = (e) => { s.spool_weight = e.target.value === "" ? null : parseFloat(e.target.value); this._updateScale(); };
    d.querySelector("[data-a=back]").onclick = () => this._detail(id);
    d.querySelector("form").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const sw = parseFloat(f.get("spool_weight"));
      await this._ws({ type: "filament/save", spool: id, spool_weight: sw });
      const gross = f.get("gross") === "" ? null : parseFloat(f.get("gross"));
      const r = await this._ws({ type: "filament/weigh", spool: id, gross });
      this._toast(`Rest: ${fmtG(r.spool.remaining)}`);
      this._detail(id);
    };
  }

  _useDialog(id) {
    const s = this.spool(id);
    const d = this._dlg(`<h3>${swatch(s, 32)}Verbrauch buchen</h3><div class="meta">${esc(s.code)} · Rest ${fmtG(s.remaining)}</div>
      <form><div class="row"><div><label>Gramm</label><input name="grams" type="number" step="0.1" min="0" required autofocus></div>
      <div><label>oder Meter</label><input name="m" type="number" step="0.01" min="0"></div></div>
      <label>Notiz</label><input name="note" placeholder="z. B. Fehldruck, Druck am anderen Drucker">
      <div class="actions"><button type="button" data-a="back">Zurück</button><button class="primary" type="submit">Abziehen</button></div></form>`);
    const g = d.querySelector("[name=grams]"), m = d.querySelector("[name=m]");
    m.oninput = () => { if (m.value) g.value = gramsFromMm(parseFloat(m.value) * 1000, s.diameter, s.density).toFixed(1); };
    d.querySelector("[data-a=back]").onclick = () => this._detail(id);
    d.querySelector("form").onsubmit = async (e) => {
      e.preventDefault();
      await this._ws({ type: "filament/consume", spool: id, grams: parseFloat(g.value), note: d.querySelector("[name=note]").value || null });
      this._detail(id);
    };
  }

  _assignUsage(jobId, slot) {
    const job = this.d.jobs.find((j) => j.id === jobId);
    const use = job?.usage.find((u) => u.slot === slot && !u.spool);
    if (!use) return;
    const list = this.d.spools.filter((s) => !s.archived);
    const d = this._dlg(`<h3>Spule zuordnen</h3><div class="meta">${esc(job.file || "Druck")} · ${esc(this._slotName(job.printer, slot))} · ${(use.mm / 1000).toFixed(2)} m</div>
      <div class="actions left"><button class="primary" data-a="scan">${ICON.scan}&nbsp;Scannen</button></div>
      <div class="pick">${list.map((s) => this._spoolRow(s, "put")).join("")}</div>
      <div class="actions"><button data-a="close">Abbrechen</button></div>`);
    const book = async (sid) => {
      const r = await this._ws({ type: "filament/book_unassigned", job: jobId, slot, spool: sid });
      const u = r.job.usage.find((x) => x.slot === slot && x.spool === sid);
      this._toast(`${u ? u.grams.toFixed(1) : ""} g von ${this.spool(sid)?.code} abgebucht`);
      this._close();
    };
    d.querySelector(".pick").onclick = (e) => { const b = e.target.closest("[data-put]"); if (b) book(b.dataset.put); };
    d.querySelector("[data-a=scan]").onclick = () => this._scan((hit) => { const s = this._findCode(hit.text); s ? book(s.id) : this._toast("Spule nicht gefunden"); });
    d.querySelector("[data-a=close]").onclick = () => this._close();
  }

  _edit(id, preset = {}) {
    const s = id ? { ...this.spool(id), ...preset } : { material: "PLA", diameter: 1.75, initial_weight: 1000, ...preset };
    const free = this.d.free_labels || [];
    const vendors = [...new Set(this.d.spools.map((x) => x.vendor).filter(Boolean))].sort();
    const mats = [...new Set([...MATERIALS, ...this.d.spools.map((x) => x.material).filter(Boolean)])];
    const v = (k) => esc(s[k] ?? "");
    const cfs = this._cfsSlots();
    const tpl = s.barcode ? this._barcodeTemplate(s.barcode, id) : null;
    const d = this._dlg(`<h3>${id ? `${esc(s.code)} bearbeiten` : "Neue Spule"}</h3>
      ${tpl && !s._filled ? `<div class="notice fill" data-r="tpl">Herstellercode bekannt von ${esc(tpl.code)} (${esc(spoolTitle(tpl))}).<div class="actions left"><button type="button" class="primary" data-a="tpl">Daten übernehmen</button></div></div>` : ""}
      ${cfs.length ? `<div class="fillrow"><button type="button" class="outline" data-a="cfs">Aus CFS übernehmen</button><div class="cfslist" hidden>${cfs.map((c, i) => `<button type="button" class="item" data-cfs="${i}">${swatch(c.color, 24)}<div class="main"><div class="t">${esc(c.label)}</div><div class="s">${esc([c.vendor, c.name, c.type].filter(Boolean).join(" · "))}</div></div></button>`).join("")}</div></div>` : ""}
      <form autocomplete="off" novalidate>
        <label>Etikett</label><div class="codeinput"><input name="label" value="${esc(preset.label ?? (id ? s.code : ""))}" placeholder="${id ? esc(s.code) : free.length ? `vorgedrucktes Etikett scannen, z. B. ${labelCode(free[0])}` : "leer = neue Nummer"}"><button type="button" class="scanbtn" data-a="scanlabel" title="Etikett scannen">${ICON.scan}</button></div>
        <div class="hint" data-r="labelhint"></div>
        <div class="row"><div><label>Material *</label><input name="material" list="mats" value="${v("material")}" required></div>
        <div><label>Hersteller</label><input name="vendor" list="vendors" value="${v("vendor")}" placeholder="aus Liste wählen oder eintippen"></div></div>
        <div class="row"><div><label>Produkt</label><input name="product" list="products" value="${v("product")}" placeholder="z. B. Hyper PLA"></div>
        <div><label>Farbname</label><input name="name" list="colors" value="${v("name")}" placeholder="z. B. Galaxy Black"></div></div>
        <div class="hint" data-r="cathint"></div>
        <label>Foto</label><div class="photorow"><span class="phprev">${s.photo_data && s.photo_data !== "-" ? `<span class="sw ph" style="width:56px;height:56px;background-image:url('${s.photo_data}')"></span>` : s.photo && s.photo_data !== "-" ? swatch(s, 56) : '<span class="sw nophoto" style="width:56px;height:56px">–</span>'}</span>
          <button type="button" data-a="photo">Foto aufnehmen</button><button type="button" class="outline" data-a="photodel" ${(s.photo || s.photo_data) && s.photo_data !== "-" ? "" : "hidden"}>Entfernen</button>
          <button type="button" class="outline" data-a="photocolor" hidden>Farbe übernehmen</button><input type="hidden" name="photo_data" value="${esc(s.photo_data || "")}"></div>
        <label>Farbe</label><div class="colorrow"><input type="color" name="colorpick" value="${esc(s.color || "#888888")}"><input name="color" value="${v("color")}" placeholder="#rrggbb"></div>
        <div class="row3"><div><label>Netto neu (g)</label><input name="initial_weight" type="number" step="1" min="0" value="${v("initial_weight")}"></div>
        <div><label>Rest (g)</label><input name="remaining" type="number" step="0.1" min="0" value="${v("remaining")}" placeholder="= Netto"></div>
        <div><label>Leerspule (g)</label><input name="spool_weight" type="number" step="1" min="0" value="${v("spool_weight")}" placeholder="für Waage"></div></div>
        <div class="row3"><div><label>Durchmesser (mm)</label><input name="diameter" type="number" step="0.01" min="1" value="${v("diameter")}"></div>
        <div><label>Dichte (g/cm³)</label><input name="density" type="number" step="0.01" min="0.5" value="${v("density")}" placeholder="${densityFor(s.material)}"></div>
        <div><label>Preis (€)</label><input name="price" type="number" step="0.01" min="0" value="${v("price")}"></div></div>
        <div class="row"><div><label>Gekauft am</label><input name="purchased" type="date" value="${v("purchased")}"></div>
        <div><label>Herstellercode</label><div class="codeinput"><input name="barcode" value="${v("barcode")}"><button type="button" class="scanbtn" data-a="scancode" title="Code scannen">${ICON.scan}</button></div></div></div>
        <label>Notiz</label><textarea name="note" rows="2">${v("note")}</textarea>
        ${id ? "" : `<div class="row"><div data-r="count"><label>Anzahl gleicher Spulen</label><input name="count" type="number" min="1" max="20" value="1"></div><div><label>Ort</label><select name="location"><option value="regal">${this.boxes().length ? "Ohne Box" : "Regal"}</option>${this.boxes().map((n) => `<option value="box:${n}" ${preset.location === `box:${n}` ? "selected" : ""}>Box ${n}</option>`).join("")}${this.d.printers.flatMap((p) => p.slots.map((sl) => `<option value="${esc(sl.location)}" ${preset.location === sl.location ? "selected" : ""}>${esc(p.name)} · ${esc(sl.label)}</option>`)).join("")}</select></div></div>
        <label style="display:flex;gap:8px;align-items:center" data-r="printlabel"><input type="checkbox" name="printlabel" checked> Danach Etikett drucken</label>`}
        <div class="err" hidden></div>
        <div class="actions"><button type="button" data-a="cancel">Abbrechen</button><button class="primary" type="button" data-a="save">Speichern</button></div>
      </form><datalist id="mats">${mats.map((m) => `<option value="${esc(m)}">`).join("")}</datalist><datalist id="vendors">${vendors.map((m) => `<option value="${esc(m)}">`).join("")}</datalist><datalist id="products"></datalist><datalist id="colors"></datalist>`);
    const f = d.querySelector("form");
    // Nie nativ absenden (würde die Seite neu laden), auch wenn unten etwas schiefgeht.
    f.addEventListener("submit", (e) => e.preventDefault());
    const showErr = (msg) => {
      this._log(`Meldung: ${msg}`);
      const el = d.querySelector(".err");
      el.textContent = msg;
      el.hidden = false;
      try { el.scrollIntoView({ block: "center" }); } catch (e) { /* ältere WebViews */ }
      this._toast(msg);
    };
    let busy = false;
    const save = d.querySelector("[data-a=save]");
    save.onclick = () => { this._log("Speichern angetippt"); f.onsubmit(new Event("submit", { cancelable: true })); };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true; save.disabled = true;
      try { await doSave(); } catch (err) { this._log(`Speichern-Fehler (Schritt ${step}): ${err?.message || err} | ${String(err?.stack || "").replace(/\s+/g, " ").slice(0, 900)}`); showErr(`Fehler: ${err?.message || err}`); } finally { busy = false; save.disabled = false; }
    };
    let step = "start";
    const doSave = async () => {
      // Eigene Prüfung statt Browser-Validierung: die zeigt in der HA-App (Shadow-DOM-Dialog) oft keine Meldung.
      step = "pruefen";
      const bad = Array.from(f.querySelectorAll("input[name]")).find((el) => el.validity && el.validity.badInput);
      if (bad) this._log(`ungültiges Feld ${bad.name}`);
      if (bad) return showErr(`Ungültiger Wert im Feld „${bad.closest("div")?.querySelector("label")?.textContent || bad.name}“`);
      if (!(f.querySelector("[name=material]")?.value || "").trim()) return showErr("Bitte ein Material angeben");
      step = "formdata";
      const data = this._formData(f);
      step = "senden";
      const count = Math.max(1, Math.min(20, parseInt(data.count || "1", 10)));
      const loc = data.location;
      const doLabel = data.printlabel;
      const photo = data.photo_data;
      delete data.count; delete data.location; delete data.printlabel; delete data.photo_data;
      const setPhoto = async (sid) => { if (photo) await this.hass.callWS({ type: "filament/photo", spool: sid, data: photo === "-" ? null : photo }); };
      try {
        if (id) {
          const lab = String(data.label || "").replace(/\s+/g, "");
          const n = /^(?:FIL-?)?(\d{1,5})$/i.exec(lab);
          if (!n || parseInt(n[1], 10) === parseInt(id, 10)) delete data.label;
          const r = await this.hass.callWS({ type: "filament/save", spool: id, ...data });
          const nid = r.spool.id;
          await setPhoto(nid);
          if (nid !== id) { this._toast(`Spule hat jetzt Etikett ${r.spool.code}`); await this._load(); }
          this._detail(nid);
        } else {
          const made = [];
          for (let i = 0; i < count; i++) {
            this._log(`sende save ${JSON.stringify(data).slice(0, 300)} loc=${loc}`);
            const r = await this.hass.callWS({ type: "filament/save", ...data, ...(loc && loc !== "regal" && (i === 0 || loc.startsWith("box:")) ? { location: loc } : {}) });
            made.push(r.spool);
          }
          for (const m of made) await setPhoto(m.id);
          
          this._toast(made.length > 1 ? `${made.length} Spulen angelegt: ${made[0].code} – ${made[made.length - 1].code}` : `${made[0].code} angelegt`);
          await this._load();
          if (doLabel) this._labelDialog(made.map((m) => m.id));
          else this._detail(made[0].id);
        }
      } catch (err) {
        showErr(`Speichern fehlgeschlagen: ${err.message || err.code || String(err)}`);
      }
    };
    try {
      const refill = async (extra) => {
        const keep = this._formData(f);
        this._edit(id, { ...keep, ...extra, _filled: true });
      };
      d.querySelector("[data-a=tpl]")?.addEventListener("click", async () => {
        refill(await this._fieldsFrom(tpl));
        this._toast(`Daten von ${tpl.code} übernommen`);
      });
      d.querySelector("[data-a=cfs]")?.addEventListener("click", () => { const l = d.querySelector(".cfslist"); l.hidden = !l.hidden; });
      d.querySelectorAll("[data-cfs]").forEach((b) => (b.onclick = async () => {
        const c = cfs[+b.dataset.cfs];
        const fields = await this._catalogFields(c.vendor, c.name, c.type, c.color);
        if (!id && c.location && f.querySelector(`[name=location] option[value="${c.location}"]`)) fields.location = c.location;
        refill(fields);
        this._toast(`${c.label} übernommen`);
      }));
      const bc = f.querySelector("[name=barcode]");
      // erst nach dem Blur neu aufbauen (sonst Fehler beim Ersetzen des fokussierten Felds)
      bc.addEventListener("change", () => setTimeout(() => { if (!id && f.isConnected && this._barcodeTemplate(bc.value.trim(), id)) this._edit(id, { ...this._formData(f) }); }, 0));
      const pd = f.querySelector("[name=photo_data]");
      const prev = d.querySelector(".phprev");
      const pcol = d.querySelector("[data-a=photocolor]");
      d.querySelector("[data-a=photo]").onclick = async () => {
        const res = await this._photoCapture();
        if (!res) return;
        pd.value = res.data;
        prev.innerHTML = `<span class="sw ph" style="width:56px;height:56px;background-image:url('${res.data}')"></span>`;
        d.querySelector("[data-a=photodel]").hidden = false;
        if (!f.color.value) { f.color.value = res.color; f.colorpick.value = res.color; }
        else if (res.color.toLowerCase() !== f.color.value.toLowerCase()) {
          pcol.innerHTML = `${swatch(res.color, 18)} Farbe übernehmen`;
          pcol.hidden = false;
          pcol.onclick = () => { f.color.value = res.color; f.colorpick.value = res.color; pcol.hidden = true; };
        }
      };
      d.querySelector("[data-a=photodel]").onclick = () => {
        pd.value = "-";
        prev.innerHTML = '<span class="sw nophoto" style="width:56px;height:56px">–</span>';
        d.querySelector("[data-a=photodel]").hidden = true;
        pcol.hidden = true;
      };
      f.colorpick.oninput = () => (f.color.value = f.colorpick.value);
      f.color.oninput = () => { if (/^#[0-9a-f]{6}$/i.test(f.color.value)) f.colorpick.value = f.color.value; };
      f.material.oninput = () => (f.density.placeholder = densityFor(f.material.value));
      this._catalogForm(d, f, s, vendors, mats);
      if (id) {
        const syncLabel = () => {
          const v = f.label.value.replace(/\s+/g, "");
          const n = /^(?:FIL-?)?(\d{1,5})$/i.exec(v);
          const hint = d.querySelector("[data-r=labelhint]");
          const other = n && this.spool(String(parseInt(n[1], 10)).padStart(4, "0"));
          if (!v || (n && parseInt(n[1], 10) === parseInt(id, 10))) hint.textContent = "Anderes Etikett scannen, um es dieser Spule zu geben.";
          else if (!n) hint.textContent = "Kein Filament-Etikett (FIL-0001 …)";
          else if (other) hint.textContent = `${labelCode(n[1])} gehört schon ${other.code === labelCode(n[1]) ? "einer anderen Spule" : other.code}`;
          else hint.textContent = `Spule bekommt ${labelCode(n[1])} statt ${s.code} (altes Etikett abziehen)`;
        };
        f.label.oninput = syncLabel;
        syncLabel();
        d.querySelector("[data-a=scanlabel]").onclick = () => this._scan((hit) => this._edit(id, { ...this._formData(f), label: hit.text }));
      }
      if (!id) {
        const syncLabel = () => {
          const v = f.label.value.replace(/\s+/g, "");
          const has = v !== "";
          d.querySelector("[data-r=count]").hidden = has;
          d.querySelector("[data-r=printlabel]").hidden = has;
          if (has) { f.count.value = 1; f.printlabel.checked = false; }
          const n = /^(?:FIL-?)?(\d{1,5})$/i.exec(v);
          const hint = d.querySelector("[data-r=labelhint]");
          if (!has) hint.textContent = free.length ? `Ohne Etikett bekommt die Spule eine neue Nummer. Frei vorgedruckt: ${free.length}` : "Tipp: Etiketten lassen sich oben über das Etiketten-Symbol auf Vorrat drucken.";
          else if (!n) hint.textContent = "Kein Filament-Etikett (FIL-0001 …)";
          else if (this.spool(String(parseInt(n[1], 10)).padStart(4, "0"))) hint.textContent = `${labelCode(n[1])} gehört schon einer Spule`;
          else hint.textContent = `Spule bekommt ${labelCode(n[1])}`;
        };
        f.label.oninput = syncLabel;
        syncLabel();
        d.querySelector("[data-a=scanlabel]").onclick = () => this._scan((hit) => this._edit(null, { ...this._formData(f), label: hit.text }));
      }
      d.querySelector("[data-a=scancode]").onclick = () => this._scan((hit) => { this._edit(id, { ...this._formData(f), barcode: hit.text }); });
      d.querySelector("[data-a=cancel]").onclick = () => (id ? this._detail(id) : this._close());
    } catch (err) {
      console.error(err);
      this._toast(`Formularfehler: ${err.message || err}`);
    }
  }

  async _catalogForm(d, f, s, ownVendors, ownMats) {
    const cat = await loadCatalog(this.d.version);
    if (!cat || !f.isConnected) return;
    const opts = (arr) => [...new Set(arr)].map((x) => `<option value="${esc(x)}">`).join("");
    const vkey = (name) => Object.keys(cat.vendors).find((k) => k.toLowerCase() === String(name || "").trim().toLowerCase());
    const catDensity = Object.fromEntries(cat.materials.map((m) => [m.m.toUpperCase(), m.d]));
    d.querySelector("#vendors").innerHTML = opts([...ownVendors, ...Object.keys(cat.vendors).sort((a, b) => a.localeCompare(b))]);
    d.querySelector("#mats").innerHTML = opts([...ownMats, ...cat.materials.map((m) => m.m)]);
    const hint = d.querySelector("[data-r=cathint]");
    // Felder, die der Katalog gesetzt hat, darf er bei erneuter Auswahl wieder überschreiben
    const auto = new Set();
    const put = (name, val, force = false) => {
      if (val === undefined || val === null || val === "") return;
      const el = f[name];
      if (force || el.value === "" || auto.has(name)) { el.value = val; auto.add(name); }
    };
    for (const n of ["spool_weight", "density", "initial_weight", "material", "color"]) f[n].addEventListener("input", (e) => { if (e.isTrusted) auto.delete(n); });
    const product = () => {
      const k = vkey(f.vendor.value);
      return k ? (cat.vendors[k].find((p) => p.n.toLowerCase() === f.product.value.trim().toLowerCase()) || null) : null;
    };
    const fillVendor = () => {
      const k = vkey(f.vendor.value);
      const list = k ? cat.vendors[k] : [];
      d.querySelector("#products").innerHTML = opts(list.map((p) => p.n));
      const sw = [...new Set(list.flatMap((p) => p.w.map((w) => w[1]).filter((x) => x)))];
      if (k && !product()) {
        if (sw.length === 1) put("spool_weight", sw[0]);
        hint.textContent = list.length ? `${list.length} Produkte von ${k} im Katalog${sw.length ? ` · Leerspule ${sw.length === 1 ? sw[0] : `${Math.min(...sw)}–${Math.max(...sw)}`} g` : ""}` : "";
      }
      if (!k) hint.textContent = "";
      fillProduct();
    };
    const fillProduct = () => {
      const p = product();
      d.querySelector("#colors").innerHTML = opts((p ? p.c : []).map((c) => c[0]));
      if (!p) return;
      if (p.m) { put("material", p.m, auto.has("material") || !s.material || f.material.value === "PLA"); f.material.oninput(); }
      put("density", p.d ?? catDensity[String(p.m || "").toUpperCase()]);
      const w = p.w[0] || [];
      put("initial_weight", w[0], auto.has("initial_weight") || String(f.initial_weight.value) === "1000");
      put("spool_weight", w[1]);
      const ws = p.w.map((x) => `${x[0]} g${x[1] ? ` (Leerspule ${x[1]} g)` : ""}`).join(", ");
      hint.textContent = `Katalog: ${p.m || ""}${p.d ? ` · ${p.d} g/cm³` : ""}${ws ? ` · ${ws}` : ""}${p.w[0] && !p.w[0][1] ? " · Leergewicht unbekannt, bitte wiegen" : ""}`;
      fillColor();
    };
    const fillColor = () => {
      const p = product();
      const c = p && p.c.find((x) => x[0].toLowerCase() === f.name.value.trim().toLowerCase());
      if (c && c[1]) { put("color", c[1], true); f.colorpick.value = c[1]; }
    };
    f.vendor.addEventListener("input", fillVendor);
    f.vendor.addEventListener("change", () => { const k = vkey(f.vendor.value); if (k && k !== f.vendor.value) f.vendor.value = k; });
    f.product.addEventListener("input", fillProduct);
    f.name.addEventListener("input", fillColor);
    if (f.vendor.value) { const k = vkey(f.vendor.value); if (k) d.querySelector("#products").innerHTML = opts(cat.vendors[k].map((p) => p.n)); const p = product(); if (p) d.querySelector("#colors").innerHTML = opts(p.c.map((c) => c[0])); }
  }

  /* Stammdaten (und Foto) einer vorhandenen Spule für eine neue gleiche Rolle. */
  async _fieldsFrom(tpl) {
    const fields = {};
    for (const k of ["material", "vendor", "product", "name", "color", "diameter", "density", "initial_weight", "spool_weight", "price"]) if (tpl[k] != null && tpl[k] !== "") fields[k] = tpl[k];
    if (tpl.photo) {
      try {
        const blob = await (await fetch(photoUrl(tpl))).blob();
        fields.photo_data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
      } catch (e) { /* ohne Foto */ }
    }
    return fields;
  }

  /* Zuletzt angelegte Spule mit diesem Herstellercode (auch archiviert) als Vorlage. */
  _barcodeTemplate(code, exceptId) {
    const c = String(code || "").replace(/\s+/g, "");
    if (!c) return null;
    return this.d.spools.filter((x) => x.barcode && x.barcode.replace(/\s+/g, "") === c && x.id !== exceptId)
      .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))[0] || null;
  }

  /* CFS-Slots mit erkannter Rolle (Creality-RFID), aus den Sensoren von ha_creality_ws. */
  _cfsSlots() {
    const out = [];
    for (const [eid, st] of Object.entries(this.hass?.states || {})) {
      const m = /^sensor\.(.+)_cfs_(?:box_(\d+)_slot_(\d+)|external)_filament$/.exec(eid);
      if (!m || !st.attributes || !st.attributes.type) continue;
      const a = st.attributes;
      const key = m[2] ? `box_${m[2]}_slot_${m[3]}` : "extern";
      const pr = this.d.printers.find((p) => p.slots.some((sl) => sl.key === key) && eid.includes(p.key)) || this.d.printers.find((p) => p.slots.some((sl) => sl.key === key));
      const sl = pr && pr.slots.find((x) => x.key === key);
      out.push({ vendor: a.vendor || "", name: a.name || "", type: a.type || "", color: /^#[0-9a-f]{6}$/i.test(a.color_hex || "") ? a.color_hex : null,
        location: sl ? sl.location : null, label: pr && sl ? `${pr.name} · ${sl.label}` : st.attributes.friendly_name || eid });
    }
    return out;
  }

  /* Felder aus Hersteller/Produktname/Material/Farbe, ergänzt aus dem Katalog (Gewichte, Dichte, Farbname). */
  async _catalogFields(vendor, prodName, material, color) {
    const out = { vendor: vendor || null, material: material || null, color: color || null };
    const cat = await loadCatalog(this.d.version);
    const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const vk = cat && Object.keys(cat.vendors).find((k) => norm(k) === norm(vendor));
    if (vk) out.vendor = vk;
    const list = vk ? cat.vendors[vk] : [];
    const p = list.find((x) => norm(x.n) === norm(prodName)) || list.find((x) => norm(prodName) && (norm(x.n).includes(norm(prodName)) || norm(prodName).includes(norm(x.n))) && (!material || norm(x.m) === norm(material)));
    if (p) {
      out.product = p.n;
      out.material = p.m || out.material;
      if (p.d) out.density = p.d;
      if (p.w[0]) { out.initial_weight = p.w[0][0]; if (p.w[0][1]) out.spool_weight = p.w[0][1]; }
      const c = color && p.c.find((x) => norm(x[1]) === norm(color));
      if (c) out.name = c[0];
    } else if (prodName) out.product = prodName;
    for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
    return out;
  }

  _formData(f) {
    const out = {};
    // Nicht f.elements: in der HA-App ersetzt ein Polyfill diese Liste, Durchlaufen wirft „Method not implemented.“
    for (const el of f.querySelectorAll("input[name], select[name], textarea[name]")) {
      if (!el.name || el.name === "colorpick") continue;
      if (el.type === "checkbox") out[el.name] = el.checked;
      else if (el.type === "number") out[el.name] = el.value === "" ? null : parseFloat(el.value);
      else out[el.name] = el.value.trim() === "" ? null : el.value.trim();
    }
    return out;
  }

  _labelDialog(pre = []) {
    const list = this.d.spools.filter((s) => !s.archived).sort((a, b) => b.id.localeCompare(a.id));
    const free = this.d.free_labels || [];
    const mode = pre.length ? "spools" : "blank";
    const d = this._dlg(`<h3>Etiketten drucken</h3>
      <div class="seg"><button data-m="blank">Vordrucken</button><button data-m="spools">Für Spulen</button></div>
      <div data-mode="blank">
        <div class="meta">Leere Etiketten mit neuen Nummern drucken und auf Vorrat legen. Beim Anlegen einer Spule scannst du dann einfach ein Etikett.</div>
        <div class="row"><div><label class="lbl2">Anzahl neue Etiketten</label><input data-a="count" type="number" min="1" max="240" value="24"></div>
        <div><label class="lbl2">Nummern</label><div class="meta" data-r="range" style="padding-top:10px"></div></div></div>
        ${free.length ? `<label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" data-a="reprint"> Stattdessen die ${free.length} freien Etiketten nachdrucken (${esc(free.length > 6 ? `${labelCode(free[0])} … ${labelCode(free[free.length - 1])}` : free.map(labelCode).join(", "))})</label>` : ""}
      </div>
      <div data-mode="spools">
        <div class="meta">Etiketten mit Material und Farbe für vorhandene Spulen.</div>
        <div class="actions left"><button class="outline" data-a="all">Alle wählen</button></div>
        <div class="pick">${list.map((s) => `<label class="item" style="cursor:pointer"><input type="checkbox" value="${esc(s.id)}" ${pre.includes(s.id) ? "checked" : ""}>${swatch(s, 24)}<div class="main"><div class="t">${esc(s.code)} · ${esc(spoolTitle(s))}</div></div></label>`).join("") || '<div class="hint">Keine Spulen.</div>'}</div>
      </div>
      <div class="row"><div><label class="lbl2">Format</label><select data-a="fmt"><option value="single">Einzeletikett 50 × 30 mm (Etikettendrucker)</option><option value="l7159">Avery Zweckform L7159 (A4, 24 × 63,5 × 33,9 mm)</option></select></div>
      <div data-skip><label class="lbl2">Bogen beginnt bei Etikett</label><select data-a="skip">${Array.from({ length: 24 }, (_, i) => `<option value="${i}">Nr. ${i + 1}${i ? ` (${i} schon benutzt)` : ""}</option>`).join("")}</select></div></div>
      <div class="hint" data-l7159>Beim Drucken „Tatsächliche Größe“ bzw. Skalierung 100 % wählen, Kopf- und Fußzeilen aus. Die Etiketten werden zeilenweise von links oben gefüllt.</div>
      <div class="actions"><button data-a="close">Abbrechen</button><button class="primary" data-a="print">Drucken</button></div>`);
    let m = mode;
    const fmt = d.querySelector("[data-a=fmt]");
    const skip = d.querySelector("[data-a=skip]");
    const cnt = d.querySelector("[data-a=count]");
    const reprint = d.querySelector("[data-a=reprint]");
    fmt.value = localStorage.getItem("filament-labelfmt") || "l7159";
    const start = Math.max(this.d.next_id || 1, (this.d.labels_upto || 0) + 1);
    const sync = () => {
      const a4 = fmt.value === "l7159";
      d.querySelector("[data-skip]").hidden = !a4;
      d.querySelector("[data-l7159]").hidden = !a4;
      localStorage.setItem("filament-labelfmt", fmt.value);
      d.querySelectorAll("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === m));
      d.querySelectorAll("[data-mode]").forEach((x) => (x.hidden = x.dataset.mode !== m));
      const n = Math.max(1, Math.min(240, parseInt(cnt.value || "1", 10) || 1));
      cnt.disabled = !!reprint?.checked;
      d.querySelector("[data-r=range]").textContent = reprint?.checked ? "freie nachdrucken" : `${labelCode(start)} – ${labelCode(start + n - 1)}`;
    };
    d.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => { m = b.dataset.m; sync(); }));
    // Ganzer Bogen: Anzahl passt sich der Startposition an
    skip.onchange = () => { if (fmt.value === "l7159" && cnt.value === String(24 - (parseInt(skip.dataset.prev || "0", 10)))) cnt.value = 24 - parseInt(skip.value, 10); skip.dataset.prev = skip.value; sync(); };
    fmt.onchange = cnt.oninput = sync;
    if (reprint) reprint.onchange = sync;
    sync();
    d.querySelector("[data-a=all]").onclick = () => d.querySelectorAll(".pick input").forEach((c) => (c.checked = true));
    d.querySelector("[data-a=close]").onclick = () => this._close();
    d.querySelector("[data-a=print]").onclick = async () => {
      const sk = parseInt(skip.value, 10);
      if (m === "spools") {
        const ids = [...d.querySelectorAll(".pick input:checked")].map((c) => c.value);
        if (!ids.length) return this._toast("Keine Spule gewählt");
        return printLabels(ids.map((i) => this.spool(i)), fmt.value, sk);
      }
      let nums;
      if (reprint?.checked) nums = free;
      else {
        try {
          nums = (await this.hass.callWS({ type: "filament/reserve_labels", count: parseInt(cnt.value || "1", 10) })).labels;
        } catch (err) { return this._toast(err.message || String(err)); }
        await this._load();
      }
      printLabels(nums.map(labelCode), fmt.value, sk);
      this._toast(`${nums.length} Etiketten ${labelCode(nums[0])} – ${labelCode(nums[nums.length - 1])}`);
      this._close();
    };
  }


  /* ---------- Scannen ---------- */
  _findCode(text) {
    const t = String(text || "").replace(/\s+/g, "");
    let m = /^FIL-?(\d+)$/i.exec(t) || /^(\d{1,4})$/.exec(t);
    if (m) {
      const id = String(parseInt(m[1], 10)).padStart(4, "0");
      const s = this.spool(id);
      if (s) return s;
    }
    return this.d.spools.find((s) => s.barcode && s.barcode === t) || null;
  }
  _openByCode(text) {
    const bx = /^BOX-?(\d{1,2})$/i.exec(String(text || "").replace(/\s+/g, ""));
    if (bx && this.boxes().includes(parseInt(bx[1], 10))) return this._boxDialog(parseInt(bx[1], 10));
    const t = String(text || "").replace(/\s+/g, "");
    const own = /^FIL-?\d+$/i.test(t) || /^\d{1,4}$/.test(t);
    const s = this._findCode(text);
    if (s && own) return this._detail(s.id);
    // Herstellercode: kann zu mehreren Spulen gehören, und eine neue gleiche Rolle soll schnell angelegt werden können
    const same = this.d.spools.filter((x) => x.barcode && x.barcode.replace(/\s+/g, "") === t);
    if (same.length) return this._barcodeDialog(t, same);
    this._unknownCode(text);
  }
  _barcodeDialog(code, same) {
    const active = same.filter((x) => !x.archived);
    const tpl = this._barcodeTemplate(code);
    const d = this._dlg(`<h3>Herstellercode</h3><div class="meta">${esc(code)} · ${esc(spoolTitle(tpl))}</div>
      ${active.length ? `<div class="lbl2">Spulen mit diesem Code</div><div class="pick">${active.map((x) => this._spoolRow(x, "open")).join("")}</div>` : '<div class="hint">Alle Spulen mit diesem Code sind archiviert.</div>'}
      <div class="actions"><button data-a="close">Schließen</button><button class="primary" data-a="new">Neue Spule wie diese</button></div>`);
    d.querySelector("[data-a=close]").onclick = () => this._close();
    d.querySelector(".pick")?.addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) this._detail(b.dataset.open); });
    d.querySelector("[data-a=new]").onclick = async () => this._edit(null, { ...(await this._fieldsFrom(tpl)), barcode: code, _filled: true });
  }
  _unknownCode(text, loc) {
    const own = /^FIL-?\d+$/i.test(String(text).replace(/\s+/g, ""));
    if (own) {
      const code = labelCode(parseInt(String(text).replace(/\D/g, ""), 10));
      const d = this._dlg(`<h3>Freies Etikett</h3><div class="meta">${esc(code)}</div>
        <div class="hint">Dieses Etikett gehört noch keiner Spule. Leg eine neue Spule damit an oder gib es einer vorhandenen.</div>
        <div class="actions"><button data-a="close">Schließen</button><button class="outline" data-a="assign">Vorhandener Spule geben</button><button class="primary" data-a="new">Neue Spule mit diesem Etikett</button></div>`);
      d.querySelector("[data-a=close]").onclick = () => this._close();
      d.querySelector("[data-a=assign]").onclick = () => this._pickSpool(`${code} geben an …`, "Die Spule bekommt diese Nummer, das alte Etikett kannst du abziehen.", async (sid) => {
        const r = await this.hass.callWS({ type: "filament/save", spool: sid, label: code });
        this._toast(`${r.spool.title || spoolTitle(r.spool)}: jetzt ${r.spool.code}`);
        await this._load();
        this._detail(r.spool.id);
      });
      d.querySelector("[data-a=new]").onclick = () => this._edit(null, { label: code, ...(loc ? { location: loc } : {}) });
      return;
    }
    const d = this._dlg(`<h3>Unbekannter Code</h3><div class="meta">${esc(text)}</div>
      ${own ? '' : '<div class="hint">Das ist kein Filament-Etikett. Du kannst den Code als Herstellercode einer neuen Spule speichern, dann findet ihn der Scanner künftig auch.</div>'}
      <div class="actions"><button data-a="close">Schließen</button>${own ? "" : '<button class="outline" data-a="assign">Vorhandener Spule zuordnen</button><button class="primary" data-a="new">Neue Spule mit diesem Code</button>'}</div>`);
    d.querySelector("[data-a=close]").onclick = () => this._close();
    d.querySelector("[data-a=assign]")?.addEventListener("click", () => this._pickSpool("Herstellercode zuordnen", `${text} wird als Herstellercode der Spule gespeichert.`, async (sid) => {
      const r = await this.hass.callWS({ type: "filament/save", spool: sid, barcode: text });
      this._toast(`Herstellercode bei ${r.spool.code} gespeichert`);
      await this._load();
      this._detail(r.spool.id);
    }));
    d.querySelector("[data-a=new]")?.addEventListener("click", () => this._edit(null, { barcode: text, ...(loc ? { location: loc } : {}) }));
  }
  _pickSpool(title, hint, done) {
    const list = this.d.spools.filter((x) => !x.archived);
    const d = this._dlg(`<h3>${esc(title)}</h3><div class="hint">${esc(hint)}</div>
      <div class="pick">${list.map((x) => this._spoolRow(x, "open")).join("") || '<div class="hint">Keine Spulen.</div>'}</div>
      <div class="actions"><button data-a="close">Abbrechen</button></div>`);
    d.querySelector("[data-a=close]").onclick = () => this._close();
    d.querySelector(".pick").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-open]");
      if (!b) return;
      try { await done(b.dataset.open); } catch (err) { this._toast(`Fehler: ${err.message || err}`); }
    });
  }
  _keyScan(e) {
    // Handscanner (Tastatur-Modus): schnelle Zeichenfolge mit Enter am Ende
    const path = e.composedPath();
    if (path.some((el) => el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
    const now = performance.now();
    if (now - this._keyt > 80) this._keybuf = "";
    this._keyt = now;
    if (e.key === "Enter") {
      if (this._keybuf.length >= 4) { e.preventDefault(); this._openByCode(this._keybuf); }
      this._keybuf = "";
    } else if (e.key.length === 1) this._keybuf += e.key;
  }
}
/* Foto der Spule: quadratischer Ausschnitt aus der Bildmitte, 256 px JPEG, dazu die mittlere Farbe. */
FilamentPanel.prototype._photoCapture = function () {
  const dlg = this.shadowRoot.querySelector("dialog.scan");
  const $ = (q) => dlg.querySelector(q);
  let pref = {};
  try { pref = JSON.parse(localStorage.getItem("filament.scanner")) || {}; } catch (e) { /* egal */ }
  return new Promise((resolve) => {
    let stream = null, finished = false;
    const finish = (res) => {
      if (finished) return;
      finished = true;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      if (dlg.open) dlg.close();
      resolve(res);
    };
    const grab = (src, w, h) => {
      const side = Math.min(w, h) * 0.8;
      const c = document.createElement("canvas");
      c.width = c.height = 256;
      const g = c.getContext("2d");
      g.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 256, 256);
      const px = g.getImageData(64, 64, 128, 128).data;
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < px.length; i += 4) { r += px[i]; gg += px[i + 1]; b += px[i + 2]; }
      const n = px.length / 4;
      const hex = (v) => Math.round(v / n).toString(16).padStart(2, "0");
      finish({ data: c.toDataURL("image/jpeg", 0.82), color: `#${hex(r)}${hex(gg)}${hex(b)}` });
    };
    dlg.innerHTML = `<div class="dlg"><h3>Spule fotografieren</h3>
      <div class="videobox"><video playsinline muted></video><div class="frame round"></div></div>
      <div class="scanmsg">Filament in den Kreis halten, am besten bei gutem Licht.</div>
      <input type="file" accept="image/*" capture="environment" hidden>
      <div class="actions"><button type="button" data-a="file">Aus Datei</button><button type="button" data-a="close">Abbrechen</button><button type="button" class="primary" data-a="shot" disabled>Auslösen</button></div></div>`;
    dlg.onclose = () => finish(null);
    dlg.showModal();
    const video = $("video"), file = $("input[type=file]");
    $("[data-a=close]").onclick = () => finish(null);
    $("[data-a=file]").onclick = () => file.click();
    file.onchange = () => {
      const fl = file.files && file.files[0];
      if (!fl) return;
      const img = new Image();
      img.onload = () => { grab(img, img.naturalWidth, img.naturalHeight); URL.revokeObjectURL(img.src); };
      img.onerror = () => ($(".scanmsg").textContent = "Bild lässt sich nicht lesen.");
      img.src = URL.createObjectURL(fl);
    };
    $("[data-a=shot]").onclick = () => { if (video.videoWidth) grab(video, video.videoWidth, video.videoHeight); };
    if (!canLiveScan()) { $(".videobox").hidden = true; $(".scanmsg").textContent = "Kamera geht nur über HTTPS. Wähle ein Foto aus."; return; }
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    const open = (v) => navigator.mediaDevices.getUserMedia({ video: v, audio: false });
    (pref.camera ? open({ deviceId: { exact: pref.camera }, ...size }).catch(() => open({ facingMode: { ideal: "environment" }, ...size })) : open({ facingMode: { ideal: "environment" }, ...size }))
      .then(async (st) => {
        if (finished) { st.getTracks().forEach((t) => t.stop()); return; }
        stream = st;
        const track = st.getVideoTracks()[0];
        try { if ((track.getCapabilities?.().focusMode || []).includes("continuous")) await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch (e) { /* egal */ }
        video.srcObject = st;
        await video.play().catch(() => {});
        $("[data-a=shot]").disabled = false;
      })
      .catch(() => { $(".videobox").hidden = true; $(".scanmsg").textContent = "Kamera nicht verfügbar. Wähle ein Foto aus."; });
  });
};

FilamentPanel.prototype._scan = function (onHit) {
  const version = this.panel?.config?.version || "0";
  const scan = this.shadowRoot.querySelector("dialog.scan");
  const $ = (s) => scan.querySelector(s);
  const msg = (t) => ($(".scanmsg").textContent = t);
  const PREF = "filament.scanner";
  const pref = (() => { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch (e) { return {}; } })();
  const savePref = () => { try { localStorage.setItem(PREF, JSON.stringify(pref)); } catch (e) { /* egal */ } };
  let stream = null, track = null, timer = null, refocus = null, done = false, busy = false, manual = false;
  const stop = () => {
    done = true;
    clearTimeout(timer);
    clearTimeout(refocus);
    stream?.getTracks().forEach((t) => t.stop());
    stream = track = null;
    if (scan.open) scan.close();
  };
  const hit = (h) => { if (done) return; stop(); onHit(h); };
  scan.innerHTML = `<div class="dlg"><h3>Code scannen</h3>
    <div class="videobox"><video playsinline muted></video><div class="frame"></div><div class="focusring" hidden></div></div>
    <div class="scanctl" hidden>
      <label class="camsel" hidden>Kamera<select></select></label>
      <label class="zoomctl" hidden><span>Zoom <span class="val"></span></span><input type="range"></label>
      <div class="focusctl" hidden><label><span>Schärfe <span class="val">Auto</span></span><input type="range"><span class="ends"><span>nah</span><span>fern</span></span></label><button type="button" class="outline small" data-a="af">Auto</button></div>
      <button type="button" class="outline small torch" data-a="torch" hidden>Licht</button>
    </div>
    <div class="scanmsg">Kamera wird gestartet …</div>
    <input type="file" accept="image/*" capture="environment" hidden>
    <div class="actions"><button type="button" data-a="photo">Foto aufnehmen</button><button type="button" data-a="close">Abbrechen</button></div></div>`;
  scan.onclose = stop;
  scan.showModal();
  const file = $("input[type=file]");
  $("[data-a=close]").onclick = stop;
  $("[data-a=photo]").onclick = () => file.click();
  file.onchange = async () => {
    if (!file.files[0]) return;
    msg("Foto wird ausgewertet …");
    try {
      const h = await decodeImage(file.files[0], version);
      h ? hit(h) : msg("Kein Code erkannt. Bitte näher ran und scharf fotografieren.");
    } catch (e) { msg(e.message); }
    file.value = "";
  };
  const video = $("video");
  if (!canLiveScan()) {
    $(".videobox").hidden = true;
    msg("Live-Scan geht nur über HTTPS. Mach einfach ein Foto vom Code.");
    loadZxing(version).catch(() => {});
    return;
  }

  const caps = () => { try { return track?.getCapabilities?.() || {}; } catch (e) { return {}; } };
  const apply = async (c) => { try { await track?.applyConstraints({ advanced: [c] }); return true; } catch (e) { return false; } };
  const hasAF = (c) => (c.focusMode || []).includes("continuous");
  const autoFocus = () => { manual = false; const c = caps(); if (hasAF(c)) apply({ focusMode: "continuous" }); };
  const open = async (deviceId) => {
    stream?.getTracks().forEach((t) => t.stop());
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: { ideal: "environment" }, ...size },
      audio: false,
    });
    if (done) { stop(); return null; }
    track = stream.getVideoTracks()[0];
    return track;
  };
  // Rückkameras: alle mit "back"/"rück"/"environment" im Namen, sonst alle
  const backCams = async () => {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const back = all.filter((d) => /back|rear|rück|environment|hinten/i.test(d.label));
    return back.length ? back : all;
  };
  // Name für die Auswahl: Android liefert "camera2 0, facing back", iOS "Rückkamera (Ultraweitwinkel)" o. ä.
  const camName = (d, i) => {
    const l = d.label || `Kamera ${i + 1}`;
    const m = /camera2? (\d+), facing back/i.exec(l);
    return m ? `Rückkamera ${m[1]}${m[1] === "0" ? " (Hauptkamera)" : ""}` : l;
  };

  const setupControls = (cams) => {
    const c = caps();
    const s = track.getSettings ? track.getSettings() : {};
    let any = false;
    // Kamera wählen
    const sel = $(".camsel select");
    if (cams.length > 1) {
      sel.innerHTML = cams.map((d, i) => `<option value="${d.deviceId}">${camName(d, i).replace(/[<&"]/g, "")}</option>`).join("");
      sel.value = s.deviceId || cams[0].deviceId;
      sel.onchange = () => { pref.camera = sel.value; delete pref.zoom; savePref(); start(sel.value, true).catch(() => msg("Diese Kamera lässt sich nicht öffnen. Bitte eine andere wählen.")); };
      $(".camsel").hidden = false; any = true;
    } else $(".camsel").hidden = true;
    // Zoom
    const zc = $(".zoomctl"), zr = zc.querySelector("input");
    if (c.zoom && c.zoom.max > c.zoom.min) {
      zr.min = c.zoom.min; zr.max = Math.min(c.zoom.max, 8); zr.step = c.zoom.step || 0.1;
      const z = pref.zoom ?? Math.min(2, c.zoom.max);
      zr.value = z;
      const show = () => (zc.querySelector(".val").textContent = `${(+zr.value).toFixed(1)}×`);
      show();
      if (Math.abs(z - (s.zoom ?? 1)) > 0.01) apply({ zoom: z });
      zr.oninput = () => { show(); apply({ zoom: +zr.value }); };
      zr.onchange = () => { pref.zoom = +zr.value; savePref(); };
      zc.hidden = false; any = true;
    } else zc.hidden = true;
    // Schärfe von Hand
    const fc = $(".focusctl"), fr = fc.querySelector("input"), fv = fc.querySelector(".val");
    if (c.focusDistance && c.focusDistance.max > c.focusDistance.min && (c.focusMode || []).includes("manual")) {
      fr.min = c.focusDistance.min; fr.max = c.focusDistance.max; fr.step = c.focusDistance.step || (c.focusDistance.max - c.focusDistance.min) / 100;
      fr.value = s.focusDistance ?? c.focusDistance.min;
      fv.textContent = "Auto";
      fr.oninput = () => {
        manual = true; clearTimeout(refocus);
        fv.textContent = "von Hand";
        apply({ focusMode: "manual", focusDistance: +fr.value });
      };
      fc.querySelector("[data-a=af]").hidden = !hasAF(c);
      fc.querySelector("[data-a=af]").onclick = () => { fv.textContent = "Auto"; autoFocus(); };
      fc.hidden = false; any = true;
    } else fc.hidden = true;
    // Licht
    const tb = $("[data-a=torch]");
    if (c.torch) {
      let on = false;
      tb.onclick = async () => { on = !on; await apply({ torch: on }); tb.classList.toggle("on", on); };
      tb.hidden = false; any = true;
    } else tb.hidden = true;
    $(".scanctl").hidden = !any;
  };

  // Tippen ins Bild: an dieser Stelle scharf stellen
  $(".videobox").onclick = async (e) => {
    const c = caps();
    if (!track || !(c.focusMode || []).length) return;
    const box = e.currentTarget.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const k = Math.max(box.width / vw, box.height / vh); // object-fit: cover
    const x = Math.min(1, Math.max(0, (e.clientX - box.left - (box.width - vw * k) / 2) / (vw * k)));
    const y = Math.min(1, Math.max(0, (e.clientY - box.top - (box.height - vh * k) / 2) / (vh * k)));
    const ring = $(".focusring");
    ring.style.left = `${e.clientX - box.left}px`;
    ring.style.top = `${e.clientY - box.top}px`;
    ring.hidden = false;
    ring.classList.remove("go"); void ring.offsetWidth; ring.classList.add("go");
    manual = false;
    $(".focusctl .val").textContent = "Auto";
    const modes = c.focusMode;
    const mode = modes.includes("single-shot") ? "single-shot" : modes.includes("continuous") ? "continuous" : null;
    if (!mode) return;
    // erst Punkt + Einzelfokus (löst neuen Fokuslauf aus), danach wieder Dauer-Autofokus
    if (!(await apply({ pointsOfInterest: [{ x, y }], focusMode: mode }))) await apply({ focusMode: mode });
    clearTimeout(refocus);
    if (mode === "single-shot" && hasAF(c)) refocus = setTimeout(() => !manual && !done && apply({ focusMode: "continuous", pointsOfInterest: [{ x, y }] }), 2500);
  };

  const start = async (deviceId, chosen) => {
    msg("Kamera wird gestartet …");
    await open(deviceId);
    if (!track) return;
    let cams = await backCams();
    // Ohne gespeicherte Wahl: hat die Standardkamera keinen Autofokus (oft Weitwinkel), eine Rückkamera mit Autofokus suchen
    if (!chosen && !hasAF(caps()) && cams.length > 1) {
      const first = track.getSettings?.().deviceId;
      let found = false;
      for (const d of cams) {
        if (d.deviceId === first) continue;
        try { await open(d.deviceId); } catch (e) { continue; }
        if (!track) return;
        if (hasAF(caps())) { found = true; break; }
      }
      if (!found && first) await open(first);
      if (!track) return;
    }
    if (done) return;
    autoFocus();
    video.srcObject = stream;
    await video.play();
    cams = await backCams(); // erst nach der Freigabe stehen die Namen fest
    setupControls(cams);
    msg(caps().focusMode?.length ? "Code ins Bild halten. Unscharf? Ins Bild tippen oder etwas weiter weg und zoomen." : "Code ins Bild halten. Unscharf? Etwas weiter weg halten oder andere Kamera wählen.");
  };

  (async () => {
    try {
      let ok = false;
      if (pref.camera) {
        try { await start(pref.camera, true); ok = true; } catch (e) { delete pref.camera; savePref(); }
      }
      if (!ok) await start(null, false);
      if (done) return;
      const native = "BarcodeDetector" in window ? new window.BarcodeDetector() : null;
      if (!native) await loadZxing(version);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const tick = async () => {
        if (done) return;
        if (!busy && video.videoWidth) {
          busy = true;
          try {
            let h = null;
            if (native) {
              const r = await native.detect(video);
              if (r[0]) h = { text: r[0].rawValue, type: /qr|aztec|data_matrix|pdf417/.test(r[0].format) ? "qr" : "barcode" };
            } else {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              ctx.drawImage(video, 0, 0);
              h = await decodeImage(ctx.getImageData(0, 0, canvas.width, canvas.height), version);
            }
            if (h) return hit(h);
          } catch (e) { /* nächster Versuch */ } finally { busy = false; }
        }
        timer = setTimeout(tick, 150);
      };
      tick();
    } catch (e) {
      $(".videobox").hidden = true;
      $(".scanctl").hidden = true;
      msg("Kamera nicht verfügbar. Mach stattdessen ein Foto vom Code.");
    }
  })();
};

// Nach einem Update kann die alte Version im selben Browser-Tab schon registriert sein.
/* Eigener Elementname je Version: Bleibt die HA-App über ein Update hinweg offen,
   lädt sie das neue Modul nach, ein schon definiertes Element würde aber die alte Klasse behalten. */
const PANEL_VERSION = (() => { try { return new URL(import.meta.url).searchParams.get("v") || "dev"; } catch (e) { return "dev"; } })();
const PANEL_TAG = `filament-panel-${PANEL_VERSION.replace(/[^a-z0-9]/gi, "-").toLowerCase()}`;
if (!customElements.get(PANEL_TAG)) customElements.define(PANEL_TAG, class extends FilamentPanel {});
if (!customElements.get("filament-panel")) customElements.define("filament-panel", class extends FilamentPanel {});
