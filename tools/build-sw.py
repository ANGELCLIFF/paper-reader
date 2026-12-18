#!/usr/bin/env python3
"""Paper Reader: regenerate the service worker's file list and version.

Run this before EVERY deploy (after any change to the app's files):

    python3 tools/build-sw.py

It scans the project for the files the app needs offline, writes them into sw.js between the
BUILD:PRECACHE markers, and sets VERSION to a hash of their contents. Because sw.js then changes
whenever any app file changes, installed copies of the app notice the update and show
"New version available · Reload".

Optional check against a running server (every listed URL must answer 200):

    python3 tools/build-sw.py --check http://localhost:8647/paper-reader/

Uses only the Python standard library.
"""
import hashlib
import os
import re
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SW = os.path.join(ROOT, 'sw.js')

# What gets precached: these root files, plus everything inside these folders.
ROOT_FILES = ['index.html', 'manifest.webmanifest']
DIRS = ['css', 'js', 'vendor', 'fonts', 'icons']
# Never precache these (matched against the relative path).
SKIP = [
    re.compile(r'(^|/)\.'),                 # dotfiles (.DS_Store, .gitkeep)
    re.compile(r'\.(md|py|map|orig|bak|tmp)$', re.I),
    re.compile(r'(^|/)prototype-[^/]*$'),   # research leftovers
    re.compile(r'(^|/)(test|tests|__tests__)/'),
]


def collect():
    files = []
    for f in ROOT_FILES:
        if os.path.isfile(os.path.join(ROOT, f)):
            files.append(f)
    for d in DIRS:
        base = os.path.join(ROOT, d)
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(x for x in dirnames if not x.startswith('.'))
            for name in sorted(filenames):
                rel = os.path.relpath(os.path.join(dirpath, name), ROOT).replace(os.sep, '/')
                if any(p.search(rel) for p in SKIP):
                    continue
                files.append(rel)
    return files


def version_of(files):
    h = hashlib.sha256()
    for rel in files:
        h.update(rel.encode('utf-8') + b'\0')
        with open(os.path.join(ROOT, rel), 'rb') as fh:
            h.update(hashlib.sha256(fh.read()).digest())
    return h.hexdigest()[:12]


def url_of(rel):
    # Relative URL, percent-encoded (spaces etc.), never root-absolute.
    return urllib.parse.quote(rel, safe='/-_.~')


def rewrite(files, version):
    with open(SW, 'r', encoding='utf-8') as fh:
        src = fh.read()
    lst = 'const PRECACHE = [\n' + ''.join("  '%s',\n" % url_of(f) for f in files) + '];'
    new, n1 = re.subn(r'(/\* BUILD:PRECACHE-START \*/\n).*?(\n/\* BUILD:PRECACHE-END \*/)',
                      lambda m: m.group(1) + lst + m.group(2), src, flags=re.S)
    new, n2 = re.subn(r'(/\* BUILD:VERSION-START \*/\n).*?(\n/\* BUILD:VERSION-END \*/)',
                      lambda m: m.group(1) + "const VERSION = '%s';" % version + m.group(2), new, flags=re.S)
    if n1 != 1 or n2 != 1:
        sys.exit('build-sw: BUILD markers not found in sw.js; nothing written.')
    if new != src:
        with open(SW, 'w', encoding='utf-8') as fh:
            fh.write(new)
    return new != src


def check(base, files):
    if not base.endswith('/'):
        base += '/'
    bad = 0
    for f in files + ['sw.js']:
        u = urllib.parse.urljoin(base, url_of(f))
        try:
            with urllib.request.urlopen(urllib.request.Request(u, method='GET'), timeout=20) as r:
                code = r.status
        except Exception as e:  # HTTPError carries .code
            code = getattr(e, 'code', str(e))
        if code != 200:
            bad += 1
            print('  FAIL', code, u)
    print('check: %d URLs, %d failed' % (len(files) + 1, bad))
    return bad == 0


def main():
    files = collect()
    total = sum(os.path.getsize(os.path.join(ROOT, f)) for f in files)
    version = version_of(files)
    changed = rewrite(files, version)
    print('sw.js: %d files, %.1f MB, version %s%s' % (len(files), total / 1e6, version, '' if changed else ' (unchanged)'))
    if '--check' in sys.argv:
        i = sys.argv.index('--check')
        base = sys.argv[i + 1] if len(sys.argv) > i + 1 else 'http://localhost:8647/paper-reader/'
        sys.exit(0 if check(base, files) else 1)


if __name__ == '__main__':
    main()
