"""Finds the page of every contents entry in a built guide and writes <guide>/pages.json.

Usage: python docs/guide-tools/toc-pages.py <guide folder> <built pdf>   (needs: pip install pymupdf)
Then build the PDF again so the contents list shows the page numbers.
"""
import json, re, sys, pymupdf

folder, pdf = sys.argv[1], sys.argv[2]
needles = json.load(open(f"{folder}/needles.json", encoding="utf-8"))
squash = lambda s: re.sub(r"\s+", "", s).replace("&", "and").lower()
doc = pymupdf.open(pdf)
texts = [squash(page.get_text()) for page in doc]
keys = [squash(n)[:28] for n in needles]
# Contents pages list many entries; section pages list one or two.
toc = {i for i, t in enumerate(texts) if sum(k in t for k in keys) >= 4}
pages, last = [], 0
for key in keys:
    found = next((i for i in range(last, len(texts)) if i not in toc and key in texts[i]), None)
    pages.append(found + 1 if found is not None else None)
    if found is not None: last = found
json.dump(pages, open(f"{folder}/pages.json", "w"))
missing = [needles[i] for i, p in enumerate(pages) if p is None]
print(f"{len(pages)} entries, {len(doc)} pages" + (f"; not found: {missing}" if missing else ""))
