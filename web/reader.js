/* ChartLock "Read a Paper Note": Florence-2 handwriting reader in the browser + the reader rules RD1, RD2, RD5 (RD1, RD2 strict and RD5 signed by the project physician on 1 Dec 2026; RD3 and RD2 pre_outage_ok pending).
 * Research prototype. Synthetic handwriting on real MIMIC-IV-ED Demo stays. Not a medical device.
 *
 * Model: onnx-community/Florence-2-base-ft (pinned to one commit) through Transformers.js 3.8.1 (pinned, from jsDelivr), on the WASM backend
 * with q8 weights: the path the benchmark measured. WebGPU or other dtypes only with an explicit ?backends= opt-in (reads may differ).
 * Weights download on the first read only (about 270 MB with q8) and are cached by the browser. Nothing is uploaded: the photo stays on this device.
 * Fallback: if the model cannot load, bundled samples show the SAVED Florence read, clearly labelled as a replay. Uploads cannot be read without the model. */
(function () {
  "use strict";

  var E = window.DowntimeEngine;
  if (!E || !document.getElementById("panel-reader")) return;

  var TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
  var MODEL_ID = "onnx-community/Florence-2-base-ft";
  // Pinned revision e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f: exact commit of onnx-community/Florence-2-base-ft (HF API, 2026-12-01; last modified 2025-05-08).
  var MODEL_REVISION = "e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f";
  var MEASURED = { device: "wasm", dtype: "q8" };     // the backend/dtype the benchmark measured
  var BACKENDS = [MEASURED];
  // Opt-in only: ?backends=webgpu:q8,wasm:q8 replaces the load order (parity and WebGPU checks). The default is the measured path.
  var QS = new URLSearchParams(location.search);
  var DEBUG = QS.get("debug") === "1";
  try {
    var qb = QS.get("backends");
    if (qb) BACKENDS = qb.split(",").map(function (x) { var p = x.split(":"); return { device: p[0], dtype: p[1] }; }).filter(function (b) { return b.device && b.dtype; });
  } catch (e) { /* keep the default */ }
  var SIDE = 768, MAX_PIXELS = 12e6;
  var SHA_RE = /^[0-9a-f]{64}$/;
  var $ = function (id) { return document.getElementById(id); };

  var rd = {
    data: null, current: null, engine: null, variant: "strict", T: null, model: null, tok: null, proc: null,
    loading: null, load: { status: "idle" }, lastSeq: 0, counter: 0, busy: false, active: null
  };
  if (DEBUG) window.__readerLog = [];

  // ------------------------------------------------------------------ dom helpers (text only)
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === "text") n.textContent = props[k];
      else if (k === "class") n.className = props[k];
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function kv(dl, rows) {
    clear(dl);
    rows.forEach(function (r) { dl.appendChild(el("dt", { text: r[0] })); dl.appendChild(el("dd", { text: r[1] })); });
  }
  function g(x) { return E.fmtG(x); }
  function setError(msg) { var b = $("rd-error"); b.hidden = !msg; b.textContent = msg || ""; }
  function when(s) { return s ? s.replace("T", " ").slice(0, 16) : "none"; }

  // ------------------------------------------------------------------ engine session (one per RD2 variant, reset on demand)
  function engine() {
    if (!rd.engine) rd.engine = new E.ReconciliationEngine(null, { reader_rules: E.DEMO_RULES, rd2_variant: rd.variant });
    return rd.engine;
  }
  function resetSession() {
    rd.engine = null; rd.lastSeq = 0; rd.counter = 0; rd.active = null;
    $("rd-result").hidden = true; clear($("rd-audit")); $("rd-chain").textContent = ""; $("rd-chain").className = "chain";
    setError("");
  }

  // ------------------------------------------------------------------ samples + context
  function contextFor(cur) {
    if (cur.sample) return cur.sample;
    var id = $("rd-stay").value;
    return rd.data.samples.filter(function (s) { return s.case_id === id; })[0] || rd.data.samples[0];
  }

  function pickSample(id) {
    var s = rd.data.samples.filter(function (x) { return x.case_id === id; })[0];
    rd.current = { kind: "sample", sample: s, url: s.image, name: s.case_id };
    refreshSamples();
    $("rd-read-btn").disabled = false;
    $("rd-read-btn").textContent = "Read this note";
    setError("");
  }
  function refreshSamples() {
    Array.prototype.forEach.call($("rd-samples").children, function (b) {
      b.setAttribute("aria-pressed", rd.current && rd.current.sample && rd.current.sample.case_id === b.getAttribute("data-id") ? "true" : "false");
    });
  }
  function renderSamples() {
    var box = clear($("rd-samples"));
    rd.data.samples.forEach(function (s) {
      var b = el("button", { type: "button", class: "rd-sample", "data-id": s.case_id, "aria-pressed": "false" }, [
        el("img", { src: s.image, alt: "Paper note photo: " + s.label, loading: "lazy" }),
        el("strong", { text: s.label }), el("span", { text: s.shows })]);
      b.addEventListener("click", function () { pickSample(s.case_id); });
      box.appendChild(b);
      $("rd-stay").appendChild(el("option", { value: s.case_id, text: "Stay " + s.stay_id + " (" + s.pre_outage_doses.length + " pre-outage doses)" }));
    });
  }

  // ------------------------------------------------------------------ model
  function modelLine(msg) { $("rd-model-line").textContent = msg; }
  function modelKv() {
    var l = rd.load, rows = [["Model", MODEL_ID + " @ " + MODEL_REVISION.slice(0, 10)]];
    if (l.status === "ready") {
      rows.push(["Backend", l.device], ["Weights", l.dtype], ["Load time", l.loadSeconds.toFixed(1) + " s (download + start)"]);
    } else if (l.status === "failed") rows.push(["Backend", "none: could not load"]);
    if (l.lastReadSeconds !== undefined) rows.push(["Last read", l.lastReadSeconds.toFixed(1) + " s"]);
    kv($("rd-model-kv"), rows);
  }

  function ensureModel() {
    if (rd.model) return Promise.resolve(true);
    if (rd.load.status === "failed") return Promise.resolve(false);
    if (rd.loading) return rd.loading;
    rd.loading = (async function () {
      var t0 = performance.now(), errors = [], files = {};
      var bar = $("rd-progress");
      bar.hidden = false; bar.value = 0;
      modelLine("Loading the reader model in this browser. First load downloads about 270 MB, then it is cached.");
      function onProgress(p) {
        if (p && p.file && typeof p.total === "number" && p.total > 0) {
          files[p.file] = { loaded: p.loaded || 0, total: p.total };
          var L = 0, Tt = 0;
          Object.keys(files).forEach(function (k) { L += files[k].loaded; Tt += files[k].total; });
          bar.value = Tt ? Math.min(100, (100 * L) / Tt) : 0;
          modelLine("Downloading the reader model: " + (L / 1048576).toFixed(0) + " of " + (Tt / 1048576).toFixed(0) + " MB so far (more files may follow).");
        }
      }
      try {
        rd.T = await import(TRANSFORMERS_URL);
        rd.T.env.allowLocalModels = false;
      } catch (e) {
        errors.push("transformers.js import: " + (e && e.message ? e.message : e));
      }
      if (rd.T) {
        for (var i = 0; i < BACKENDS.length; i++) {
          var b = BACKENDS[i];
          try {
            if (b.device === "webgpu") {
              if (!navigator.gpu) throw new Error("navigator.gpu is not available");
              var ad = await navigator.gpu.requestAdapter();
              if (!ad) throw new Error("no WebGPU adapter");
            }
            files = {};
            rd.tok = await rd.T.AutoTokenizer.from_pretrained(MODEL_ID, { revision: MODEL_REVISION });
            rd.proc = await rd.T.AutoProcessor.from_pretrained(MODEL_ID, { revision: MODEL_REVISION });
            rd.model = await rd.T.Florence2ForConditionalGeneration.from_pretrained(MODEL_ID,
              { revision: MODEL_REVISION, device: b.device, dtype: b.dtype, progress_callback: onProgress });
            rd.load = { status: "ready", device: b.device, dtype: b.dtype, loadSeconds: (performance.now() - t0) / 1000, errors: errors };
            break;
          } catch (e) {
            errors.push(b.device + "/" + b.dtype + ": " + (e && e.message ? e.message : String(e)));
            rd.model = null;
          }
        }
      }
      bar.hidden = true;
      if (!rd.model) {
        rd.load = { status: "failed", errors: errors, loadSeconds: (performance.now() - t0) / 1000 };
        modelLine("The reader model could not load in this browser.");
        setError("Model load failed: " + errors.join(" | "));
      } else {
        modelLine("Reader model ready (" + rd.load.device + ", " + rd.load.dtype + ").");
      }
      modelKv();
      rd.loading = null;
      return !!rd.model;
    })();
    return rd.loading;
  }

  // Preprocessing is the shared pure-JS module web/reader_preproc.mjs, the SAME code eval/reader/node/read_florence.mjs runs.
  // The canvas is used only to get raw RGBA out of the decoded image (and to show the model's input); it never resizes.
  async function preprocess(img) {
    if (!rd.P) rd.P = await import("./reader_preproc.mjs");
    var w = img.naturalWidth, h = img.naturalHeight;
    var src = document.createElement("canvas"); src.width = w; src.height = h;
    var sx = src.getContext("2d", { willReadFrequently: true });
    sx.drawImage(img, 0, 0);
    var rgba = sx.getImageData(0, 0, w, h).data;
    var rgb = rd.P.preprocessRGBA(rgba, w, h), S = rd.P.SIDE;
    var out = $("rd-canvas"); out.width = S; out.height = S;
    var ox = out.getContext("2d"), view = ox.createImageData(S, S);
    for (var i = 0; i < S * S; i++) { view.data[4 * i] = rgb[3 * i]; view.data[4 * i + 1] = rgb[3 * i + 1]; view.data[4 * i + 2] = rgb[3 * i + 2]; view.data[4 * i + 3] = 255; }
    ox.putImageData(view, 0, 0);
    return rgb;
  }

  async function modelRead(img) {
    var T = rd.T, rgb = await preprocess(img);
    var raw = new T.RawImage(rgb, SIDE, SIDE, 3);
    var prompts = rd.proc.construct_prompts("<OCR>");
    var textInputs = rd.tok(prompts);
    var vis = await rd.proc(raw);
    var out = await rd.model.generate(Object.assign({}, textInputs, vis, { max_new_tokens: 64, num_beams: 1, do_sample: false }));
    var rawText = rd.tok.batch_decode(out, { skip_special_tokens: false })[0];
    var res = rd.proc.post_process_generation(rawText, "<OCR>", raw.size);
    return String(res["<OCR>"] === undefined ? "" : res["<OCR>"]).replace(/\s+/g, " ").trim();
  }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error("could not decode the image")); };
      im.src = url;
    });
  }

  // Returns the 64-hex SHA-256 of the photo, or "" when WebCrypto is missing (not https/localhost) or hashing fails. "" fails closed.
  // An uploaded File is hashed from its own bytes: fetch() of a blob: URL is refused by the page CSP (connect-src has no blob:),
  // which used to block every upload on the live site. Samples are same-origin URLs and are fetched as before.
  async function sha256Of(blobOrUrl) {
    try {
      if (!(window.crypto && window.crypto.subtle)) return "";
      var buf = (typeof Blob !== "undefined" && blobOrUrl instanceof Blob) ? await blobOrUrl.arrayBuffer()
        : await (await fetch(blobOrUrl)).arrayBuffer();
      var dig = await crypto.subtle.digest("SHA-256", buf);
      var hex = Array.prototype.map.call(new Uint8Array(dig), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
      return SHA_RE.test(hex) ? hex : "";
    } catch (e) { return ""; }
  }

  // Image size guard: 0, NaN or negative sides, and more than 12 megapixels, are refused before anything is decoded to canvas.
  function imageProblem(w, h) {
    if (!(isFinite(w) && isFinite(h) && w > 0 && h > 0)) return "The image has no usable size. Take the photo again.";
    if (w * h > MAX_PIXELS) return "The image is too large (" + (w * h / 1e6).toFixed(1) + " megapixels; the limit is " + (MAX_PIXELS / 1e6) + "). Take a smaller photo.";
    return "";
  }
  function replayText(modelLoaded) {
    return "Replay of a saved AI read (" + (modelLoaded ? "the AI read failed in this browser" : "the model could not load in this browser") +
      "). This is not a live read.";
  }
  function failureText(modelLoaded, hasSample) {
    return (modelLoaded ? "The AI read failed" : "The reader model could not load in this browser") + (hasSample ? "." :
      ", so this uploaded photo cannot be read here. Pick a bundled sample to see a labelled replay of a saved read.");
  }
  function backendNote(device, dtype) {
    return device === MEASURED.device && dtype === MEASURED.dtype ? "" :
      "Live read uses " + device + " " + dtype + "; benchmark measured " + MEASURED.device + " " + MEASURED.dtype + ": reads may differ.";
  }

  // ------------------------------------------------------------------ the read -> ChartLock path
  async function onRead() {
    if (!rd.current || rd.busy) return;
    rd.busy = true; setError("");
    var btn = $("rd-read-btn"); btn.disabled = true; btn.textContent = "Reading...";
    var cur = rd.current, replay = null, text = "", seconds = null;
    try {
      var img = await loadImage(cur.url);
      var problem = imageProblem(img.naturalWidth, img.naturalHeight);
      if (problem) { setError(problem); return; }
      // Photo fingerprint first: without it nothing can be committed, so do not even read an upload.
      // Always hash the bytes actually loaded and shown (samples too); a bundled sample whose bytes differ from reader_samples.json fails closed.
      var sha = await sha256Of(cur.file || cur.url);
      if (!SHA_RE.test(sha || "")) { setError("Photo fingerprint unavailable: open over https (or localhost) so the browser can hash the photo."); return; }
      if (cur.sample && sha !== cur.sample.image_sha256) {
        setError("This sample photo does not match its recorded fingerprint (reader_samples.json), so it will not be read or charted. Reload the page or use a fresh photo.");
        return;
      }
      var ok = await ensureModel();
      if (ok) {
        try {
          var t0 = performance.now();
          text = await modelRead(img);
          seconds = (performance.now() - t0) / 1000;
          rd.load.lastReadSeconds = seconds; modelKv();
        } catch (e) {
          ok = false;
          rd.load.readError = (e && e.message) ? e.message : String(e);
          setError("The AI read failed (the model had loaded): " + rd.load.readError);
        }
      }
      if (!ok) {
        if (cur.sample) {
          replay = replayText(!!rd.model);
          text = cur.sample.saved_florence_read;
        } else {
          setError(failureText(!!rd.model, false));
          return;
        }
      }
      var ctx = contextFor(cur);
      showResult(cur, ctx, text, sha, replay, seconds);
    } catch (e) {
      setError("Could not read this note: " + (e && e.message ? e.message : e));
    } finally {
      rd.busy = false; btn.disabled = false; btn.textContent = "Read this note";
    }
  }

  function showResult(cur, ctx, text, sha, replay, seconds) {
    var eng = engine();
    if (!Object.prototype.hasOwnProperty.call(eng.windows, ctx.stay_id)) eng.trigger_outage(ctx.stay_id, ctx.t_down, ctx.t_up);
    rd.lastSeq = eng.audit_log.length;
    var readerName = replay ? "florence-2-base-ft-q8 (saved replay)" : "florence-2-base-ft (" + rd.load.device + ", " + rd.load.dtype + ")";
    rd.counter += 1;
    var res = eng.process_paper_note({ note_id: "RD-" + rd.counter, stay_id: ctx.stay_id, raw_text: text, entered_by: "rn_demo",
      client_retry_token: "ui-" + rd.counter, source: "reader", image_sha256: sha, readers: [{ name: readerName, text: text }] },
      ctx.pre_outage_doses, ctx.reference_date);
    rd.active = { res: res, ctx: ctx, cur: cur, text: text, replay: replay, seconds: seconds };
    if (DEBUG) window.__readerLog.push({ case_id: cur.name, backend: replay ? "replay" : rd.load.device, dtype: replay ? null : rd.load.dtype,
      seconds: seconds, read_text: text, status: res.status, rules: ((res.reader || {}).rules_fired || []).map(function (f) { return f.rule; }),
      rd2_variant: rd.variant, replay: !!replay });
    renderResult();
  }

  // ------------------------------------------------------------------ plain-language explanations
  var AMBIG = {
    missing_or_ambiguous_dose: "the dose is missing or unclear", illegible_or_unknown_drug: "the drug could not be recognised",
    missing_administration_timestamp: "no usable time was found", implausible_dose_out_of_bounds: "the dose is outside the safe range for that drug",
    contradictory_note_content: "the note contradicts itself", ambiguous_12h_time: "the time could be AM or PM",
    unit_mismatch_for_drug: "the unit does not fit that drug"
  };
  var STATUS_TEXT = {
    PENDING_DOSE_CONFIRM: "Not synced: waiting for a nurse to confirm the dose", AUTO_SYNCED: "Synced to the MAR",
    HELD_FOR_HUMAN: "Held for a nurse or clinician", REFUSED_ESCALATED: "Refused: too ambiguous to chart",
    DOSE_CONFIRMED_SYNCED: "Dose confirmed by the nurse and synced", OVERRIDDEN_APPROVED: "Override approved and synced",
    REJECTED_DUPLICATE: "Rejected as a duplicate: nothing written", UNDONE_ROLLED_BACK: "Rolled back from the MAR",
    BLOCKED_IDEMPOTENT_REPLAY: "Blocked: this same dose is already recorded or pending",
    ABANDONED_BY_NURSE: "Discarded by the nurse: nothing written to the MAR"
  };
  function statusTone(st) {
    return { PENDING_DOSE_CONFIRM: "hold", AUTO_SYNCED: "clean", DOSE_CONFIRMED_SYNCED: "clean", OVERRIDDEN_APPROVED: "clean",
      HELD_FOR_HUMAN: "hold", REFUSED_ESCALATED: "refuse", REJECTED_DUPLICATE: "dup", UNDONE_ROLLED_BACK: "dup", BLOCKED_IDEMPOTENT_REPLAY: "dup", ABANDONED_BY_NURSE: "dup" }[st] || "";
  }
  function ruleText(f, ctx) {
    if (f.rule === "RD1") return "RD1 Route required: no route (IV, PO, SQ ...) could be read, so a reader note is never synced without a nurse.";
    if (f.rule === "RD2") return "RD2 Time inside the outage (" + rd.variant + "): the time read, " + when(f.time) + ", is outside this stay's outage window " +
      when(f.t_down) + " to " + (f.t_up ? when(f.t_up) : "still open") + (rd.variant === "strict" ? "." : " (after the end).");
    if (f.rule === "RD3") return "RD3 Dual read: two reads disagree on " + (f.fields_differ || []).join(", ") + ".";
    if (f.rule === "RD5") return blindNow() ? "RD5 Dose confirm tap: nothing is synced from the read alone. Enter the dose you see on the paper; the AI dose is shown after you submit." :
      "RD5 Dose confirm tap: the photo read as " + f.read_dose + " " + f.read_unit + "; nothing is synced from the read alone.";
    return f.rule;
  }
  function explain(res) {
    var rv = res.reconciliation, ev = res.reader || {}, fired = ev.rules_fired || [];
    var gate = fired.filter(function (f) { return f.rule !== "RD5"; });
    if (res.status === "BLOCKED_IDEMPOTENT_REPLAY") return "An identical dose for this stay is already recorded or waiting, so a second copy is blocked.";
    if (res.status === "REFUSED_ESCALATED") {
      var ex = res.extracted, why = ex ? ex.ambiguity_reasons.filter(function (r) { return AMBIG[r]; }).map(function (r) { return AMBIG[r]; }) : [];
      return "ChartLock does not guess: " + (why.length ? why.join("; ") : "the read is too ambiguous to chart") + ". A nurse re-enters this note by hand.";
    }
    if (res.status === "HELD_FOR_HUMAN") {
      if (gate.length && ev.rules_changed_outcome) return "This read would otherwise have been charted, but a reader rule fired (below). A nurse checks the photo first.";
      var same = rv && rv.reasons.some(function (r) { return r.indexOf("inside_safety_window") >= 0; });
      if (same && rv.matched_pre_outage) return "The same drug (" + rv.matched_pre_outage.raw_name + ") was charted " + rv.interval_minutes + " min from this time: possible duplicate. A clinician decides.";
      return "A clinician must decide before this is charted.";
    }
    if (res.status === "PENDING_DOSE_CONFIRM") return "The read parsed cleanly and no duplicate was found, but a reader can be wrong on the dose. Confirm the dose against the photo.";
    return STATUS_TEXT[res.status] || res.message;
  }

  // ------------------------------------------------------------------ blind entry: the AI dose is hidden until the nurse has entered her own
  // A reader note that is waiting for the nurse (PENDING_DOSE_CONFIRM, or a held reader note whose only exit is her own entry) shows NO AI
  // dose or unit anywhere: not in the read text, the parsed fields, the verdict or rule text, nor the audit table.
  function isBlind(res) {
    return !!res && !!res.reader && (res.status === "PENDING_DOSE_CONFIRM" || res.status === "HELD_FOR_HUMAN");
  }
  function blindNow() { return !!rd.active && isBlind(rd.active.res); }
  var UNIT_WORD = "(?:mcg|mg|ug|gm|g|units?|iu|u|meq|ml|cc)";
  // "morphine 6mg iv 22:39" -> "morphine ▢▢ iv 22:39". Date/time shapes are kept. A number with a unit is always masked; a bare number
  // only when it equals the AI's dose. The unit word goes with its number.
  function maskDose(text, ex) {
    var dose = ex && ex.dose_value !== null && ex.dose_value !== undefined ? Number(ex.dose_value) : null;
    var re = new RegExp("(\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\.?)?|\\d{1,2}\\s*[ap]\\.?m\\.?(?![a-z]))|((?:\\d+(?:\\.\\d+)?|\\.\\d+)\\s*" + UNIT_WORD + "\\b|(?:\\d+(?:\\.\\d+)?|\\.\\d+))", "gi");
    return String(text).replace(re, function (m, keep, num) {
      if (keep) return m;
      var bare = /^[\d.]+$/.test(num);
      if (bare && !(dose !== null && Number(num) === dose)) return m;
      return "▢▢";
    });
  }
  function readText(a) { return isBlind(a.res) ? maskDose(a.text, a.res.extracted) : a.text; }

  // ------------------------------------------------------------------ render
  function renderResult() {
    var a = rd.active; if (!a) return;
    var res = a.res, ex = res.extracted, ev = res.reader || {}, blind = isBlind(res);
    $("rd-result").hidden = false;
    $("rd-photo").src = a.cur.url;
    $("rd-photo").alt = "Photographed paper note " + a.cur.name;
    var banner = $("rd-replay-banner"); banner.hidden = !a.replay; banner.textContent = a.replay || "";
    $("rd-read-text").textContent = a.text ? readText(a) : "(empty read)";
    $("rd-read-meta").textContent = a.replay ? "Saved read of this note (Florence-2-base-ft, q8, browser WASM backend, measured offline). Not produced by this browser." :
      "Live read in this browser: " + rd.load.device + " / " + rd.load.dtype + ", " + a.seconds.toFixed(1) + " s. " + backendNote(rd.load.device, rd.load.dtype) +
      (blind ? " The AI dose is hidden until you submit your own." : "");
    var rows = ex ? [
      ["Drug", (ex.canonical_drug || "not recognised") + (ex.raw_drug ? " (read: " + ex.raw_drug + ")" : "")],
      ["Dose", blind ? "hidden until you enter your own" : ex.dose_value === null ? "none" : g(ex.dose_value) + " " + (ex.dose_unit || "")],
      ["Route", ex.route || "none"], ["Time", ex.timestamp_iso ? when(ex.timestamp_iso) : "none"],
      ["Parser confidence", String(ex.confidence)]] : [["Parsed", "stay is not locked"]];
    if (ex && ex.ambiguity_reasons.length) rows.push(["Flags", ex.ambiguity_reasons.join(", ")]);
    kv($("rd-fields"), rows);
    var v = $("rd-verdict");
    v.textContent = STATUS_TEXT[res.status] || res.status; v.className = "rd-verdict tone-" + statusTone(res.status);
    $("rd-reason").textContent = explain(res);
    var ul = clear($("rd-rules"));
    (ev.rules_fired || []).forEach(function (f) { ul.appendChild(el("li", {}, [el("strong", { text: (E.READER_RULES[f.rule] || {}).title || f.rule }), (((E.READER_RULES[f.rule] || {}).status === "physician_signed" && !(f.rule === "RD2" && rd.variant === "pre_outage_ok")) ? " (signed by the project physician, 1 Dec 2026). " : " (pending sign-off). ") + ruleText(f, a.ctx)])); });
    renderAction();
    renderAudit();
  }

  function numberInput(id) { return el("input", { id: id, type: "number", step: "any", min: "0", inputmode: "decimal", value: "" }); }
  var ROUTE_CHOICES = ["IV", "IM", "SQ", "PO", "SL", "PR", "INH", "TOP"];
  var ABANDON_REASON = "nurse could not confirm the read against the photo";

  // The nurse's own blind entry. Pending note (RD5): dose + unit. Held reader note (RD5b): dose + unit, plus the route when RD1 fired and
  // the time when RD2 fired, and a reason. The AI read is hidden until she submits; a match commits, a mismatch warns with both values.
  function renderEntry(box, res, held) {
    var ex = res.extracted, BE = window.BlindEntry, read = { dose: ex.dose_value, unit: ex.dose_unit }, empty = BE.emptyEntry();
    var firedRules = ((res.reader || {}).rules_fired || []).map(function (f) { return f.rule; });
    var needRoute = held && firedRules.indexOf("RD1") >= 0, needTime = held && firedRules.indexOf("RD2") >= 0;
    var dose = numberInput("rd-dose"), unit = el("select", { id: "rd-unit" });
    dose.value = empty.dose;
    unit.appendChild(el("option", { value: "", text: "Choose unit" }));
    BE.UNITS.forEach(function (u) { unit.appendChild(el("option", { value: u, text: u })); });
    unit.value = empty.unit;
    var route = null, time = null, why = null;
    if (needRoute) { route = el("select", { id: "rd-route" }); route.appendChild(el("option", { value: "", text: "Choose route" })); ROUTE_CHOICES.forEach(function (r) { route.appendChild(el("option", { value: r, text: r })); }); }
    if (needTime) time = el("input", { id: "rd-time", type: "text", autocomplete: "off", placeholder: "YYYY-MM-DD HH:MM", value: "" });
    if (held) why = el("input", { id: "rd-why", type: "text", autocomplete: "off", placeholder: "Reason, at least 5 characters", value: "" });
    var nurse = el("input", { id: "rd-nurse", type: "text", value: "", autocomplete: "off", required: "", placeholder: "required" });
    var go = el("button", { id: "rd-confirm-btn", class: "btn primary", type: "button", text: "Check my entry" });
    var err = el("p", { id: "rd-confirm-error", class: "error-box rd-text", role: "alert", hidden: "" });
    var warn = el("div", { id: "rd-mismatch", class: "rd-mismatch", role: "alert", hidden: "" });
    function fail(e) {
      if (!(e instanceof E.GuardError)) throw e;
      warn.hidden = true; err.hidden = false; err.textContent = e.message;
    }
    function commit(v) {
      try {
        if (held) engine().approve_reader_override(res.action_id, nurse.value, why.value, v.dose, v.unit, route ? route.value : null, time ? time.value : null);
        else engine().confirm_dose(res.action_id, nurse.value, v.dose, v.unit);
        rd.lastSeq = engine().audit_log.length - 1;
        renderResult();
      } catch (e) { fail(e); }
    }
    go.addEventListener("click", function () {
      err.hidden = true; warn.hidden = true;
      var v = BE.judge(read, { dose: dose.value, unit: unit.value });
      if (v.state === "incomplete" || v.state === "invalid") { err.hidden = false; err.textContent = v.message; return; }
      if (!nurse.value.trim()) { err.hidden = false; err.textContent = "Enter your nurse ID first."; return; }
      if (needRoute && !route.value) { err.hidden = false; err.textContent = "Choose the route you see on the paper."; return; }
      if (needTime && !time.value.trim()) { err.hidden = false; err.textContent = "Type the time you see on the paper (YYYY-MM-DD HH:MM)."; return; }
      if (v.state === "match") { commit(v); return; }
      clear(warn);
      var again = el("button", { id: "rd-recheck-btn", class: "btn", type: "button", text: "Re-check" });
      var yes = el("button", { id: "rd-commit-btn", class: "btn danger", type: "button", text: "Commit my entry" });
      again.addEventListener("click", function () { warn.hidden = true; dose.focus(); });
      yes.addEventListener("click", function () {
        // The nurse may have edited the form since the warning was shown: judge the CURRENT fields again and commit only those.
        var cur = BE.judge(read, { dose: dose.value, unit: unit.value });
        if (cur.state === "incomplete" || cur.state === "invalid") { warn.hidden = true; err.hidden = false; err.textContent = cur.message; return; }
        commit(cur);
      });
      warn.appendChild(el("p", { class: "rd-warn-text", text: v.message }));
      warn.appendChild(el("div", { class: "actions" }, [yes, again]));
      warn.hidden = false;
    });
    var abandon = el("button", { id: "rd-abandon-btn", class: "btn", type: "button", text: "Can't confirm: discard read" });
    abandon.addEventListener("click", function () {
      try { engine().abandon_reader_note(res.action_id, nurse.value, ABANDON_REASON); rd.lastSeq = engine().audit_log.length - 1; renderResult(); }
      catch (e) { fail(e); }
    });
    var btns = [go];
    if (held) {
      var rej = el("button", { id: "rd-reject-btn", class: "btn danger", type: "button", text: "Reject (do not chart)" });
      rej.addEventListener("click", function () {
        try { engine().reject_duplicate(res.action_id, nurse.value, why.value); rd.lastSeq = engine().audit_log.length - 1; renderResult(); }
        catch (e) { fail(e); }
      });
      btns.push(rej);
    }
    btns.push(abandon);
    var cells = [el("div", {}, [el("label", { for: "rd-dose", text: "Dose on the paper" }), dose]), el("div", {}, [el("label", { for: "rd-unit", text: "Unit" }), unit])];
    if (route) cells.push(el("div", {}, [el("label", { for: "rd-route", text: "Route on the paper" }), route]));
    if (time) cells.push(el("div", {}, [el("label", { for: "rd-time", text: "Time on the paper" }), time]));
    var rows = [
      el("p", { class: "rd-photo-says", id: "rd-blind-note", text: "The AI dose is hidden. Look at the photo and type what you see on the paper." }),
      el("p", { class: "rd-text", text: held
        ? "This note was held, so it can only be charted from your own entry. Type the dose and unit" + (needRoute ? ", the route" : "") + (needTime ? ", the time" : "") +
          " from the paper, your ID and a reason. If your dose matches the AI read it is committed; if not, you are asked to check again, and both values are recorded."
        : "If your dose matches the AI read it is committed. If not, you are asked to check again, and both values are recorded." }),
      el("div", { class: "rd-confirm-row" }, cells),
      el("div", { class: "rd-confirm-row" }, [el("div", {}, [el("label", { for: "rd-nurse", text: "Nurse ID (required)" }), nurse])].concat(held ? [el("div", {}, [el("label", { for: "rd-why", text: "Reason" }), why])] : [])),
      el("div", { class: "actions" }, btns), warn, err];
    box.appendChild(el("div", { class: "rd-confirm" }, rows));
  }

  function renderAction() {
    var a = rd.active, res = a.res, box = clear($("rd-action"));
    if (isBlind(res)) { renderEntry(box, res, res.status === "HELD_FOR_HUMAN"); return; }
    var canUndo = res.undoable && ["AUTO_SYNCED", "DOSE_CONFIRMED_SYNCED", "OVERRIDDEN_APPROVED"].indexOf(res.status) >= 0;
    if (canUndo) {
      var who = el("input", { id: "rd-who", type: "text", value: "", autocomplete: "off", required: "", placeholder: "required" });
      var why = el("input", { id: "rd-undo-why", type: "text", autocomplete: "off", placeholder: "Reason, at least 5 characters" });
      var e2 = el("p", { class: "error-box rd-text", role: "alert", hidden: "" });
      var undo = el("button", { class: "btn", type: "button", text: "Undo (roll back from the MAR)" });
      undo.addEventListener("click", function () {
        try { engine().undo_action(res.action_id, who.value, why.value); rd.lastSeq = engine().audit_log.length - 1; renderResult(); }
        catch (e) { if (!(e instanceof E.GuardError)) throw e; e2.hidden = false; e2.textContent = e.message; }
      });
      box.appendChild(el("div", { class: "rd-done" }, [
        el("p", { class: "rd-text", text: res.message }),
        el("div", { class: "rd-confirm-row" }, [el("div", {}, [el("label", { for: "rd-who", text: "Nurse ID (required)" }), who]), el("div", {}, [el("label", { for: "rd-undo-why", text: "Reason" }), why])]),
        el("div", { class: "actions" }, [undo]), e2]));
      return;
    }
    box.appendChild(el("p", { class: "rd-text", text: res.message }));
  }

  function detailOf(e, hide) {
    var parts = [], r = e.reason, m;
    var i = r.indexOf(" | dose_confirm=");
    if (i >= 0) {
      try { m = JSON.parse(r.slice(i + 16)); parts.push("dose read " + m.read.dose + " " + m.read.unit + ", confirmed " + m.confirmed.dose + " " + m.confirmed.unit + (m.corrected ? " (CORRECTED by nurse)" : " (as read)") + "; photo sha " + String(m.image_sha256).slice(0, 10)); } catch (x) { parts.push("dose confirm recorded"); }
      return parts.join(" ");
    }
    i = r.indexOf(" | reader_override=");
    if (i >= 0) {
      try {
        m = JSON.parse(r.slice(i + 19));
        parts.push("AI read " + m.ai_read.dose + " " + m.ai_read.unit + (m.ai_read.route ? " " + m.ai_read.route : "") + ", nurse entered " + m.nurse.dose + " " + m.nurse.unit +
          (m.nurse.route ? " " + m.nurse.route : "") + (m.nurse.time ? " " + when(m.nurse.time) : "") + (m.corrected ? " (CORRECTED by nurse)" : " (as read)") + "; photo sha " + String(m.image_sha256).slice(0, 10));
      } catch (x) { parts.push("reader override recorded"); }
      return parts.join(" ");
    }
    i = r.indexOf(" | reader_audit=");
    if (i >= 0) {
      try {
        m = JSON.parse(r.slice(i + 16));
        var txt = m.readers[0] ? m.readers[0].text : "";
        if (hide) txt = maskDose(txt, hide);
        parts.push("photo sha " + String(m.image_sha256).slice(0, 10) + "; read \"" + txt + "\"; rules: " +
          (m.rules_fired.length ? m.rules_fired.map(function (f) { return f.rule; }).join(", ") : "none fired"));
      } catch (x) { parts.push("reader evidence recorded"); }
      return parts.join(" ");
    }
    return r.length > 120 ? r.slice(0, 120) + "..." : r;
  }

  function renderAudit() {
    var eng = engine(), tb = clear($("rd-audit")), a = rd.active;
    var blindKey = a && isBlind(a.res) ? a.res.idempotency_key : null;
    eng.audit_log.forEach(function (e) {
      var hide = blindKey && e.idempotency_key === blindKey ? a.res.extracted : null;
      var tr = el("tr", { class: e.seq > rd.lastSeq ? "new" : "" }, [
        el("td", { text: String(e.seq) }), el("td", { text: e.action_type }), el("td", { text: e.actor }),
        el("td", {}, [el("span", { class: "rd-detail", text: detailOf(e, hide) })]), el("td", { class: "hash", text: e.entry_hash.slice(0, 10) + "..." })]);
      tb.appendChild(tr);
    });
    var v = eng.verify_audit_chain(), c = $("rd-chain");
    c.textContent = v[0] ? "Hash chain valid (" + v[1] + " entries)" : "Hash chain BROKEN at entry " + v[1];
    c.className = "chain " + (v[0] ? "ok" : "bad");
  }

  // ------------------------------------------------------------------ headline strip (this tab only)
  // The strip above the tabs shows the Accountable Agents numbers on every other tab. On this tab it shows the reader numbers,
  // all read from data/reader_headline.json (written by scripts/export_reader_headline.py from eval/results/reader_rules_v4.json).
  var stripOriginal = null;
  function pct(x) { return (100 * x).toFixed(1) + "%"; }
  function showReaderStrip(on) {
    var strip = $("strip"), note = $("strip-note");
    if (!strip || !note) return;
    if (!on || !rd.headline) {
      if (stripOriginal) { clear(strip); stripOriginal.forEach(function (n) { strip.appendChild(n); }); stripOriginal = null; }
      strip.className = "strip"; strip.setAttribute("aria-label", "Head-to-head benchmark, seed 42"); note.hidden = true;
      return;
    }
    var h = rd.headline;
    if (!stripOriginal) stripOriginal = Array.prototype.slice.call(strip.childNodes);
    clear(strip); strip.className = "strip strip-4"; strip.setAttribute("aria-label", "Reader benchmark, " + h.n_notes + " notes");
    [["Naive re-entry: wrong entries", String(h.naive_wrong_entries) + " of " + h.n_notes, "bad", "AI read charted as read, no checks"],
     ["Synced by the AI alone, no nurse", String(h.synced_by_ai_alone) + " of " + h.n_notes, "good", "by design: every AI read needs a nurse"],
     ["Notes needing only a dose tap", String(h.dose_tap_only_notes) + " of " + h.n_notes, "good", "everything else is held or refused"],
     ["Dose taps where the AI dose was wrong", String(h.dose_tap_only_dose_incorrect) + " of " + h.dose_tap_only_notes, "bad", "the nurse's blind entry must catch these"],
     ["Refused as unreadable or unsafe", String(h.refused) + " of " + h.n_notes, "good", "a nurse re-enters these by hand"],
     ["Read exact-match rate", pct(h.read_exact_match_rate), "bad", h.read_exact_matches + " of " + h.n_notes + " read exactly right"]
    ].forEach(function (it) {
      strip.appendChild(el("div", {}, [el("dt", { text: it[0] }), el("dd", {}, [el("span", { class: it[2], text: it[1] }), el("small", { text: it[3] })])]));
    });
    note.hidden = false;
    note.textContent = h.n_notes + " " + h.dataset + ". Research prototype; rules signed by the project physician on 1 Dec 2026; not clinically validated, not a medical device. Limits: the dose tap checks the dose only, not the drug, route or time; in " +
      (h.dose_tap_only_other_fields_wrong_case_ids || []).join(", ") + " (a dose tap note) another field is wrong as well, so a correct dose entry still charts a wrong note.";
  }
  document.addEventListener("cl-tabchange", function (ev) { showReaderStrip(ev.detail === "reader"); });

  // ------------------------------------------------------------------ init
  async function init() {
    try {
      var hr = await fetch("data/reader_headline.json");
      if (hr.ok) rd.headline = await hr.json();
    } catch (e) { rd.headline = null; }
    showReaderStrip(!$("panel-reader").hidden);
    try {
      var r = await fetch("data/reader_samples.json");
      if (!r.ok) throw new Error("HTTP " + r.status);
      rd.data = await r.json();
    } catch (e) {
      setError("Sample data could not be loaded (" + (e && e.message ? e.message : e) + "). Serve the web folder over http, for example: python3 -m http.server --directory web");
      return;
    }
    renderSamples(); modelKv();
    $("rd-read-btn").addEventListener("click", onRead);
    $("rd-reset-btn").addEventListener("click", function () { resetSession(); });
    $("rd-rd2").addEventListener("change", function () { rd.variant = $("rd-rd2").value; resetSession(); });
    $("rd-file").addEventListener("change", function () {
      var f = $("rd-file").files && $("rd-file").files[0];
      if (!f) return;
      if (rd.current && rd.current.blobUrl) URL.revokeObjectURL(rd.current.blobUrl);
      var url = URL.createObjectURL(f);
      rd.current = { kind: "upload", sample: null, url: url, blobUrl: url, file: f, name: "upload" };
      refreshSamples(); setError("");
      $("rd-read-btn").disabled = false; $("rd-read-btn").textContent = "Read this photo";
    });
    // Test/debug surface only (?debug=1): nothing about a read is reachable from window otherwise.
    if (DEBUG) window.ChartLockReader = { pick: pickSample, state: rd, backends: BACKENDS, modelRevision: MODEL_REVISION, imageProblem: imageProblem,
      failureText: failureText, replayText: replayText, backendNote: backendNote, maskDose: maskDose };
  }
  init();
})();
