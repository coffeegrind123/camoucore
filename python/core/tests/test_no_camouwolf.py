"""
This fork maintains only the camoucat-pro-free browser, so upstream's Camouwolf (a
Chromium anti-detect launcher shipped in the same package) was removed: its
launcher parts in both packages, their tests and data, its packaging entries
and the Chromium engine in the core.

These checks scan both packages' trees, the npm manifest and pyproject.toml, so
a sync from upstream that brings any of it back fails here instead of shipping.
The core keeps its generic Product and Engine types, with Firefox the one
engine.
"""

import json
import re
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PYTHON = ROOT / 'python'
NPM = ROOT / 'typescript'
# Every part's sources in both packages: python/<part>/src, typescript/<part>/src.
SOURCES = sorted([*PYTHON.glob('*/src'), *NPM.glob('*/src')])
CORE = (PYTHON / 'core' / 'src', NPM / 'core' / 'src')
TEXT_SUFFIXES = {'.py', '.ts', '.js', '.mjs', '.json', '.yml', '.yaml'}

WOLF = re.compile(r'camouwolf', re.I)
# The engine by name, and a constant or Literal naming it: CHROMIUM,
# Engine('chromium', ...), name: "firefox" | "chromium".
CHROMIUM = re.compile(r'chromium', re.I)


def source_files(bases=SOURCES):
    for base in bases:
        yield from (p for p in base.rglob('*') if p.is_file() and p.suffix in TEXT_SUFFIXES)


def package_json():
    return json.loads((NPM / 'package.json').read_text(encoding='utf-8'))


def pyproject():
    return tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))


def hits(path, pattern):
    return [
        f'{n}: {line.strip()}'
        for n, line in enumerate(path.read_text(encoding='utf-8', errors='replace').splitlines(), 1)
        if pattern.search(line)
    ]


def test_the_scanned_trees_are_found():
    # A negative scan is only as good as its control: camoucat's launcher, the
    # core's Firefox engine and their packaging entries must all be found by
    # the same reads the checks below make.
    parts = {(base.parent.parent.name, base.parent.name) for base in SOURCES}
    assert {(package, part) for package in ('python', 'typescript') for part in ('core', 'camoucat')} <= parts
    assert (PYTHON / 'camoucat' / 'src' / 'repos.yml').is_file()
    assert (NPM / 'camoucat' / 'src' / 'cli.ts').is_file()
    assert all(hits(base / name, re.compile(r'\bFIREFOX\b')) for base, name in zip(CORE, ('product.py', 'product.ts')))
    pkg = package_json()
    assert './camoucat' in pkg['exports']
    assert 'test:camoucat' in pkg['scripts']
    setuptools = pyproject()['tool']['setuptools']
    assert 'camoucore.camoucat' in setuptools['packages']
    assert 'camoucore.camoucat' in setuptools['package-dir']
    assert any(hits(p, re.compile(r'camoucat', re.I)) for p in source_files())


def test_no_camouwolf_part():
    found = [str(p.relative_to(ROOT)) for base in (PYTHON, NPM) for p in base.iterdir() if WOLF.search(p.name)]
    assert found == []


def test_no_camouwolf_export_bin_or_script():
    pkg = package_json()
    # "bin" is a map of command to file, or one file named after the package.
    bins = pkg.get('bin', {})
    if isinstance(bins, str):
        bins = {pkg['name']: bins}
    found = [
        *(f'exports: {key}' for key, value in pkg['exports'].items() if WOLF.search(f'{key} {value}')),
        *(f'bin: {key}' for key, value in bins.items() if WOLF.search(f'{key} {value}')),
        *(f'scripts: {key}' for key, value in pkg.get('scripts', {}).items() if WOLF.search(f'{key} {value}')),
        *(f'files: {entry}' for entry in pkg.get('files', []) if WOLF.search(entry)),
    ]
    assert found == []


def test_no_camouwolf_python_package():
    setuptools = pyproject()['tool']['setuptools']
    found = [
        *(f'packages: {name}' for name in setuptools.get('packages', []) if WOLF.search(name)),
        *(f'package-dir: {name}' for name in setuptools.get('package-dir', {}) if WOLF.search(name)),
        *(f'package-data: {name}' for name in setuptools.get('package-data', {}) if WOLF.search(name)),
    ]
    assert found == []


@pytest.mark.parametrize('path', list(source_files(CORE)), ids=lambda p: str(p.relative_to(ROOT)))
def test_no_chromium_engine_in_core(path):
    assert hits(path, CHROMIUM) == []


@pytest.mark.parametrize('path', list(source_files()), ids=lambda p: str(p.relative_to(ROOT)))
def test_no_source_names_camouwolf(path):
    assert hits(path, WOLF) == []
