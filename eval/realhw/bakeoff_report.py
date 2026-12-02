import json, os, re, glob, datetime, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bakeoff import score2, H
R = f'{H}/results'
MODELS = [  # (name, variant, transcript file, log file, note)
 ('Florence-2-base-ft q8 (baseline)', 'repo preproc: gray+autocontrast, pad to 768 (as measured earlier)', 'transcripts_realhw.json', None),
 ('Florence-2-base-ft q8', 'ink-bbox crop + pad, gray+autocontrast, letterbox 768', 'bk_flo_base_crop.json', 'bk_flo_base_crop.log'),
 ('Florence-2-large-ft q8', 'ink-bbox crop + pad, gray+autocontrast, letterbox 768', 'bk_flo_large_crop.json', 'bk_flo_large_crop.log'),
 ('trocr-small-handwritten fp32', '(a) gray+autocontrast, full frame', 'bk_trocr_small_a.json', 'bk_trocr_small_a.log'),
 ('trocr-small-handwritten fp32', '(b) ink-bbox crop, then autocontrast', 'bk_trocr_small_b.json', 'bk_trocr_small_b.log'),
 ('trocr-small-handwritten fp32', '(c) b + Otsu binarise', 'bk_trocr_small_c.json', 'bk_trocr_small_c.log'),
 ('trocr-small-handwritten fp32', '(d) ink-bbox crop, gray only, no autocontrast (diagnostic)', 'bk_trocr_small_d.json', 'bk_trocr_small_d.log'),
 ('trocr-base-handwritten q8', '(a) gray+autocontrast, full frame', 'bk_trocr_base_a.json', 'bk_trocr_base_a.log'),
 ('trocr-base-handwritten q8', '(b) ink-bbox crop, then autocontrast', 'bk_trocr_base_b.json', 'bk_trocr_base_b.log'),
 ('trocr-base-handwritten q8', '(c) b + Otsu binarise', 'bk_trocr_base_c.json', 'bk_trocr_base_c.log'),
 ('trocr-base-handwritten q8', '(d) ink-bbox crop, gray only, no autocontrast (diagnostic)', 'bk_trocr_base_d.json', 'bk_trocr_base_d.log'),
]
out, per_model = [], {}
for name, var, tf, lf in MODELS:
    p = f'{R}/{tf}'
    if not os.path.exists(p): continue
    d = score2(p); s = d['summary']
    peak = None
    if lf and os.path.exists(f'{R}/{lf}'):
        m = re.findall(r'rss=(\d+)MB', open(f'{R}/{lf}').read()); peak = max(map(int, m)) if m else None
    sub = json.load(open(p)).get('subset', 'all')
    rec = dict(name=name, variant=var, n=s['n'], subset=sub, drug_exact=s['drug_exact'], drug_fuzzy=s['drug_fuzzy_ge_0.85_incl_exact'],
               dose_number_exact=s['dose_number_exact'], dose_misread=s['dose_misread_different_number'], dose_missing=s['dose_missing_dose_missing_no_number_read'] if False else s['dose_missing_no_number_read'],
               unit_exact=s['unit_exact'], cer_mean=s['cer_mean'], cer_median=s['cer_median'], sec_per_line=s['read_seconds_mean'], sec_per_line_median=s['read_seconds_median'],
               ram_peak_note=(f'node process RSS peak {peak} MB (self-reported, WASM, 1 thread)' if peak else 'baseline run: RSS not logged'))
    out.append(rec); per_model[(name, var)] = d
json.dump({'models': out, 'dataset': 'realhw/doctor-handwriting-mrdude20 (CC0), 89 real handwritten medicine lines, 14 with a dose; same normalisation, fuzzy>=0.85 rule and Wilson 95% CIs as analyze.py (loaded from its source)',
           'backend': 'Transformers.js 3.8.1 web build + onnxruntime-web WASM (1 thread) under Node for every row (the repo reader path)',
           'date': datetime.date.today().isoformat()}, open(f'{R}/bakeoff_v1.json', 'w'), indent=1)
import pickle; pickle.dump(per_model, open(f'{R}/_per_model.pkl', 'wb'))
f = lambda w: f"{w['k']}/{w['n']} ({100*w['p']:.0f}%, {100*w['lo']:.0f}-{100*w['hi']:.0f})"
rk = sorted(out, key=lambda r: (-r['drug_fuzzy']['p'], r['cer_median']))
print('| # | model | variant | n | drug fuzzy (95% CI) | drug exact | dose# exact /14 | dose misread | dose missing | CER med | s/line |')
print('|---|---|---|---|---|---|---|---|---|---|---|')
for i, r in enumerate(rk, 1):
    print(f"| {i} | {r['name']} | {r['variant']} | {r['n']} | {f(r['drug_fuzzy'])} | {r['drug_exact']['k']}/{r['drug_exact']['n']} | {r['dose_number_exact']['k']}/{r['dose_number_exact']['n']} | {r['dose_misread']['k']} | {r['dose_missing']['k']} | {r['cer_median']} | {r['sec_per_line']} |")
