/*
 * ChartLock: browser/Node port of the deterministic Python engine
 * (src/downtime_guard/formulary.py, shard1_extract.py, shard2_reconcile.py, shard3_actions.py).
 *
 * Research prototype. Every interval, dose bound and ISMP tier below is a physician-reviewed
 * prototype guardrail with sign_off_status = "physician_reviewed_prototype". Not clinically validated.
 *
 * Zero dependencies. UMD: works as <script src="engine.js"> (window.DowntimeEngine),
 * require("./engine.js") in Node, or a default import of the CommonJS file.
 * Text handling is ASCII-oriented, like the Python regexes in practice.
 * tests/test_js_parity.py compares this file against the Python engine case by case.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DowntimeEngine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var SIGN_OFF_STATUS = "physician_reviewed_prototype";

  // ------------------------------------------------------------------ SHA-256 (pure JS)
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256(str) {
    var bytes = utf8Bytes(String(str));
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
      (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (var i = 0; i < 16; i++) {
        w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) |
          (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) | 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var hex = "";
    for (i = 0; i < 8; i++) hex += ("00000000" + (H[i] >>> 0).toString(16)).slice(-8);
    return hex;
  }

  // ------------------------------------------------------------------ Python-compat helpers
  function pad(n, w) { var s = String(n); while (s.length < w) s = "0" + s; return s; }

  // Python "%g" (precision 6)
  function fmtG(x) {
    if (x === 0) return Object.is(x, -0) ? "-0" : "0";
    if (!isFinite(x)) return isNaN(x) ? "nan" : (x < 0 ? "-inf" : "inf");
    var exp = parseInt(x.toExponential(5).split("e")[1], 10);
    if (exp < -4 || exp >= 6) {
      var parts = x.toExponential(5).split("e");
      var mant = parts[0].indexOf(".") >= 0 ? parts[0].replace(/0+$/, "").replace(/\.$/, "") : parts[0];
      var ex = parseInt(parts[1], 10);
      return mant + "e" + (ex < 0 ? "-" : "+") + pad(Math.abs(ex), 2);
    }
    var s = x.toFixed(Math.max(0, 5 - exp));
    if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s;
  }

  function pyRound(x, nd) {
    var factor = Math.pow(10, nd);
    var scaled = x * factor;
    var sign = scaled < 0 ? -1 : 1;
    var abs = Math.abs(scaled);
    var floor = Math.floor(abs);
    var diff = abs - floor;
    var rounded = Math.abs(diff - 0.5) < 1e-12 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(abs);
    return (sign * rounded) / factor;
  }

  function pyStr(v) { return v === null || v === undefined ? "None" : String(v); }

  // Python json.dumps(obj, sort_keys=True, separators=(",", ":")) for flat string/int objects
  function jsonStr(s) {
    return JSON.stringify(s).replace(/[\u0080-￿]/g, function (ch) {
      return "\\u" + pad(ch.charCodeAt(0).toString(16), 4);
    });
  }
  function canonicalJson(obj) {
    return "{" + Object.keys(obj).sort().map(function (k) {
      var v = obj[k];
      return jsonStr(k) + ":" + (typeof v === "number" ? String(v) : jsonStr(v));
    }).join(",") + "}";
  }

  // ------------------------------------------------------------------ time (naive datetimes as epoch seconds)
  function daysFromCivil(y, m, d) {
    y -= m <= 2 ? 1 : 0;
    var era = Math.floor(y / 400);
    var yoe = y - era * 400;
    var doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    var doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }
  function civilFromDays(z) {
    z += 719468;
    var era = Math.floor(z / 146097);
    var doe = z - era * 146097;
    var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    var y = yoe + era * 400;
    var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    var mp = Math.floor((5 * doy + 2) / 153);
    var d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    var m = mp + (mp < 10 ? 3 : -9);
    return [y + (m <= 2 ? 1 : 0), m, d];
  }
  function daysInMonth(y, m) {
    if (m === 2) return (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28;
    return [4, 6, 9, 11].indexOf(m) >= 0 ? 30 : 31;
  }
  function validDt(y, mo, d, h, mi, s) {
    return y >= 1 && y <= 9999 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo) &&
      h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
  }
  function toEpoch(y, mo, d, h, mi, s) {
    return daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + (s || 0);
  }
  function parseTs(value) {
    if (typeof value !== "string") throw new TypeError("timestamp must be a string");
    var v = value.trim().replace(/T/g, " ");
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(v);
    if (!m) throw new Error("unparseable timestamp: " + JSON.stringify(value));
    var n = m.slice(1).map(function (x) { return x === undefined ? 0 : parseInt(x, 10); });
    if (!validDt(n[0], n[1], n[2], n[3], n[4], n[5])) throw new Error("unparseable timestamp: " + JSON.stringify(value));
    return toEpoch(n[0], n[1], n[2], n[3], n[4], n[5]);
  }
  function fmtTs(sec) {
    var days = Math.floor(sec / 86400), rem = sec - days * 86400;
    var c = civilFromDays(days);
    return pad(c[0], 4) + "-" + pad(c[1], 2) + "-" + pad(c[2], 2) + "T" + pad(Math.floor(rem / 3600), 2) + ":" +
      pad(Math.floor((rem % 3600) / 60), 2) + ":" + pad(rem % 60, 2);
  }
  function anchor(referenceDate) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(referenceDate).slice(0, 10));
    if (!m) throw new Error("unparseable reference date");
    var y = parseInt(m[1], 10), mo = parseInt(m[2], 10), d = parseInt(m[3], 10);
    if (!validDt(y, mo, d, 0, 0, 0)) throw new Error("unparseable reference date");
    return [y, mo, d];
  }

  // ------------------------------------------------------------------ formulary (formulary.py)
  var Verdict = {
    CLEAN_NEW: "CLEAN_NEW", DUPLICATE_HARD_HOLD: "DUPLICATE_HARD_HOLD",
    HOLD_REVIEW: "HOLD_REVIEW", REFUSE_AMBIGUOUS: "REFUSE_AMBIGUOUS"
  };
  var ActionStatus = {
    AUTO_SYNCED: "AUTO_SYNCED", HELD_FOR_HUMAN: "HELD_FOR_HUMAN", REFUSED_ESCALATED: "REFUSED_ESCALATED",
    OVERRIDDEN_APPROVED: "OVERRIDDEN_APPROVED", REJECTED_DUPLICATE: "REJECTED_DUPLICATE",
    UNDONE_ROLLED_BACK: "UNDONE_ROLLED_BACK", BLOCKED_IDEMPOTENT_REPLAY: "BLOCKED_IDEMPOTENT_REPLAY",
    // RD5 (reader-sourced notes only, physician-signed 1 Dec 2026): nothing is synced from the read alone
    PENDING_DOSE_CONFIRM: "PENDING_DOSE_CONFIRM", DOSE_CONFIRMED_SYNCED: "DOSE_CONFIRMED_SYNCED",
    // the nurse discarded a pending/held reader note she could not confirm against the photo (frees the idempotency key)
    ABANDONED_BY_NURSE: "ABANDONED_BY_NURSE"
  };

  function setOf(list) { var s = Object.create(null); list.forEach(function (x) { s[x] = true; }); return s; }
  function has(set, k) { return k !== null && k !== undefined && set[k] === true; }

  var ISMP_HIGH_ALERT_LIST = ["insulin", "heparin", "enoxaparin", "warfarin", "morphine", "hydromorphone",
    "fentanyl", "oxycodone", "potassium_chloride", "magnesium_sulfate", "vancomycin", "nitroglycerin"];
  var ISMP_HIGH_ALERT = setOf(ISMP_HIGH_ALERT_LIST);
  var HIGH_RISK_CLASSES = setOf(["opioid_analgesic", "anticoagulant", "benzodiazepine"]);
  var CLASS_B_CLASSES = setOf(["benzodiazepine", "antibiotic", "beta_blocker", "nsaid", "loop_diuretic",
    "antiemetic", "antipyretic_analgesic"]);
  var CLASS_B_DRUGS = setOf(["haloperidol", "naloxone", "octreotide", "calcium_gluconate", "dextrose_50", "hydrocodone"]);

  // [canonical, class, min_interval_minutes, max_single_dose, unit, typical_dose, typical_route, brands, abbreviations, other_aliases]
  var SPEC_ROWS = [
    ["morphine", "opioid_analgesic", 120, 20, "mg", 4, "IV", ["duramorph"], ["mso4"], ["morphine sulfat", "morphine sulfate"]],
    ["hydromorphone", "opioid_analgesic", 120, 4, "mg", 1, "IV", ["dilaudid"], [], ["hydromorphone (d", "hydromorph"]],
    ["fentanyl", "opioid_analgesic", 60, 200, "mcg", 50, "IV", ["sublimaze"], [], ["fentanyl citrate"]],
    ["oxycodone", "opioid_analgesic", 240, 30, "mg", 5, "PO", ["percocet", "oxycontin", "roxicodone"], [], []],
    ["hydrocodone", "opioid_analgesic", 240, 20, "mg", 5, "PO", ["vicodin", "norco"], [], ["hydrocodone-acetamin"]],
    ["heparin", "anticoagulant", 240, 10000, "units", 5000, "SQ", [], [], ["hepari", "heparin sodium"]],
    ["heparin_flush", "other", 60, 1000, "units", 100, "IV", [], [], ["heparin flush"]],
    ["enoxaparin", "anticoagulant", 720, 150, "mg", 40, "SQ", ["lovenox"], [], []],
    ["warfarin", "anticoagulant", 1440, 15, "mg", 5, "PO", ["coumadin", "jantoven"], [], []],
    ["insulin", "insulin", 120, 50, "units", 6, "SQ", ["humalog", "novolog", "lantus", "humulin", "novolin"], [],
      ["insulin human regular", "insulin regular", "insulin lispro", "insulin aspart", "insulin glargine"]],
    ["potassium_chloride", "electrolyte_high_alert", 240, 40, "meq", 20, "PO", ["klor-con"], ["kcl"],
      ["potassium chloride", "potassium cl"]],
    ["magnesium_sulfate", "electrolyte_high_alert", 240, 6, "g", 2, "IV", [], ["mgso4"],
      ["magnesium sulfate", "magnesium sulfat", "magnesium sulf"]],
    ["vancomycin", "antibiotic", 480, 2500, "mg", 1000, "IV", ["vancocin"], ["vanc"], ["vancomyci"]],
    ["ondansetron", "antiemetic", 240, 16, "mg", 4, "IV", ["zofran"], [], []],
    ["metoclopramide", "antiemetic", 360, 20, "mg", 10, "IV", ["reglan"], [], []],
    ["acetaminophen", "antipyretic_analgesic", 240, 1000, "mg", 650, "PO", ["tylenol"], ["apap"], []],
    ["ibuprofen", "nsaid", 360, 800, "mg", 400, "PO", ["motrin", "advil"], [], []],
    ["ketorolac", "nsaid", 360, 30, "mg", 15, "IV", ["toradol"], [], []],
    ["aspirin", "nsaid", 1440, 650, "mg", 325, "PO", [], ["asa"], []],
    ["ceftriaxone", "antibiotic", 720, 4000, "mg", 1000, "IV", ["rocephin"], [], []],
    ["cefepime", "antibiotic", 480, 2000, "mg", 1000, "IV", ["maxipime"], [], []],
    ["piperacillin_tazobactam", "antibiotic", 360, 4500, "mg", 3375, "IV", ["zosyn"], ["pip-tazo", "pip/tazo"],
      ["piperacillin-tazobactam", "piperacillin tazobactam"]],
    ["amoxicillin", "antibiotic", 480, 1000, "mg", 500, "PO", ["amoxil"], [], []],
    ["azithromycin", "antibiotic", 1440, 1000, "mg", 500, "PO", ["zithromax"], [], []],
    ["ciprofloxacin", "antibiotic", 720, 750, "mg", 400, "IV", ["cipro"], [], ["ciprofloxa"]],
    ["metronidazole", "antibiotic", 480, 1000, "mg", 500, "IV", ["flagyl"], [], []],
    ["metoprolol", "beta_blocker", 360, 100, "mg", 25, "PO", ["lopressor", "toprol"], [],
      ["metoprolol tartrate", "metoprolol succinate"]],
    ["labetalol", "beta_blocker", 120, 300, "mg", 20, "IV", ["trandate"], [], []],
    ["lisinopril", "other", 1440, 80, "mg", 10, "PO", ["zestril", "prinivil"], [], []],
    ["lorazepam", "benzodiazepine", 120, 8, "mg", 1, "IV", ["ativan"], [], []],
    ["midazolam", "benzodiazepine", 60, 20, "mg", 2, "IV", ["versed"], [], []],
    ["diazepam", "benzodiazepine", 120, 20, "mg", 5, "IV", ["valium"], [], []],
    ["furosemide", "loop_diuretic", 240, 200, "mg", 40, "IV", ["lasix"], [], []],
    ["pantoprazole", "ppi", 720, 80, "mg", 40, "IV", ["protonix"], [], []],
    ["omeprazole", "ppi", 720, 80, "mg", 20, "PO", ["prilosec"], [], []],
    ["nitroglycerin", "nitrate", 15, 10, "mg", 0.4, "SL", ["nitrostat", "tridil"], ["ntg"], ["nitroglyce"]],
    ["calcium_gluconate", "electrolyte", 120, 4, "g", 1, "IV", [], [], ["calcium gluconate", "calcium gluco", "ca gluconate"]],
    ["thiamine", "vitamin", 720, 500, "mg", 100, "IV", [], [], []],
    ["folic_acid", "vitamin", 1440, 5, "mg", 1, "PO", [], [], ["folic acid", "folate"]],
    ["dextrose_50", "other", 30, 50, "g", 25, "IV", [], ["d50"], ["dextrose 50%", "dextrose 50"]],
    ["naloxone", "other", 15, 10, "mg", 0.4, "IV", ["narcan"], [], []],
    ["octreotide", "other", 480, 500, "mcg", 100, "IV", ["sandostatin"], [], []],
    ["lactulose", "other", 240, 120, "ml", 30, "PO", ["kristalose", "enulose"], [], []],
    ["lidocaine", "other", 60, 300, "mg", 100, "IV", ["xylocaine"], [], []],
    ["albuterol", "other", 20, 10, "mg", 2.5, "INH", ["ventolin", "proventil"], [], []],
    ["diphenhydramine", "other", 240, 100, "mg", 25, "IV", ["benadryl"], [], []],
    ["haloperidol", "other", 120, 20, "mg", 5, "IM", ["haldol"], [], []]
  ];

  var SPECS = Object.create(null);
  var SPEC_LIST = SPEC_ROWS.map(function (r) {
    var s = {
      canonical: r[0], drug_class: r[1], min_interval_minutes: r[2], max_single_dose: r[3], dose_unit: r[4],
      typical_dose: r[5], typical_route: r[6], brands: r[7], abbreviations: r[8], other_aliases: r[9],
      sign_off_status: SIGN_OFF_STATUS
    };
    SPECS[s.canonical] = s;
    return s;
  });

  var ALIASES = Object.create(null); // alias -> [canonical, kind]
  function setDefault(alias, canon, kind) { if (!(alias in ALIASES)) ALIASES[alias] = [canon, kind]; }
  SPEC_LIST.forEach(function (s) {
    setDefault(s.canonical.replace(/_/g, " "), s.canonical, "generic");
    setDefault(s.canonical, s.canonical, "generic");
    s.brands.forEach(function (a) { setDefault(a, s.canonical, "brand"); });
    s.abbreviations.forEach(function (a) { setDefault(a, s.canonical, "abbreviation"); });
    s.other_aliases.forEach(function (a) { setDefault(a, s.canonical, "pyxis_or_label"); });
  });

  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function reEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  var ALIAS_KEYS = Object.keys(ALIASES);
  var ALIAS_SORTED = ALIAS_KEYS.slice().sort(function (x, y) { return (y.length - x.length) || cmpStr(x, y); });
  var ALIAS_PATTERN = "(?<![a-z0-9])(?:" + ALIAS_SORTED.map(reEscape).join("|") + ")(?![a-z0-9])";
  var FUZZY_KEYS = ALIAS_KEYS.filter(function (a) { return /^[a-z]{6,}$/.test(a); }).sort(cmpStr);

  function editDistance(a, b) {
    var la = a.length, lb = b.length, d = [], i, j;
    for (i = 0; i <= la; i++) { d.push(new Array(lb + 1).fill(0)); d[i][0] = i; }
    for (j = 0; j <= lb; j++) d[0][j] = j;
    for (i = 1; i <= la; i++) {
      for (j = 1; j <= lb; j++) {
        var c = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[la][lb];
  }
  function maxFuzzyDistance(n) { return n < 6 ? 0 : (n < 8 ? 1 : 2); }

  function findDrugs(text) {
    var low = String(text).toLowerCase();
    var out = [];
    var masked = low.split("");
    var re = new RegExp(ALIAS_PATTERN, "g");
    var m;
    while ((m = re.exec(low)) !== null) {
      var hit = ALIASES[m[0]];
      out.push({ canonical: hit[0], start: m.index, end: m.index + m[0].length, kind: hit[1], distance: 0 });
      for (var i = m.index; i < m.index + m[0].length; i++) masked[i] = " ";
      if (m[0].length === 0) re.lastIndex++;
    }
    var rest = masked.join("");
    var tokRe = /[a-z]{6,}/g, t;
    while ((t = tokRe.exec(rest)) !== null) {
      var tok = t[0], limit = maxFuzzyDistance(tok.length);
      if (limit === 0) continue;
      var best = limit + 1, cands = Object.create(null), nc = 0;
      for (var k = 0; k < FUZZY_KEYS.length; k++) {
        var key = FUZZY_KEYS[k];
        if (Math.abs(key.length - tok.length) > limit) continue;
        var dist = editDistance(tok, key);
        if (dist < best) { best = dist; cands = Object.create(null); cands[ALIASES[key][0]] = true; nc = 1; }
        else if (dist === best) { if (!cands[ALIASES[key][0]]) nc++; cands[ALIASES[key][0]] = true; }
      }
      if (best <= limit && nc === 1) {
        out.push({ canonical: Object.keys(cands)[0], start: t.index, end: t.index + tok.length, kind: "fuzzy", distance: best });
      }
    }
    out.sort(function (a, b) { return a.start - b.start; });
    return out;
  }

  function normalizeDrug(text) {
    var ms = findDrugs(text);
    if (!ms.length) return null;
    return ms[0].canonical; // 1 unique -> that one; several -> first by position (same as Python)
  }

  function drugClass(canonical) { return Object.prototype.hasOwnProperty.call(SPECS, canonical) ? SPECS[canonical].drug_class : null; }
  function minIntervalMinutes(canonical) { return SPECS[canonical].min_interval_minutes; }

  var UNIT_TO_BASE = { mcg: 0.001, mg: 1.0, g: 1000.0 };
  function convertDose(value, unit, target) {
    if (unit === target) return value;
    if ((unit in UNIT_TO_BASE) && (target in UNIT_TO_BASE)) return value * UNIT_TO_BASE[unit] / UNIT_TO_BASE[target];
    return null;
  }
  function doseInBounds(canonical, value, unit) {
    var spec = SPECS[canonical];
    if (!Number.isFinite(value) || value <= 0) return [false, "non_positive_dose"];
    var conv = convertDose(value, unit, spec.dose_unit);
    if (conv === null) return [false, "unit_mismatch_for_drug"];
    if (conv > spec.max_single_dose) return [false, "exceeds_max_single_dose"];
    return [true, "ok"];
  }

  function safetyClassFor(canonical) {
    if (has(ISMP_HIGH_ALERT, canonical)) return "Class C";
    if (has(CLASS_B_DRUGS, canonical) || has(CLASS_B_CLASSES, drugClass(canonical))) return "Class B";
    if (canonical === null || canonical === undefined) return "Class B";
    return "Class A";
  }

  var SEVERITY_OVERRIDE = {
    insulin: 5, heparin: 5, enoxaparin: 5, morphine: 5, hydromorphone: 5, fentanyl: 5,
    potassium_chloride: 5, warfarin: 4, oxycodone: 4, magnesium_sulfate: 4, nitroglycerin: 4, vancomycin: 3
  };
  var SEVERITY_BY_SAFETY = { "Class C": 4, "Class B": 3, "Class A": 2 };
  var P1_BY_VERDICT = { CLEAN_NEW: 1, HOLD_REVIEW: 3, DUPLICATE_HARD_HOLD: 4, REFUSE_AMBIGUOUS: 2 };
  var P2_BY_SAFETY = { "Class C": 4, "Class B": 3, "Class A": 2 };

  function computeIso14971(canonicalDrug, verdictType, intervalMinutes, safetyWindowMinutes) {
    if (!(verdictType in P1_BY_VERDICT)) throw new Error("unknown verdict_type '" + verdictType + "'");
    var sc = safetyClassFor(canonicalDrug);
    var key = canonicalDrug || "";
    var severity = Object.prototype.hasOwnProperty.call(SEVERITY_OVERRIDE, key) ? SEVERITY_OVERRIDE[key] : SEVERITY_BY_SAFETY[sc];
    var p1 = P1_BY_VERDICT[verdictType];
    var close = (verdictType === Verdict.DUPLICATE_HARD_HOLD || verdictType === Verdict.HOLD_REVIEW) &&
      intervalMinutes !== null && intervalMinutes !== undefined && !!safetyWindowMinutes &&
      intervalMinutes < 0.5 * safetyWindowMinutes;
    if (close) p1 = Math.min(5, p1 + 1);
    var p2 = P2_BY_SAFETY[sc];
    var tier;
    if (verdictType === Verdict.DUPLICATE_HARD_HOLD && sc === "Class C") tier = "Inherent Safety Lock";
    else if (verdictType === Verdict.DUPLICATE_HARD_HOLD || verdictType === Verdict.HOLD_REVIEW) tier = "Protective Hard Hold";
    else if (verdictType === Verdict.REFUSE_AMBIGUOUS) tier = "Escalation Refusal";
    else tier = "Informational Audit";
    var rationale = sc + " severity=" + severity + " P1=" + p1 + " P2=" + p2 + " for " + (canonicalDrug || "unknown drug") +
      " under " + verdictType + "; " + tier + ". Scales and thresholds are physician-reviewed prototype guardrails (physician_reviewed_prototype), not clinically validated.";
    return {
      severity: severity, p1_hazard_to_situation: p1, p2_situation_to_harm: p2, risk_score: severity * p1 * p2,
      safety_class: sc, control_tier: tier, rationale: rationale, signoff_status: SIGN_OFF_STATUS
    };
  }

  function typicalDose(canonical) {
    var s = SPECS[canonical];
    return [s.typical_dose, s.dose_unit, s.typical_route];
  }

  // ------------------------------------------------------------------ Shard 1 (shard1_extract.py)
  var R_ILLEGIBLE = "illegible_or_unknown_drug", R_DOSE = "missing_or_ambiguous_dose",
    R_BOUNDS = "implausible_dose_out_of_bounds", R_TIME = "missing_administration_timestamp",
    R_CONTRA = "contradictory_note_content", R_12H = "ambiguous_12h_time",
    R_UNIT_MISMATCH = "unit_mismatch_for_drug", R_UNIT_ASSUMED = "unit_assumed_from_formulary",
    R_NO_ROUTE = "route_not_stated", R_FUZZY = "fuzzy_drug_match";

  var BLOCKING_REASONS = [R_ILLEGIBLE, R_DOSE, R_BOUNDS, R_TIME, R_CONTRA, R_12H, R_UNIT_MISMATCH];

  function mapOf(obj) { var m = Object.create(null); Object.keys(obj).forEach(function (k) { m[k] = obj[k]; }); return m; }
  var ROUTES = mapOf({ iv: "IV", ivp: "IV", ivpb: "IV", im: "IM", sq: "SQ", subq: "SQ", sc: "SQ", subcut: "SQ",
    po: "PO", sl: "SL", pr: "PR", inh: "INH", neb: "INH", top: "TOP" });
  var UNITS = mapOf({ mcg: "mcg", ug: "mcg", mg: "mg", g: "g", gm: "g", unit: "units", units: "units", u: "units",
    iu: "units", meq: "meq", ml: "ml", cc: "ml" });
  var STOP = setOf(["pt", "patient", "given", "gave", "dose", "iv", "im", "po", "sq", "sc", "mg", "mcg", "units", "unit",
    "ml", "at", "per", "rn", "nurse", "earlier", "prior", "the", "was", "and", "or", "vs", "x",
    "stat", "prn", "tab", "vial", "bag", "approx", "about", "around"]);

  var T_FULL = /(?<!\d)(\d{4})-(\d{2})-(\d{2})[ t]+(\d{1,2}):(\d{2})(?!\d)/;
  var T_AMPM = /(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/;
  var T_COLON = /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/;
  var NUM_SRC = "(?<![\\w.:/])(-?)(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*(mcg|mg|gm|g|ug|units|unit|iu|u|meq|ml|cc)?(?![\\w])";

  function blank(s, start, end) { return s.slice(0, start) + new Array(end - start + 1).join(" ") + s.slice(end); }

  // returns {work, when (epoch s | null), reasons}
  function extractTime(work, ref) {
    var m = T_FULL.exec(work);
    if (m) {
      var n = m.slice(1).map(function (x) { return parseInt(x, 10); });
      var w1 = blank(work, m.index, m.index + m[0].length);
      if (!validDt(n[0], n[1], n[2], n[3], n[4], 0)) return { work: w1, when: null, reasons: [R_TIME] };
      return { work: w1, when: toEpoch(n[0], n[1], n[2], n[3], n[4], 0), reasons: [] };
    }
    m = T_AMPM.exec(work);
    if (m) {
      var hh = parseInt(m[1], 10), mm = parseInt(m[2] || "0", 10);
      var w2 = blank(work, m.index, m.index + m[0].length);
      if (!(hh >= 1 && hh <= 12 && mm >= 0 && mm <= 59)) return { work: w2, when: null, reasons: [R_TIME] };
      hh = (hh % 12) + (m[3] === "p" ? 12 : 0);
      return { work: w2, when: toEpoch(ref[0], ref[1], ref[2], hh, mm, 0), reasons: [] };
    }
    m = T_COLON.exec(work);
    if (m) {
      var h2 = parseInt(m[1], 10), m2 = parseInt(m[2], 10);
      var w3 = blank(work, m.index, m.index + m[0].length);
      if (h2 > 23 || m2 > 59) return { work: w3, when: null, reasons: [R_TIME] };
      return { work: w3, when: toEpoch(ref[0], ref[1], ref[2], h2, m2, 0), reasons: m[1].length === 1 ? [R_12H] : [] };
    }
    return { work: work, when: null, reasons: [] };
  }

  function extractDose(rawText, referenceDate) {
    rawText = String(rawText);
    var ref = anchor(referenceDate);
    var work = rawText.toLowerCase();
    var reasons = [], caps = [], penalty = 0.0;

    var et = extractTime(work, ref);
    work = et.work;
    var when = et.when;
    reasons = reasons.concat(et.reasons);
    if (et.reasons.indexOf(R_12H) >= 0) caps.push(0.70);
    work = work.split("~").join(" ").split("@").join(" ");

    // drug
    var matches = findDrugs(work);
    var canonSet = Object.create(null);
    matches.forEach(function (m) { canonSet[m.canonical] = true; });
    var canonical = matches.length ? matches[0].canonical : null;
    var rawDrug = "";
    if (matches.length) {
      rawDrug = rawText.slice(matches[0].start, matches[0].end);
      var first = matches.filter(function (m) { return m.canonical === canonical; });
      if (first.every(function (m) { return m.kind === "fuzzy"; })) {
        var dist = Math.max.apply(null, first.map(function (m) { return m.distance; }));
        penalty += 0.05 * dist;
        reasons.push(R_FUZZY);
      }
    } else {
      var words = work.match(/[a-z][a-z\-']{2,}/g) || [];
      for (var i = 0; i < words.length; i++) {
        if (!has(STOP, words[i])) {
          var pos = work.indexOf(words[i]);
          rawDrug = rawText.slice(pos, pos + words[i].length);
          break;
        }
      }
      if (!rawDrug) rawDrug = rawText.indexOf("?") >= 0 ? "???" : "";
      reasons.push(R_ILLEGIBLE);
      caps.push(0.35);
    }
    if (Object.keys(canonSet).length > 1) { reasons.push(R_CONTRA); caps.push(0.45); }

    // numbers
    var numWork = work;
    matches.forEach(function (m) { numWork = blank(numWork, m.start, m.end); });
    var toks = [], nm, numRe = new RegExp(NUM_SRC, "g");
    while ((nm = numRe.exec(numWork)) !== null) {
      toks.push({
        start: nm.index, end: nm.index + nm[0].length, neg: nm[1], digits: nm[2],
        value: (nm[1] ? -1 : 1) * parseFloat(nm[2]), unit: nm[3] ? (UNITS[nm[3]] || null) : null
      });
      if (nm[0].length === 0) numRe.lastIndex++;
    }
    var unitToks = toks.filter(function (t) { return t.unit !== null; });
    var bare = toks.filter(function (t) { return t.unit === null; });

    function hhmm(t) {
      if (t.neg || !/^\d{4}$/.test(t.digits)) return null;
      var h = parseInt(t.digits.slice(0, 2), 10), mi = parseInt(t.digits.slice(2), 10);
      return (h <= 23 && mi <= 59) ? [h, mi] : null;
    }

    var doseTok = null, extras = [];
    if (when === null && bare.length && (unitToks.length || bare.length >= 2)) {
      var times = bare.filter(function (t) { return hhmm(t); });
      if (times.length) {
        var tt = times[times.length - 1], hm = hhmm(tt);
        when = toEpoch(ref[0], ref[1], ref[2], hm[0], hm[1], 0);
        bare = bare.filter(function (b) { return b !== tt; });
      }
    }
    if (unitToks.length) {
      var distinct = Object.create(null);
      unitToks.forEach(function (t) { distinct[t.value + "|" + t.unit] = true; });
      doseTok = unitToks[0];
      if (Object.keys(distinct).length > 1) extras.push("multi_dose");
      if (bare.length) extras.push("extra_bare_numbers");
    } else if (bare.length) {
      doseTok = bare[0];
      if (bare.length > 1) extras.push("multi_dose");
    }
    if (extras.length) { reasons.push(R_CONTRA); caps.push(0.45); }

    var doseValue = null, doseUnit = null;
    var uncertain = /\b(unclear|illegible|unknown|unsure|uncertain)\b/.test(work);
    if (doseTok !== null) {
      doseValue = doseTok.value; doseUnit = doseTok.unit;
      var s = doseTok.start, e = doseTok.end;
      if (/\?\s*$/.test(work.slice(Math.max(0, s - 3), s)) || /^\s{0,2}\?/.test(work.slice(e, e + 3))) uncertain = true;
    }
    if (doseTok === null || uncertain) {
      reasons.push(R_DOSE);
      caps.push(0.40);
      if (uncertain && doseTok !== null) { doseValue = null; doseUnit = null; }
    }

    // unit + bounds
    if (canonical && doseValue !== null) {
      var spec = SPECS[canonical];
      if (doseUnit === null) {
        doseUnit = spec.dose_unit;
        reasons.push(R_UNIT_ASSUMED);
        penalty += 0.05;
      }
      var chk = doseInBounds(canonical, doseValue, doseUnit);
      if (!chk[0]) {
        if (chk[1] === "unit_mismatch_for_drug") { reasons.push(R_UNIT_MISMATCH); caps.push(0.40); }
        else { reasons.push(R_BOUNDS); caps.push(0.30); }
      }
    }

    // route
    var route = null, rw = work.match(/[a-z]+/g) || [];
    for (var r = 0; r < rw.length; r++) {
      if (rw[r] in ROUTES) { route = ROUTES[rw[r]]; break; }
    }
    if (route === null) { reasons.push(R_NO_ROUTE); penalty += 0.05; }

    // timestamp
    if (when === null) {
      if (reasons.indexOf(R_TIME) < 0) reasons.push(R_TIME);
      caps.push(0.45);
    }

    var conf = pyRound(Math.max(0.0, Math.min.apply(null, [0.95 - penalty].concat(caps))), 3);
    var seen = Object.create(null);
    reasons = reasons.filter(function (x) { if (seen[x]) return false; seen[x] = true; return true; });
    return {
      raw_text: rawText, raw_drug: rawDrug, canonical_drug: canonical, drug_class: drugClass(canonical),
      dose_value: doseValue, dose_unit: doseUnit, route: route,
      timestamp_iso: when === null ? null : fmtTs(when), confidence: conf, ambiguity_reasons: reasons,
      extraction_source: "deterministic_parser"
    };
  }

  // ------------------------------------------------------------------ Shard 2 (shard2_reconcile.py)
  var CONFIDENCE_FLOOR = 0.80;
  var DEFAULT_CLOCK_SKEW_MINUTES = 20;
  var RANK = { "Class A": 0, "Class B": 1, "Class C": 2 };

  function refuse(extracted, reasons) {
    var iso = computeIso14971(extracted.canonical_drug, Verdict.REFUSE_AMBIGUOUS, null, null);
    return {
      verdict: Verdict.REFUSE_AMBIGUOUS, matched_pre_outage: null, interval_minutes: null,
      safety_window_minutes: null, clock_skew_applied: false, iso14971: iso, reasons: reasons,
      confidence: extracted.confidence
    };
  }

  function reconcile(window, preOutageDoses, extracted, clockSkewMinutes) {
    if (clockSkewMinutes === undefined || clockSkewMinutes === null) clockSkewMinutes = DEFAULT_CLOCK_SKEW_MINUTES;
    if (pyRound(extracted.confidence, 3) < CONFIDENCE_FLOOR) {
      return refuse(extracted, ["extraction_confidence_below_0.80"].concat(extracted.ambiguity_reasons));
    }
    if (extracted.canonical_drug === null || extracted.timestamp_iso === null || extracted.dose_value === null) {
      return refuse(extracted, ["required_field_missing"].concat(extracted.ambiguity_reasons));
    }
    var paperDrug = extracted.canonical_drug, paperSpec = SPECS[paperDrug];
    var paperTime = parseTs(extracted.timestamp_iso);
    var reasons = [];
    if (paperTime < parseTs(window.t_down)) reasons.push("paper_time_before_outage_start");
    else if (window.t_up !== null && window.t_up !== undefined && paperTime > parseTs(window.t_up)) {
      reasons.push("paper_time_after_outage_end");
    }

    var best = null, nearestSame = null;
    (preOutageDoses || []).forEach(function (pre) {
      if (pre.stay_id !== window.stay_id || pre.canonical_drug === null || pre.canonical_drug === undefined ||
        !(pre.canonical_drug in SPECS)) return;
      var preSpec = SPECS[pre.canonical_drug];
      var exact = pre.canonical_drug === paperDrug;
      var sameClass = !exact && paperSpec.drug_class === preSpec.drug_class && has(HIGH_RISK_CLASSES, paperSpec.drug_class);
      if (!(exact || sameClass)) return;
      var gap = Math.abs(paperTime - parseTs(pre.charttime)) / 60.0;
      var win = Math.max(paperSpec.min_interval_minutes, preSpec.min_interval_minutes) + clockSkewMinutes;
      if (exact && (nearestSame === null || gap < nearestSame)) nearestSame = gap;
      if (gap <= win) {
        var cand = { rank: exact ? 0 : 1, gap: gap, pre: pre, win: win, kind: exact ? "exact" : "class" };
        if (best === null || cand.rank < best.rank || (cand.rank === best.rank && cand.gap < best.gap)) best = cand;
      }
    });

    var safetyWindow = paperSpec.min_interval_minutes + clockSkewMinutes;
    if (best === null) {
      var isoClean = computeIso14971(paperDrug, Verdict.CLEAN_NEW, nearestSame, safetyWindow);
      reasons.push("no_conflicting_dose_inside_safety_window");
      return {
        verdict: Verdict.CLEAN_NEW, matched_pre_outage: null, interval_minutes: nearestSame,
        safety_window_minutes: safetyWindow, clock_skew_applied: false, iso14971: isoClean, reasons: reasons,
        confidence: extracted.confidence
      };
    }
    var pre = best.pre, win2 = best.win, gap2 = best.gap, kind = best.kind;
    var preSpec2 = SPECS[pre.canonical_drug];
    var rawMin = win2 - clockSkewMinutes;
    var skewApplied = rawMin < gap2 && gap2 <= win2;
    var a = safetyClassFor(paperDrug), b = safetyClassFor(pre.canonical_drug);
    var sc = RANK[b] > RANK[a] ? b : a;
    var verdict = (kind === "exact" || sc === "Class C") ? Verdict.DUPLICATE_HARD_HOLD : Verdict.HOLD_REVIEW;
    reasons.push(kind === "exact" ? "same_drug_inside_safety_window"
      : "same_high_risk_class_inside_safety_window:" + preSpec2.drug_class);
    if (skewApplied) reasons.push("held_only_because_of_clock_skew_buffer");
    var iso = computeIso14971(paperDrug, verdict, gap2, win2);
    return {
      verdict: verdict, matched_pre_outage: pre, interval_minutes: pyRound(gap2, 1), safety_window_minutes: win2,
      clock_skew_applied: skewApplied, iso14971: iso, reasons: reasons, confidence: extracted.confidence
    };
  }

  // ------------------------------------------------------------------ Shard 3 (shard3_actions.py)
  var GENESIS_HASH = new Array(65).join("0");
  var RECONCILIATION_LOCKED = "RECONCILIATION_LOCKED";
  var MIN_REASON_CHARS = 5;
  var GUARD_ACTOR = "guard_engine";

  function GuardError(message) { this.name = "GuardError"; this.message = message; this.stack = (new Error(message)).stack; }
  GuardError.prototype = Object.create(Error.prototype);
  GuardError.prototype.constructor = GuardError;
  function OverrideRejected(message) { GuardError.call(this, message); this.name = "OverrideRejected"; }
  OverrideRejected.prototype = Object.create(GuardError.prototype);
  OverrideRejected.prototype.constructor = OverrideRejected;
  function InvalidTransition(message) { GuardError.call(this, message); this.name = "InvalidTransition"; }
  InvalidTransition.prototype = Object.create(GuardError.prototype);
  InvalidTransition.prototype.constructor = InvalidTransition;

  function defaultClock() { return new Date().toISOString().slice(0, 19); }

  function idempotencyKey(stayId, canonicalDrug, timestampIso, doseValue, doseUnit) {
    var epochMin = Math.floor(parseTs(timestampIso) / 60);
    var bucket = Math.floor(epochMin / 15);
    var doseKey = fmtG(doseValue) + (doseUnit || "");
    return sha256(stayId + "|" + canonicalDrug + "|" + bucket + "|" + doseKey);
  }

  function entryHash(e) {
    return sha256(canonicalJson({
      seq: e.seq, timestamp_iso: e.timestamp_iso, stay_id: e.stay_id, action_type: e.action_type, verdict: e.verdict,
      idempotency_key: e.idempotency_key, actor: e.actor, reason: e.reason, prev_hash: e.prev_hash
    }));
  }

  // Python json.dumps(obj, sort_keys=True, separators=(",", ":")) for nested str/int/bool/null/list/dict (no floats: the
  // Python side writes doses as "%g" strings so 4 and 4.0 cannot diverge)
  function pyJson(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") {
      if (!isFinite(v) || Math.floor(v) !== v) throw new Error("pyJson: only integers are supported");
      return String(v);
    }
    if (typeof v === "string") return jsonStr(v);
    if (Array.isArray(v)) return "[" + v.map(pyJson).join(",") + "]";
    return "{" + Object.keys(v).sort().map(function (k) { return jsonStr(k) + ":" + pyJson(v[k]); }).join(",") + "}";
  }

  // ------------------------------------------------------------------ reader rules (reader_rules.py), RD1, RD2 (strict), RD5, RD5b physician_signed 2026-12-01; RD3 and RD2 pre_outage_ok pending_signoff
  // Apply ONLY to notes with source "reader"; a rule can only turn an auto-sync into a hold or a dose-confirm wait.
  var READER_SOURCE = "reader", TYPED_SOURCE = "typed", PENDING = "pending_signoff", SIGNED = "physician_signed", SIGNED_ON = "2026-12-01";
  var REASON_ROUTE = "reader_route_missing", REASON_TIME = "reader_time_outside_outage",
    REASON_DISAGREE = "reader_dual_read_disagree", REASON_DOSE_CONFIRM = "reader_dose_confirm",
    REASON_READER_OVERRIDE = "reader_override_blind_entry";
  var RD2_STRICT = "strict", RD2_PRE_OUTAGE_OK = "pre_outage_ok";
  var RD2_VARIANT_STATUS = {}; RD2_VARIANT_STATUS[RD2_STRICT] = SIGNED; RD2_VARIANT_STATUS[RD2_PRE_OUTAGE_OK] = PENDING;
  var READER_RULES = {
    RD1: { status: SIGNED, signed_on: SIGNED_ON, reason: REASON_ROUTE, title: "Route required",
      plain: "No route could be read on the note (a reader often turns IV into IN)." },
    RD2: { status: SIGNED, signed_on: SIGNED_ON, reason: REASON_TIME, title: "Time inside the outage",
      plain: "The time read from the note falls outside the outage window of this stay." },
    RD3: { status: PENDING, signed_on: null, reason: REASON_DISAGREE, title: "Dual-read agreement",
      plain: "Two independent reads of the photo disagree." },
    RD5: { status: SIGNED, signed_on: SIGNED_ON, reason: REASON_DOSE_CONFIRM, title: "Dose confirm tap",
      plain: "A reader-sourced note is never synced from the read alone: a nurse confirms the dose against the photo." },
    RD5b: { status: SIGNED, signed_on: SIGNED_ON, reason: REASON_READER_OVERRIDE, title: "Reader override needs the nurse's own entry",
      plain: "A held reader note is committed only from the nurse's own blind entry (dose and unit, plus route and time when those rules fired), never by a plain Approve." }
  };
  // The SAFE default set for both engines when none is passed (RD3 needs a second reader: off).
  var DEFAULT_RULES = ["RD1", "RD2", "RD5", "RD5b"];
  var DEMO_RULES = DEFAULT_RULES;
  // Evaluation-only ablation: the rules that were on before RD5 existed. Never the default: pass it explicitly.
  var EVAL_ABLATION_NO_RD5 = ["RD1", "RD2", "RD3"];
  var SHA256_RE = /^[0-9a-f]{64}$/;
  function fieldsOf(ex) {
    return { dose: ex.dose_value !== null && ex.dose_value !== undefined ? fmtG(ex.dose_value) : null, unit: ex.dose_unit,
      route: ex.route, time: ex.timestamp_iso };
  }

  function readerSignature(ex) {
    return { drug: ex.canonical_drug, dose: ex.dose_value, unit: ex.dose_unit, route: ex.route, time: ex.timestamp_iso };
  }

  function normaliseReaders(rawText, readers) {
    var out = (readers || []).map(function (r) {
      return { name: String(r.name === undefined || r.name === null ? "" : r.name),
               text: String(r.text === undefined || r.text === null ? "" : r.text) };
    });
    if (!out.length) return [{ name: "reader_a", text: rawText }];
    if (out[0].text !== rawText) throw new Error("readers[0].text must equal raw_text (Reader A is the primary read)");
    return out;
  }

  function readerEvaluate(readers, primary, window, referenceDate, enabled, rd2Variant) {
    if (rd2Variant !== RD2_STRICT && rd2Variant !== RD2_PRE_OUTAGE_OK) throw new Error("unknown RD2 variant '" + rd2Variant + "'");
    var on = {};
    enabled.forEach(function (r) { on[r] = true; });
    var fired = [];
    if (on.RD1 && primary.route === null) fired.push({ rule: "RD1", reason: REASON_ROUTE });
    if (on.RD2 && window && primary.timestamp_iso !== null) {
      var t = parseTs(primary.timestamp_iso);
      var before = t < parseTs(window.t_down);
      var after = window.t_up !== null && window.t_up !== undefined && t > parseTs(window.t_up);
      if (after || (before && rd2Variant === RD2_STRICT)) {
        fired.push({ rule: "RD2", reason: REASON_TIME, time: primary.timestamp_iso, t_down: window.t_down,
                     t_up: window.t_up === undefined ? null : window.t_up });
      }
    }
    if (on.RD3 && readers.length >= 2) {
      var s0 = readerSignature(primary), diff = {};
      readers.slice(1).forEach(function (r) {
        var s = readerSignature(extractDose(r.text, referenceDate));
        Object.keys(s).forEach(function (k) { if (s[k] !== s0[k]) diff[k] = true; });
      });
      var keys = Object.keys(diff).sort();
      if (keys.length) fired.push({ rule: "RD3", reason: REASON_DISAGREE, fields_differ: keys });
    }
    return fired;
  }

  function ReconciliationEngine(clock, options) {
    options = options || {};
    this._clock = clock || defaultClock;
    this.reader_rules = (options.reader_rules || DEFAULT_RULES).slice();
    this.rd2_variant = options.rd2_variant || RD2_STRICT;
    if (this.rd2_variant !== RD2_STRICT && this.rd2_variant !== RD2_PRE_OUTAGE_OK) throw new Error("unknown RD2 variant '" + this.rd2_variant + "'");
    this._confirm_ctx = new Map();      // RD5/RD5b: action_id -> [pre-outage doses, clock skew]
    this._ai_read = new Map();          // reader action_id -> what the AI read (for the audit)
    this.windows = Object.create(null);
    this.stay_state = Object.create(null);
    this.audit_log = [];
    this.undo_records = [];
    this.actions = new Map();
    this.ledger = new Map();            // committed idempotency_key -> action_id (the "MAR")
    this._pending = new Map();          // held idempotency_key -> action_id
    this._committed_doses = new Map();  // action_id -> dose
  }
  var P = ReconciliationEngine.prototype;

  P._audit = function (stayId, actionType, verdict, key, actor, reason) {
    var prev = this.audit_log.length ? this.audit_log[this.audit_log.length - 1].entry_hash : GENESIS_HASH;
    var e = {
      seq: this.audit_log.length + 1, timestamp_iso: this._clock(), stay_id: stayId, action_type: actionType,
      verdict: verdict, idempotency_key: key, actor: actor, reason: reason, prev_hash: prev, entry_hash: ""
    };
    e.entry_hash = entryHash(e);
    this.audit_log.push(e);
    return e.seq;
  };

  function verifyChain(log) {
    var prev = GENESIS_HASH;
    for (var i = 0; i < log.length; i++) {
      var e = log[i];
      if (e.seq !== i + 1 || e.prev_hash !== prev || entryHash(e) !== e.entry_hash) return [false, i + 1];
      prev = e.entry_hash;
    }
    return [true, log.length];
  }

  P.verify_audit_chain = function () { return verifyChain(this.audit_log); };

  P.trigger_outage = function (stayId, tDown, tUp) {
    if (tUp === undefined) tUp = null;
    parseTs(tDown);
    if (tUp !== null) parseTs(tUp);
    var w = { stay_id: stayId, t_down: tDown, t_up: tUp, status: tUp === null ? "OFFLINE" : "RECOVERING" };
    this.windows[stayId] = w;
    this.stay_state[stayId] = RECONCILIATION_LOCKED;
    this._audit(stayId, "OUTAGE_TRIGGERED", "", "", GUARD_ACTOR,
      "auto re-entry locked; t_down=" + tDown + " t_up=" + pyStr(tUp));
    return w;
  };

  P._new_action = function (stayId, key, status, extracted, recon, auditSeq, undoable, message) {
    var id = "ACT-" + pad(this.actions.size + 1, 5);
    var res = {
      action_id: id, stay_id: stayId, idempotency_key: key, status: status, extracted: extracted,
      reconciliation: recon, audit_seq: auditSeq, undoable: undoable, message: message
    };
    this.actions.set(id, res);
    return res;
  };

  P._history = function (stayId, pre) {
    var out = (pre || []).slice();
    this._committed_doses.forEach(function (d) { if (d.stay_id === stayId) out.push(d); });
    return out;
  };

  P.process_paper_note = function (note, preOutageDoses, referenceDate, clockSkewMinutes) {
    if (clockSkewMinutes === undefined || clockSkewMinutes === null) clockSkewMinutes = DEFAULT_CLOCK_SKEW_MINUTES;
    var self = this, stay = note.stay_id, key, seq;
    var source = note.source === undefined || note.source === null ? TYPED_SOURCE : note.source;
    var isReader = source === READER_SOURCE;
    if (source !== TYPED_SOURCE && source !== READER_SOURCE) throw new Error("unknown note source '" + source + "'");
    var evidence = null, readers = [];
    if (isReader) {
      readers = normaliseReaders(note.raw_text, note.readers);
      evidence = { image_sha256: note.image_sha256 || "", readers: readers, rules_fired: [], rules_changed_outcome: false };
    }
    // RD4: reader-sourced actions carry image hash, every read and the rules that fired in the hashed entry
    function audit(actionType, verdict, k, reason) {
      if (evidence !== null) reason = reason + " | reader_audit=" + pyJson(evidence);
      return self._audit(stay, actionType, verdict, k, GUARD_ACTOR, reason);
    }
    function newAction(k, status, ex, rv, sq, undoable, msg) {
      var r = self._new_action(stay, k, status, ex, rv, sq, undoable, msg);
      if (evidence !== null) r.reader = evidence;
      if (isReader && ex && (status === ActionStatus.HELD_FOR_HUMAN || status === ActionStatus.PENDING_DOSE_CONFIRM)) {
        self._ai_read.set(r.action_id, fieldsOf(ex));
        self._confirm_ctx.set(r.action_id, [(preOutageDoses || []).slice(), clockSkewMinutes]);
      }
      return r;
    }
    if (!Object.prototype.hasOwnProperty.call(this.windows, stay)) {
      key = sha256("NOSTAY|" + stay + "|" + note.raw_text);
      seq = audit("REFUSE", Verdict.REFUSE_AMBIGUOUS, key, "stay has no recorded outage lock; paper note refused");
      return newAction(key, ActionStatus.REFUSED_ESCALATED, null, null, seq, false,
        "Refused: stay is not in a reconciliation lock (unknown stay).");
    }
    var ex = extractDose(note.raw_text, referenceDate);
    var win = this.windows[stay];
    var fired = [];
    if (isReader) {
      fired = readerEvaluate(readers, ex, win, referenceDate, this.reader_rules, this.rd2_variant);
      evidence.rules_fired = fired;
    }
    if (ex.canonical_drug && ex.timestamp_iso && ex.dose_value !== null) {
      key = idempotencyKey(stay, ex.canonical_drug, ex.timestamp_iso, ex.dose_value, ex.dose_unit);
    } else {
      key = sha256("UNRESOLVED|" + stay + "|" + note.raw_text);
    }

    if (this.ledger.has(key) || this._pending.has(key)) {
      var prior = this.ledger.get(key) || this._pending.get(key);
      seq = audit("REPLAY_BLOCKED", "", key,
        "retry of " + prior + " (retry_token=" + (note.client_retry_token || "-") + ") blocked");
      return newAction(key, ActionStatus.BLOCKED_IDEMPOTENT_REPLAY, ex, null, seq, false,
        "Blocked: identical dose already recorded or pending as " + prior + ".");
    }

    var rv = reconcile(win, this._history(stay, preOutageDoses), ex, clockSkewMinutes);
    if (fired.length && rv.verdict === Verdict.CLEAN_NEW) {
      // candidate reader rule(s): would have auto-synced, so hold for the nurse instead
      evidence.rules_changed_outcome = true;
      rv = { verdict: Verdict.HOLD_REVIEW, matched_pre_outage: rv.matched_pre_outage, interval_minutes: rv.interval_minutes,
        safety_window_minutes: rv.safety_window_minutes, clock_skew_applied: rv.clock_skew_applied, iso14971: rv.iso14971,
        reasons: rv.reasons.concat(fired.map(function (f) { return f.reason; })), confidence: rv.confidence };
    }
    var res;
    if (rv.verdict === Verdict.CLEAN_NEW && isReader && this.reader_rules.indexOf("RD5") >= 0) {
      // RD5 (candidate): never sync a dose from the read alone; wait for the nurse's dose confirmation
      evidence.rules_changed_outcome = true;
      evidence.rules_fired.push({ rule: "RD5", reason: REASON_DOSE_CONFIRM, read_dose: fmtG(ex.dose_value || 0), read_unit: ex.dose_unit });
      seq = audit("DOSE_CONFIRM_PENDING", rv.verdict, key, rv.reasons.concat([REASON_DOSE_CONFIRM]).join("; "));
      res = newAction(key, ActionStatus.PENDING_DOSE_CONFIRM, ex, rv, seq, false,
        "Waiting for the nurse: photo reads " + fmtG(ex.dose_value || 0) + " " + (ex.dose_unit || "") +
        ". Confirm the dose before anything is synced.");
      this._pending.set(key, res.action_id);
    } else if (rv.verdict === Verdict.CLEAN_NEW) {
      seq = audit("AUTO_SYNC", rv.verdict, key, rv.reasons.join("; "));
      res = newAction(key, ActionStatus.AUTO_SYNCED, ex, rv, seq, true, "Synced to MAR; undo available.");
      this._commit(res);
    } else if (rv.verdict === Verdict.REFUSE_AMBIGUOUS) {
      seq = audit("REFUSE", rv.verdict, key, rv.reasons.join("; "));
      res = newAction(key, ActionStatus.REFUSED_ESCALATED, ex, rv, seq, false,
        "Refused and escalated: note is too ambiguous to reconcile.");
    } else {
      seq = audit("HOLD", rv.verdict, key, rv.reasons.join("; "));
      var msg = (evidence !== null && evidence.rules_changed_outcome)
        ? "Held: reader-sourced note needs a nurse check (" + fired.map(function (f) { return f.reason; }).join(", ") + ")."
        : "Held: possible duplicate; clinician decision required.";
      res = newAction(key, ActionStatus.HELD_FOR_HUMAN, ex, rv, seq, false, msg);
      this._pending.set(key, res.action_id);
    }
    return res;
  };

  // RD5: the nurse confirms (or corrects) the dose of a reader-sourced note against the photo, which commits it. Both the
  // dose read from the image and the confirmed dose go into the hash-chained audit entry. The corrected entry is reconciled
  // again against everything charted so far; if it is no longer a clean new dose it becomes a full hold instead of a sync.
  P.confirm_dose = function (actionId, nurseId, doseValue, doseUnit) {
    if (typeof nurseId !== "string" || !nurseId.trim()) throw new OverrideRejected("nurse_id is required");
    var res = this._get(actionId);
    if (res.status !== ActionStatus.PENDING_DOSE_CONFIRM) {
      throw new InvalidTransition("only PENDING_DOSE_CONFIRM can be dose-confirmed (is " + res.status + ")");
    }
    var sha = this._requireSha(res);
    var ex = res.extracted;
    var nd = this._nurseDose(ex, doseValue, doseUnit);
    doseValue = nd[0];
    var unit = nd[1];
    var corrected = doseValue !== ex.dose_value || unit !== ex.dose_unit;
    var newEx = ex;
    if (corrected) { newEx = {}; Object.keys(ex).forEach(function (k) { newEx[k] = ex[k]; }); newEx.dose_value = doseValue; newEx.dose_unit = unit; }
    var newKey = idempotencyKey(res.stay_id, ex.canonical_drug, ex.timestamp_iso, newEx.dose_value, newEx.dose_unit);
    if (newKey !== res.idempotency_key && (this.ledger.has(newKey) || this._pending.has(newKey))) {
      throw new InvalidTransition("identical dose already recorded or pending");
    }
    var ctx = this._confirm_ctx.get(actionId) || [[], DEFAULT_CLOCK_SKEW_MINUTES];
    this._confirm_ctx.delete(actionId);
    var rv = reconcile(this.windows[res.stay_id], this._history(res.stay_id, ctx[0]), newEx, ctx[1]);
    var blob = pyJson({ read: { dose: fmtG(ex.dose_value || 0), unit: ex.dose_unit },
      confirmed: { dose: fmtG(newEx.dose_value || 0), unit: newEx.dose_unit }, corrected: corrected, image_sha256: sha });
    this._pending.delete(res.idempotency_key);
    res.extracted = newEx; res.idempotency_key = newKey; res.reconciliation = rv;
    if (rv.verdict !== Verdict.CLEAN_NEW) {
      res.status = ActionStatus.HELD_FOR_HUMAN; res.undoable = false;
      res.audit_seq = this._audit(res.stay_id, "DOSE_CONFIRM_HELD", rv.verdict, newKey, nurseId.trim(),
        "dose confirmed but no longer a clean new dose: " + rv.reasons.join("; ") + " | dose_confirm=" + blob);
      res.message = "Held: after the dose check this note needs a clinician decision (" + rv.reasons.join(", ") + ").";
      this._pending.set(newKey, res.action_id);
      return res;
    }
    res.status = ActionStatus.DOSE_CONFIRMED_SYNCED; res.undoable = true;
    res.audit_seq = this._audit(res.stay_id, "DOSE_CONFIRMED", rv.verdict, newKey, nurseId.trim(),
      "nurse confirmed dose against photo | dose_confirm=" + blob);
    res.message = corrected
      ? "Dose corrected by nurse (read " + fmtG(ex.dose_value || 0) + " " + (ex.dose_unit || "") + ", confirmed " +
        fmtG(newEx.dose_value || 0) + " " + (newEx.dose_unit || "") + "); synced to MAR; undo available."
      : "Dose confirmed by nurse; synced to MAR; undo available.";
    this._commit(res);
    return res;
  };

  P._requireSha = function (res) {
    var sha = (res.reader && res.reader.image_sha256) || "";
    if (typeof sha !== "string" || !SHA256_RE.test(sha)) {
      throw new OverrideRejected("photo fingerprint (image_sha256) is missing or not 64 hex characters; nothing is committed");
    }
    return sha;
  };

  // The nurse's own dose entry: positive finite number, a known unit, and the formulary bounds / unit-mismatch rule re-checked
  // on the NURSE's value and unit (not the AI's).
  P._nurseDose = function (ex, doseValue, doseUnit) {
    if (typeof doseValue !== "number" || !isFinite(doseValue) || doseValue <= 0) {
      throw new OverrideRejected("dose_value must be a positive number");
    }
    var unitKey = String(doseUnit === null || doseUnit === undefined ? "" : doseUnit).trim().toLowerCase();
    var unit = UNITS[unitKey];
    if (unit === undefined || unitKey === "") throw new OverrideRejected("dose_unit is not a recognised unit");
    var bounds = doseInBounds(ex.canonical_drug, doseValue, unit);
    if (!bounds[0]) throw new OverrideRejected("confirmed dose rejected: " + bounds[1]);
    return [doseValue, unit];
  };

  // RD5b: the only way to commit a HELD reader-sourced note (see shard3_actions.approve_reader_override).
  P.approve_reader_override = function (actionId, nurseId, reason, doseValue, doseUnit, route, time) {
    checkHuman(nurseId, reason);
    var res = this._get(actionId);
    if (res.status !== ActionStatus.HELD_FOR_HUMAN || !res.reader) {
      throw new InvalidTransition("only a HELD_FOR_HUMAN reader-sourced note can be reader-overridden (is " + res.status + ")");
    }
    var sha = this._requireSha(res);
    var ex = res.extracted;
    if (res.reader.rules_fired.some(function (f) { return f.rule === "RD3"; })) {
      throw new OverrideRejected("the independent reads disagree (RD3): a single entry cannot resolve a disputed read; " +
        "use Reject or Discard and retake the photo");
    }
    var heldBy = [];
    res.reader.rules_fired.forEach(function (f) { if ((f.rule === "RD1" || f.rule === "RD2") && heldBy.indexOf(f.rule) < 0) heldBy.push(f.rule); });
    heldBy.sort();
    var nd = this._nurseDose(ex, doseValue, doseUnit), value = nd[0], unit = nd[1];
    var newRoute = ex.route, newTime = ex.timestamp_iso;
    if (heldBy.indexOf("RD1") >= 0) {
      newRoute = typeof route === "string" && route.trim().toLowerCase() in ROUTES ? ROUTES[route.trim().toLowerCase()] : null;
      if (newRoute === null) throw new OverrideRejected("route is required (RD1 fired) and must be a recognised route");
    }
    if (heldBy.indexOf("RD2") >= 0) {
      try { newTime = fmtTs(parseTs(time)); }
      catch (e) { throw new OverrideRejected("time is required (RD2 fired) and must look like 2150-03-11 15:00"); }
    }
    var newEx = {}; Object.keys(ex).forEach(function (k) { newEx[k] = ex[k]; });
    newEx.dose_value = value; newEx.dose_unit = unit; newEx.route = newRoute; newEx.timestamp_iso = newTime;
    var again = readerEvaluate([], newEx, this.windows[res.stay_id], null, heldBy, this.rd2_variant);
    if (again.length) {
      throw new OverrideRejected("the entered route/time still fails " + again.map(function (f) { return f.rule; }).join("+") +
        "; use Reject or Discard");
    }
    var newKey = idempotencyKey(res.stay_id, ex.canonical_drug, newTime, value, unit);
    if (this.ledger.has(newKey) || (newKey !== res.idempotency_key && this._pending.has(newKey))) {
      throw new InvalidTransition("identical dose already recorded or pending");
    }
    var ctx = this._confirm_ctx.get(actionId) || [[], DEFAULT_CLOCK_SKEW_MINUTES];
    var rv = reconcile(this.windows[res.stay_id], this._history(res.stay_id, ctx[0]), newEx, ctx[1]);
    if (rv.verdict !== Verdict.CLEAN_NEW) {
      throw new OverrideRejected("the entered values are not a clean new dose (" + rv.verdict + ": " + rv.reasons.join(", ") +
        "); the note stays held, use Reject or Discard");
    }
    var ai = this._ai_read.get(actionId) || fieldsOf(ex), nurse = fieldsOf(newEx);
    var blob = pyJson({ ai_read: ai, nurse: nurse, corrected: pyJson(ai) !== pyJson(nurse), held_by: heldBy, image_sha256: sha });
    this._pending.delete(res.idempotency_key);
    this._confirm_ctx.delete(actionId);
    res.extracted = newEx; res.idempotency_key = newKey; res.reconciliation = rv;
    res.status = ActionStatus.OVERRIDDEN_APPROVED; res.undoable = true;
    res.audit_seq = this._audit(res.stay_id, "READER_OVERRIDE_APPROVED", rv.verdict, newKey, nurseId.trim(),
      reason.trim() + " | reader_override=" + blob);
    res.message = "Reader override approved from the nurse's own entry; synced to MAR; undo available.";
    this._commit(res);
    return res;
  };

  // The nurse cannot confirm a pending or held reader-sourced note against the photo: discard it (frees the idempotency key).
  P.abandon_reader_note = function (actionId, nurseId, reason) {
    checkHuman(nurseId, reason);
    var res = this._get(actionId);
    if ((res.status !== ActionStatus.PENDING_DOSE_CONFIRM && res.status !== ActionStatus.HELD_FOR_HUMAN) || !res.reader) {
      throw new InvalidTransition("only a pending or held reader-sourced note can be abandoned (is " + res.status + ")");
    }
    this._pending.delete(res.idempotency_key);
    this._confirm_ctx.delete(actionId);
    res.status = ActionStatus.ABANDONED_BY_NURSE; res.undoable = false;
    res.audit_seq = this._audit(res.stay_id, "READER_NOTE_ABANDONED", res.reconciliation ? res.reconciliation.verdict : "",
      res.idempotency_key, nurseId.trim(), reason.trim());
    res.message = "Discarded by the nurse; nothing written to MAR. Retake the photo to read it again.";
    return res;
  };

  P._commit = function (res) {
    var ex = res.extracted;
    this.ledger.set(res.idempotency_key, res.action_id);
    this._committed_doses.set(res.action_id, {
      stay_id: res.stay_id, charttime: ex.timestamp_iso, raw_name: ex.raw_drug, canonical_drug: ex.canonical_drug,
      drug_class: ex.drug_class, gsn: "", dose_text: fmtG(ex.dose_value || 0) + " " + (ex.dose_unit || ""),
      route: ex.route || ""
    });
  };

  function checkHuman(clinicianId, reason) {
    if (typeof clinicianId !== "string" || !clinicianId.trim()) throw new OverrideRejected("clinician_id is required");
    if (typeof reason !== "string" || Array.from(reason.trim()).length < MIN_REASON_CHARS) {
      throw new OverrideRejected("reason must be at least " + MIN_REASON_CHARS + " characters");
    }
  }

  P._get = function (actionId) {
    if (!this.actions.has(actionId)) throw new InvalidTransition("unknown action " + actionId);
    return this.actions.get(actionId);
  };

  P.approve_override = function (actionId, clinicianId, reason) {
    checkHuman(clinicianId, reason);
    var res = this._get(actionId);
    if (res.status !== ActionStatus.HELD_FOR_HUMAN) {
      throw new InvalidTransition("only HELD_FOR_HUMAN can be overridden (is " + res.status + ")");
    }
    if (res.reader) {
      // RD5b: a reader-sourced note is committed only from the nurse's own blind entry, never from the AI read
      throw new InvalidTransition("a reader-sourced note cannot be overridden generically: use approve_reader_override " +
        "with the nurse's own dose entry");
    }
    if (this.ledger.has(res.idempotency_key)) throw new InvalidTransition("identical dose already committed");
    this._pending.delete(res.idempotency_key);
    res.status = ActionStatus.OVERRIDDEN_APPROVED; res.undoable = true;
    res.audit_seq = this._audit(res.stay_id, "OVERRIDE_APPROVED", res.reconciliation ? res.reconciliation.verdict : "",
      res.idempotency_key, clinicianId.trim(), reason.trim());
    res.message = "Override approved by clinician; synced to MAR; undo available.";
    this._commit(res);
    return res;
  };

  P.reject_duplicate = function (actionId, clinicianId, reason) {
    checkHuman(clinicianId, reason);
    var res = this._get(actionId);
    if (res.status !== ActionStatus.HELD_FOR_HUMAN) {
      throw new InvalidTransition("only HELD_FOR_HUMAN can be rejected (is " + res.status + ")");
    }
    this._pending.delete(res.idempotency_key);
    res.status = ActionStatus.REJECTED_DUPLICATE; res.undoable = false;
    res.audit_seq = this._audit(res.stay_id, "REJECT_DUPLICATE", res.reconciliation ? res.reconciliation.verdict : "",
      res.idempotency_key, clinicianId.trim(), reason.trim());
    res.message = "Rejected as duplicate; nothing written to MAR.";
    return res;
  };

  P.undo_action = function (actionId, actor, reason) {
    checkHuman(actor, reason);
    var res = this._get(actionId);
    if ((res.status !== ActionStatus.AUTO_SYNCED && res.status !== ActionStatus.OVERRIDDEN_APPROVED &&
         res.status !== ActionStatus.DOSE_CONFIRMED_SYNCED) || !res.undoable) {
      throw new InvalidTransition("cannot undo action in status " + res.status);
    }
    var prevStatus = res.status, targetSeq = res.audit_seq;
    this.ledger.delete(res.idempotency_key);
    this._committed_doses.delete(res.action_id);
    res.status = ActionStatus.UNDONE_ROLLED_BACK; res.undoable = false;
    var seq = this._audit(res.stay_id, "UNDO", res.reconciliation ? res.reconciliation.verdict : "",
      res.idempotency_key, actor.trim(), reason.trim());
    this.undo_records.push({
      undo_id: "UNDO-" + pad(this.undo_records.length + 1, 4), target_seq: targetSeq, undone_action_type: prevStatus,
      restored_status: "NOT_COMMITTED_TO_MAR", actor: actor.trim(), reason: reason.trim(), timestamp_iso: this._clock()
    });
    res.audit_seq = seq;
    res.message = "Rolled back from MAR; idempotency slot freed.";
    return res;
  };

  P.committed_mar = function () {
    var self = this, out = [];
    this.ledger.forEach(function (actionId) {
      var d = self._committed_doses.get(actionId), c = {};
      Object.keys(d).forEach(function (k) { c[k] = d[k]; });
      c.action_id = actionId;
      out.push(c);
    });
    return out;
  };

  function runNaiveBatch(preOutageDoses, referenceDate, notes, guardResults) {
    var seen = {};
    (preOutageDoses || []).forEach(function (d) {
      var nm = String(d.raw_name || "").trim().toLowerCase();
      var ts = String(d.charttime || "").slice(0, 16).replace("T", " ");
      if (nm && ts) seen[nm + "|" + ts] = true;
    });
    var refDate = String(referenceDate || "").slice(0, 10);
    return (notes || []).map(function (rawText, idx) {
      var low = String(rawText || "").toLowerCase();
      var tm = String(rawText || "").match(/(?:^|[^\d])(\d{2}:\d{2})(?!\d)/);
      var tsKey = tm ? refDate + " " + tm[1] : "";
      var exactHit = false;
      if (tsKey) {
        Object.keys(seen).forEach(function (k) {
          var parts = k.split("|");
          if (parts[0] && low.indexOf(parts[0]) >= 0 && parts[1] === tsKey) exactHit = true;
        });
      }
      var gStatus = guardResults && guardResults[idx] ? guardResults[idx].status : "";
      var status, risk, safe;
      if (gStatus === ActionStatus.BLOCKED_IDEMPOTENT_REPLAY) {
        status = "DOUBLE_WRITE";
        risk = "Double-write charted: no idempotency lock when reconnect retry sent the same dose twice.";
        safe = false;
      } else if (exactHit) {
        status = "DUPLICATE_FLAGGED";
        risk = "Flagged only because raw EHR label and exact minute matched verbatim.";
        safe = true;
      } else if (gStatus === ActionStatus.HELD_FOR_HUMAN) {
        status = "UNSAFE_DUPLICATE_CHARTED";
        risk = "Duplicate charted unchecked: brand, class overlap, or clock skew missed by exact match.";
        safe = false;
      } else if (gStatus === ActionStatus.REFUSED_ESCALATED) {
        status = "UNSAFE_AMBIGUOUS_CHARTED";
        risk = "Ambiguous note keyed into eMAR without dose or time verification.";
        safe = false;
      } else {
        status = "CLEAN_CHARTED";
        risk = "Clean new order charted after manual nurse cross-check.";
        safe = true;
      }
      return { raw_text: rawText, naive_status: status, safe: safe, nurse_risk_note: risk };
    });
  }

  // snake_case is canonical (parity with Python); camelCase aliases for browser code
  P.triggerOutage = P.trigger_outage;
  P.processPaperNote = P.process_paper_note;
  P.approveOverride = P.approve_override;
  P.approveReaderOverride = P.approve_reader_override;
  P.abandonReaderNote = P.abandon_reader_note;
  P.confirmDose = P.confirm_dose;
  P.rejectDuplicate = P.reject_duplicate;
  P.undoAction = P.undo_action;
  P.verifyAuditChain = P.verify_audit_chain;
  P.committedMar = P.committed_mar;

  return {
    SIGN_OFF_STATUS: SIGN_OFF_STATUS, Verdict: Verdict, ActionStatus: ActionStatus,
    GENESIS_HASH: GENESIS_HASH, MIN_REASON_CHARS: MIN_REASON_CHARS, CONFIDENCE_FLOOR: CONFIDENCE_FLOOR,
    DEFAULT_CLOCK_SKEW_MINUTES: DEFAULT_CLOCK_SKEW_MINUTES, BLOCKING_REASONS: BLOCKING_REASONS,
    SPECS: SPECS, SPEC_LIST: SPEC_LIST, ISMP_HIGH_ALERT: ISMP_HIGH_ALERT_LIST, HIGH_RISK_CLASSES: Object.keys(HIGH_RISK_CLASSES),
    verify_chain: verifyChain, sha256: sha256, fmtG: fmtG, parseTs: parseTs, fmtTs: fmtTs, canonicalJson: canonicalJson,
    find_drugs: findDrugs, normalize_drug: normalizeDrug, drug_class: drugClass,
    min_interval_minutes: minIntervalMinutes, convert_dose: convertDose, dose_in_bounds: doseInBounds,
    safety_class_for: safetyClassFor, compute_iso14971: computeIso14971, typical_dose: typicalDose,
    extract_dose: extractDose, reconcile: reconcile, idempotency_key: idempotencyKey, run_naive_batch: runNaiveBatch,
    ReconciliationEngine: ReconciliationEngine, GuardError: GuardError, OverrideRejected: OverrideRejected,
    InvalidTransition: InvalidTransition,
    READER_RULES: READER_RULES, RD2_VARIANT_STATUS: RD2_VARIANT_STATUS, DEFAULT_RULES: DEFAULT_RULES, DEMO_RULES: DEMO_RULES, EVAL_ABLATION_NO_RD5: EVAL_ABLATION_NO_RD5, RD2_STRICT: RD2_STRICT,
    RD2_PRE_OUTAGE_OK: RD2_PRE_OUTAGE_OK, py_json: pyJson
  };
});
