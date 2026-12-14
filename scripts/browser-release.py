#!/usr/bin/env python3
"""Find the browser CI tests a launcher on, and stamp a release's browser pin.

The browser ships first, then the driver: CI tests every driver change against
the newest browser release of its launcher, and a driver release is stamped with
that same browser (browser-pin.json), so the packages fetch, by default, the
build they were tested with. A pull request that needs an unreleased browser
change names it in python/<launcher>/browser-ref and is tested on the build
that browser pull request's CI uploaded (RELEASING.md, "A paired change").

    scripts/browser-release.py resolve camoufox [--github-output]
        source=release: the newest release of the launcher's default browser
        source (repos.yml `default: browser:`), prereleases included: tag,
        repo, version, build, the Linux x86_64 asset's URL and the browser
        binary's name in it. source=build, when the launcher's browser-ref is set: the commit,
        the run and the artifact's URL instead, or a failure saying why that
        build cannot be had. --github-output appends them to $GITHUB_OUTPUT.

    scripts/browser-release.py refs [--forbid]
        Each launcher's browser-ref. --forbid fails when one is set: on main
        and in a release, which test and stamp releases only.

    scripts/browser-release.py stamp camoufox --repo coffeegrind123/camoucat-pro-free --tag v159.0.1-beta.35-cg.19
        Write python/<launcher>/src/browser-pin.json, naming the default source
        as the pin's repo_name, so a fetch reads the release from the
        repository it was tested from. The npm
        package ships the same file (its build copies the Python package's data files).
        A development checkout keeps `{}`: nothing pinned.

    scripts/browser-release.py check-schema <launcher> --ref <tag or commit>
        The launcher's copy of the browser's config schema, for a launcher
        that ships one (SCHEMA), is the file that browser (a release tag, or a
        build's commit) was built from: a key in one and not the other is sent
        and silently ignored. Compares git blob hashes, so nothing is downloaded.

The browsers a driver accepts at all are its CONSTRAINTS (__version__.py and
__version__.ts) and the ranges in its repos.yml; a stamp outside them is refused
by the driver at launch, which CI's integration jobs would catch first.
"""

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# The pairing of a camoucore and a browser pull request, shared with the
# browser repositories' CI.
sys.path.insert(0, str(ROOT / 'browser-ci' / 'src'))
from camou_browser_ci import pair  # noqa: E402

# Every part of python/ with a repos.yml (AGENTS.md, "Adding a launcher").
PYTHON = ROOT / 'python'
LAUNCHERS = tuple(sorted(p.parents[1].name for p in PYTHON.glob('*/src/repos.yml')))
# A launcher's earlier names (its Product.aliases): a release made before the
# rename names its asset, and the binary in it, after one of them.
ALIASES: dict = {"camoucat": ("camoufox",)}
# The browser binary in a release, by the name its asset carries, for a
# launcher whose binary is not named after it (a Firefox build ships
# <name>-bin, for one).
EXECUTABLES: dict = {"camoucat": "{name}-bin"}
# launcher: (the artifact its browser repository's CI uploads the Linux x86_64
# build as, already staged with everything its own test jobs launch it with;
# the archive inside, a release zip or a .tar.zst of the build's directory)
BUILDS = {'camoucat': ('camoucat-dist', 'camoucat-dist.tar.zst')}
# v159.0.1-beta.35, or a camoucat-pro-free release v159.0.1-beta.35-cg.19,
# whose -cg.N numbers the release and is not part of its assets' build.
TAG_RE = re.compile(r'^v(?P<version>[^-]+)-(?P<prefix>[a-z]+)\.(?P<n>\d+)(?:-cg\.\d+)?$')
# launcher: (its copy, under the package; the file in the browser repository)
SCHEMA: dict = {}


def package_dir(launcher: str) -> Path:
    return PYTHON / launcher / 'src'


def source_name(launcher: str) -> str:
    """The launcher's default browser source (repos.yml `default: browser:`).

    The launcher fetches from this source when nothing is pinned, so the driver
    is tested against, and pinned to, the same one; a pin naming another source
    would install a browser the release was never tested with.
    """
    text = (package_dir(launcher) / 'repos.yml').read_text()
    match = re.search(r'(?m)^default:\s*\n(?:[ \t]+(?:#.*)?\n)*?[ \t]+browser:\s*(\S+)', text)
    if not match:
        sys.exit(f'{launcher}/repos.yml names no default browser source')
    return match[1]


def source_repo(launcher: str) -> str:
    """The first repository of the launcher's default browser source in its repos.yml."""
    name = source_name(launcher)
    text = (package_dir(launcher) / 'repos.yml').read_text()
    for block in re.split(r'(?m)^\s*- repo:', text)[1:]:
        if re.search(rf'(?m)^\s*name:\s*{re.escape(name)}\s*$', block):
            return block.splitlines()[0].split(',')[0].strip()
    sys.exit(f'{launcher}/repos.yml has no "{name}" browser repository')


def github(path: str):
    return pair.GitHub().get(path)


def newest_release(launcher: str) -> dict:
    repo = source_repo(launcher)
    for release in github(f'repos/{repo}/releases?per_page=30'):
        match = TAG_RE.match(release['tag_name'])
        if release.get('draft') or not match:
            continue
        version, build = match['version'], f"{match['prefix']}.{match['n']}"
        urls = {a['name']: a['browser_download_url'] for a in release.get('assets', [])}
        for name in (launcher, *ALIASES.get(launcher, ())):
            asset = f'{name}-{version}-{build}-lin.x86_64.zip'
            if asset in urls:
                return {'tag': release['tag_name'], 'repo': repo, 'version': version, 'build': build,
                        'prerelease': str(bool(release.get('prerelease'))).lower(), 'asset': asset,
                        'url': urls[asset], 'executable': executable(launcher, name),
                        'sha256_url': urls.get(f'{asset}.sha256', '')}
    sys.exit(f'{repo} has no release with a Linux x86_64 {launcher} build')


def executable(launcher: str, name: str) -> str:
    """The browser binary in a build of `launcher` named `name` (an alias for one made before a rename)."""
    return EXECUTABLES.get(launcher, '{name}').format(name=name)


def resolve(launcher: str) -> dict:
    artifact, archive = BUILDS[launcher]
    try:
        found = pair.browser_under_test(ROOT, launcher, source_repo(launcher), artifact, pair.GitHub(),
                                        lambda: newest_release(launcher))
    except (pair.BuildUnavailable, ValueError) as err:
        sys.exit(f'::error file={pair.browser_ref_path(launcher)}::{err}')
    if found['source'] == 'build':
        # A browser pull request's build is named after the launcher.
        found = {**found, 'archive': archive, 'executable': executable(launcher, launcher)}
    return found


def stamp(launcher: str, repo: str, tag: str) -> Path:
    blocker = pair.release_blocker(ROOT, (launcher,))
    if blocker:
        sys.exit(blocker)
    match = TAG_RE.match(tag)
    if not match:
        sys.exit(f'{tag!r} is not a browser release tag like v159.0.1-beta.35')
    pin = {'tag': tag, 'repo': repo, 'repo_name': source_name(launcher), 'version': match['version'],
           'build': f"{match['prefix']}.{match['n']}"}
    path = package_dir(launcher) / 'browser-pin.json'
    path.write_text(json.dumps(pin, indent=2) + '\n')
    return path


def git_blob_sha(path: Path) -> str:
    data = path.read_bytes()
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def check_schema(launcher: str, ref: str) -> int:
    if launcher not in SCHEMA:
        print(f'{launcher} ships no copy of its browser\'s config schema: nothing to compare')
        return 0
    ours, theirs = SCHEMA[launcher]
    repo = source_repo(launcher)
    remote = github(f'repos/{repo}/contents/{theirs}?ref={ref}')['sha']
    local = git_blob_sha(package_dir(launcher) / ours)
    if remote != local:
        print(f'::error::{package_dir(launcher).relative_to(ROOT)}/{ours} differs from {theirs} in {repo} at {ref}. '
              'The schema changes in the browser first: copy that file here.')
        return 1
    print(f'OK: {ours} is {repo}@{ref}:{theirs}')
    return 0


def refs(forbid: bool) -> int:
    for launcher in LAUNCHERS:
        print(f'{pair.browser_ref_path(launcher)}: {pair.browser_ref(ROOT, launcher) or "empty (the newest release)"}')
    blocker = pair.release_blocker(ROOT, LAUNCHERS)
    if blocker:
        print(f'::{"error" if forbid else "warning"}::{blocker}')
    return 1 if blocker and forbid else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('resolve')
    r.add_argument('launcher', choices=LAUNCHERS)
    r.add_argument('--github-output', action='store_true')
    s = sub.add_parser('stamp')
    s.add_argument('launcher', choices=LAUNCHERS)
    s.add_argument('--repo', required=True, help='owner/name of the browser release')
    s.add_argument('--tag', required=True)
    c = sub.add_parser('check-schema')
    c.add_argument('launcher', choices=LAUNCHERS)
    c.add_argument('--ref', required=True, help='a release tag, or the commit a build was made from')
    f = sub.add_parser('refs')
    f.add_argument('--forbid', action='store_true', help='fail when a browser-ref is set')
    args = ap.parse_args()

    if args.cmd == 'check-schema':
        return check_schema(args.launcher, args.ref)
    if args.cmd == 'refs':
        return refs(args.forbid)

    if args.cmd == 'resolve':
        found = resolve(args.launcher)
        lines = [f'{k}={v}' for k, v in found.items()]
        print('\n'.join(lines))
        if args.github_output:
            with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
                out.write('\n'.join(lines) + '\n')
    else:
        if args.repo != source_repo(args.launcher):
            sys.exit(f'{args.repo} is not the {source_name(args.launcher)} repository of {args.launcher}')
        print(stamp(args.launcher, args.repo, args.tag).read_text(), end='')
    return 0


if __name__ == '__main__':
    sys.exit(main())
