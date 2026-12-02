"""Ceiling test: score large vision-model transcriptions of the same real handwriting
with the exact metric code of analyze.py.  Transcribers saw only blinded file names
(line_001.jpg, page_001.png) and never the labels or the truth text.

  python3 ceiling.py build <model> <blind_dir> <key_lines.json> <key_pages.json>
      -> results/transcripts_realhw_<model>.json, results/transcripts_amr_<model>.json
  python3 ceiling.py score <model> [<model> ...]   -> results/ceiling_v1.json
"""
import json, os, sys, re
import analyze as A
H = A.H
R = f'{H}/results'

def build(model, bdir, klines, kpages):
    kl, kp = json.load(open(klines)), json.load(open(kpages))
    lines = json.load(open(f'{bdir}/out_{model}_lines.json'))
    pf = f'{bdir}/out_{model}_pages.json'
    pages = json.load(open(pf)) if os.path.exists(pf) else None
    meta = json.load(open(f'{bdir}/out_{model}_meta.json'))
    flo = {c['filename']: c for c in json.load(open(f'{R}/transcripts_realhw.json'))['cases']}
    cases = []
    for b in sorted(kl):
        f = kl[b]['filename']
        cases.append(dict(blind=b, filename=f, label=flo[f]['label'], read=lines.get(b, ''),
                          seconds=0.0, uncertain_mark='?' in lines.get(b, '')))
    json.dump({'n': len(cases), 'model': meta.get('transcriber', model), 'meta': meta, 'blinded': True,
               'cases': cases}, open(f'{R}/transcripts_realhw_{model}.json', 'w'), indent=1)
    if pages is None or len(pages) < len(kp):
        print(model, len(cases), 'lines; pages incomplete, AMR not built'); return
    flo_amr = {os.path.basename(c['filename']): c for c in json.load(open(f'{R}/transcripts_amr.json'))['cases']}
    pc = []
    for b in sorted(kp):
        o = flo_amr[kp[b]]
        pc.append(dict(blind=b, pair_id=o['pair_id'], page=o['page'], filename=o['filename'],
                       width=o['width'], height=o['height'], read=pages.get(b, ''), seconds=0.0,
                       uncertain_mark='?' in pages.get(b, '')))
    json.dump({'n': len(pc), 'model': meta.get('transcriber', model), 'meta': meta, 'blinded': True,
               'cases': pc}, open(f'{R}/transcripts_amr_{model}.json', 'w'), indent=1)
    print(model, len(cases), 'lines', sum(bool(c['read']) for c in cases), 'non-empty |', len(pc), 'pages')

DROP = ('read_seconds_mean', 'read_seconds_median', 'seconds_per_image_mean', 'seconds_per_image_max')
def score(models):
    tmp = f'{R}/_tmp.json'
    out = {'method': 'Same metric code as analyze.py (realhw: line_realhw, amr: amr); transcribers saw blinded '
                     'file names only. Timing not comparable (cloud models), so timing fields are dropped. '
                     '"uncertain_mark" = the transcriber wrote "?" for an unreadable part.',
           'baseline': 'florence-2-base-ft q8 in the browser (realhw_florence_v1.json, amr_florence_v1.json)',
           'models': {}}
    for name, f in [('florence_reader', None)] + [(m, m) for m in models]:
        src_l = f'{R}/transcripts_realhw.json' if f is None else f'{R}/transcripts_realhw_{f}.json'
        src_a = f'{R}/transcripts_amr.json' if f is None else f'{R}/transcripts_amr_{f}.json'
        sl, per = A.line_realhw(src_l, tmp, quiet=True)
        has_amr = os.path.exists(src_a)
        sa, meds = A.amr(src_a, tmp, quiet=True) if has_amr else ({}, [])
        for k in DROP: sl.pop(k, None); sa.pop(k, None)
        sa.pop('method', None); sa.pop('dataset', None)
        d = json.load(open(src_l)); da = json.load(open(src_a)) if has_amr else {'cases': []}
        dose = [r for r in per if r['has_dose']]
        def x10(r):  # read number is the label number off by a factor of 10 or 100 (a dropped or added zero)
            try: a, b = float(r['label_numbers'][0]), float(r['read_numbers'][0])
            except (IndexError, ValueError): return False
            return a != b and b > 0 and any(abs(a / b - f) < 1e-9 for f in (10, 100, 0.1, 0.01))
        mis = [r for r in dose if r['dose_status'] == 'misread']
        meta = {l.split(',')[0]: l.split(',')[2] for l in open(f'{H}/amr/metadata.csv').read().strip().split('\n')[1:]}
        amr_mis = []
        for r in meds:
            if r['dose_status'] != 'misread': continue
            T = A.norm(open(f"{H}/amr/{meta[r['pair_id']]}", encoding='utf8').read())
            why = ('range_or_combination_dose' if re.search(r'\d\s*[-/+]\s*\d+(\.\d+)?\s*(mg|ml|g)', r['truth_line'], re.I)
                   else 'drug_repeated_on_page' if T.count(r['drug_token']) > 1 else 'none')
            amr_mis.append({'truth_line': r['truth_line'], 'read_window': r.get('read_window'), 'metric_artifact_check': why})
        out['models'][name] = {
            'transcriber': d.get('model'),
            'realhw_lines': sl,
            'realhw_dose_lines': [{k: r[k] for k in ('filename', 'label', 'read', 'dose_status')} for r in dose],
            'realhw_dose_misread_by_factor_10_or_100': sum(map(x10, mis)),
            'realhw_dose_misread_marked_uncertain': sum('?' in r['read'] for r in mis),
            'amr_dose_misreads': amr_mis,
            'amr_drug_not_found_lines': [r['truth_line'] for r in meds if r['dose_status'] == 'drug_not_found'],
            'amr_dose_misreads_scoring_artefact': sum(m['metric_artifact_check'] != 'none' for m in amr_mis),
            'realhw_lines_uncertain_marked': sum(bool(c.get('uncertain_mark')) for c in d['cases']),
            'amr_pages': sa,
            'amr_drug_found_fuzzy': sa['drug_fuzzy_ge_0.85_incl_exact']['k'] if has_amr else None,
            'realhw_drug_found_fuzzy': sl['drug_fuzzy_ge_0.85_incl_exact']['k'],
            'amr_pages_uncertain_marked': sum(bool(c.get('uncertain_mark')) for c in da['cases']),
        }
    os.remove(tmp)
    json.dump(out, open(f'{R}/ceiling_v1.json', 'w'), indent=1)
    for m, v in out['models'].items():
        l, a = v['realhw_lines'], v['amr_pages']
        if not a: print(f"{m:16} lines: exact {l['exact_line_match']['k']}/89 drug_ex {l['drug_exact']['k']} drug_fz {l['drug_fuzzy_ge_0.85_incl_exact']['k']} dose {l['dose_number_exact']['k']}/{l['dose_subset_n']} mis {l['dose_misread_different_number']['k']} miss {l['dose_missing_no_number_read']['k']} cer_med {l['cer_median']} x10 {v['realhw_dose_misread_by_factor_10_or_100']} unc {v['realhw_dose_misread_marked_uncertain']} | amr: pending"); continue
        print(f"{m:16} lines: exact {l['exact_line_match']['k']}/89 drug_ex {l['drug_exact']['k']} drug_fz {l['drug_fuzzy_ge_0.85_incl_exact']['k']} "
              f"dose {l['dose_number_exact']['k']}/{l['dose_subset_n']} mis {l['dose_misread_different_number']['k']} miss {l['dose_missing_no_number_read']['k']} "
              f"cer_med {l['cer_median']} x10 {v['realhw_dose_misread_by_factor_10_or_100']} unc {v['realhw_dose_misread_marked_uncertain']} | amr: drug_fz {a['drug_fuzzy_ge_0.85_incl_exact']['k']}/{a['med_lines']} dose {a['dose_number_exact_of_all_med_lines']['k']} "
              f"mis {a['dose_misread_different_number']} artefacts {[m['metric_artifact_check'] for m in v['amr_dose_misreads']]} cer_med {a['cer_median']} len {a['read_len_over_truth_len_mean']}")

if __name__ == '__main__':
    if sys.argv[1] == 'build': build(*sys.argv[2:6])
    else: score(sys.argv[2:])
