"""Generate or check the original Alex and Alex V2 Pages redirects."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import copyfile

root = Path(__file__).resolve().parent
source = root / 'pages' / 'legacy-alex'
parser = ArgumentParser(description=__doc__)
parser.add_argument('--check', action='store_true', help='Check the generated files without writing them.')
args = parser.parse_args()

for edition in ('alex', 'alex-v2'):
    destination = root / 'docs' / edition
    for name in ('index.html', 'sw.js'):
        output = destination / name
        if args.check:
            if not output.is_file() or output.read_bytes() != (source / name).read_bytes():
                raise SystemExit(f'Missing or stale redirect: {output.relative_to(root)}. Run python3 build-alex-redirects.py.')
        else:
            destination.mkdir(parents=True, exist_ok=True)
            copyfile(source / name, output)
