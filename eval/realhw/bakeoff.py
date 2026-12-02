"""Score bake-off transcripts with analyze.py's EXACT line_realhw logic (imported from analyze.py, only the in/out paths differ)."""
import json, os, re, sys, io, contextlib, glob, statistics
H = os.path.dirname(os.path.abspath(__file__))
import analyze as A
def score2(transcript_path):
    """Full line_realhw result dict for one bake-off transcript (same metric code as analyze.py)."""
    out = f'{H}/results/_tmp_score.json'
    A.line_realhw(transcript_path, out, quiet=True)
    d = json.load(open(out)); os.remove(out); return d
if __name__ == '__main__':
    d = score2(sys.argv[1]); print(json.dumps(d['summary'], indent=1)[:1500])
