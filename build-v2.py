"""Build or check the classic Alex and Nova game and its offline copies."""
from argparse import ArgumentParser
from json import dumps
from pathlib import Path

root = Path(__file__).resolve().parent
src = root / 'classic'
parser = ArgumentParser(description=__doc__)
parser.add_argument('--check', action='store_true', help='Report missing or stale files without writing them.')
args = parser.parse_args()

html = (src / 'index.html').read_text(encoding='utf-8')
html = html.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + (src / 'style.css').read_text(encoding='utf-8') + '\n</style>')
guide_html = (src / 'architecture-guide.html').read_text(encoding='utf-8')
guide_html = guide_html.replace('<script id="stageData"', '<script>\n' + (src / 'language.js').read_text(encoding='utf-8') + '\n</script>\n<script id="stageData"')
guide = dumps(guide_html, ensure_ascii=False)
html = html.replace('<main id="game"></main>', '<main id="game"></main>\n'
                    '<script type="application/json" id="architecture-guide-data">'
                    + guide.replace('<', '\\u003c') + '</script>')
for name, path in [
    ('../assets/people.js', root / 'assets/people.js'),
    *[(name, src / name) for name in ['shadow.js', 'trust-checks.js', 'nova.js', 'language.js', 'de.js', 'field-guide.js', 'nova-console.js', 'nova-ui.js', 'ui.js']],
]:
    code = path.read_text(encoding='utf-8').replace('</script', '<\\/script')
    html = html.replace(f'<script src="{name}"></script>', '<script>\n' + code + '\n</script>')

outputs = {
    'play.html': html,
    'play-v2.html': html,
    'docs/v2/index.html': html,
}

if args.check:
    stale = []
    for name, content in outputs.items():
        path = root / name
        if not path.is_file() or path.read_bytes() != content.encode('utf-8'):
            stale.append(name)
    if stale:
        raise SystemExit(f"Missing or stale build files: {', '.join(stale)}. Run python3 build-v2.py.")
    print('All generated game files match the source.')
else:
    for name, content in outputs.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.encode('utf-8'))
    print('Built the classic game and its offline copies.')
