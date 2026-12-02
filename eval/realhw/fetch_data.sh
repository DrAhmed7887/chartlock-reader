#!/usr/bin/env bash
# Fetch the two open real-handwriting datasets into this folder (not committed).
set -euo pipefail
cd "$(dirname "$0")"
# 1) Doctor Handwriting Recognition Dataset (Kaggle, CC0-1.0): 89 handwritten medicine lines, 30 doctors.
kaggle datasets download mrdude20/doctor-handwriting-recognition-dataset -p doctor-handwriting-mrdude20 --unzip
# 2) African Medical Records (Hugging Face, CC-BY-4.0): 62 handwritten clinical documents with transcriptions.
hf download Nigeria-Health-data-OCR-pipeline/African-Medical-Records --repo-type dataset --local-dir amr
