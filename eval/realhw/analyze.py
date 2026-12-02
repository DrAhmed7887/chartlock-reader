import json, re, sys, os, statistics, math, difflib
H = os.path.dirname(os.path.abspath(__file__))
def norm(s):
    s = s.lower()
    s = re.sub(r'(?<=\d)\.(?=\d)', '\x00', s)       # protect decimal point
    s = re.sub(r'[^a-z0-9\x00\s]', ' ', s).replace('\x00', '.')
    return re.sub(r'\s+', ' ', s).strip()
def lev(a, b):
    if not a: return len(b)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j-1] + 1, prev[j-1] + (ca != cb)))
        prev = cur
    return prev[-1]
def cer(ref, hyp): return lev(ref, hyp) / max(1, len(ref))
def wilson(k, n, z=1.96):
    if n == 0: return {'k': k, 'n': n, 'p': None, 'lo': None, 'hi': None}
    p = k / n; d = 1 + z*z/n; c = p + z*z/(2*n); r = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return {'k': k, 'n': n, 'p': round(p, 4), 'lo': max(0.0, round((c - r)/d, 4)), 'hi': round((c + r)/d, 4)}
def ratio(a, b): return difflib.SequenceMatcher(None, a, b).ratio()
def toks(s): return re.findall(r'\d+(?:\.\d+)?|[a-z]+', norm(s))
UNITS = {'mg','mcg','g','ml','iu','unit','units'}
FORM = {'tab','tabs','tablet','tablets','cap','caps','capsule','syp','syr','syrup','inj','iv','im','po','sc','oral','orally','intravenous','x','bd','bds','tds','tids','od','stat','daily','hrly','hourly','hrs','for','days','day','every','in','at','per','dose','kg','divided','doses','hours','hour','three','times','tab','and','a','of','once','twice'}
def fuzzy_find(tok, rtoks, thr=0.85):
    """index of best read token matching tok (ratio>=thr), else None; exact flagged"""
    best, bi = 0, None
    for i, r in enumerate(rtoks):
        if r.isdigit(): continue
        s = 1.0 if r == tok else ratio(tok, r)
        if s > best: best, bi = s, i
    return (bi, best) if best >= thr else (None, best)

def line_realhw(src=None, dst=None, quiet=False):
    d = src if isinstance(src, dict) else json.load(open(src or f'{H}/results/transcripts_realhw.json'))
    out, per = [], []
    for c in d['cases']:
        c['label'] = c['label'].strip()
        L, R = norm(c['label']), norm(c['read'])
        lt, rt = toks(c['label']), toks(c['read'])
        drug = [t for t in lt if not re.fullmatch(r'\d+(\.\d+)?', t) and t not in UNITS and t not in FORM]
        lnums = [t for t in lt if re.fullmatch(r'\d+(\.\d+)?', t)]
        lunits = [t for t in lt if t in UNITS]
        rnums = [t for t in rt if re.fullmatch(r'\d+(\.\d+)?', t)]
        runits = [t for t in rt if t in UNITS]
        # drug: every drug token found in read (token-level); exact = identical, fuzzy = ratio>=0.85
        ex = fz = None
        if drug:
            ex = all(t in rt for t in drug)
            fz = all(fuzzy_find(t, rt)[0] is not None for t in drug)
            # also allow the read to glue tokens ("natdard") : compare joined strings
            if not fz: fz = ratio(''.join(drug), ''.join(t for t in rt if not t.isdigit())) >= 0.85
        rec = dict(filename=c['filename'], label=c['label'], read=c['read'], seconds=c['seconds'],
                   label_norm=L, read_norm=R, exact_line=(L == R), cer=round(cer(L, R), 4),
                   drug_exact=ex, drug_fuzzy=fz, has_dose=bool(lnums))
        if lnums:
            dn = all(n in rnums for n in lnums)
            un = (all(u in runits for u in lunits) if lunits else None)
            rec.update(dose_num_exact=dn, unit_exact=un,
                       dose_unit_exact=(dn and un) if lunits else None,
                       dose_status='exact' if dn else ('misread' if rnums else 'missing'),
                       read_numbers=rnums, label_numbers=lnums)
        else:
            rec['read_has_number'] = bool(rnums)
        per.append(rec)
    n = len(per)
    dr = [r for r in per if r['drug_exact'] is not None]
    dose = [r for r in per if r['has_dose']]
    cers = [r['cer'] for r in per]
    st = lambda s: sum(1 for r in dose if r['dose_status'] == s)
    unit_den = [r for r in dose if r['unit_exact'] is not None]
    du_den = [r for r in dose if r['dose_unit_exact'] is not None]
    summ = {
        'n': n,
        'exact_line_match': wilson(sum(r['exact_line_match'] if 'exact_line_match' in r else r['exact_line'] for r in per), n),
        'drug_name_denominator': len(dr),
        'drug_exact': wilson(sum(bool(r['drug_exact']) for r in dr), len(dr)),
        'drug_fuzzy_ge_0.85_incl_exact': wilson(sum(bool(r['drug_fuzzy']) for r in dr), len(dr)),
        'drug_fuzzy_only_not_exact': sum(1 for r in dr if r['drug_fuzzy'] and not r['drug_exact']),
        'dose_subset_n': len(dose),
        'dose_number_exact': wilson(st('exact'), len(dose)),
        'unit_exact': wilson(sum(bool(r['unit_exact']) for r in unit_den), len(unit_den)),
        'dose_plus_unit_exact': wilson(sum(bool(r['dose_unit_exact']) for r in du_den), len(du_den)),
        'dose_misread_different_number': wilson(st('misread'), len(dose)),
        'dose_missing_no_number_read': wilson(st('missing'), len(dose)),
        'cer_mean': round(statistics.mean(cers), 4), 'cer_median': round(statistics.median(cers), 4),
        'read_seconds_mean': round(statistics.mean(r['seconds'] for r in per), 2),
        'read_seconds_median': round(statistics.median(r['seconds'] for r in per), 2),
        'non_dose_lines_n': n - len(dose),
        'non_dose_lines_with_a_number_read': sum(1 for r in per if not r['has_dose'] and r['read_has_number']),
        'trashed_file_included': any(r['filename'].startswith('.trashed-') for r in per),
    }
    chartlock = {
        'a_dose_reads_wrong_if_charted_as_read': st('misread') + st('missing'),
        'a_of_n_dose_lines': len(dose),
        'b_misread_would_be_flagged_as_mismatch_not_synced': st('misread'),
        'b_note': 'RD5 blind entry hides the AI dose; a different number read becomes a mismatch prompt, not a silent sync. Counted by design, not a clinical catch rate.',
        'b2_dose_missing_from_read': st('missing'),
        'c_note': 'These lines have no route/time, so RD1/RD2 would hold every one of the 89; not a result. No outage-record reconciliation was run (no matching records).',
    }
    json.dump({'summary': summ, 'chartlock_angle': chartlock,
               'normalisation': 'lowercase, strip punctuation except digits/decimal point, collapse spaces',
               'per_image': per}, open(dst or f'{H}/results/realhw_florence_v1.json', 'w'), indent=1)
    if not quiet: print(json.dumps(summ, indent=1)); print(json.dumps(chartlock, indent=1))
    return summ, per

def fuzzy_sub(tok, R, thr=0.85):
    best, be = 0, None
    L = len(tok)
    for w in range(max(3, L-1), L+2):
        for i in range(0, max(1, len(R)-w+1)):
            seg = R[i:i+w]
            sc = ratio(tok, seg)
            if sc > best: best, be = sc, i+w
    return (be, best) if best >= thr else (None, best)
MED = re.compile(r'(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|units?)\b', re.I)
ROUTES = {'iv','im','po','sc','oral','orally','intravenous'}
NONMED = re.compile(r'g/dl|\bblood\b', re.I)   # lab values (Hb 10.3 g/dL) and blood products are not medication doses
def amr(src=None, dst=None, quiet=False):
    meta = [l.split(',') for l in open(f'{H}/amr/metadata.csv').read().strip().split('\n')[1:]]
    d = src if isinstance(src, dict) else json.load(open(src or f'{H}/results/transcripts_amr.json'))
    byp = {}
    for c in d['cases']: byp.setdefault(c['pair_id'], []).append(c)
    pages, meds = [], []
    for m in meta:
        pid = m[0]
        truth = open(f'{H}/amr/{m[2]}', encoding='utf8').read()
        cs = sorted(byp[pid], key=lambda c: c['page'])
        read = ' '.join(c['read'] for c in cs)
        T, R = norm(truth), norm(read)
        pages.append(dict(pair_id=pid, n_images=len(cs), truth_chars=len(T), read_chars=len(R), cer=round(cer(T, R), 4),
                          read_len_over_truth_len=round(len(R)/max(1, len(T)), 3), seconds=round(sum(c['seconds'] for c in cs), 2),
                          image_px=[f"{c['width']}x{c['height']}" for c in cs]))
        rt = toks(read)
        for ln in truth.split('\n'):
            mm = MED.search(ln)
            if not mm or NONMED.search(ln): continue
            pre = toks(ln[:mm.start()])
            dtoks = [t for t in pre if not re.fullmatch(r'\d+(\.\d+)?', t) and t not in FORM and t not in UNITS]
            # drug words may also follow the number, e.g. "IM Diclofenac 75mg" handled by pre; require >=1 drug token
            if not dtoks: continue
            tl = toks(ln)
            routes = [t for t in tl if t in ROUTES]
            main = max(dtoks, key=len)
            idx, sc = fuzzy_sub(main, R)
            exact_drug = main in R
            rec = dict(pair_id=pid, truth_line=ln.strip(), drug_token=main, dose=mm.group(1), unit=mm.group(2).lower().rstrip('s') if mm.group(2).lower().startswith('unit') else mm.group(2).lower(),
                       per_kg='/kg' in ln.lower(), routes=routes, drug_found_fuzzy=idx is not None, drug_found_exact=exact_drug, drug_best_ratio=round(sc, 3))
            if idx is not None:
                tail = R[idx: idx+16]
                rec['read_window'] = tail
                mm2 = re.search(r'(\d+(?:\.\d+)?)\s*([a-z]+)?', tail)
                if mm2:
                    rec['dose_status'] = 'exact' if mm2.group(1) == rec['dose'] else 'misread'
                    u = (mm2.group(2) or '')
                    rec['unit_exact'] = u.startswith(rec['unit']) or (rec['unit']=='ml' and u.startswith('ml'))
                else:
                    rec['dose_status'] = 'missing'; rec['unit_exact'] = False
                if routes:
                    rec['route_exact'] = any(re.search(r'\b'+r+r'\b', R[max(0, idx-len(main)-8): idx+16]) for r in routes)
            else:
                rec['dose_status'] = 'drug_not_found'
            meds.append(rec)
    n = len(pages); k = len(meds)
    found = [r for r in meds if r['drug_found_fuzzy']]
    st = lambda s: sum(1 for r in meds if r['dose_status'] == s)
    rr = [r for r in meds if r['routes']]
    cers = [p['cer'] for p in pages]
    summ = {'n': n, 'n_images': len(d['cases']), 'med_lines': k,
            'drug_exact': wilson(sum(r['drug_found_exact'] for r in meds), k),
            'drug_fuzzy_ge_0.85_incl_exact': wilson(len(found), k),
            'dose_number_exact_given_drug_found': wilson(sum(r['dose_status'] == 'exact' for r in found), len(found)),
            'dose_number_exact_of_all_med_lines': wilson(st('exact'), k),
            'unit_exact_of_all_med_lines': wilson(sum(bool(r.get('unit_exact')) for r in meds), k),
            'dose_misread_different_number': st('misread'), 'dose_missing_after_drug': st('missing'), 'drug_not_found_dose_not_assessable': st('drug_not_found'),
            'route_lines': len(rr), 'route_exact': sum(bool(r.get('route_exact')) for r in rr),
            'cer_mean': round(statistics.mean(cers), 4), 'cer_median': round(statistics.median(cers), 4),
            'read_len_over_truth_len_mean': round(statistics.mean(p['read_len_over_truth_len'] for p in pages), 3),
            'seconds_per_image_mean': round(sum(p['seconds'] for p in pages)/len(d['cases']), 2),
            'seconds_per_image_max': max(c['seconds'] for c in d['cases']),
            'dataset': 'amr_2026, CC-BY-4.0, Nigeria-Health-data-OCR-pipeline/African-Medical-Records',
            'method': 'drug = longest drug token of the truth line, best fuzzy (difflib ratio >=0.85) substring window of the normalised read; dose = first number within the 16 characters after the fuzzy substring match of the drug in the normalised read (the read often has no spaces between lines). Whole-page <OCR> at 768x768 with max_new_tokens=64 (the reader\'s own setting), so most of each page is never read.'}
    json.dump({'summary': summ, 'pages': pages, 'med_lines': meds}, open(dst or f'{H}/results/amr_florence_v1.json', 'w'), indent=1)
    if not quiet: print(json.dumps(summ, indent=1))
    return summ, meds
if __name__ == '__main__':
    {'realhw': line_realhw, 'amr': amr}[sys.argv[1]]()
